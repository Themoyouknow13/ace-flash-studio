import { describe, expect, it } from "vitest";
import { parseAbcScore, scaleAbcTempo, stripAbcChords } from "../abcModel.ts";
import { encodeMusicXml, encodeStandardMidi } from "../scoreExporters.ts";
import { importMidiToAbc, importMusicXmlToAbc } from "../scoreImporters.ts";

const MELODY_ABC = `X:1
T:Round Trip Test
M:4/4
L:1/8
Q:1/4=108
K:G
G2 B2 d2 g2 | A2 c2 e2 a2 |]`;

const CHORD_ABC = `X:1
T:Round Trip Test
M:4/4
L:1/8
Q:1/4=108
K:G
"Gmaj7"G2 B2 d2 g2 | "Am7"A2 c2 e2 a2 |]`;

describe("scoreImporters & transforms", () => {
  it("round-trips Standard MIDI (.mid) back into quantized ABC notation", () => {
    const parsed = parseAbcScore(MELODY_ABC, true)!;
    const midiBytes = encodeStandardMidi(parsed);

    const importedAbc = importMidiToAbc(midiBytes, "Cubase Clip");
    const reparsed = parseAbcScore(importedAbc, true);

    expect(reparsed).not.toBeNull();
    expect(reparsed!.headers.bpm).toBe(108);
    expect(reparsed!.notes.length).toBe(8);
    expect(reparsed!.notes.map((n) => n.midi)).toEqual(parsed.notes.map((n) => n.midi));
  });

  it("round-trips MusicXML (.musicxml) back into quantized ABC notation", () => {
    const parsed = parseAbcScore(MELODY_ABC, true)!;
    const xml = encodeMusicXml(parsed);

    const importedAbc = importMusicXmlToAbc(xml, "Fallback");
    const reparsed = parseAbcScore(importedAbc, true);

    expect(reparsed).not.toBeNull();
    expect(reparsed!.headers.title).toBe("Round Trip Test");
    expect(reparsed!.headers.bpm).toBe(108);
    expect(reparsed!.notes.length).toBe(8);
    expect(reparsed!.notes.map((n) => n.midi)).toEqual(parsed.notes.map((n) => n.midi));
  });

  it("scales ABC tempo cleanly and strips quoted chord symbols", () => {
    const halfTime = scaleAbcTempo(CHORD_ABC, 64);
    expect(halfTime).toContain("Q:1/4=64");
    expect(parseAbcScore(halfTime, true)!.headers.bpm).toBe(64);

    const stripped = stripAbcChords(CHORD_ABC);
    expect(stripped).not.toContain('"Gmaj7"');
    expect(stripped).not.toContain('"Am7"');
    expect(stripped).toContain("T:Round Trip Test");
    expect(parseAbcScore(stripped, true)!.notes.length).toBe(8);
  });
});
