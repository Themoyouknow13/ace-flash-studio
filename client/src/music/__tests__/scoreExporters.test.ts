import { describe, expect, it } from "vitest";
import { parseAbcScore } from "../abcModel.ts";
import {
  buildTempoSegmentsFromBeats,
  encodeMusicXml,
  encodeStandardMidi,
  encodeTempoMapMidi,
  encodeTimedEventsMidi,
  secToTickWithSegments,
} from "../scoreExporters.ts";

const SAMPLE_ABC = `X:1
T:Export Verification
M:4/4
L:1/8
Q:1/4=112
K:G
G2 B2 d2 g2 | f2 d2 A4 |]`;

function readMTrkCount(bytes: Uint8Array): number {
  return (bytes[10] << 8) | bytes[11];
}

function tickToSecWithSegments(tick: number, segs: ReturnType<typeof buildTempoSegmentsFromBeats>, ppq = 480): number {
  let seg = segs[0];
  for (let i = 1; i < segs.length; i++) {
    if (segs[i].startTick <= tick) seg = segs[i];
    else break;
  }
  return seg.startSec + ((tick - seg.startTick) * seg.usPerQuarter) / (ppq * 1_000_000);
}

describe("scoreExporters", () => {
  it("encodes valid Format 1 Standard MIDI file with MThd and MTrk headers", () => {
    const parsed = parseAbcScore(SAMPLE_ABC, true)!;
    const bytes = encodeStandardMidi(parsed, { offsetMs: 120 });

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

  it("builds piecewise tempo segments and preserves real-world seconds across drift", () => {
    // Leading pickup at 0.25s, then 120 BPM (0.50s/beat), then slows to 100 BPM (0.60s/beat)
    const beats = [0.25, 0.75, 1.25, 1.75, 2.35, 2.95, 3.55];
    const segs = buildTempoSegmentsFromBeats(beats, 480, 120, 4);
    expect(segs.length).toBeGreaterThanOrEqual(2);
    for (const targetSec of [0.25, 1.0, 1.75, 2.35, 3.55]) {
      const tick = secToTickWithSegments(targetSec, segs, 480);
      const backSec = tickToSecWithSegments(tick, segs, 480);
      expect(Math.abs(backSec - targetSec)).toBeLessThan(0.005);
    }
  });

  it("encodes timed SheetSage2 events into multi-track Format 1 MIDI with tempo map and markers", () => {
    const timed = {
      notes: [
        { startSec: 0.5, endSec: 1.0, midi: 60, track: 0 },
        { startSec: 1.0, endSec: 1.5, midi: 64, track: 0 },
        { startSec: 0.5, endSec: 2.0, midi: 48, track: 1 },
      ],
      chords: [{ startSec: 0.5, endSec: 2.0, label: "Cm" }],
      beats: [
        { timeSec: 0.5, beat: 1, meterNum: 4, meterDen: 4 },
        { timeSec: 1.0, beat: 2, meterNum: 4, meterDen: 4 },
        { timeSec: 1.5, beat: 3, meterNum: 4, meterDen: 4 },
        { timeSec: 2.1, beat: 4, meterNum: 4, meterDen: 4 },
      ],
      structures: [{ startSec: 0.5, endSec: 2.1, label: "verse" }],
    };
    const bytes = encodeTimedEventsMidi(timed, { title: "Timed Check", offsetMs: 50 });
    expect(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])).toBe("MThd");
    // Track 0 (tempo/markers) + Track 1 (track 0) + Track 2 (track 1)
    expect(readMTrkCount(bytes)).toBe(3);
    expect(bytes[bytes.length - 3]).toBe(0xff);
    expect(bytes[bytes.length - 2]).toBe(0x2f);
    expect(bytes[bytes.length - 1]).toBe(0x00);

    const text = new TextDecoder().decode(bytes);
    expect(text).toContain("Melody (Timed)");
    expect(text).toContain("Harmony / Chords (Timed)");
    expect(text).toContain("verse");
    expect(text).toContain("Cm");
  });

  it("encodes standalone Format 1 Tempo Map MIDI", () => {
    const bytes = encodeTempoMapMidi([0.1, 0.78, 1.46, 2.14, 2.86], {
      title: "Test Tempo Map",
      fallbackBpm: 88,
    });
    expect(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])).toBe("MThd");
    expect(readMTrkCount(bytes)).toBe(1);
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
