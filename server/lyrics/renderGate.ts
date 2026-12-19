import type { Request, Response } from "express";
import { hasSungLyricLines, validateBaselineLyrics, validateLyrics } from "./validator.js";
import type {
  LyricBrief,
  PreRenderGateInput,
  PreRenderGateResult,
  SemanticAuditor,
} from "./types.js";

function formatViolationSummary(violations: PreRenderGateResult["violations"], mode: string): string {
  const preview = violations
    .slice(0, 3)
    .map((v) => `[${v.code}] ${v.message}`)
    .join("; ");
  const extra = violations.length > 3 ? ` (+${violations.length - 3} more)` : "";
  return `Pre-render lyric gate blocked render (${mode}): ${preview}${extra}`;
}

/**
 * Mandatory Stage 4 pre-render gate evaluated before any ACE Flash render submission.
 */
export async function enforcePreRenderLyricGate(
  input: PreRenderGateInput
): Promise<PreRenderGateResult> {
  const lyrics = String(input.lyrics ?? "");
  const brief = input.lyricBrief ?? undefined;
  const sung = hasSungLyricLines(lyrics);

  // Pure instrumental renders pass immediately unless an instrumental brief got vocal lines (handled in brief mode)
  if (!sung && (!brief || brief.vocal_role === "none")) {
    return {
      passed: true,
      mode: "instrumental",
      violations: [],
      summary: "Pure instrumental — pre-render lyric gate passed",
    };
  }

  if (brief) {
    const validation = await validateLyrics(lyrics, brief, {
      syllableTolerance: input.syllableTolerance,
      semanticAuditor: input.semanticAuditor,
      requireSemanticAudit: input.requireSemanticAudit,
    });
    return {
      passed: validation.passed,
      mode: "strict_brief",
      violations: validation.violations,
      validation,
      summary: validation.passed
        ? `Strict LyricBrief gate passed (${validation.metrics.totalVocalLines} lines)`
        : formatViolationSummary(validation.violations, "strict_brief"),
    };
  }

  if (input.requireBrief) {
    const violations = [
      {
        code: "MISSING_LYRIC_BRIEF",
        category: "structure" as const,
        severity: "error" as const,
        message: "A validated LyricBrief is required before rendering vocal tracks",
      },
    ];
    return {
      passed: false,
      mode: "strict_brief",
      violations,
      summary: formatViolationSummary(violations, "strict_brief"),
    };
  }

  const baseline = validateBaselineLyrics(lyrics);
  return {
    passed: baseline.passed,
    mode: "baseline_manual",
    violations: baseline.violations,
    validation: baseline,
    summary: baseline.passed
      ? `Baseline manual lyric gate passed (${baseline.metrics.totalVocalLines} lines)`
      : formatViolationSummary(baseline.violations, "baseline_manual"),
  };
}

export interface SessionRenderHandlerDeps {
  daemonUrl: string;
  getSemanticAuditor: () => SemanticAuditor | undefined;
  fetchImpl?: typeof fetch;
  logger?: Pick<Console, "info" | "warn">;
}

/**
 * Express route handler guarding POST /api/sessions before proxying to acemusic.exe.
 */
export function createSessionRenderHandler(deps: SessionRenderHandlerDeps) {
  const fetchFn = deps.fetchImpl ?? fetch;
  const logger = deps.logger ?? console;

  return async (req: Request, res: Response): Promise<void> => {
    try {
      const body = (req.body || {}) as Record<string, unknown> & {
        caption?: string;
        lyrics?: string;
        lyricBrief?: LyricBrief;
        requireSemanticAudit?: boolean;
        requireBrief?: boolean;
      };

      const {
        lyricBrief,
        requireSemanticAudit,
        requireBrief,
        ...daemonPayload
      } = body;

      const gate = await enforcePreRenderLyricGate({
        caption: String(daemonPayload.caption ?? ""),
        lyrics: String(daemonPayload.lyrics ?? ""),
        lyricBrief,
        requireSemanticAudit: Boolean(requireSemanticAudit),
        requireBrief: Boolean(requireBrief),
        semanticAuditor: deps.getSemanticAuditor(),
      });

      if (!gate.passed) {
        logger.warn(
          `[lyric-gate] POST /api/sessions BLOCKED (mode=${gate.mode}, violations=${gate.violations.length})`
        );
        res.status(422).json({
          error: gate.summary,
          lyricValidation: gate,
        });
        return;
      }

      logger.info(`[lyric-gate] POST /api/sessions PASS (mode=${gate.mode})`);

      const upstream = await fetchFn(`${deps.daemonUrl}/api/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(daemonPayload),
        signal: AbortSignal.timeout(15_000),
      });

      const text = await upstream.text();
      const ct = upstream.headers.get("content-type") || "application/json; charset=utf-8";
      res.status(upstream.status).set("Content-Type", ct).send(text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`[lyric-gate] POST /api/sessions error: ${msg}`);
      res.status(503).json({
        error: msg.includes("fetch failed")
          ? "acemusic daemon is offline or warming up"
          : msg,
      });
    }
  };
}
