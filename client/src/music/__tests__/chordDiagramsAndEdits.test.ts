import { describe, expect, it } from "vitest";
import {
  deleteNoteInAbc,
  insertNoteInAbc,
  parseAbcScore,
  updateNoteDurationInAbc,
} from "../abcModel.ts";
import {
  buildSongbookLines,
  getGuitarChordShape,
  transposeChordSymbol,
} from "../chordDiagrams.ts";

describe("chordDiagrams and Songbook helpers", () => {
  it("transposes standard and slash chords cleanly", () => {
    expect(transposeChordSymbol("Cmaj7", 2)).toBe("Dmaj7");
    expect(transposeChordSymbol("Am7", -3)).toBe("F#m7");
    expect(transposeChordSymbol("G/B", 2)).toBe("A/C#");
    expect(transposeChordSymbol("Bb", 2)).toBe("C");
  });

  it("returns open and movable guitar chord shapes", () => {
    const c = getGuitarChordShape("C");
    expect(c.frets).toEqual([-1, 3, 2, 0, 1, 0]);
    const exotic = getGuitarChordShape("C#add9");
    expect(exotic.frets).toHaveLength(6);
    expect(exotic.baseFret).toBeGreaterThanOrEqual(1);
  });

  it("builds Songbook lines respecting capo and transposition", () => {
    const lines = buildSongbookLines(
      "[Verse 1]\nMorning light on the floor\nShadows fade by the door",
      ["D", "Bm7", "G", "A7"],
      0,
      2
    );
    expect(lines[0]).toEqual({ section: "Verse 1", lyric: "", chords: [] });
    expect(lines[1].lyric).toBe("Morning light on the floor");
    expect(lines[1].chords).toEqual(["C", "Am7"]);
    expect(lines[2].chords).toEqual(["F", "G7"]);
  });
});

describe("ABC note editing for DAW Piano Roll", () => {
  const baseAbc = `X:1
T:Test Roll
M:4/4
L:1/8
Q:1/4=120
K:C
C2 E2 G2 c2 |]`;

  it("inserts, resizes, and deletes notes inside ABC", () => {
    const inserted = insertNoteInAbc(baseAbc, 69, 2, 1); // A4 quarter note into bar 1
    const parsedIns = parseAbcScore(inserted, true);
    expect(parsedIns?.notes.length).toBe(5);
    expect(parsedIns?.notes[4].midi).toBe(69);

    const target = parsedIns!.notes[1]; // E2
    const resized = updateNoteDurationInAbc(inserted, target.charStart, target.charEnd, 4);
    const parsedRes = parseAbcScore(resized, true);
    expect(parsedRes!.notes[1].durationSec).toBeGreaterThan(target.durationSec);

    const deleted = deleteNoteInAbc(resized, parsedRes!.notes[1].charStart, parsedRes!.notes[1].charEnd);
    const parsedDel = parseAbcScore(deleted, true);
    expect(parsedDel?.notes.length).toBe(4);
  });
});
