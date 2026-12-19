import { compileLyricPrompt, compileRetryPrompt } from "./promptCompiler.js";
import { validateLyrics } from "./validator.js";
import type {
  GenerateValidatedLyricsOptions,
  LyricBrief,
  LyricLlmProvider,
  LyricPipelineAttempt,
  LyricPipelineResult,
  ValidationResult,
} from "./types.js";

function cleanLlmDraft(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:[a-zA-Z0-9_-]+)?\r?\n([\s\S]*?)\r?\n```$/);
  return match ? match[1].trim() : trimmed;
}

/**
 * Execute Stage 3 + Stage 4 generation & validation with up to 3 targeted violation-driven attempts.
 * Never returns unvalidated lyrics as successful.
 */
export async function generateValidatedLyrics(
  brief: LyricBrief,
  provider: LyricLlmProvider,
  options: GenerateValidatedLyricsOptions = {}
): Promise<LyricPipelineResult> {
  const maxAttempts = Math.max(1, Math.min(3, Math.round(options.maxAttempts ?? 3)));
  const logger = options.logger ?? console;
  const semanticAuditor =
    options.semanticAuditor ??
    (provider.auditSemantics ? (l, b) => provider.auditSemantics!(l, b) : undefined);

  const attemptHistory: LyricPipelineAttempt[] = [];
  let lastDraft = "";
  let lastValidation: ValidationResult | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const prompt =
      attempt === 1 || !lastValidation
        ? compileLyricPrompt(brief)
        : compileRetryPrompt(brief, lastDraft, lastValidation.violations, attempt);

    const rawDraft = await provider.generateLyrics(prompt);
    const draft = cleanLlmDraft(rawDraft);
    const validation = await validateLyrics(draft, brief, {
      syllableTolerance: options.syllableTolerance,
      semanticAuditor,
      requireSemanticAudit: options.requireSemanticAudit,
    });

    attemptHistory.push({ attempt, draft, validation });
    lastDraft = draft;
    lastValidation = validation;

    if (validation.passed) {
      logger.info(
        `[lyric-pipeline] attempt ${attempt}/${maxAttempts} PASSED (${brief.subgenre}, ${validation.metrics.totalVocalLines} vocal lines)`
      );
      return {
        ok: true,
        lyrics: draft,
        lastDraft: draft,
        brief,
        validation,
        attempts: attempt,
        attemptHistory,
      };
    }

    const codes = validation.violations.map((v) => v.code).join(", ");
    logger.warn(
      `[lyric-pipeline] attempt ${attempt}/${maxAttempts} FAILED (${validation.violations.length} violations: ${codes})`
    );
  }

  const finalValidation = lastValidation ?? {
    passed: false,
    violations: [
      {
        code: "PIPELINE_NO_DRAFT",
        category: "format" as const,
        severity: "error" as const,
        message: "Lyric pipeline failed without producing a draft",
      },
    ],
    metrics: { totalVocalLines: 0, sectionSummaries: [] },
  };

  return {
    ok: false,
    lastDraft,
    brief,
    validation: finalValidation,
    attempts: attemptHistory.length,
    attemptHistory,
    error: `Lyric validation failed after ${attemptHistory.length} attempt(s): ${finalValidation.violations
      .map((v) => `[${v.code}] ${v.message}`)
      .join(" | ")}`,
  };
}
