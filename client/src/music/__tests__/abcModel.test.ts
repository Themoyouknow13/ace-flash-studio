import { describe, expect, it } from "vitest";
import {
  extractAbcPrefixThroughBar,
  parseAbcScore,
  transposeAbc,
  updateNotePitchInAbc,
} from "../abcModel.ts";

const SAMPLE_ABC = `X:1
T:Test Tune
M:4/4
L:1/8
Q:1/4=120
K:C
C2 E2 G2 c2 | d2 B2 G2 F2 | E2 G2 c4 |]`;

describe("abcModel", () => {
  it("parses headers, bars, and notes cleanly", () => {
    const score = parseAbcScore(SAMPLE_ABC, true);
    expect(score).not.toBeNull();
    expect(score!.headers.bpm).toBe(120);
    expect(score!.headers.meter).toBe("4/4");
    expect(score!.headers.key).toBe("C");
    expect(score!.totalBars).toBe(3);
    expect(score!.notes.length).toBe(11);
    expect(score!.notes[0].midi).toBe(60); // C4
    expect(score!.notes[0].barIndex).toBe(1);
  });

  it("updates single note pitch without losing duration", () => {
    const score = parseAbcScore(SAMPLE_ABC, true)!;
    const first = score.notes[0];
    const updated = updateNotePitchInAbc(SAMPLE_ABC, first.charStart, first.charEnd, 62); // D4
    const reparsed = parseAbcScore(updated, true)!;
    expect(reparsed.notes[0].midi).toBe(62);
    expect(reparsed.notes[0].durationSec).toBeCloseTo(first.durationSec, 2);
  });

  it("transposes all notes by semitones", () => {
    const transposed = transposeAbc(SAMPLE_ABC, 2);
    const score = parseAbcScore(transposed, true)!;
    expect(score.notes[0].midi).toBe(62); // C4 -> D4
    expect(score.notes[1].midi).toBe(66); // E4 -> F#4
  });

  it("extracts valid abc_prefix ending at bar N", () => {
    const prefix = extractAbcPrefixThroughBar(SAMPLE_ABC, 2);
    expect(prefix).toContain("K:C");
    expect(prefix.trim().endsWith("|")).toBe(true);
    const parsed = parseAbcScore(prefix, true);
    expect(parsed).not.toBeNull();
    expect(parsed!.totalBars).toBe(2);
  });
});
