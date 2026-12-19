import { GoogleGenAI } from "@google/genai";
import {
  REFERENCE_BREAKDOWN_JSON_SCHEMA,
  SEMANTIC_AUDIT_JSON_SCHEMA,
  type CompiledLyricPrompt,
  type LyricBrief,
  type LyricLlmProvider,
  type ReferenceBreakdown,
  type ReferenceDeconstructInput,
  type SemanticAuditOutcome,
  type Violation,
  type ViolationCategory,
} from "./types.js";
import { calibrateMaxSyllablesPerBar, validateReferenceBreakdown } from "./referenceDeconstructor.js";

export const DEFAULT_GEMINI_LYRIC_MODEL = "gemini-4-hydrogen";

export function resolveGeminiApiKey(explicitKey?: string): string | undefined {
  const key = explicitKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  return key && key.trim() ? key.trim() : undefined;
}

export function isGeminiConfigured(explicitKey?: string): boolean {
  return Boolean(resolveGeminiApiKey(explicitKey));
}

function stripMarkdownCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const m = trimmed.match(/^```(?:[a-zA-Z0-9_-]+)?\r?\n([\s\S]*?)\r?\n```$/);
  return m ? m[1].trim() : trimmed;
}

const DECONSTRUCT_SYSTEM_PROMPT = [
  "You are an expert musicologist and A&R producer analyzing a reference track before any lyrics are written.",
  "Extract an accurate, structured ReferenceBreakdown JSON object tailored to the reference track's genre, tempo, meter, vocal role, authentic subject domain, and forbidden cross-genre tropes.",
  "CRITICAL RULES:",
  "- For club / tech-house / minimal techno DJ tools, set vocal_role='dj_tool_phrase', leave every [Drop] section with has_vocals=false and exact_line_count=0, include only 1-2 short cue slots (e.g. [Pre-Drop], [Breakdown]) with exact_line_count=1 and max_syllables_per_bar <= 6, and forbid verses/pop choruses.",
  "- Calibrate max_syllables_per_bar realistically to bpm and rhythmic_feel.",
  "- Forbid specific clichés/tropes from other genres in forbidden_genre_tropes.",
].join("\n");

const SEMANTIC_AUDIT_SYSTEM_PROMPT = [
  "You are a ruthless, literal-minded lyric editor conducting a Stage 4 Pre-Render Semantic Audit.",
  "Evaluate the candidate lyrics strictly against the supplied LyricBrief and SongPremise.",
  "Reject with passed=false if ANY of the following hold:",
  "1. MEANING_COHERENCE: Lines are nonsensical, surreal AI poetry, contradictory, gibberish, or ungrounded vibe-word soup.",
  "2. PREMISE_DRIFT: A reader reading ONLY the lyrics cannot tell what the song is literally about, or the lyrics ignore/contradict SongPremise.",
  "3. CROSS_GENRE_BLEED: The lyrics borrow slang, clichés, or hook tropes from another genre (violating genre_subject_domain or forbidden_genre_tropes).",
  "Note: Return a concise 1-sentence reader_summary stating what the lyrics literally communicate on the page.",
].join("\n");

interface RawSemanticAuditPayload {
  passed?: boolean;
  reader_summary?: string;
  makes_literal_sense?: boolean;
  matches_premise?: boolean;
  genre_authentic?: boolean;
  violations?: Array<{
    code?: string;
    category?: string;
    section?: string;
    lineNumber?: number;
    message?: string;
    offendingText?: string;
  }>;
}

function normalizeAuditCategory(cat?: string): ViolationCategory {
  if (cat === "premise_drift") return "premise_drift";
  if (cat === "cross_genre_bleed") return "cross_genre_bleed";
  return "meaning_coherence";
}

export class GeminiLyricProvider implements LyricLlmProvider {
  private client: GoogleGenAI;
  private model: string;

  constructor(opts: { apiKey?: string; model?: string } = {}) {
    const apiKey = resolveGeminiApiKey(opts.apiKey);
    if (!apiKey) {
      throw new Error(
        "Missing GEMINI_API_KEY (or GOOGLE_API_KEY) environment variable for GeminiLyricProvider"
      );
    }
    this.client = new GoogleGenAI({ apiKey });
    this.model = opts.model || process.env.GEMINI_LYRIC_MODEL || DEFAULT_GEMINI_LYRIC_MODEL;
  }

  async deconstructReference(input: ReferenceDeconstructInput): Promise<ReferenceBreakdown> {
    const promptLines = [
      "Deconstruct this reference track into a ReferenceBreakdown JSON:",
      input.referenceTitle ? `Title: ${input.referenceTitle}` : "",
      input.referenceArtist ? `Artist: ${input.referenceArtist}` : "",
      input.genre ? `Genre hint: ${input.genre}` : "",
      input.subgenre ? `Subgenre hint: ${input.subgenre}` : "",
      input.bpm ? `BPM hint: ${input.bpm}` : "",
      input.meter ? `Meter hint: ${input.meter}` : "",
      input.caption ? `Production caption: ${input.caption}` : "",
      input.notes ? `Producer notes: ${input.notes}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const interaction = await this.client.interactions.create({
      model: this.model,
      system_instruction: DECONSTRUCT_SYSTEM_PROMPT,
      input: promptLines,
      store: false,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: REFERENCE_BREAKDOWN_JSON_SCHEMA,
      },
    });

    const text = stripMarkdownCodeFences(interaction.output_text || "");
    if (!text) {
      throw new Error("Gemini deconstructReference returned empty output_text");
    }

    const parsed = JSON.parse(text) as ReferenceBreakdown;
    if (Array.isArray(parsed.section_map)) {
      parsed.section_map = parsed.section_map.map((sec) => ({
        ...sec,
        exact_line_count: sec.has_vocals ? Math.max(1, Number(sec.exact_line_count || 1)) : 0,
        max_syllables_per_bar: sec.has_vocals
          ? Number(sec.max_syllables_per_bar) > 0
            ? Number(sec.max_syllables_per_bar)
            : calibrateMaxSyllablesPerBar(parsed.bpm, parsed.vocal_delivery, parsed.vocal_role)
          : 0,
      }));
    }

    const errs = validateReferenceBreakdown(parsed);
    if (errs.length > 0) {
      throw new Error(`Gemini ReferenceBreakdown invalid: ${errs.join("; ")}`);
    }
    return parsed;
  }

  async generateLyrics(prompt: CompiledLyricPrompt): Promise<string> {
    const interaction = await this.client.interactions.create({
      model: this.model,
      system_instruction: prompt.systemInstruction,
      input: prompt.userPrompt,
      store: false,
    });

    const text = stripMarkdownCodeFences(interaction.output_text || "");
    if (!text) {
      throw new Error("Gemini generateLyrics returned empty output_text");
    }
    return text;
  }

  async auditSemantics(lyrics: string, brief: LyricBrief): Promise<SemanticAuditOutcome> {
    const input = [
      "=== BRIEF CONTEXT ===",
      `Genre / Subgenre: ${brief.genre} (${brief.subgenre})`,
      `Vocal Role: ${brief.vocal_role}`,
      `Genre Subject Domain: ${brief.genre_subject_domain}`,
      `Forbidden Genre Tropes: ${(brief.forbidden_genre_tropes || []).join("; ")}`,
      "",
      "=== LOCKED SONG PREMISE ===",
      `Subject / Situation: ${brief.song_premise.subject_situation}`,
      `POV & Intent: ${brief.song_premise.pov_and_intent}`,
      `Emotional Progression: ${brief.song_premise.emotional_progression}`,
      `Summary: ${brief.song_premise.summary}`,
      "",
      "=== CANDIDATE LYRICS ===",
      lyrics,
    ].join("\n");

    const interaction = await this.client.interactions.create({
      model: this.model,
      system_instruction: SEMANTIC_AUDIT_SYSTEM_PROMPT,
      input,
      store: false,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: SEMANTIC_AUDIT_JSON_SCHEMA,
      },
    });

    const raw = stripMarkdownCodeFences(interaction.output_text || "");
    if (!raw) {
      throw new Error("Gemini semantic audit returned empty output_text");
    }

    const payload = JSON.parse(raw) as RawSemanticAuditPayload;
    const violations: Violation[] = (payload.violations || []).map((v) => ({
      code: v.code || "SEMANTIC_VIOLATION",
      category: normalizeAuditCategory(v.category),
      severity: "error" as const,
      section: v.section,
      lineNumber: v.lineNumber,
      message: v.message || "Semantic coherence or premise check failed",
      offendingText: v.offendingText,
    }));

    const passed =
      Boolean(payload.passed) &&
      payload.makes_literal_sense !== false &&
      payload.matches_premise !== false &&
      payload.genre_authentic !== false &&
      violations.length === 0;

    if (!passed && violations.length === 0) {
      violations.push({
        code: payload.matches_premise === false ? "PREMISE_DRIFT" : "MEANING_COHERENCE_FAILED",
        category: payload.matches_premise === false ? "premise_drift" : "meaning_coherence",
        severity: "error",
        message:
          payload.reader_summary ||
          "Lyrics failed semantic coherence, literal sense, or genre authenticity audit",
      });
    }

    return {
      executed: true,
      passed,
      readerSummary: payload.reader_summary,
      violations,
    };
  }
}
