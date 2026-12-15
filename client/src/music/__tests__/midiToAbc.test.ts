import { describe, expect, it } from "vitest";
import { parseAbcScore } from "../abcModel.ts";
import { detectChordSymbol, quantizeAndConvertToAbc } from "../midiController.ts";

describe("midiToAbc", () => {
  it("detects standard triad and seventh chords", () => {
    expect(detectChordSymbol([60, 64, 67])).toBe("C");
    expect(detectChordSymbol([60, 64, 67, 71])).toBe("Cmaj7");
    expect(detectChordSymbol([57, 60, 64])).toBe("Am");
    expect(detectChordSymbol([55, 59, 62, 65])).toBe("G7");
  });

  it("quantizes recorded MIDI events into valid ABC with barlines and chords", () => {
    // At 120 BPM, 1 beat = 500 ms, 1/8 note = 250 ms
    const events = [
      // C major triad on beat 1 (500ms)
      { midi: 60, startMs: 10, endMs: 490, velocity: 0.8 },
      { midi: 64, startMs: 15, endMs: 490, velocity: 0.8 },
      { midi: 67, startMs: 20, endMs: 490, velocity: 0.8 },
      // Melody notes on beats 2, 3, 4
      { midi: 72, startMs: 510, endMs: 980, velocity: 0.8 },
      { midi: 71, startMs: 1005, endMs: 1490, velocity: 0.8 },
      { midi: 69, startMs: 1500, endMs: 1990, velocity: 0.8 },
    ];

    const abc = quantizeAndConvertToAbc(events, {
      bpm: 120,
      timeSig: "4/4",
      key: "C",
      quantizeDiv: 8,
      title: "Unit Sketch",
    });

    expect(abc).toContain("X:1");
    expect(abc).toContain("M:4/4");
    expect(abc).toContain("Q:1/4=120");
    expect(abc).toContain('"C"');
    const parsed = parseAbcScore(abc, true);
    expect(parsed).not.toBeNull();
    expect(parsed!.totalBars).toBeGreaterThanOrEqual(1);
    expect(parsed!.notes.length).toBeGreaterThanOrEqual(4);
  });

  it("handles empty recordings gracefully with a bar of rest", () => {
    const abc = quantizeAndConvertToAbc([], {
      bpm: 100,
      timeSig: "3/4",
      key: "Am",
      quantizeDiv: 8,
    });
    expect(abc).toContain("M:3/4");
    expect(abc).toContain("K:Am");
    expect(abc).toContain("z6 |");
  });
});
