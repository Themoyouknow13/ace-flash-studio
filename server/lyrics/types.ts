export type VocalRole = "none" | "dj_tool_phrase" | "sample_hook" | "verse_chorus_narrative";

export interface SectionSpec {
  name: string;
  cue?: string;
  has_vocals: boolean;
  exact_line_count: number;
  max_syllables_per_bar: number;
  bars?: number;
  is_refrain?: boolean;
  role_note?: string;
}

export interface ReferenceBreakdown {
  reference_title?: string;
  reference_artist?: string;
  genre: string;
  subgenre: string;
  bpm: number;
  meter: string;
  rhythmic_feel: string;
  vocal_role: VocalRole;
  vocal_delivery: string;
  vocal_coverage_pct: number;
  section_map: SectionSpec[];
  genre_subject_domain: string;
  forbidden_genre_tropes: string[];
}

export interface SongPremise {
  subject_situation: string;
  pov_and_intent: string;
  emotional_progression: string;
  summary: string;
}

export interface DjToolConstraints {
  max_phrases: number;
  allowed_slots: string[];
  empty_drop_sections: string[];
}

export interface LyricBrief {
  genre: string;
  subgenre: string;
  bpm: number;
  meter: string;
  rhythmic_feel: string;
  vocal_role: VocalRole;
  vocal_delivery: string;
  vocal_coverage_pct: number;
  phrasing_cadence: string;
  syllable_tolerance: number;
  section_blueprint: SectionSpec[];
  song_premise: SongPremise;
  genre_subject_domain: string;
  forbidden_genre_tropes: string[];
  crutch_word_blocklist: string[];
  dj_tool_constraints?: DjToolConstraints;
}

export type ViolationCategory =
  | "structure"
  | "empty_section"
  | "syllable_budget"
  | "repetition"
  | "crutch_word"
  | "cross_genre_bleed"
  | "meaning_coherence"
  | "premise_drift"
  | "dj_tool_violation"
  | "format";

export interface Violation {
  code: string;
  category: ViolationCategory;
  severity: "error";
  section?: string;
  lineNumber?: number;
  message: string;
  offendingText?: string;
  expected?: string | number;
  actual?: string | number;
}

export interface SectionValidationSummary {
  name: string;
  hasVocals: boolean;
  expectedLines: number;
  actualLines: number;
  maxSyllablesAllowed: number;
  maxSyllablesObserved: number;
}

export interface SemanticAuditOutcome {
  executed: boolean;
  passed: boolean;
  readerSummary?: string;
  violations: Violation[];
  skippedReason?: string;
}

export interface ValidationResult {
  passed: boolean;
  violations: Violation[];
  metrics: {
    totalVocalLines: number;
    sectionSummaries: SectionValidationSummary[];
  };
  semanticAudit?: {
    executed: boolean;
    passed: boolean;
    readerSummary?: string;
    skippedReason?: string;
  };
}

export interface CompiledLyricPrompt {
  systemInstruction: string;
  userPrompt: string;
}

export interface ReferenceDeconstructInput {
  referenceTitle?: string;
  referenceArtist?: string;
  genre?: string;
  subgenre?: string;
  bpm?: number;
  meter?: string;
  notes?: string;
  caption?: string;
  breakdown?: ReferenceBreakdown;
}

export type SemanticAuditor = (lyrics: string, brief: LyricBrief) => Promise<SemanticAuditOutcome>;

export interface LyricLlmProvider {
  deconstructReference?: (input: ReferenceDeconstructInput) => Promise<ReferenceBreakdown>;
  generateLyrics: (prompt: CompiledLyricPrompt) => Promise<string>;
  auditSemantics?: SemanticAuditor;
}

export interface LyricPipelineAttempt {
  attempt: number;
  draft: string;
  validation: ValidationResult;
}

export interface LyricPipelineResult {
  ok: boolean;
  lyrics?: string;
  lastDraft?: string;
  brief: LyricBrief;
  validation: ValidationResult;
  attempts: number;
  attemptHistory: LyricPipelineAttempt[];
  error?: string;
}

export type PreRenderGateMode = "instrumental" | "strict_brief" | "baseline_manual";

export interface PreRenderGateResult {
  passed: boolean;
  mode: PreRenderGateMode;
  violations: Violation[];
  validation?: ValidationResult;
  summary: string;
}

export interface BuildLyricBriefOptions {
  phrasingCadence?: string;
  syllableTolerance?: number;
  crutchWordBlocklist?: string[];
  allowCrutchWords?: string[];
  maxDjToolPhrases?: number;
}

export interface ValidateLyricsOptions {
  syllableTolerance?: number;
  semanticAuditor?: SemanticAuditor;
  requireSemanticAudit?: boolean;
}

export interface GenerateValidatedLyricsOptions {
  maxAttempts?: number;
  syllableTolerance?: number;
  semanticAuditor?: SemanticAuditor;
  requireSemanticAudit?: boolean;
  logger?: Pick<Console, "info" | "warn" | "error">;
}

export interface PreRenderGateInput {
  caption: string;
  lyrics: string;
  lyricBrief?: LyricBrief | null;
  semanticAuditor?: SemanticAuditor;
  requireSemanticAudit?: boolean;
  requireBrief?: boolean;
  syllableTolerance?: number;
}

export const DEFAULT_CRUTCH_WORDS: readonly string[] = [
  "shadows",
  "neon",
  "echoes",
  "pulse",
  "concrete",
  "midnight",
  "frequencies",
  "circuits",
  "void",
  "static",
  "labyrinth",
  "tapestry",
  "ethereal",
  "phantom",
];

export const REFERENCE_BREAKDOWN_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    reference_title: { type: "string" },
    reference_artist: { type: "string" },
    genre: { type: "string" },
    subgenre: { type: "string" },
    bpm: { type: "number" },
    meter: { type: "string" },
    rhythmic_feel: { type: "string" },
    vocal_role: {
      type: "string",
      enum: ["none", "dj_tool_phrase", "sample_hook", "verse_chorus_narrative"],
    },
    vocal_delivery: { type: "string" },
    vocal_coverage_pct: { type: "number" },
    genre_subject_domain: { type: "string" },
    forbidden_genre_tropes: {
      type: "array",
      items: { type: "string" },
    },
    section_map: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          cue: { type: "string" },
          has_vocals: { type: "boolean" },
          exact_line_count: { type: "integer" },
          max_syllables_per_bar: { type: "integer" },
          bars: { type: "integer" },
          is_refrain: { type: "boolean" },
          role_note: { type: "string" },
        },
        required: ["name", "has_vocals", "exact_line_count", "max_syllables_per_bar"],
      },
    },
  },
  required: [
    "genre",
    "subgenre",
    "bpm",
    "meter",
    "rhythmic_feel",
    "vocal_role",
    "vocal_delivery",
    "vocal_coverage_pct",
    "section_map",
    "genre_subject_domain",
    "forbidden_genre_tropes",
  ],
};

export const SEMANTIC_AUDIT_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    passed: { type: "boolean" },
    reader_summary: { type: "string" },
    makes_literal_sense: { type: "boolean" },
    matches_premise: { type: "boolean" },
    genre_authentic: { type: "boolean" },
    violations: {
      type: "array",
      items: {
        type: "object",
        properties: {
          code: { type: "string" },
          category: {
            type: "string",
            enum: ["meaning_coherence", "premise_drift", "cross_genre_bleed"],
          },
          section: { type: "string" },
          lineNumber: { type: "integer" },
          message: { type: "string" },
          offendingText: { type: "string" },
        },
        required: ["code", "category", "message"],
      },
    },
  },
  required: [
    "passed",
    "reader_summary",
    "makes_literal_sense",
    "matches_premise",
    "genre_authentic",
    "violations",
  ],
};
