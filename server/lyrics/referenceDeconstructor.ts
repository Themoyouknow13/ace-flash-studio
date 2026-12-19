import {
  DEFAULT_CRUTCH_WORDS,
  type BuildLyricBriefOptions,
  type DjToolConstraints,
  type LyricBrief,
  type LyricLlmProvider,
  type ReferenceBreakdown,
  type ReferenceDeconstructInput,
  type SectionSpec,
  type SongPremise,
  type VocalRole,
} from "./types.js";

const PREMISE_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "of",
  "to",
  "in",
  "on",
  "at",
  "by",
  "for",
  "with",
  "from",
  "into",
  "about",
  "through",
  "after",
  "before",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "it",
  "its",
  "this",
  "that",
  "these",
  "those",
  "you",
  "your",
  "i",
  "me",
  "my",
  "we",
  "our",
  "they",
  "their",
  "he",
  "she",
  "who",
  "what",
  "when",
  "where",
  "how",
  "as",
  "just",
  "more",
  "only",
  "very",
  "really",
  "some",
  "over",
]);

const ABSTRACT_VIBE_WORDS = new Set([
  "dark",
  "late",
  "night",
  "late-night",
  "midnight",
  "energy",
  "vibe",
  "vibes",
  "mood",
  "moody",
  "aesthetic",
  "atmosphere",
  "atmospheric",
  "journey",
  "hypnotic",
  "ethereal",
  "feeling",
  "feelings",
  "emotion",
  "emotions",
  "emotional",
  "frequencies",
  "frequency",
  "cinematic",
  "dreamy",
  "intense",
  "raw",
  "deep",
  "club",
  "sad",
  "heartbreak",
  "darkness",
  "echo",
  "echoes",
  "shadow",
  "shadows",
  "neon",
  "pulse",
  "void",
  "static",
  "pure",
  "heavy",
  "underground",
  "ambient",
  "soul",
  "sound",
  "music",
  "track",
  "song",
]);

const PRE_DROP_SECTION_RE = /\bpre[- ]?drop\b/i;
const DROP_SECTION_RE = /\bdrop\b/i;
const VERSE_SECTION_RE = /\bverse\b/i;
const CHORUS_SECTION_RE = /\b(?:chorus|hook)\b/i;

/**
 * Identify actual drop sections (e.g. "Drop", "Drop 1", "Main Drop") while excluding "Pre-Drop" cue slots.
 */
export function isDropSectionName(name: string): boolean {
  return !PRE_DROP_SECTION_RE.test(name) && DROP_SECTION_RE.test(name);
}

function normalizeTextTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^-+|-+$/g, ""))
    .filter(Boolean);
}

function getConcreteContentWords(text: string): string[] {
  const tokens = normalizeTextTokens(text);
  const concrete: string[] = [];
  for (const tok of tokens) {
    if (tok.length < 3) continue;
    if (PREMISE_STOPWORDS.has(tok)) continue;
    if (ABSTRACT_VIBE_WORDS.has(tok)) continue;
    concrete.push(tok);
  }
  return concrete;
}

/**
 * Calibrate max syllables per bar from track BPM, vocal delivery cadence, and role.
 */
export function calibrateMaxSyllablesPerBar(
  bpm: number,
  vocalDelivery: string,
  vocalRole: VocalRole
): number {
  if (vocalRole === "none") return 0;

  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  const deliveryLow = vocalDelivery.toLowerCase();
  const isHalfTime =
    /\bhalf[- ]?time\b/.test(deliveryLow) || /\brap\b/.test(deliveryLow) || safeBpm <= 80;
  const isSpokenCue = vocalRole === "dj_tool_phrase" || /\b(?:cue|deadpan|spoken|chant)\b/.test(deliveryLow);

  if (vocalRole === "dj_tool_phrase") {
    return safeBpm >= 128 ? 5 : 6;
  }

  if (vocalRole === "sample_hook") {
    return safeBpm >= 120 ? 6 : 7;
  }

  if (isHalfTime && safeBpm <= 75) {
    return /\b(?:rap|melodic[- ]?rap|conversational)\b/.test(deliveryLow) ? 10 : 8;
  }

  if (safeBpm >= 130) return isSpokenCue ? 5 : 6;
  if (safeBpm >= 118) return 7;
  if (safeBpm >= 90) return 8;
  return 9;
}

/**
 * Validate structural integrity of a Stage 1 ReferenceBreakdown.
 */
export function validateReferenceBreakdown(breakdown: ReferenceBreakdown): string[] {
  const errors: string[] = [];

  if (!breakdown.genre?.trim()) errors.push("ReferenceBreakdown.genre is required");
  if (!breakdown.subgenre?.trim()) errors.push("ReferenceBreakdown.subgenre is required");
  if (!Number.isFinite(breakdown.bpm) || breakdown.bpm <= 30 || breakdown.bpm >= 240) {
    errors.push(`ReferenceBreakdown.bpm must be between 31 and 239 (got ${breakdown.bpm})`);
  }
  if (!breakdown.meter?.trim()) errors.push("ReferenceBreakdown.meter is required");
  if (!breakdown.rhythmic_feel?.trim()) errors.push("ReferenceBreakdown.rhythmic_feel is required");
  if (!breakdown.vocal_delivery?.trim()) errors.push("ReferenceBreakdown.vocal_delivery is required");
  if (
    !Number.isFinite(breakdown.vocal_coverage_pct) ||
    breakdown.vocal_coverage_pct < 0 ||
    breakdown.vocal_coverage_pct > 100
  ) {
    errors.push("ReferenceBreakdown.vocal_coverage_pct must be between 0 and 100");
  }
  if (!breakdown.genre_subject_domain?.trim()) {
    errors.push("ReferenceBreakdown.genre_subject_domain is required");
  }
  if (!Array.isArray(breakdown.forbidden_genre_tropes)) {
    errors.push("ReferenceBreakdown.forbidden_genre_tropes must be an array");
  }
  if (!Array.isArray(breakdown.section_map) || breakdown.section_map.length === 0) {
    errors.push("ReferenceBreakdown.section_map must contain at least one section");
    return errors;
  }

  let hasAnyVocalSection = false;
  for (let i = 0; i < breakdown.section_map.length; i++) {
    const sec = breakdown.section_map[i];
    const label = sec.name?.trim() || `section[${i}]`;
    if (!sec.name?.trim()) {
      errors.push(`section_map[${i}].name is required`);
    }
    if (sec.has_vocals) {
      hasAnyVocalSection = true;
      if (!Number.isInteger(sec.exact_line_count) || sec.exact_line_count < 1) {
        errors.push(`Section "${label}" has_vocals=true and requires exact_line_count >= 1`);
      }
      if (!Number.isInteger(sec.max_syllables_per_bar) || sec.max_syllables_per_bar < 1) {
        errors.push(`Section "${label}" has_vocals=true and requires max_syllables_per_bar >= 1`);
      }
    } else if (sec.exact_line_count !== 0) {
      errors.push(`Empty section "${label}" (has_vocals=false) must have exact_line_count === 0`);
    }
  }

  if (breakdown.vocal_role === "none" && hasAnyVocalSection) {
    errors.push('vocal_role="none" cannot contain sections with has_vocals=true');
  }
  if (breakdown.vocal_role !== "none" && !hasAnyVocalSection) {
    errors.push(`vocal_role="${breakdown.vocal_role}" requires at least one vocal section`);
  }

  return errors;
}

/**
 * Enforce that every lyric song has a concrete, grounded 3-part premise rather than vague vibe soup.
 */
export function validateSongPremise(
  premise: SongPremise | undefined,
  vocalRole: VocalRole
): string[] {
  if (vocalRole === "none") return [];

  const errors: string[] = [];
  if (!premise) {
    return ["A concrete song_premise is required whenever vocals are present"];
  }

  const subject = (premise.subject_situation || "").trim();
  const pov = (premise.pov_and_intent || "").trim();
  const progression = (premise.emotional_progression || "").trim();
  const summary = (premise.summary || "").trim();

  if (!subject) errors.push("song_premise.subject_situation is required");
  if (!pov) errors.push("song_premise.pov_and_intent is required");
  if (!progression) errors.push("song_premise.emotional_progression is required");
  if (!summary) errors.push("song_premise.summary is required");

  if (subject) {
    const subjectTokens = normalizeTextTokens(subject);
    const subjectConcrete = getConcreteContentWords(subject);
    if (subjectTokens.length < 4 || subjectConcrete.length < 2) {
      errors.push(
        `Vague vibe-word soup premise rejected in subject_situation ("${subject}"): name concrete physical action, setting, or situation`
      );
    }
  }

  if (summary) {
    const summaryTokens = normalizeTextTokens(summary);
    const summaryConcrete = getConcreteContentWords(summary);
    if (summary.length < 20 || summaryTokens.length < 5 || summaryConcrete.length < 2) {
      errors.push(
        `Vague vibe-word soup premise rejected in summary ("${summary}"): state concretely who is acting and what is happening`
      );
    }
  }

  if (pov) {
    const povTokens = normalizeTextTokens(pov);
    const povConcrete = getConcreteContentWords(pov);
    if (povTokens.length < 3 || povConcrete.length < 1) {
      errors.push("song_premise.pov_and_intent must clearly state speaker perspective and intent");
    }
  }

  if (progression && normalizeTextTokens(progression).length < 3) {
    errors.push("song_premise.emotional_progression must describe how the meaning lands or shifts");
  }

  return errors;
}

function buildDjToolConstraints(
  sectionMap: SectionSpec[],
  maxDjToolPhrases: number
): { constraints: DjToolConstraints; errors: string[] } {
  const errors: string[] = [];
  const allowedSlots: string[] = [];
  const emptyDrops: string[] = [];
  let totalLines = 0;

  for (const sec of sectionMap) {
    const isDrop = isDropSectionName(sec.name);
    const isVerse = VERSE_SECTION_RE.test(sec.name);
    const isChorus = CHORUS_SECTION_RE.test(sec.name);

    if (isDrop) {
      emptyDrops.push(sec.name);
      if (sec.has_vocals || sec.exact_line_count > 0) {
        errors.push(
          `DJ-Tool Rule violation: drop section "${sec.name}" must stay completely empty (has_vocals=false, exact_line_count=0)`
        );
      }
      continue;
    }

    if (isVerse && sec.has_vocals) {
      errors.push(
        `DJ-Tool Rule violation: vocal_role="dj_tool_phrase" forbids verses ("${sec.name}")`
      );
    }

    if (isChorus && sec.has_vocals && sec.exact_line_count > 1) {
      errors.push(
        `DJ-Tool Rule violation: vocal_role="dj_tool_phrase" forbids multi-line pop choruses ("${sec.name}")`
      );
    }

    if (sec.has_vocals) {
      allowedSlots.push(sec.name);
      totalLines += sec.exact_line_count;
      if (sec.max_syllables_per_bar > 7) {
        errors.push(
          `DJ-Tool Rule violation: slot "${sec.name}" max_syllables_per_bar (${sec.max_syllables_per_bar}) exceeds punchy phrase cap (7)`
        );
      }
    }
  }

  if (emptyDrops.length === 0) {
    errors.push('DJ-Tool Rule violation: section_map must explicitly include at least one empty "[Drop]" section');
  }

  if (allowedSlots.length === 0) {
    errors.push('DJ-Tool Rule violation: vocal_role="dj_tool_phrase" needs 1-2 vocal cue slots');
  }

  if (totalLines > maxDjToolPhrases) {
    errors.push(
      `DJ-Tool Rule violation: total vocal lines (${totalLines}) exceeds max ${maxDjToolPhrases} short phrases`
    );
  }

  return {
    constraints: {
      max_phrases: maxDjToolPhrases,
      allowed_slots: allowedSlots,
      empty_drop_sections: emptyDrops,
    },
    errors,
  };
}

/**
 * Compile Stage 1 ReferenceBreakdown + mandatory SongPremise into a validated Stage 2 LyricBrief.
 */
export function buildLyricBrief(
  breakdown: ReferenceBreakdown,
  songPremise: SongPremise,
  options: BuildLyricBriefOptions = {}
): LyricBrief {
  const normalizedSections: SectionSpec[] = breakdown.section_map.map((sec) => ({
    name: sec.name.trim(),
    ...(sec.cue?.trim() ? { cue: sec.cue.trim() } : {}),
    has_vocals: Boolean(sec.has_vocals),
    exact_line_count: sec.has_vocals ? Math.max(0, Math.round(sec.exact_line_count)) : 0,
    max_syllables_per_bar: sec.has_vocals
      ? sec.max_syllables_per_bar > 0
        ? Math.round(sec.max_syllables_per_bar)
        : calibrateMaxSyllablesPerBar(breakdown.bpm, breakdown.vocal_delivery, breakdown.vocal_role)
      : 0,
    ...(typeof sec.bars === "number" ? { bars: sec.bars } : {}),
    ...(sec.is_refrain ? { is_refrain: true } : {}),
    ...(sec.role_note?.trim() ? { role_note: sec.role_note.trim() } : {}),
  }));

  const normalizedBreakdown: ReferenceBreakdown = {
    ...breakdown,
    genre: breakdown.genre.trim(),
    subgenre: breakdown.subgenre.trim(),
    meter: breakdown.meter.trim(),
    rhythmic_feel: breakdown.rhythmic_feel.trim(),
    vocal_delivery: breakdown.vocal_delivery.trim(),
    genre_subject_domain: breakdown.genre_subject_domain.trim(),
    forbidden_genre_tropes: (breakdown.forbidden_genre_tropes || []).map((t) => t.trim()).filter(Boolean),
    section_map: normalizedSections,
  };

  const errors: string[] = [
    ...validateReferenceBreakdown(normalizedBreakdown),
    ...validateSongPremise(songPremise, normalizedBreakdown.vocal_role),
  ];

  let djConstraints: DjToolConstraints | undefined;
  if (normalizedBreakdown.vocal_role === "dj_tool_phrase") {
    const cap = Math.max(1, Math.min(2, options.maxDjToolPhrases ?? 2));
    const res = buildDjToolConstraints(normalizedSections, cap);
    djConstraints = res.constraints;
    errors.push(...res.errors);
  }

  if (errors.length > 0) {
    throw new Error(`Invalid LyricBrief:\n- ${errors.join("\n- ")}`);
  }

  const allowSet = new Set((options.allowCrutchWords || []).map((w) => w.trim().toLowerCase()));
  const baseBlocklist = options.crutchWordBlocklist ?? [...DEFAULT_CRUTCH_WORDS];
  const crutchWordBlocklist = Array.from(
    new Set(baseBlocklist.map((w) => w.trim().toLowerCase()).filter((w) => w && !allowSet.has(w)))
  );

  const tol = Math.max(0, Math.min(2, Math.round(options.syllableTolerance ?? 1)));

  return {
    genre: normalizedBreakdown.genre,
    subgenre: normalizedBreakdown.subgenre,
    bpm: normalizedBreakdown.bpm,
    meter: normalizedBreakdown.meter,
    rhythmic_feel: normalizedBreakdown.rhythmic_feel,
    vocal_role: normalizedBreakdown.vocal_role,
    vocal_delivery: normalizedBreakdown.vocal_delivery,
    vocal_coverage_pct: normalizedBreakdown.vocal_coverage_pct,
    phrasing_cadence:
      options.phrasingCadence?.trim() ||
      `${normalizedBreakdown.vocal_delivery} locked to ${normalizedBreakdown.bpm} BPM (${normalizedBreakdown.rhythmic_feel})`,
    syllable_tolerance: tol,
    section_blueprint: normalizedSections,
    song_premise: {
      subject_situation: songPremise.subject_situation.trim(),
      pov_and_intent: songPremise.pov_and_intent.trim(),
      emotional_progression: songPremise.emotional_progression.trim(),
      summary: songPremise.summary.trim(),
    },
    genre_subject_domain: normalizedBreakdown.genre_subject_domain,
    forbidden_genre_tropes: normalizedBreakdown.forbidden_genre_tropes,
    crutch_word_blocklist: crutchWordBlocklist,
    ...(djConstraints ? { dj_tool_constraints: djConstraints } : {}),
  };
}

/**
 * Stage 1 helper: accepts either a pre-supplied ReferenceBreakdown or delegates extraction to Gemini.
 */
export async function deconstructReferenceMetadata(
  input: ReferenceDeconstructInput,
  provider?: LyricLlmProvider
): Promise<ReferenceBreakdown> {
  if (input.breakdown) {
    const errors = validateReferenceBreakdown(input.breakdown);
    if (errors.length > 0) {
      throw new Error(`Invalid ReferenceBreakdown:\n- ${errors.join("\n- ")}`);
    }
    return input.breakdown;
  }

  if (!provider?.deconstructReference) {
    throw new Error(
      "Reference deconstruction requires either a structured ReferenceBreakdown or a configured Gemini provider"
    );
  }

  const extracted = await provider.deconstructReference(input);
  const errors = validateReferenceBreakdown(extracted);
  if (errors.length > 0) {
    throw new Error(`Provider returned invalid ReferenceBreakdown:\n- ${errors.join("\n- ")}`);
  }
  return extracted;
}

export const CLUB_DJ_TOOL_TEMPLATE: {
  breakdown: ReferenceBreakdown;
  premise: SongPremise;
} = {
  breakdown: {
    reference_title: "No Rush",
    reference_artist: "Deeper Purpose & Ribguga",
    genre: "Tech-House",
    subgenre: "dark underground minimal tech-house / DJ tool",
    bpm: 126,
    meter: "4/4",
    rhythmic_feel: "tight 909 four-on-the-floor kick with swung Latin off-beat hats",
    vocal_role: "dj_tool_phrase",
    vocal_delivery: "deadpan pitched-down spoken pre-drop cue, dry close-mic delivery",
    vocal_coverage_pct: 12,
    section_map: [
      {
        name: "Intro",
        cue: "909 Kick and Sub Pulse",
        has_vocals: false,
        exact_line_count: 0,
        max_syllables_per_bar: 0,
        bars: 16,
      },
      {
        name: "Pre-Drop",
        cue: "Drums Mute, Dry Spoken Cue",
        has_vocals: true,
        exact_line_count: 1,
        max_syllables_per_bar: 5,
        bars: 2,
      },
      {
        name: "Drop 1",
        cue: "Rolling Sub and Off-Beat Hats",
        has_vocals: false,
        exact_line_count: 0,
        max_syllables_per_bar: 0,
        bars: 16,
      },
      {
        name: "Breakdown",
        cue: "Stripped Sub, Filter Sweep",
        has_vocals: true,
        exact_line_count: 1,
        max_syllables_per_bar: 5,
        bars: 8,
      },
      {
        name: "Drop 2",
        cue: "Full Groove, Heavy Sub Bounce",
        has_vocals: false,
        exact_line_count: 0,
        max_syllables_per_bar: 0,
        bars: 16,
      },
      {
        name: "Outro",
        cue: "DJ Mix-Out Drums",
        has_vocals: false,
        exact_line_count: 0,
        max_syllables_per_bar: 0,
        bars: 16,
      },
    ],
    genre_subject_domain:
      "clipped booth-to-floor DJ commands: telling the crowd to cut phone glare, clear space, lock onto the sub weight, and stop rushing the drop",
    forbidden_genre_tropes: [
      'festival EDM hype clichés ("put your hands in the air", "everybody jump", "make some noise")',
      'trap braggadocio ("foreign whip", "ice on my wrist", "racks on racks")',
      "romantic pop heartbreak clichés or multi-line sung verses",
    ],
  },
  premise: {
    subject_situation:
      "A resident DJ in a cramped basement booth watches phones blocking the front rail right before the sub drops.",
    pov_and_intent:
      "The DJ speaks flatly into the talkback mic to shut down small talk and lock the room onto the kick drum.",
    emotional_progression:
      "Starts with a cool command to clear the rail, then seals focus as the second drop locks the room.",
    summary:
      "A basement DJ tells the front rail to pocket their phones and step back so the sub hits clean.",
  },
};

export const TRAP_SOUL_NARRATIVE_TEMPLATE: {
  breakdown: ReferenceBreakdown;
  premise: SongPremise;
} = {
  breakdown: {
    genre: "R&B",
    subgenre: "dark ambient trap soul / alt-R&B",
    bpm: 60,
    meter: "4/4",
    rhythmic_feel: "60 BPM half-time heavy 808 knock with 120 BPM hi-hat pocket",
    vocal_role: "verse_chorus_narrative",
    vocal_delivery: "breathy half-sung melodic-rap tenor, close-mic conversational delivery",
    vocal_coverage_pct: 68,
    section_map: [
      {
        name: "Intro",
        cue: "Filtered Rhodes and Vinyl Crack",
        has_vocals: false,
        exact_line_count: 0,
        max_syllables_per_bar: 0,
        bars: 4,
      },
      {
        name: "Verse 1",
        cue: "Intimate Tenor Vocal, Sparse Sub",
        has_vocals: true,
        exact_line_count: 4,
        max_syllables_per_bar: 9,
        bars: 8,
      },
      {
        name: "Chorus",
        cue: "Sparse Half-Sung Hook, Deep 808",
        has_vocals: true,
        exact_line_count: 2,
        max_syllables_per_bar: 6,
        bars: 4,
        is_refrain: true,
      },
      {
        name: "Verse 2",
        cue: "Half-Time Hats, Tight Conversational Rap",
        has_vocals: true,
        exact_line_count: 4,
        max_syllables_per_bar: 9,
        bars: 8,
      },
      {
        name: "Chorus",
        cue: "Sparse Hook, Heavy Sub Weight",
        has_vocals: true,
        exact_line_count: 2,
        max_syllables_per_bar: 6,
        bars: 4,
        is_refrain: true,
      },
      {
        name: "Outro",
        cue: "808 Tail and Piano Resolve",
        has_vocals: false,
        exact_line_count: 0,
        max_syllables_per_bar: 0,
        bars: 4,
      },
    ],
    genre_subject_domain:
      "grounded late-night relationship aftermath: specific apartment objects, quiet honesty, guarded pride giving way to clean closure",
    forbidden_genre_tropes: [
      'festival EDM crowd chants ("put your hands in the air", "everybody jump", "make some noise")',
      'country tropes ("pickup truck", "dirt road", "cowboy boots")',
      "nonsensical surreal AI metaphors or generic neon/shadows filler",
    ],
  },
  premise: {
    subject_situation:
      "At 2 AM after a quiet breakup, the narrator drives back to drop a spare apartment key into the hallway mailbox without waking anyone.",
    pov_and_intent:
      "First-person narrator returning the brass spare key quietly to end lingering expectations cleanly without another argument.",
    emotional_progression:
      "Moves from cautious arrival on the stairs, to admitting both people wore masks, to peaceful release driving home alone.",
    summary:
      "After ending a strained relationship, the narrator leaves their spare key in the mailbox at 2 AM without knocking so both sides can finally rest.",
  },
};
