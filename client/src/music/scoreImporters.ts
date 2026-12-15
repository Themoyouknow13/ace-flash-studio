import { quantizeAndConvertToAbc, type RecordedNoteEvent } from "./midiController.ts";

const KEY_FROM_FIFTHS_MAJOR = [
  "Cb",
  "Gb",
  "Db",
  "Ab",
  "Eb",
  "Bb",
  "F",
  "C",
  "G",
  "D",
  "A",
  "E",
  "B",
  "F#",
  "C#",
];
const KEY_FROM_FIFTHS_MINOR = [
  "Abm",
  "Ebm",
  "Bbm",
  "Fm",
  "Cm",
  "Gm",
  "Dm",
  "Am",
  "Em",
  "Bm",
  "F#m",
  "C#m",
  "G#m",
  "D#m",
  "A#m",
];

function fifthsToAbcKey(fifths: number, isMinor: boolean): string {
  const idx = Math.max(0, Math.min(14, fifths + 7));
  return isMinor ? KEY_FROM_FIFTHS_MINOR[idx] : KEY_FROM_FIFTHS_MAJOR[idx];
}

function readU32BE(bytes: Uint8Array, pos: number): number {
  return (
    ((bytes[pos] << 24) >>> 0) |
    (bytes[pos + 1] << 16) |
    (bytes[pos + 2] << 8) |
    bytes[pos + 3]
  );
}

function readU16BE(bytes: Uint8Array, pos: number): number {
  return (bytes[pos] << 8) | bytes[pos + 1];
}

function readVlq(bytes: Uint8Array, state: { pos: number }, end: number): number {
  let value = 0;
  for (let i = 0; i < 4 && state.pos < end; i++) {
    const b = bytes[state.pos++];
    value = (value << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) break;
  }
  return value;
}

/**
 * Parses a Standard MIDI File (.mid, Format 0 or 1) into quantized ABC notation
 * suitable for ACE Flash Studio's Score & MIDI / Cover engines.
 */
export function importMidiToAbc(bytes: Uint8Array, fallbackTitle = "Imported MIDI"): string {
  if (bytes.length < 14) {
    throw new Error("MIDI file is too small or corrupted.");
  }
  const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (tag !== "MThd") {
    throw new Error("Invalid MIDI header (missing MThd).");
  }
  const headerLen = readU32BE(bytes, 4);
  const numTracks = readU16BE(bytes, 10);
  const division = readU16BE(bytes, 12);
  if (division & 0x8000) {
    throw new Error("SMPTE timecode MIDI files are not supported (use PPQ ticks).");
  }
  const ppq = Math.max(24, division);

  let pos = 8 + headerLen;
  let bpm = 120;
  let hasTempo = false;
  let timeSig = "4/4";
  let key = "C";
  let title = "";

  interface RawMidiNote {
    channel: number;
    midi: number;
    startTick: number;
    endTick: number;
    velocity: number;
  }
  const rawNotes: RawMidiNote[] = [];

  for (let t = 0; t < numTracks && pos + 8 <= bytes.length; t++) {
    const trkTag = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
    const trkLen = readU32BE(bytes, pos + 4);
    pos += 8;
    const trkEnd = Math.min(bytes.length, pos + trkLen);
    if (trkTag !== "MTrk") {
      pos = trkEnd;
      continue;
    }

    const st = { pos };
    let tick = 0;
    let runningStatus = 0;
    const active = new Map<string, { startTick: number; velocity: number }>();

    while (st.pos < trkEnd) {
      const delta = readVlq(bytes, st, trkEnd);
      tick += delta;
      if (st.pos >= trkEnd) break;

      let status = bytes[st.pos];
      if (status < 0x80) {
        status = runningStatus;
      } else {
        st.pos++;
        if (status < 0xf0) runningStatus = status;
      }

      if (status === 0xff) {
        // Meta event
        if (st.pos >= trkEnd) break;
        const metaType = bytes[st.pos++];
        const len = readVlq(bytes, st, trkEnd);
        const dataStart = st.pos;
        const dataEnd = Math.min(trkEnd, dataStart + len);

        if (metaType === 0x51 && len >= 3 && !hasTempo) {
          const usPerQ =
            (bytes[dataStart] << 16) | (bytes[dataStart + 1] << 8) | bytes[dataStart + 2];
          if (usPerQ > 0) {
            bpm = Math.max(40, Math.min(260, Math.round((60_000_000 / usPerQ) * 10) / 10));
            hasTempo = true;
          }
        } else if (metaType === 0x58 && len >= 2) {
          const nn = bytes[dataStart];
          const dd = 1 << bytes[dataStart + 1];
          if (nn > 0 && dd > 0) timeSig = `${nn}/${dd}`;
        } else if (metaType === 0x59 && len >= 2) {
          const sfRaw = bytes[dataStart];
          const sf = sfRaw > 127 ? sfRaw - 256 : sfRaw;
          const mi = bytes[dataStart + 1];
          key = fifthsToAbcKey(sf, mi === 1);
        } else if (metaType === 0x03 && len > 0 && !title) {
          const text = new TextDecoder("utf-8", { fatal: false })
            .decode(bytes.slice(dataStart, dataEnd))
            .replace(/[\r\n]/g, " ")
            .trim();
          if (text && !/^tempo|meta/i.test(text)) title = text;
        }
        st.pos = dataEnd;
        continue;
      }

      if (status === 0xf0 || status === 0xf7) {
        const len = readVlq(bytes, st, trkEnd);
        st.pos = Math.min(trkEnd, st.pos + len);
        continue;
      }

      const cmd = status & 0xf0;
      const channel = status & 0x0f;
      if (cmd === 0xc0 || cmd === 0xd0) {
        st.pos = Math.min(trkEnd, st.pos + 1);
        continue;
      }

      if (st.pos + 1 >= trkEnd) break;
      const d1 = bytes[st.pos++];
      const d2 = bytes[st.pos++];

      if (cmd === 0x90 && d2 > 0) {
        const k = `${channel}:${d1}`;
        active.set(k, { startTick: tick, velocity: d2 / 127 });
      } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
        const k = `${channel}:${d1}`;
        const prev = active.get(k);
        if (prev) {
          active.delete(k);
          rawNotes.push({
            channel,
            midi: d1,
            startTick: prev.startTick,
            endTick: Math.max(prev.startTick + Math.round(ppq / 8), tick),
            velocity: prev.velocity,
          });
        }
      }
    }

    for (const [k, prev] of active.entries()) {
      const [chStr, midiStr] = k.split(":");
      rawNotes.push({
        channel: Number(chStr),
        midi: Number(midiStr),
        startTick: prev.startTick,
        endTick: Math.max(prev.startTick + Math.round(ppq / 4), tick),
        velocity: prev.velocity,
      });
    }

    pos = trkEnd;
  }

  const melodicNotes = rawNotes.filter((n) => n.channel !== 9);
  const chosen = melodicNotes.length > 0 ? melodicNotes : rawNotes;
  const msPerTick = 60_000 / (bpm * ppq);

  const events: RecordedNoteEvent[] = chosen.map((n) => ({
    midi: n.midi,
    startMs: n.startTick * msPerTick,
    endMs: n.endTick * msPerTick,
    velocity: n.velocity,
  }));

  return quantizeAndConvertToAbc(events, {
    bpm,
    timeSig: timeSig === "3/4" || timeSig === "6/8" ? timeSig : "4/4",
    key,
    quantizeDiv: 16,
    title: title || fallbackTitle,
  });
}

const STEP_TO_SEMITONE: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

function readTagText(block: string, tag: string): string | null {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? m[1].trim() : null;
}

/**
 * Parses a MusicXML (.musicxml / .xml) score-partwise document into ABC notation.
 * Implemented without DOMParser so it works identically in Node tests and the browser.
 */
export function importMusicXmlToAbc(xmlText: string, fallbackTitle = "Imported MusicXML"): string {
  if (!/<score-partwise|<measure/i.test(xmlText)) {
    throw new Error("Invalid MusicXML document (missing <score-partwise> or <measure>).");
  }

  const title = readTagText(xmlText, "work-title") || readTagText(xmlText, "movement-title") || fallbackTitle;
  const divStr = readTagText(xmlText, "divisions");
  const divisions = Math.max(1, Number(divStr) || 4);
  const fifths = Number(readTagText(xmlText, "fifths") || 0);
  const mode = (readTagText(xmlText, "mode") || "major").toLowerCase();
  const key = fifthsToAbcKey(Number.isFinite(fifths) ? fifths : 0, mode === "minor");

  const beats = Number(readTagText(xmlText, "beats") || 4);
  const beatType = Number(readTagText(xmlText, "beat-type") || 4);
  const rawSig = `${beats}/${beatType}`;
  const timeSig = rawSig === "3/4" || rawSig === "6/8" ? rawSig : "4/4";

  const tempoAttrMatch = xmlText.match(/<sound[^>]*\btempo\s*=\s*["'](\d+(?:\.\d+)?)["']/i);
  const bpm = tempoAttrMatch
    ? Math.max(40, Math.min(260, Number(tempoAttrMatch[1])))
    : 120;

  const quarterMs = 60_000 / bpm;
  const divMs = quarterMs / divisions;

  // Use the first <part> if multiple parts exist so lead/melody stays clean
  const partMatch = xmlText.match(/<part\b[^>]*>([\s\S]*?)<\/part>/i);
  const partBody = partMatch ? partMatch[1] : xmlText;

  const events: RecordedNoteEvent[] = [];
  let cursorDivs = 0;
  let lastNoteStartDivs = 0;

  const tokenRe = /<(note|backup|forward)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(partBody)) !== null) {
    const kind = m[1].toLowerCase();
    const body = m[2];
    const dur = Math.max(0, Number(readTagText(body, "duration") || 0));

    if (kind === "backup") {
      cursorDivs = Math.max(0, cursorDivs - dur);
      continue;
    }
    if (kind === "forward") {
      cursorDivs += dur;
      continue;
    }

    const isChord = /<chord\s*\/?>/i.test(body);
    const isRest = /<rest\s*\/?>/i.test(body);
    const startDivs = isChord ? lastNoteStartDivs : cursorDivs;

    if (!isRest) {
      const step = (readTagText(body, "step") || "C").toUpperCase();
      const alter = Number(readTagText(body, "alter") || 0);
      const octave = Number(readTagText(body, "octave") || 4);
      const basePc = STEP_TO_SEMITONE[step];
      if (basePc !== undefined) {
        const midi = Math.max(24, Math.min(108, (octave + 1) * 12 + basePc + alter));
        const durSafe = Math.max(1, dur || 1);
        events.push({
          midi,
          startMs: startDivs * divMs,
          endMs: (startDivs + durSafe) * divMs,
          velocity: 0.8,
        });
      }
    }

    if (!isChord) {
      lastNoteStartDivs = cursorDivs;
      cursorDivs += dur;
    }
  }

  return quantizeAndConvertToAbc(events, {
    bpm,
    timeSig,
    key,
    quantizeDiv: 16,
    title,
  });
}
