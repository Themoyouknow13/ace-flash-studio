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

/**
 * Encodes a ParsedScore into a Format 1 Standard MIDI File (.mid) at 480 PPQ.
 */
export function encodeStandardMidi(score: ParsedScore): Uint8Array {
  const ppq = 480;
  const bpm = score.headers.bpm || 120;
  const usPerQuarter = Math.round(60_000_000 / bpm);
  const numTracks = 1 + Math.max(1, score.voices.length);

  // Header chunk: MThd (format 1, numTracks, ppq)
  const headerData: number[] = [];
  pushU16(headerData, 1);
  pushU16(headerData, numTracks);
  pushU16(headerData, ppq);
  const out: number[] = makeChunk("MThd", headerData);

  // Track 0: Tempo + Time Signature meta events
  const metaData: number[] = [
    // Set Tempo: 00 FF 51 03 tt tt tt
    0x00,
    0xff,
    0x51,
    0x03,
    (usPerQuarter >> 16) & 0xff,
    (usPerQuarter >> 8) & 0xff,
    usPerQuarter & 0xff,
    // Time Signature: 00 FF 58 04 nn dd 24 08
    0x00,
    0xff,
    0x58,
    0x04,
    score.headers.meterNum & 0xff,
    Math.round(Math.log2(score.headers.meterDen || 4)) & 0xff,
    24,
    8,
    // End of Track
    0x00,
    0xff,
    0x2f,
    0x00,
  ];
  out.push(...makeChunk("MTrk", metaData));

  const voicesToWrite = score.voices.length
    ? score.voices
    : [{ index: 0, name: "Track 1", bars: [], notes: score.notes }];

  const secToTick = (sec: number) => Math.max(0, Math.round((sec * bpm * ppq) / 60));

  voicesToWrite.forEach((voice, vIdx) => {
    const channel = vIdx % 16;
    const evs: Array<{ tick: number; bytes: number[] }> = [];
    for (const note of voice.notes) {
      const startTick = secToTick(note.startSec);
      const endTick = Math.max(startTick + 15, secToTick(note.startSec + note.durationSec));
      const pitch = Math.max(0, Math.min(127, Math.round(note.midi)));
      evs.push({ tick: startTick, bytes: [0x90 | channel, pitch, 96] });
      evs.push({ tick: endTick, bytes: [0x80 | channel, pitch, 0] });
    }
    evs.sort((a, b) => a.tick - b.tick || (a.bytes[0] & 0xf0) - (b.bytes[0] & 0xf0));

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
