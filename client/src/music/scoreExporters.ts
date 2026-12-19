import type { TimedTranscriptionEvents } from "../stores/types.ts";
import type { ParsedScore } from "./abcModel.ts";

function writeVlq(value: number): number[] {
  let v = Math.max(0, Math.floor(value));
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function pushU32(arr: number[], v: number) {
  arr.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
}

function pushU16(arr: number[], v: number) {
  arr.push((v >>> 8) & 0xff, v & 0xff);
}

function encodeMetaText(type: number, text: string): number[] {
  const bytes = Array.from(new TextEncoder().encode(text));
  return [0xff, type & 0xff, ...writeVlq(bytes.length), ...bytes];
}

function encodeSetTempo(usPerQuarter: number): number[] {
  const u = Math.max(200_000, Math.min(1_500_000, Math.round(usPerQuarter)));
  return [0xff, 0x51, 0x03, (u >> 16) & 0xff, (u >> 8) & 0xff, u & 0xff];
}

function encodeTimeSignature(meterNum: number, meterDen: number): number[] {
  const num = Math.max(1, Math.min(32, Math.round(meterNum || 4)));
  const den = Math.max(1, Math.round(meterDen || 4));
  const denPow = Math.max(0, Math.min(8, Math.round(Math.log2(den))));
  return [0xff, 0x58, 0x04, num & 0xff, denPow & 0xff, 24, 8];
}

function makeChunk(tag: string, data: number[]): number[] {
  const out = [
    tag.charCodeAt(0),
    tag.charCodeAt(1),
    tag.charCodeAt(2),
    tag.charCodeAt(3),
  ];
  pushU32(out, data.length);
  for (const b of data) out.push(b);
  return out;
}

function melodicChannel(voiceIdx: number): number {
  // Skip MIDI channel 9 (1-based Channel 10 = GM Drums) so melodic tracks never trigger percussion
  const slot = voiceIdx % 15;
  return slot >= 9 ? slot + 1 : slot;
}

export interface MidiExportOptions {
  offsetMs?: number;
  velocity?: number;
  bpmOverride?: number;
}

export interface TimedMidiExportOptions {
  title?: string;
  fallbackBpm?: number;
  meterNum?: number;
  meterDen?: number;
  offsetMs?: number;
  velocity?: number;
  includeStructureMarkers?: boolean;
  includeChordMarkers?: boolean;
}

export interface TempoSegment {
  startSec: number;
  startTick: number;
  usPerQuarter: number;
}

/**
 * Converts ascending real-world beat timestamps (in seconds) into piecewise-linear
 * MIDI tempo segments at the given PPQ so Cubase's Tempo Track follows drift/swing.
 */
export function buildTempoSegmentsFromBeats(
  beatTimesSec: number[],
  ppq: number,
  fallbackBpm = 120,
  meterDen = 4
): TempoSegment[] {
  const safeBpm = Number.isFinite(fallbackBpm) && fallbackBpm > 0 ? fallbackBpm : 120;
  const fallbackUs = Math.max(200_000, Math.min(1_500_000, Math.round(60_000_000 / safeBpm)));
  const beatQuarterFrac = 4 / Math.max(1, meterDen || 4);

  const clean = beatTimesSec
    .filter((t) => Number.isFinite(t) && t >= 0)
    .sort((a, b) => a - b)
    .filter((t, i, arr) => i === 0 || t - arr[i - 1] > 0.08);

  if (clean.length < 2) {
    return [{ startSec: 0, startTick: 0, usPerQuarter: fallbackUs }];
  }

  const intervals: number[] = [];
  for (let i = 1; i < clean.length; i++) {
    const dt = clean[i] - clean[i - 1];
    if (dt > 0.08 && dt < 4.0) intervals.push(dt);
  }
  if (intervals.length === 0) {
    return [{ startSec: 0, startTick: 0, usPerQuarter: fallbackUs }];
  }
  const sortedDt = [...intervals].sort((a, b) => a - b);
  const medianDt = sortedDt[Math.floor(sortedDt.length / 2)];
  const medianUs = Math.max(
    200_000,
    Math.min(1_500_000, Math.round((medianDt * 1_000_000) / beatQuarterFrac))
  );

  const rawPoints: Array<{ startSec: number; usPerQuarter: number }> = [];

  // Preserve leading silence / pickup before beat 0 using median tempo
  if (clean[0] > 0.005) {
    rawPoints.push({ startSec: 0, usPerQuarter: medianUs });
  }

  for (let i = 0; i < clean.length - 1; i++) {
    const dt = clean[i + 1] - clean[i];
    const us = Math.max(
      200_000,
      Math.min(1_500_000, Math.round((dt * 1_000_000) / beatQuarterFrac))
    );
    const prev = rawPoints.at(-1);
    if (!prev) {
      rawPoints.push({ startSec: clean[i], usPerQuarter: us });
    } else if (Math.abs(us - prev.usPerQuarter) >= 1500) {
      rawPoints.push({ startSec: clean[i], usPerQuarter: us });
    }
  }

  if (rawPoints.length === 0) {
    return [{ startSec: 0, startTick: 0, usPerQuarter: medianUs }];
  }

  const segments: TempoSegment[] = [];
  let curTick = 0;
  for (let i = 0; i < rawPoints.length; i++) {
    const pt = rawPoints[i];
    if (i === 0) {
      segments.push({ startSec: 0, startTick: 0, usPerQuarter: pt.usPerQuarter });
      continue;
    }
    const prev = segments[segments.length - 1];
    const dt = Math.max(0, pt.startSec - prev.startSec);
    curTick += (dt * 1_000_000 * ppq) / prev.usPerQuarter;
    segments.push({
      startSec: pt.startSec,
      startTick: Math.round(curTick),
      usPerQuarter: pt.usPerQuarter,
    });
  }

  return segments;
}

export function secToTickWithSegments(
  sec: number,
  segments: TempoSegment[],
  ppq: number
): number {
  const t = Math.max(0, sec);
  let seg = segments[0];
  for (let i = 1; i < segments.length; i++) {
    if (segments[i].startSec <= t) seg = segments[i];
    else break;
  }
  const deltaSec = Math.max(0, t - seg.startSec);
  return Math.max(0, Math.round(seg.startTick + (deltaSec * 1_000_000 * ppq) / seg.usPerQuarter));
}

function writeMetaTrack(
  trackName: string,
  segments: TempoSegment[],
  meterNum: number,
  meterDen: number,
  markers: Array<{ tick: number; text: string }> = []
): number[] {
  const evs: Array<{ tick: number; order: number; bytes: number[] }> = [
    { tick: 0, order: 0, bytes: encodeMetaText(0x03, trackName) },
    { tick: 0, order: 1, bytes: encodeTimeSignature(meterNum, meterDen) },
  ];
  for (const seg of segments) {
    evs.push({ tick: seg.startTick, order: 2, bytes: encodeSetTempo(seg.usPerQuarter) });
  }
  for (const m of markers) {
    evs.push({ tick: Math.max(0, m.tick), order: 3, bytes: encodeMetaText(0x06, m.text) });
  }
  evs.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const metaData: number[] = [];
  let prevTick = 0;
  for (const ev of evs) {
    const delta = Math.max(0, ev.tick - prevTick);
    prevTick = ev.tick;
    metaData.push(...writeVlq(delta), ...ev.bytes);
  }
  metaData.push(0x00, 0xff, 0x2f, 0x00);
  return makeChunk("MTrk", metaData);
}

/**
 * Encodes a standalone Format 1 Tempo Map MIDI file (.mid) at 480 PPQ from real beat timestamps.
 */
export function encodeTempoMapMidi(
  beatTimesSec: number[],
  opts: { title?: string; fallbackBpm?: number; meterNum?: number; meterDen?: number; offsetMs?: number } = {}
): Uint8Array {
  const ppq = 480;
  const shiftSec = (opts.offsetMs || 0) / 1000;
  const shiftedBeats = beatTimesSec.map((t) => t + shiftSec).filter((t) => t >= 0);
  const segments = buildTempoSegmentsFromBeats(
    shiftedBeats,
    ppq,
    opts.fallbackBpm || 120,
    opts.meterDen || 4
  );

  const headerData: number[] = [];
  pushU16(headerData, 1);
  pushU16(headerData, 1);
  pushU16(headerData, ppq);
  const out = [
    ...makeChunk("MThd", headerData),
    ...writeMetaTrack(opts.title || "Tempo Map", segments, opts.meterNum || 4, opts.meterDen || 4),
  ];
  return new Uint8Array(out);
}

/**
 * Encodes SheetSage2 real-world timed events into a Format 1 Standard MIDI File (.mid) at 480 PPQ
 * with a piecewise-linear Tempo Track derived from `beat.lab` so notes align with the audio WAV.
 */
export function encodeTimedEventsMidi(
  timed: TimedTranscriptionEvents,
  opts: TimedMidiExportOptions = {}
): Uint8Array {
  const ppq = 480;
  const shiftSec = (opts.offsetMs || 0) / 1000;
  const velocity = Math.max(1, Math.min(127, Math.round(opts.velocity ?? 96)));
  const firstBeat = timed.beats[0];
  const meterNum = opts.meterNum || firstBeat?.meterNum || 4;
  const meterDen = opts.meterDen || firstBeat?.meterDen || 4;
  const beatTimes = timed.beats.map((b) => b.timeSec + shiftSec).filter((t) => t >= 0);
  const segments = buildTempoSegmentsFromBeats(
    beatTimes,
    ppq,
    opts.fallbackBpm || 120,
    meterDen
  );

  const markers: Array<{ tick: number; text: string }> = [];
  if (opts.includeStructureMarkers !== false) {
    for (const s of timed.structures || []) {
      const t = s.startSec + shiftSec;
      if (t >= 0 && s.label) {
        markers.push({ tick: secToTickWithSegments(t, segments, ppq), text: s.label });
      }
    }
  }
  if (opts.includeChordMarkers !== false) {
    for (const c of timed.chords || []) {
      const t = c.startSec + shiftSec;
      if (t >= 0 && c.label && c.label !== "N") {
        markers.push({ tick: secToTickWithSegments(t, segments, ppq), text: c.label });
      }
    }
  }

  // Group notes by SheetSage2 track ID
  const byTrack = new Map<number, typeof timed.notes>();
  for (const n of timed.notes) {
    const tid = Number.isFinite(n.track) ? n.track : 0;
    const arr = byTrack.get(tid) || [];
    arr.push(n);
    byTrack.set(tid, arr);
  }
  const trackEntries = Array.from(byTrack.entries()).sort((a, b) => a[0] - b[0]);
  const numTracks = 1 + Math.max(1, trackEntries.length);

  const headerData: number[] = [];
  pushU16(headerData, 1);
  pushU16(headerData, numTracks);
  pushU16(headerData, ppq);
  const out: number[] = [
    ...makeChunk("MThd", headerData),
    ...writeMetaTrack(
      opts.title ? `${opts.title} (Tempo Map)` : "Tempo Map",
      segments,
      meterNum,
      meterDen,
      markers
    ),
  ];

  const writeList = trackEntries.length ? trackEntries : [[0, []] as [number, typeof timed.notes]];
  writeList.forEach(([trackId, notes], idx) => {
    const ch = melodicChannel(idx);
    const label =
      trackId === 0
        ? "Melody (Timed)"
        : trackId === 1
          ? "Harmony / Chords (Timed)"
          : `Track ${trackId + 1} (Timed)`;
    const evs: Array<{ tick: number; order: number; bytes: number[] }> = [
      { tick: 0, order: 0, bytes: encodeMetaText(0x03, label) },
    ];
    for (const n of notes) {
      const s = n.startSec + shiftSec;
      const e = n.endSec + shiftSec;
      if (e <= 0) continue;
      const startTick = secToTickWithSegments(Math.max(0, s), segments, ppq);
      const endTick = Math.max(startTick + 15, secToTickWithSegments(Math.max(0, e), segments, ppq));
      const pitch = Math.max(0, Math.min(127, Math.round(n.midi)));
      evs.push({ tick: startTick, order: 2, bytes: [0x90 | ch, pitch, velocity] });
      evs.push({ tick: endTick, order: 1, bytes: [0x80 | ch, pitch, 0] });
    }
    evs.sort((a, b) => a.tick - b.tick || a.order - b.order);

    const trk: number[] = [];
    let prevTick = 0;
    for (const ev of evs) {
      const delta = Math.max(0, ev.tick - prevTick);
      prevTick = ev.tick;
      trk.push(...writeVlq(delta), ...ev.bytes);
    }
    trk.push(0x00, 0xff, 0x2f, 0x00);
    out.push(...makeChunk("MTrk", trk));
  });

  return new Uint8Array(out);
}

/**
 * Encodes a ParsedScore into a Format 1 Standard MIDI File (.mid) at 480 PPQ.
 */
export function encodeStandardMidi(score: ParsedScore, opts: MidiExportOptions = {}): Uint8Array {
  const ppq = 480;
  const bpm =
    opts.bpmOverride && Number.isFinite(opts.bpmOverride) && opts.bpmOverride > 0
      ? opts.bpmOverride
      : score.headers.bpm || 120;
  const usPerQuarter = Math.round(60_000_000 / bpm);
  const shiftSec = (opts.offsetMs || 0) / 1000;
  const velocity = Math.max(1, Math.min(127, Math.round(opts.velocity ?? 96)));
  const numTracks = 1 + Math.max(1, score.voices.length);

  // Header chunk: MThd (format 1, numTracks, ppq)
  const headerData: number[] = [];
  pushU16(headerData, 1);
  pushU16(headerData, numTracks);
  pushU16(headerData, ppq);
  const out: number[] = [
    ...makeChunk("MThd", headerData),
    ...writeMetaTrack(
      score.headers.title || "Tempo & Time Sig",
      [{ startSec: 0, startTick: 0, usPerQuarter }],
      score.headers.meterNum,
      score.headers.meterDen
    ),
  ];

  const voicesToWrite = score.voices.length
    ? score.voices
    : [{ index: 0, name: "Track 1", bars: [], notes: score.notes }];

  const secToTick = (sec: number) => Math.max(0, Math.round((sec * bpm * ppq) / 60));

  voicesToWrite.forEach((voice, vIdx) => {
    const channel = melodicChannel(vIdx);
    const evs: Array<{ tick: number; order: number; bytes: number[] }> = [
      { tick: 0, order: 0, bytes: encodeMetaText(0x03, voice.name || `Voice ${vIdx + 1}`) },
    ];
    for (const note of voice.notes) {
      const startSec = note.startSec + shiftSec;
      const endSec = note.startSec + note.durationSec + shiftSec;
      if (endSec <= 0) continue;
      const startTick = secToTick(Math.max(0, startSec));
      const endTick = Math.max(startTick + 15, secToTick(Math.max(0, endSec)));
      const pitch = Math.max(0, Math.min(127, Math.round(note.midi)));
      evs.push({ tick: startTick, order: 2, bytes: [0x90 | channel, pitch, velocity] });
      evs.push({ tick: endTick, order: 1, bytes: [0x80 | channel, pitch, 0] });
    }
    evs.sort((a, b) => a.tick - b.tick || a.order - b.order);

    const trk: number[] = [];
    let prevTick = 0;
    for (const ev of evs) {
      const delta = Math.max(0, ev.tick - prevTick);
      prevTick = ev.tick;
      trk.push(...writeVlq(delta), ...ev.bytes);
    }
    trk.push(0x00, 0xff, 0x2f, 0x00);
    out.push(...makeChunk("MTrk", trk));
  });

  return new Uint8Array(out);
}

const STEP_ALTER: Array<{ step: string; alter: number }> = [
  { step: "C", alter: 0 },
  { step: "C", alter: 1 },
  { step: "D", alter: 0 },
  { step: "D", alter: 1 },
  { step: "E", alter: 0 },
  { step: "F", alter: 0 },
  { step: "F", alter: 1 },
  { step: "G", alter: 0 },
  { step: "G", alter: 1 },
  { step: "A", alter: 0 },
  { step: "A", alter: 1 },
  { step: "B", alter: 0 },
];

const DURATION_TYPES: Array<{ units: number; type: string }> = [
  { units: 16, type: "whole" },
  { units: 8, type: "half" },
  { units: 4, type: "quarter" },
  { units: 2, type: "eighth" },
  { units: 1, type: "16th" },
];

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Encodes a ParsedScore into a valid MusicXML 4.0 <score-partwise> document.
 */
export function encodeMusicXml(score: ParsedScore): string {
  const divisions = 4; // 4 divisions per quarter note (16th-note resolution)
  const bpm = score.headers.bpm || 120;
  const voices = score.voices.length
    ? score.voices
    : [{ index: 0, name: "Melody", bars: [], notes: score.notes }];

  const partsList = voices
    .map(
      (v, idx) =>
        `    <score-part id="P${idx + 1}"><part-name>${escapeXml(v.name)}</part-name></score-part>`
    )
    .join("\n");

  const secToDivs = (sec: number) => Math.max(1, Math.round((sec * bpm * divisions) / 60));

  const partsXml = voices
    .map((voice, idx) => {
      const byBar = new Map<number, typeof voice.notes>();
      for (const n of voice.notes) {
        const arr = byBar.get(n.barIndex) || [];
        arr.push(n);
        byBar.set(n.barIndex, arr);
      }
      const maxBar = Math.max(score.totalBars || 1, ...Array.from(byBar.keys()), 1);
      const measures: string[] = [];

      for (let b = 1; b <= maxBar; b++) {
        const notes = (byBar.get(b) || []).sort((a, b2) => a.startSec - b2.startSec);
        const attr =
          b === 1
            ? `      <attributes>
        <divisions>${divisions}</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>${score.headers.meterNum}</beats><beat-type>${score.headers.meterDen}</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <sound tempo="${Math.round(bpm)}"/>\n`
            : "";

        let noteXml = "";
        if (notes.length === 0) {
          const barDivs = Math.max(1, Math.round((score.headers.meterNum * 4 * divisions) / score.headers.meterDen));
          noteXml = `      <note><rest/><duration>${barDivs}</duration><type>whole</type></note>\n`;
        } else {
          let prevStart = -1;
          for (const n of notes) {
            const m = Math.max(0, Math.min(127, Math.round(n.midi)));
            const oct = Math.floor(m / 12) - 1;
            const info = STEP_ALTER[((m % 12) + 12) % 12];
            const durDivs = secToDivs(n.durationSec);
            const matchedType =
              DURATION_TYPES.find((d) => durDivs >= d.units)?.type ?? "16th";
            const isChord = Math.abs(n.startSec - prevStart) < 0.015;
            prevStart = n.startSec;

            noteXml += `      <note>\n`;
            if (isChord) noteXml += `        <chord/>\n`;
            noteXml += `        <pitch><step>${info.step}</step>${info.alter ? `<alter>${info.alter}</alter>` : ""}<octave>${oct}</octave></pitch>\n`;
            noteXml += `        <duration>${durDivs}</duration>\n`;
            noteXml += `        <type>${matchedType}</type>\n`;
            noteXml += `      </note>\n`;
          }
        }
        measures.push(`    <measure number="${b}">\n${attr}${noteXml}    </measure>`);
      }

      return `  <part id="P${idx + 1}">\n${measures.join("\n")}\n  </part>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
  <work><work-title>${escapeXml(score.headers.title)}</work-title></work>
  <part-list>
${partsList}
  </part-list>
${partsXml}
</score-partwise>
`;
}

export function exportAbcBlob(abc: string): Blob {
  return new Blob([abc], { type: "text/vnd.abc;charset=utf-8" });
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
