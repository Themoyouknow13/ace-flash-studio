import { describe, expect, it, vi } from "vitest";
import { compileLyricPrompt, compileRetryPrompt } from "../lyrics/promptCompiler.js";
import { generateValidatedLyrics } from "../lyrics/pipeline.js";
import {
  buildLyricBrief,
  calibrateMaxSyllablesPerBar,
  CLUB_DJ_TOOL_TEMPLATE,
  deconstructReferenceMetadata,
  TRAP_SOUL_NARRATIVE_TEMPLATE,
  validateSongPremise,
} from "../lyrics/referenceDeconstructor.js";
import { countLineSyllables, countWordSyllables } from "../lyrics/syllables.js";
import { validateBaselineLyrics, validateLyrics } from "../lyrics/validator.js";
import type { LyricLlmProvider, SemanticAuditor, Violation } from "../lyrics/types.js";

const VALID_FIXTURE_A_LYRICS = `[Intro - 909 Kick and Sub Pulse]

[Pre-Drop - Drums Mute, Dry Spoken Cue]
Pocket your phone now

[Drop 1 - Rolling Sub and Off-Beat Hats]

[Breakdown - Stripped Sub, Filter Sweep]
Step back, feel the sub

[Drop 2 - Full Groove, Heavy Sub Bounce]

[Outro - DJ Mix-Out Drums]`;

const VALID_FIXTURE_B_LYRICS = `[Intro - Filtered Rhodes and Vinyl Crack]

[Verse 1 - Intimate Tenor Vocal, Sparse Sub]
Parked down the street with the engine off
Two in the morning and cold air bites
Brass spare key resting inside my palm
Climbed up the stairs with no sound at all

[Chorus - Sparse Half-Sung Hook, Deep 808]
Left your key in the box
You can sleep right on through

[Verse 2 - Half-Time Hats, Tight Conversational Rap]
We hid the cracks just to keep the peace
Slipped metal through the narrow slot
Heard traffic fade down the empty block
Now both of us can finally rest

[Chorus - Sparse Hook, Heavy Sub Weight]
Left your key in the box
You can sleep right on through

[Outro - 808 Tail and Piano Resolve]`;

const PASSING_AUDITOR: SemanticAuditor = async (_lyrics, brief) => ({
  executed: true,
  passed: true,
  readerSummary: brief.song_premise.summary,
  violations: [],
});

describe("Syllable calibration & counting", () => {
  it("accurately counts tricky English contractions, -ed verbs, and silent -e words", () => {
    expect(countWordSyllables("parked")).toBe(1);
    expect(countWordSyllables("wanted")).toBe(2);
    expect(countWordSyllables("didn't")).toBe(2);
    expect(countWordSyllables("half-time")).toBe(2);
    expect(countLineSyllables("Pocket your phone now")).toBe(5);
    expect(countLineSyllables("Left your key in the box")).toBe(6);
    expect(countLineSyllables("Parked down the street with the engine off")).toBe(9);
  });

  it("calibrates syllable budgets tighter for 130 BPM club cues than 60 BPM half-time verses", () => {
    const clubCap = calibrateMaxSyllablesPerBar(126, "deadpan spoken pre-drop cue", "dj_tool_phrase");
    const trapSoulVerse = calibrateMaxSyllablesPerBar(
      60,
      "breathy half-time melodic-rap conversational tenor",
      "verse_chorus_narrative"
    );
    expect(clubCap).toBeLessThanOrEqual(6);
    expect(trapSoulVerse).toBeGreaterThanOrEqual(9);
  });
});

describe("Stage 1 & 2: ReferenceDeconstructor + Mandatory SongPremise enforcement", () => {
  it("rejects vague vibe-word soup premises while accepting grounded perspectives", () => {
    const vibeSoupErrors = validateSongPremise(
      {
        subject_situation: "Dark late-night energy",
        pov_and_intent: "dark club energy mood",
        emotional_progression: "hypnotic club atmosphere",
        summary: "Dark late-night midnight club energy and hypnotic vibes.",
      },
      "dj_tool_phrase"
    );
    expect(vibeSoupErrors.some((e) => e.includes("Vague vibe-word soup"))).toBe(true);

    const concreteErrors = validateSongPremise(CLUB_DJ_TOOL_TEMPLATE.premise, "dj_tool_phrase");
    expect(concreteErrors).toEqual([]);
  });

  it("enforces DJ-Tool Rule by rejecting drops with vocals or verses in a dj_tool_phrase brief", () => {
    const badBreakdown = structuredClone(CLUB_DJ_TOOL_TEMPLATE.breakdown);
    badBreakdown.section_map[2].has_vocals = true; // Drop 1
    badBreakdown.section_map[2].exact_line_count = 2;
    badBreakdown.section_map[2].max_syllables_per_bar = 5;

    expect(() => buildLyricBrief(badBreakdown, CLUB_DJ_TOOL_TEMPLATE.premise)).toThrow(
      /DJ-Tool Rule violation.*Drop 1/i
    );

    const verseBreakdown = structuredClone(CLUB_DJ_TOOL_TEMPLATE.breakdown);
    verseBreakdown.section_map.splice(1, 0, {
      name: "Verse 1",
      has_vocals: true,
      exact_line_count: 4,
      max_syllables_per_bar: 8,
    });
    expect(() => buildLyricBrief(verseBreakdown, CLUB_DJ_TOOL_TEMPLATE.premise)).toThrow(
      /forbids verses/i
    );
  });

  it("validates structured reference deconstruction inputs cleanly", async () => {
    const breakdown = await deconstructReferenceMetadata({
      breakdown: CLUB_DJ_TOOL_TEMPLATE.breakdown,
    });
    expect(breakdown.vocal_role).toBe("dj_tool_phrase");
    expect(breakdown.bpm).toBe(126);
  });
});

describe("Fixture A — 126 BPM Club DJ-Tool Track", () => {
  const djBrief = buildLyricBrief(CLUB_DJ_TOOL_TEMPLATE.breakdown, CLUB_DJ_TOOL_TEMPLATE.premise);

  it("compiles a strict brief-driven Gemini prompt containing premise, budgets, and DJ-tool drop rules", () => {
    const compiled = compileLyricPrompt(djBrief);
    expect(compiled.systemInstruction).toContain("MAKE LITERAL SENSE");
    expect(compiled.userPrompt).toContain(djBrief.song_premise.summary);
    expect(compiled.userPrompt).toContain("DJ-TOOL RULE");
    expect(compiled.userPrompt).toContain("[Drop 1 - Rolling Sub and Off-Beat Hats] | VOCALS: NONE");
    expect(compiled.userPrompt).toContain("EXACT LINES: 1 | MAX SYLLABLES/LINE: 5");
  });

  it("passes valid 2-phrase DJ-tool lyrics with strictly empty [Drop] sections", async () => {
    const res = await validateLyrics(VALID_FIXTURE_A_LYRICS, djBrief, {
      semanticAuditor: PASSING_AUDITOR,
      requireSemanticAudit: true,
    });
    expect(res.passed).toBe(true);
    expect(res.violations).toEqual([]);
    expect(res.metrics.totalVocalLines).toBe(2);
    const drop1 = res.metrics.sectionSummaries.find((s) => s.name === "Drop 1");
    expect(drop1?.actualLines).toBe(0);
  });

  it("rejects drafts that put vocals inside [Drop 1] or inject a [Verse 1]", async () => {
    const vocalsInDrop = `[Intro - 909 Kick and Sub Pulse]

[Pre-Drop - Drums Mute, Dry Spoken Cue]
Pocket your phone now

[Drop 1 - Rolling Sub and Off-Beat Hats]
Move your body right now on the floor

[Breakdown - Stripped Sub, Filter Sweep]
Step back, feel the sub

[Drop 2 - Full Groove, Heavy Sub Bounce]

[Outro - DJ Mix-Out Drums]`;

    const resDrop = await validateLyrics(vocalsInDrop, djBrief, {
      semanticAuditor: PASSING_AUDITOR,
    });
    expect(resDrop.passed).toBe(false);
    expect(resDrop.violations.some((v) => v.category === "empty_section" && v.section === "Drop 1")).toBe(
      true
    );

    const injectedVerse = `[Intro - 909 Kick and Sub Pulse]

[Pre-Drop - Drums Mute, Dry Spoken Cue]
Pocket your phone now

[Verse 1]
Walking down the street before the lights came on
Nobody here remembers where we stayed

[Drop 1 - Rolling Sub and Off-Beat Hats]

[Breakdown - Stripped Sub, Filter Sweep]
Step back, feel the sub

[Drop 2 - Full Groove, Heavy Sub Bounce]

[Outro - DJ Mix-Out Drums]`;

    const resVerse = await validateLyrics(injectedVerse, djBrief, {
      semanticAuditor: PASSING_AUDITOR,
    });
    expect(resVerse.passed).toBe(false);
    expect(resVerse.violations.some((v) => v.code === "DJ_TOOL_VERSE_FORBIDDEN")).toBe(true);
  });

  it("rejects excess syllables, repeated filler words, stutter spellings, crutch words, and cross-genre hooks", async () => {
    const badDraft = VALID_FIXTURE_A_LYRICS.replace(
      "Pocket your phone now",
      "Put your hands in the air right now while the neon basement shakes around us"
    ).replace("Step back, feel the sub", "Drop drop drop talk-talk-talk");

    const res = await validateLyrics(badDraft, djBrief, { semanticAuditor: PASSING_AUDITOR });
    expect(res.passed).toBe(false);
    const cats = new Set(res.violations.map((v) => v.category));
    expect(cats.has("syllable_budget")).toBe(true);
    expect(cats.has("cross_genre_bleed")).toBe(true);
    expect(cats.has("crutch_word")).toBe(true);
    expect(cats.has("repetition")).toBe(true);
  });

  it("runs targeted violation-driven retries (up to 3 attempts) and passes once repaired", async () => {
    const seenPrompts: string[] = [];
    let callIdx = 0;

    const provider: LyricLlmProvider = {
      generateLyrics: vi.fn(async (prompt) => {
        seenPrompts.push(prompt.userPrompt);
        callIdx++;
        if (callIdx === 1) {
          // Attempt 1: festival bleed + vocals in Drop 1
          return VALID_FIXTURE_A_LYRICS.replace(
            "[Drop 1 - Rolling Sub and Off-Beat Hats]",
            "[Drop 1 - Rolling Sub and Off-Beat Hats]\nPut your hands in the air"
          );
        }
        if (callIdx === 2) {
          // Attempt 2: AI crutch word + too many syllables
          return VALID_FIXTURE_A_LYRICS.replace(
            "Pocket your phone now",
            "Dancing inside cold shadows with bright neon lights"
          );
        }
        // Attempt 3: clean grounded repair
        return VALID_FIXTURE_A_LYRICS;
      }),
      auditSemantics: PASSING_AUDITOR,
    };

    const result = await generateValidatedLyrics(djBrief, provider, {
      maxAttempts: 3,
      requireSemanticAudit: true,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(3);
    expect(result.lyrics).toBe(VALID_FIXTURE_A_LYRICS);
    expect(seenPrompts[1]).toContain("VOCALS_IN_EMPTY_SECTION");
    expect(seenPrompts[1]).toContain("CROSS_GENRE_BLEED");
    expect(seenPrompts[2]).toContain("AI_CRUTCH_WORD");
    expect(seenPrompts[2]).toContain("SYLLABLE_BUDGET_EXCEEDED");
  });

  it("surfaces structured failure reasons cleanly when all 3 retries fail", async () => {
    const provider: LyricLlmProvider = {
      generateLyrics: vi.fn(async () =>
        VALID_FIXTURE_A_LYRICS.replace("Pocket your phone now", "Racks on racks in shadows")
      ),
      auditSemantics: PASSING_AUDITOR,
    };

    const result = await generateValidatedLyrics(djBrief, provider, {
      maxAttempts: 3,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(3);
    expect(result.lyrics).toBeUndefined();
    expect(result.error).toContain("Lyric validation failed after 3 attempt(s)");
    expect(result.validation.violations.some((v) => v.category === "cross_genre_bleed")).toBe(true);
  });
});

describe("Fixture B — 60 BPM Half-Time Trap Soul / Alt-R&B Track", () => {
  const trapBrief = buildLyricBrief(
    TRAP_SOUL_NARRATIVE_TEMPLATE.breakdown,
    TRAP_SOUL_NARRATIVE_TEMPLATE.premise
  );

  it("accepts a coherent narrative draft honoring sparse hook spacing vs dense verses", async () => {
    const res = await validateLyrics(VALID_FIXTURE_B_LYRICS, trapBrief, {
      semanticAuditor: async (lyrics, brief) => {
        expect(lyrics).toContain("Brass spare key resting inside my palm");
        return {
          executed: true,
          passed: true,
          readerSummary:
            "Someone drives over at 2 AM to return a spare key quietly without waking their ex.",
          violations: [],
        };
      },
      requireSemanticAudit: true,
    });

    expect(res.passed).toBe(true);
    expect(res.violations).toEqual([]);
    expect(res.metrics.totalVocalLines).toBe(12);
    expect(res.semanticAudit?.executed).toBe(true);
    expect(res.semanticAudit?.readerSummary).toContain("spare key");
  });

  it("rejects stuffed Chorus density, syllable overruns, festival bleed, and non-refrain repetition", async () => {
    const badDensityDraft = VALID_FIXTURE_B_LYRICS.replace(
      "Left your key in the box\nYou can sleep right on through",
      "Everybody jump tonight in the cold silver pouring rain outside\nLeft your key in the box\nBox box box forever\nTurn it up loudly now"
    );

    const res = await validateLyrics(badDensityDraft, trapBrief, {
      semanticAuditor: PASSING_AUDITOR,
    });
    expect(res.passed).toBe(false);
    const codes = new Set(res.violations.map((v) => v.code));
    expect(codes.has("SECTION_LINE_COUNT_MISMATCH")).toBe(true);
    expect(codes.has("SYLLABLE_BUDGET_EXCEEDED")).toBe(true);
    expect(codes.has("FILLER_LOOP_REPETITION")).toBe(true);
  });

  it("rejects nonsensical or premise-drifting lines via the Stage 4 semantic audit", async () => {
    const nonsenseDraft = VALID_FIXTURE_B_LYRICS.replace(
      "Parked down the street with the engine off",
      "Velvet glaciers whisper paper violins upside down"
    ).replace("Brass spare key resting inside my palm", "Electric triangles melt across empty seasons");

    const driftAuditor: SemanticAuditor = async () => {
      const semanticViolations: Violation[] = [
        {
          code: "MEANING_COHERENCE_FAILED",
          category: "meaning_coherence",
          severity: "error",
          section: "Verse 1",
          lineNumber: 4,
          message: "Nonsensical surreal imagery has no literal physical meaning",
          offendingText: "Velvet glaciers whisper paper violins upside down",
        },
        {
          code: "PREMISE_DRIFT",
          category: "premise_drift",
          severity: "error",
          section: "Verse 1",
          lineNumber: 6,
          message: "Verse 1 abandons the 2 AM spare-key return premise",
        },
      ];
      return {
        executed: true,
        passed: false,
        readerSummary: "Unclear surreal objects melting without a coherent story.",
        violations: semanticViolations,
      };
    };

    const res = await validateLyrics(nonsenseDraft, trapBrief, {
      semanticAuditor: driftAuditor,
      requireSemanticAudit: true,
    });
    expect(res.passed).toBe(false);
    expect(res.violations.some((v) => v.category === "meaning_coherence")).toBe(true);
    expect(res.violations.some((v) => v.category === "premise_drift")).toBe(true);
  });

  it("fails closed when requireSemanticAudit is true and no auditor is available", async () => {
    const res = await validateLyrics(VALID_FIXTURE_B_LYRICS, trapBrief, {
      requireSemanticAudit: true,
    });
    expect(res.passed).toBe(false);
    expect(res.violations.some((v) => v.code === "SEMANTIC_AUDITOR_UNAVAILABLE")).toBe(true);
  });

  it("compiles a targeted retry prompt containing structured violations for Fixture B", () => {
    const prompt = compileRetryPrompt(
      trapBrief,
      "Bad draft",
      [
        {
          code: "PREMISE_DRIFT",
          category: "premise_drift",
          severity: "error",
          section: "Verse 1",
          lineNumber: 4,
          message: "Does not ground the 2 AM key drop-off scene",
        },
      ],
      2
    );
    expect(prompt.userPrompt).toContain("PREPARE RETRY ATTEMPT 2");
    expect(prompt.userPrompt).toContain("PREMISE_DRIFT");
    expect(prompt.userPrompt).toContain("Bad draft");
  });

  it("baseline check blocks stutter loops and crutch-word pileups even without an attached brief", () => {
    const cleanManual = validateBaselineLyrics(VALID_FIXTURE_B_LYRICS);
    expect(cleanManual.passed).toBe(true);

    const crutchSoupManual = validateBaselineLyrics(`[Verse 1]
Walking through shadows beneath neon lights
Listening to echoes of the midnight pulse
Still-still-still static inside the void`);
    expect(crutchSoupManual.passed).toBe(false);
    expect(crutchSoupManual.violations.some((v) => v.category === "repetition")).toBe(true);
    expect(crutchSoupManual.violations.some((v) => v.category === "crutch_word")).toBe(true);
  });
});
