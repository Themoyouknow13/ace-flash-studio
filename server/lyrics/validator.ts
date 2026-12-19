import { isDropSectionName } from "./referenceDeconstructor.js";
import { countLineSyllables } from "./syllables.js";
import {
  DEFAULT_CRUTCH_WORDS,
  type LyricBrief,
  type SectionSpec,
  type SectionValidationSummary,
  type ValidationResult,
  type ValidateLyricsOptions,
  type Violation,
} from "./types.js";

export interface ParsedLyricLine {
  lineNumber: number;
  text: string;
}

export interface ParsedSection {
  rawHeader: string;
  tag: string;
  cue: string;
  headerLineNumber: number;
  lines: ParsedLyricLine[];
}

export interface ParsedLyricsStructure {
  orphanLines: ParsedLyricLine[];
  sections: ParsedSection[];
}

const HEADER_RE = /^\s*\[([^\]]+)\]\s*$/;
const STUTTER_WORD_RE = /\b([a-z]{1,8})(?:-\1){2,}\b/i;
const STUTTER_PREFIX_RE = /\b([a-z])-\1-[a-z]{2,}\b/i;
const PLACEHOLDER_RE = /\b(?:tbd|todo|lorem\s+ipsum|insert\s+lyric(?:s)?|placeholder|coming\s+soon)\b/i;

const LYRIC_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "i",
  "i'm",
  "im",
  "you",
  "you're",
  "youre",
  "we",
  "we're",
  "they",
  "they're",
  "he",
  "she",
  "it",
  "it's",
  "its",
  "my",
  "your",
  "our",
  "their",
  "his",
  "her",
  "me",
  "us",
  "them",
  "in",
  "on",
  "at",
  "to",
  "for",
  "of",
  "by",
  "with",
  "from",
  "up",
  "out",
  "off",
  "down",
  "over",
  "and",
  "or",
  "but",
  "so",
  "if",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "am",
  "been",
  "do",
  "did",
  "does",
  "don't",
  "dont",
  "can't",
  "cant",
  "won't",
  "wont",
  "not",
  "no",
  "this",
  "that",
  "these",
  "those",
  "what",
  "when",
  "where",
  "who",
  "all",
  "just",
  "now",
  "here",
  "there",
  "still",
  "just",
  "got",
  "get",
  "let",
  "let's",
  "lets",
]);

const CLUB_ELECTRONIC_BLEED_PHRASES = [
  "put your hands in the air",
  "hands in the air",
  "hands to the sky",
  "everybody jump",
  "make some noise",
  "throw your hands up",
  "let me see your hands",
  "are you ready",
  "1 2 3 jump",
  "3 2 1 jump",
  "we run the night",
  "foreign whip",
  "ice on my wrist",
  "racks on racks",
  "stacking bands",
  "traphouse",
  "my opps",
  "designer drip",
  "popping bottles",
  "pickup truck",
  "dirt road",
  "tailgate",
  "cowboy boots",
  "broken wings",
  "tears on my pillow",
  "forever and always",
];

const RNB_SOUL_BLEED_PHRASES = [
  "put your hands in the air",
  "hands in the air",
  "hands to the sky",
  "everybody jump",
  "make some noise",
  "throw your hands up",
  "let me see your hands",
  "rave all night",
  "1 2 3 jump",
  "3 2 1 jump",
  "drop the bass",
  "pickup truck",
  "dirt road",
  "cowboy boots",
  "honky tonk",
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildCrutchWordRegex(word: string): RegExp {
  const low = word.trim().toLowerCase();
  if (low === "shadows" || low === "shadow") return /\bshadows?\b/i;
  if (low === "echoes" || low === "echo") return /\becho(?:es)?\b/i;
  if (low === "circuits" || low === "circuit") return /\bcircuits?\b/i;
  if (low === "frequencies" || low === "frequency") return /\bfrequenc(?:y|ies)\b/i;
  const escaped = escapeRegex(low);
  if (low.endsWith("s") && low.length > 3) {
    return new RegExp(`\\b${escapeRegex(low.slice(0, -1))}s?\\b`, "i");
  }
  return new RegExp(`\\b${escaped}s?\\b`, "i");
}

function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\w\s']/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, ""))
    .filter(Boolean);
}

function normalizePhraseText(text: string): string {
  return normalizeWords(text).join(" ");
}

/**
 * Check whether lyrics text contains at least one non-bracket vocal line.
 */
export function hasSungLyricLines(raw: string): boolean {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (HEADER_RE.test(trimmed)) continue;
    return true;
  }
  return false;
}

/**
 * Parse raw formatted lyrics into bracketed sections preserving positional order.
 */
export function parseStructuredLyrics(raw: string): ParsedLyricsStructure {
  const rawLines = raw.split(/\r?\n/);
  const orphanLines: ParsedLyricLine[] = [];
  const sections: ParsedSection[] = [];
  let current: ParsedSection | null = null;

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    const lineNumber = i + 1;
    if (!trimmed) continue;

    const headerMatch = trimmed.match(HEADER_RE);
    if (headerMatch) {
      const inside = headerMatch[1].trim();
      const dashIdx = inside.indexOf(" - ");
      const tag = dashIdx >= 0 ? inside.slice(0, dashIdx).trim() : inside;
      const cue = dashIdx >= 0 ? inside.slice(dashIdx + 3).trim() : "";
      current = {
        rawHeader: trimmed,
        tag,
        cue,
        headerLineNumber: lineNumber,
        lines: [],
      };
      sections.push(current);
      continue;
    }

    if (!current) {
      orphanLines.push({ lineNumber, text: trimmed });
    } else {
      current.lines.push({ lineNumber, text: trimmed });
    }
  }

  return { orphanLines, sections };
}

function sectionNamesMatch(actualTag: string, specName: string): boolean {
  const a = actualTag.trim().toLowerCase().replace(/\s+/g, " ");
  const b = specName.trim().toLowerCase().replace(/\s+/g, " ");
  return a === b;
}

function collectBleedPhrases(brief: LyricBrief): string[] {
  const phrases = new Set<string>();
  const genreFamily = `${brief.genre} ${brief.subgenre}`.toLowerCase();

  for (const rawTrope of brief.forbidden_genre_tropes || []) {
    const quoted = Array.from(rawTrope.matchAll(/"([^"]+)"/g)).map((m) => m[1]);
    for (const q of quoted) {
      const norm = normalizePhraseText(q);
      if (norm && norm.split(" ").length >= 2) phrases.add(norm);
    }
    const stripped = normalizePhraseText(rawTrope);
    const wc = stripped ? stripped.split(" ").length : 0;
    if (stripped && wc >= 1 && wc <= 4) {
      phrases.add(stripped);
    }
  }

  if (/\b(?:tech-house|techno|house|minimal|club|edm|electro)\b/.test(genreFamily)) {
    for (const p of CLUB_ELECTRONIC_BLEED_PHRASES) phrases.add(p);
  }
  if (/\b(?:trap soul|r&b|alt-r&b|neo-soul|soul)\b/.test(genreFamily)) {
    for (const p of RNB_SOUL_BLEED_PHRASES) phrases.add(p);
  }

  return Array.from(phrases);
}

function checkRepetitionAndCrutchForLine(
  line: ParsedLyricLine,
  spec: SectionSpec | undefined,
  crutchRegexes: Array<{ word: string; re: RegExp }>,
  groundedPremiseText: string,
  violations: Violation[]
): string[] {
  const text = line.text;
  const sectionLabel = spec?.name;

  // Placeholder / empty-template guard
  const placeholderMatch = text.match(PLACEHOLDER_RE);
  if (placeholderMatch) {
    violations.push({
      code: "PLACEHOLDER_TEXT",
      category: "meaning_coherence",
      severity: "error",
      section: sectionLabel,
      lineNumber: line.lineNumber,
      message: `Placeholder text "${placeholderMatch[0]}" is not valid lyric content`,
      offendingText: text,
    });
  }

  // Hyphenated stutter spelling (e.g. "talk-talk-talk", "b-b-back")
  const stutterMatch = text.match(STUTTER_WORD_RE) || text.match(STUTTER_PREFIX_RE);
  if (stutterMatch) {
    violations.push({
      code: "STUTTER_SPELLING_LOOP",
      category: "repetition",
      severity: "error",
      section: sectionLabel,
      lineNumber: line.lineNumber,
      message: `Hyphenated stutter spelling ("${stutterMatch[0]}") is forbidden`,
      offendingText: text,
    });
  }

  const words = normalizeWords(text);

  // Consecutive identical word loop (3+ of any word in a row, or 2+ identical non-stopword content words in non-refrain)
  for (let i = 0; i < words.length; i++) {
    let run = 1;
    while (i + run < words.length && words[i + run] === words[i]) {
      run++;
    }
    const w = words[i];
    const isContentWord = w.length >= 3 && !LYRIC_STOPWORDS.has(w);
    if (run >= 3 || (!spec?.is_refrain && isContentWord && run >= 2)) {
      violations.push({
        code: "FILLER_LOOP_REPETITION",
        category: "repetition",
        severity: "error",
        section: sectionLabel,
        lineNumber: line.lineNumber,
        message: `Stalling filler-word loop ("${Array(run).fill(w).join(" ")}")`,
        offendingText: text,
      });
      break;
    }
    i += run - 1;
  }

  // Consecutive identical 2-word phrase loop inside non-refrain lines (e.g. "drop it drop it")
  if (!spec?.is_refrain && words.length >= 4) {
    for (let i = 0; i <= words.length - 4; i++) {
      if (words[i] === words[i + 2] && words[i + 1] === words[i + 3]) {
        const phrase = `${words[i]} ${words[i + 1]}`;
        violations.push({
          code: "FILLER_LOOP_REPETITION",
          category: "repetition",
          severity: "error",
          section: sectionLabel,
          lineNumber: line.lineNumber,
          message: `Repeated phrase loop ("${phrase} ${phrase}")`,
          offendingText: text,
        });
        break;
      }
    }
  }

  // Per-line non-stopword repeat count >= 3
  const lineContentCounts = new Map<string, number>();
  const lineContentWords: string[] = [];
  for (const w of words) {
    if (w.length < 3 || LYRIC_STOPWORDS.has(w)) continue;
    lineContentWords.push(w);
    lineContentCounts.set(w, (lineContentCounts.get(w) ?? 0) + 1);
  }
  for (const [w, cnt] of lineContentCounts.entries()) {
    if (cnt >= 3) {
      violations.push({
        code: "EXCESSIVE_WORD_REPETITION",
        category: "repetition",
        severity: "error",
        section: sectionLabel,
        lineNumber: line.lineNumber,
        message: `Word "${w}" repeated ${cnt} times in a single line`,
        offendingText: text,
        expected: "<= 2",
        actual: cnt,
      });
    }
  }

  // AI crutch words (unless grounded in premise)
  for (const rule of crutchRegexes) {
    if (rule.re.test(text) && !rule.re.test(groundedPremiseText)) {
      violations.push({
        code: "AI_CRUTCH_WORD",
        category: "crutch_word",
        severity: "error",
        section: sectionLabel,
        lineNumber: line.lineNumber,
        message: `Ungrounded AI crutch word "${rule.word}" is blocked unless explicitly grounded in song_premise`,
        offendingText: text,
      });
    }
  }

  return lineContentWords;
}

/**
 * Stage 4 hard blocker: runs deterministic + semantic validation against a compiled LyricBrief.
 */
export async function validateLyrics(
  lyrics: string,
  brief: LyricBrief,
  options: ValidateLyricsOptions = {}
): Promise<ValidationResult> {
  const violations: Violation[] = [];
  const sectionSummaries: SectionValidationSummary[] = [];
  const tolerance = Math.max(
    0,
    Math.min(2, options.syllableTolerance ?? brief.syllable_tolerance ?? 1)
  );
  const parsed = parseStructuredLyrics(lyrics);
  const totalVocalLines = parsed.sections.reduce((acc, s) => acc + s.lines.length, 0) + parsed.orphanLines.length;

  // Handle pure instrumental briefs (`vocal_role === "none"`)
  if (brief.vocal_role === "none") {
    if (hasSungLyricLines(lyrics)) {
      violations.push({
        code: "VOCALS_NOT_ALLOWED_FOR_INSTRUMENTAL",
        category: "empty_section",
        severity: "error",
        message: 'Track brief has vocal_role="none", so all sections must remain free of vocal lyrics',
      });
    }
    return {
      passed: violations.length === 0,
      violations,
      metrics: { totalVocalLines, sectionSummaries: [] },
      semanticAudit: {
        executed: false,
        passed: violations.length === 0,
        skippedReason: "instrumental_brief",
      },
    };
  }

  // 1. Orphan lines outside [Section] headers
  for (const orphan of parsed.orphanLines) {
    violations.push({
      code: "ORPHAN_LYRIC_LINE",
      category: "structure",
      severity: "error",
      lineNumber: orphan.lineNumber,
      message: "Lyric line appears outside any [Section] bracket header",
      offendingText: orphan.text,
    });
  }

  // 2. Positional section structure, line counts, empty sections, & syllable budgets
  const blueprint = brief.section_blueprint;
  const maxLen = Math.max(blueprint.length, parsed.sections.length);
  const crutchRegexes = (brief.crutch_word_blocklist || []).map((w) => ({
    word: w,
    re: buildCrutchWordRegex(w),
  }));
  const groundedPremiseText = [
    brief.song_premise.subject_situation,
    brief.song_premise.pov_and_intent,
    brief.song_premise.summary,
  ].join(" ");
  const bleedPhrases = collectBleedPhrases(brief);

  const uniqueVocalPhrases = new Set<string>();
  let totalNonRefrainVocalLines = 0;

  for (let i = 0; i < maxLen; i++) {
    const spec = blueprint[i];
    const actual = parsed.sections[i];

    if (!spec && actual) {
      violations.push({
        code: "UNEXPECTED_SECTION",
        category: "structure",
        severity: "error",
        section: actual.tag,
        lineNumber: actual.headerLineNumber,
        message: `Unexpected section [${actual.tag}] not defined in LyricBrief section_blueprint`,
        offendingText: actual.rawHeader,
      });
      if (brief.vocal_role === "dj_tool_phrase" && /\bverse\b/i.test(actual.tag) && actual.lines.length > 0) {
        violations.push({
          code: "DJ_TOOL_VERSE_FORBIDDEN",
          category: "dj_tool_violation",
          severity: "error",
          section: actual.tag,
          lineNumber: actual.headerLineNumber,
          message: `DJ-tool brief forbids injected verses ("[${actual.tag}]")`,
          offendingText: actual.lines[0]?.text,
        });
      }
      if (brief.vocal_role === "dj_tool_phrase" && isDropSectionName(actual.tag) && actual.lines.length > 0) {
        violations.push({
          code: "VOCALS_IN_EMPTY_SECTION",
          category: "empty_section",
          severity: "error",
          section: actual.tag,
          lineNumber: actual.lines[0]?.lineNumber,
          message: `Drop section [${actual.tag}] must be empty (0 vocal lines)`,
          offendingText: actual.lines[0]?.text,
        });
      }
      continue;
    }

    if (spec && !actual) {
      violations.push({
        code: "MISSING_SECTION",
        category: "structure",
        severity: "error",
        section: spec.name,
        message: `Missing required section [${spec.name}] from LyricBrief blueprint`,
        expected: spec.name,
      });
      sectionSummaries.push({
        name: spec.name,
        hasVocals: spec.has_vocals,
        expectedLines: spec.exact_line_count,
        actualLines: 0,
        maxSyllablesAllowed: spec.has_vocals ? spec.max_syllables_per_bar + tolerance : 0,
        maxSyllablesObserved: 0,
      });
      continue;
    }

    // Both spec & actual exist at index i
    if (!sectionNamesMatch(actual.tag, spec.name)) {
      violations.push({
        code: "SECTION_ORDER_MISMATCH",
        category: "structure",
        severity: "error",
        section: actual.tag,
        lineNumber: actual.headerLineNumber,
        message: `Expected section [${spec.name}] at position ${i + 1}, got [${actual.tag}]`,
        expected: spec.name,
        actual: actual.tag,
      });
    }

    let maxSyllablesObserved = 0;
    const maxAllowed = spec.has_vocals ? spec.max_syllables_per_bar + tolerance : 0;

    if (!spec.has_vocals && actual.lines.length > 0) {
      for (const line of actual.lines) {
        violations.push({
          code: "VOCALS_IN_EMPTY_SECTION",
          category: "empty_section",
          severity: "error",
          section: spec.name,
          lineNumber: line.lineNumber,
          message: `Section [${spec.name}] is marked instrumental (has_vocals=false) and must contain zero lyric lines`,
          offendingText: line.text,
          expected: 0,
          actual: actual.lines.length,
        });
      }
    } else if (spec.has_vocals && actual.lines.length !== spec.exact_line_count) {
      violations.push({
        code: "SECTION_LINE_COUNT_MISMATCH",
        category: "structure",
        severity: "error",
        section: spec.name,
        lineNumber: actual.headerLineNumber,
        message: `Section [${spec.name}] must have exactly ${spec.exact_line_count} line(s), got ${actual.lines.length}`,
        expected: spec.exact_line_count,
        actual: actual.lines.length,
      });
    }

    if (
      brief.vocal_role === "dj_tool_phrase" &&
      /\bverse\b/i.test(actual.tag) &&
      actual.lines.length > 0
    ) {
      violations.push({
        code: "DJ_TOOL_VERSE_FORBIDDEN",
        category: "dj_tool_violation",
        severity: "error",
        section: actual.tag,
        lineNumber: actual.headerLineNumber,
        message: `DJ-tool track cannot contain verse vocals ([${actual.tag}])`,
        offendingText: actual.lines[0]?.text,
      });
    }

    const sectionContentCounts = new Map<string, number>();

    for (let li = 0; li < actual.lines.length; li++) {
      const line = actual.lines[li];
      const normLine = normalizePhraseText(line.text);
      if (normLine) uniqueVocalPhrases.add(normLine);
      if (!spec.is_refrain) totalNonRefrainVocalLines++;

      const syllables = countLineSyllables(line.text);
      if (syllables > maxSyllablesObserved) {
        maxSyllablesObserved = syllables;
      }

      if (spec.has_vocals && syllables > maxAllowed) {
        violations.push({
          code: "SYLLABLE_BUDGET_EXCEEDED",
          category: "syllable_budget",
          severity: "error",
          section: spec.name,
          lineNumber: line.lineNumber,
          message: `Line exceeds syllable budget for ${brief.bpm} BPM (${syllables} > ${maxAllowed} max including +${tolerance} tolerance)`,
          offendingText: line.text,
          expected: maxAllowed,
          actual: syllables,
        });
      }

      // Deterministic repetition + crutch checks
      const contentWords = checkRepetitionAndCrutchForLine(
        line,
        spec,
        crutchRegexes,
        groundedPremiseText,
        violations
      );
      for (const cw of contentWords) {
        sectionContentCounts.set(cw, (sectionContentCounts.get(cw) ?? 0) + 1);
      }

      // Adjacent duplicate lines inside non-refrain section
      if (!spec.is_refrain && li > 0) {
        const prevNorm = normalizePhraseText(actual.lines[li - 1].text);
        if (normLine && normLine === prevNorm) {
          violations.push({
            code: "UNINTENTIONAL_LINE_REPETITION",
            category: "repetition",
            severity: "error",
            section: spec.name,
            lineNumber: line.lineNumber,
            message: "Adjacent duplicate line repeated outside an explicit refrain section",
            offendingText: line.text,
          });
        }
      }

      // Cross-genre bleed phrase check
      if (normLine) {
        for (const phrase of bleedPhrases) {
          const phraseRe = new RegExp(`(?:^|\\s)${escapeRegex(phrase)}(?:$|\\s)`, "i");
          if (phraseRe.test(normLine)) {
            violations.push({
              code: "CROSS_GENRE_BLEED",
              category: "cross_genre_bleed",
              severity: "error",
              section: spec.name,
              lineNumber: line.lineNumber,
              message: `Cross-genre cliché/hook "${phrase}" does not belong in ${brief.subgenre}`,
              offendingText: line.text,
            });
          }
        }
      }
    }

    // Section-level non-stopword overuse in non-refrain sections
    if (!spec.is_refrain) {
      for (const [cw, cnt] of sectionContentCounts.entries()) {
        if (cnt >= 3) {
          violations.push({
            code: "EXCESSIVE_WORD_REPETITION",
            category: "repetition",
            severity: "error",
            section: spec.name,
            lineNumber: actual.headerLineNumber,
            message: `Content word "${cw}" repeated ${cnt} times in non-refrain section [${spec.name}]`,
            expected: "<= 2",
            actual: cnt,
          });
        }
      }
    }

    sectionSummaries.push({
      name: spec.name,
      hasVocals: spec.has_vocals,
      expectedLines: spec.exact_line_count,
      actualLines: actual.lines.length,
      maxSyllablesAllowed: maxAllowed,
      maxSyllablesObserved,
    });
  }

  // DJ-Tool overall phrase cap check
  if (brief.vocal_role === "dj_tool_phrase") {
    const cap = brief.dj_tool_constraints?.max_phrases ?? 2;
    if (uniqueVocalPhrases.size > cap || totalNonRefrainVocalLines > cap) {
      violations.push({
        code: "DJ_TOOL_PHRASE_LIMIT",
        category: "dj_tool_violation",
        severity: "error",
        message: `DJ-tool brief permits at most ${cap} short vocal phrase(s); found ${Math.max(uniqueVocalPhrases.size, totalNonRefrainVocalLines)}`,
        expected: cap,
        actual: Math.max(uniqueVocalPhrases.size, totalNonRefrainVocalLines),
      });
    }
  }

  // 3. Semantic meaning, premise coherence & nuanced cross-genre audit
  let semanticAudit: ValidationResult["semanticAudit"];
  if (options.semanticAuditor) {
    const outcome = await options.semanticAuditor(lyrics, brief);
    semanticAudit = {
      executed: outcome.executed,
      passed: outcome.passed,
      readerSummary: outcome.readerSummary,
      skippedReason: outcome.skippedReason,
    };
    if (outcome.violations?.length) {
      violations.push(...outcome.violations);
    } else if (!outcome.passed) {
      violations.push({
        code: "SEMANTIC_AUDIT_FAILED",
        category: "meaning_coherence",
        severity: "error",
        message: "Semantic audit rejected lyrics for failing literal meaning or premise alignment",
      });
    }
  } else if (options.requireSemanticAudit) {
    semanticAudit = {
      executed: false,
      passed: false,
      skippedReason: "semantic_auditor_unavailable",
    };
    violations.push({
      code: "SEMANTIC_AUDITOR_UNAVAILABLE",
      category: "meaning_coherence",
      severity: "error",
      message: "Semantic auditor is required for strict pre-render validation but is unavailable",
    });
  } else {
    semanticAudit = {
      executed: false,
      passed: true,
      skippedReason: "no_semantic_auditor_supplied",
    };
  }

  return {
    passed: violations.length === 0,
    violations,
    metrics: {
      totalVocalLines,
      sectionSummaries,
    },
    semanticAudit,
  };
}

/**
 * Deterministic baseline guard for legacy Vault presets or manual vocal edits without an attached LyricBrief.
 * Pure instrumentals always pass; catches stutter loops, stalling filler loops, placeholders, and crutch-word pileups.
 */
export function validateBaselineLyrics(lyrics: string): ValidationResult {
  const trimmed = lyrics.trim();
  if (!trimmed || !hasSungLyricLines(trimmed)) {
    return {
      passed: true,
      violations: [],
      metrics: { totalVocalLines: 0, sectionSummaries: [] },
    };
  }

  const parsed = parseStructuredLyrics(trimmed);
  const allLines: Array<{ section?: string; line: ParsedLyricLine }> = [
    ...parsed.orphanLines.map((line) => ({ line })),
    ...parsed.sections.flatMap((sec) => sec.lines.map((line) => ({ section: sec.tag, line }))),
  ];

  const violations: Violation[] = [];
  const distinctCrutchHits = new Set<string>();
  const crutchRegexes = DEFAULT_CRUTCH_WORDS.map((w) => ({
    word: w,
    re: buildCrutchWordRegex(w),
  }));

  for (const item of allLines) {
    const { line, section } = item;
    const text = line.text;

    const placeholderMatch = text.match(PLACEHOLDER_RE);
    if (placeholderMatch) {
      violations.push({
        code: "PLACEHOLDER_TEXT",
        category: "meaning_coherence",
        severity: "error",
        section,
        lineNumber: line.lineNumber,
        message: `Placeholder text "${placeholderMatch[0]}" is not valid lyric content`,
        offendingText: text,
      });
    }

    const stutterMatch = text.match(STUTTER_WORD_RE) || text.match(STUTTER_PREFIX_RE);
    if (stutterMatch) {
      violations.push({
        code: "STUTTER_SPELLING_LOOP",
        category: "repetition",
        severity: "error",
        section,
        lineNumber: line.lineNumber,
        message: `Hyphenated stutter spelling ("${stutterMatch[0]}") breaks vocal alignment`,
        offendingText: text,
      });
    }

    const words = normalizeWords(text);
    for (let i = 0; i < words.length; i++) {
      let run = 1;
      while (i + run < words.length && words[i + run] === words[i]) {
        run++;
      }
      if (run >= 3) {
        violations.push({
          code: "FILLER_LOOP_REPETITION",
          category: "repetition",
          severity: "error",
          section,
          lineNumber: line.lineNumber,
          message: `Stalling filler-word loop ("${Array(run).fill(words[i]).join(" ")}")`,
          offendingText: text,
        });
        break;
      }
      i += run - 1;
    }

    const contentCounts = new Map<string, number>();
    for (const w of words) {
      if (w.length < 3 || LYRIC_STOPWORDS.has(w)) continue;
      contentCounts.set(w, (contentCounts.get(w) ?? 0) + 1);
    }
    for (const [w, cnt] of contentCounts.entries()) {
      if (cnt >= 4) {
        violations.push({
          code: "EXCESSIVE_WORD_REPETITION",
          category: "repetition",
          severity: "error",
          section,
          lineNumber: line.lineNumber,
          message: `Word "${w}" repeated ${cnt} times in a single line`,
          offendingText: text,
        });
      }
    }

    for (const rule of crutchRegexes) {
      if (rule.re.test(text)) {
        distinctCrutchHits.add(rule.word);
      }
    }
  }

  if (distinctCrutchHits.size >= 3) {
    const list = Array.from(distinctCrutchHits);
    violations.push({
      code: "CRUTCH_WORD_SOUP",
      category: "crutch_word",
      severity: "error",
      message: `Lyrics rely on ${list.length} generic AI crutch words (${list.join(", ")}); attach a grounded LyricBrief or replace filler imagery`,
      offendingText: list.join(", "),
      expected: "<= 2",
      actual: list.length,
    });
  }

  return {
    passed: violations.length === 0,
    violations,
    metrics: {
      totalVocalLines: allLines.length,
      sectionSummaries: parsed.sections.map((s) => ({
        name: s.tag,
        hasVocals: s.lines.length > 0,
        expectedLines: s.lines.length,
        actualLines: s.lines.length,
        maxSyllablesAllowed: 0,
        maxSyllablesObserved: s.lines.reduce(
          (max, l) => Math.max(max, countLineSyllables(l.text)),
          0
        ),
      })),
    },
  };
}
