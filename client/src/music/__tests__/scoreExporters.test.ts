import { describe, expect, it } from "vitest";
import { parseAbcScore } from "../abcModel.ts";
import { encodeMusicXml, encodeStandardMidi } from "../scoreExporters.ts";

const SAMPLE_ABC = `X:1
T:Export Verification
M:4/4
L:1/8
Q:1/4=112
K:G
G2 B2 d2 g2 | f2 d2 A4 |]`;

describe("scoreExporters", () => {
  it("encodes valid Format 1 Standard MIDI file with MThd and MTrk headers", () => {
    const parsed = parseAbcScore(SAMPLE_ABC, true)!;
    const bytes = encodeStandardMidi(parsed);

    const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    expect(tag).toBe("MThd");
    const mtrk = String.fromCharCode(bytes[14], bytes[15], bytes[16], bytes[17]);
    expect(mtrk).toBe("MTrk");
    expect(bytes.length).toBeGreaterThan(60);
    // Ends with End-of-Track meta event FF 2F 00
    expect(bytes[bytes.length - 3]).toBe(0xff);
    expect(bytes[bytes.length - 2]).toBe(0x2f);
    expect(bytes[bytes.length - 1]).toBe(0x00);
  });

  it("encodes well-formed MusicXML 4.0 score-partwise document", () => {
    const parsed = parseAbcScore(SAMPLE_ABC, true)!;
    const xml = encodeMusicXml(parsed);
    expect(xml).toContain('<?xml version="1.0"');
    expect(xml).toContain('<score-partwise version="4.0">');
    expect(xml).toContain("<work-title>Export Verification</work-title>");
    expect(xml).toContain('<measure number="1">');
    expect(xml).toContain('<measure number="2">');
    expect(xml).toContain("<pitch><step>");
  });
});
