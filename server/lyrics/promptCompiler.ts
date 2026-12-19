import type { CompiledLyricPrompt, LyricBrief, SectionSpec, Violation } from "./types.js";

function formatSectionHeader(spec: SectionSpec): string {
  return spec.cue?.trim() ? `[${spec.name} - ${spec.cue.trim()}]` : `[${spec.name}]`;
}

function formatBlueprintLine(spec: SectionSpec, tolerance: number): string {
  const header = formatSectionHeader(spec);
  if (!spec.has_vocals) {
    return `- ${header} | VOCALS: NONE (leave body strictly empty; bracket header only)`;
  }
  const refrainNote = spec.is_refrain
    ? " | REFRAIN SLOT (consistent hook wording allowed here)"
    : "";
  const roleNote = spec.role_note ? ` | Note: ${spec.role_note}` : "";
  return `- ${header} | EXACT LINES: ${spec.exact_line_count} | MAX SYLLABLES/LINE: ${spec.max_syllables_per_bar} (tol +${tolerance})${refrainNote}${roleNote}`;
}

/**
 * Compile Stage 3 Gemini systemInstruction + userPrompt strictly from a validated LyricBrief.
 */
export function compileLyricPrompt(brief: LyricBrief): CompiledLyricPrompt {
  if (!brief || !brief.genre?.trim() || !brief.song_premise?.summary?.trim()) {
    throw new Error("compileLyricPrompt requires a complete LyricBrief with a concrete song_premise");
  }
  if (!brief.section_blueprint || brief.section_blueprint.length === 0) {
    throw new Error("compileLyricPrompt requires a non-empty section_blueprint");
  }

  const systemInstruction = [
    "You are an expert professional songwriter and vocal arranger writing production-ready lyrics for ACE Music v1 Flash.",
    "You NEVER write generic vibe-word poetry or vague placeholder hooks.",
    "",
    "HARD WRITING LAWS (EVERY VIOLATION CAUSES PRE-RENDER REJECTION):",
    "1. MAKE LITERAL SENSE: Every single line must be logically coherent, physically plausible, and directly serve the locked SONG PREMISE. Zero surreal non-sequiturs, zero mixed metaphors, zero generic buzzword padding.",
    "2. BELONG TO THE GENRE: Use the authentic vocabulary, restraint, and phrasing cadence of GENRE SUBJECT DOMAIN. Strictly avoid every item in FORBIDDEN GENRE TROPES and CRUTCH WORD BLOCKLIST (unless a word is literally named in the premise).",
    "3. OBEY STRUCTURAL BUDGETS STRICTLY:",
    "   - Output the EXACT bracketed section headers in the EXACT order given in SECTION BLUEPRINT.",
    "   - Match EXACT LINES per section (not one line more or less).",
    "   - Keep every vocal line at or below MAX SYLLABLES/LINE for the track BPM.",
    "   - Leave every section marked VOCALS: NONE (such as empty [Drop], [Intro], [Outro]) with ZERO lyric lines underneath—header only.",
    "4. NO UNINTENTIONAL REPETITION: Never stall with repeated filler words (e.g. 'drop drop drop', 'yeah yeah'), hyphenated stutter spellings (e.g. 'talk-talk-talk', 'b-b-back'), or filler line loops unless a section is explicitly marked REFRAIN SLOT.",
    "5. OUTPUT FORMAT: Output ONLY the final formatted lyric sheet with bracket headers and lyric lines. No markdown code fences, no commentary, no syllable counts in parentheses.",
  ].join("\n");

  const djRuleBlock = brief.dj_tool_constraints
    ? [
        "",
        "DJ-TOOL RULE (STRICT):",
        `- Max ${brief.dj_tool_constraints.max_phrases} short, punchy cue phrase(s) total across the entire track.`,
        `- Allowed vocal slots ONLY: ${brief.dj_tool_constraints.allowed_slots.join(", ")}`,
        `- Drop sections MUST stay 100% empty: ${brief.dj_tool_constraints.empty_drop_sections.join(", ")}`,
        "- Never write verses, storytelling paragraphs, or multi-line pop choruses.",
      ]
    : [];

  const blueprintLines = brief.section_blueprint.map((sec) =>
    formatBlueprintLine(sec, brief.syllable_tolerance)
  );

  const userPrompt = [
    "=== TRACK & VOCAL BRIEF ===",
    `Genre / Subgenre: ${brief.genre} (${brief.subgenre})`,
    `Tempo & Feel: ${brief.bpm} BPM, ${brief.meter} — ${brief.rhythmic_feel}`,
    `Vocal Role & Coverage: ${brief.vocal_role} (~${brief.vocal_coverage_pct}% vocal coverage)`,
    `Vocal Delivery & Cadence: ${brief.vocal_delivery} | ${brief.phrasing_cadence}`,
    `Genre Subject Domain: ${brief.genre_subject_domain}`,
    "",
    "=== MANDATORY SONG PREMISE (THE SONG MUST BE CLEARLY ABOUT THIS) ===",
    `Subject / Situation: ${brief.song_premise.subject_situation}`,
    `POV & Intent: ${brief.song_premise.pov_and_intent}`,
    `Emotional / Narrative Progression: ${brief.song_premise.emotional_progression}`,
    `One-Sentence Summary: ${brief.song_premise.summary}`,
    ...djRuleBlock,
    "",
    "=== SECTION-BY-SECTION BLUEPRINT (EXACT ORDER) ===",
    ...blueprintLines,
    "",
    "=== FORBIDDEN GENRE TROPES (HARD REJECT IF PRESENT) ===",
    ...(brief.forbidden_genre_tropes.length > 0
      ? brief.forbidden_genre_tropes.map((t) => `- ${t}`)
      : ["- None specified beyond general genre coherence"]),
    "",
    "=== AI CRUTCH WORD BLOCKLIST (REJECT UNLESS LITERALLY GROUNDED IN PREMISE) ===",
    brief.crutch_word_blocklist.length > 0 ? brief.crutch_word_blocklist.join(", ") : "(none)",
    "",
    "Write the lyric sheet now. Verify every section line count, syllable ceiling, literal meaning, and empty section before responding.",
  ].join("\n");

  return { systemInstruction, userPrompt };
}

/**
 * Compile a targeted violation-driven retry prompt after a failed Stage 4 validation pass.
 */
export function compileRetryPrompt(
  brief: LyricBrief,
  previousDraft: string,
  violations: Violation[],
  attempt: number
): CompiledLyricPrompt {
  const base = compileLyricPrompt(brief);
  const violationLines = violations.map((v, idx) => {
    const locParts = [
      v.section ? `Section [${v.section}]` : "",
      v.lineNumber ? `Line ${v.lineNumber}` : "",
    ].filter(Boolean);
    const loc = locParts.length > 0 ? `${locParts.join(" · ")}: ` : "";
    const detail = [
      v.expected !== undefined ? `expected=${v.expected}` : "",
      v.actual !== undefined ? `actual=${v.actual}` : "",
      v.offendingText ? `text=${JSON.stringify(v.offendingText)}` : "",
    ]
      .filter(Boolean)
      .join(", ");
    return `${idx + 1}. [${v.code} / ${v.category}] ${loc}${v.message}${detail ? ` (${detail})` : ""}`;
  });

  return {
    systemInstruction: base.systemInstruction,
    userPrompt: [
      base.userPrompt,
      "",
      `=== PREVIOUS DRAFT FAILED VALIDATION (PREPARE RETRY ATTEMPT ${attempt}) ===`,
      "Your previous draft violated these Stage 4 pre-render gate checks:",
      ...violationLines,
      "",
      "Previous failed draft:",
      previousDraft.trim() || "(empty draft)",
      "",
      "Rewrite the complete lyric sheet cleanly so EVERY violation above is resolved while strictly preserving the exact Section Blueprint and Song Premise. Output ONLY the corrected lyric sheet.",
    ].join("\n"),
  };
}
