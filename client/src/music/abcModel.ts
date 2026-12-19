import abcjs from "abcjs";

export interface ParsedBar {
  index: number; // 1-based bar number
  startSec: number;
  endSec: number;
  charEnd: number;
}

export interface ParsedNote {
  id: string;
  voice: number;
  midi: number;
  startSec: number;
  durationSec: number;
  barIndex: number;
  charStart: number;
  charEnd: number;
  name: string;
}

export interface ParsedChord {
  text: string;
  startSec: number;
  barIndex: number;
}

export interface ParsedVoice {
  index: number;
  name: string;
  bars: ParsedBar[];
  notes: ParsedNote[];
}

export interface ParsedScore {
  source: string;
  headers: {
    title: string;
    meter: string;
    meterNum: number;
    meterDen: number;
    unitLength: number;
    bpm: number;
    key: string;
  };
  voices: ParsedVoice[];
  notes: ParsedNote[];
  chords: ParsedChord[];
  totalBars: number;
  totalSeconds: number;
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const ABC_PITCH_TOKENS = ["=C", "^C", "=D", "^D", "=E", "=F", "^F", "=G", "^G", "=A", "^A", "=B"];
const NOTE_TOKEN_RE = /^([_^=]*)([A-Ga-g])([,']*)(\d*\/?\d*)/;

export function midiToNoteName(midi: number): string {
  const m = Math.max(0, Math.min(127, Math.round(midi)));
  const octave = Math.floor(m / 12) - 1;
  return `${NOTE_NAMES[m % 12]}${octave}`;
}

export function midiToAbcPitch(midi: number, preferFlats = false): string {
  const m = Math.max(24, Math.min(108, Math.round(midi)));
  const octave = Math.floor(m / 12) - 5; // MIDI 60 (C4) => octave 0 ("C")
  const pc = ((m % 12) + 12) % 12;
  const flatTokens = ["=C", "_D", "=D", "_E", "=E", "=F", "_G", "=G", "_A", "=A", "_B", "=B"];
  const token = (preferFlats ? flatTokens : ABC_PITCH_TOKENS)[pc];
  const acc = token[0] === "=" ? "" : token[0];
  const letter = token[1];
  if (octave <= 0) {
    return acc + letter + ",".repeat(-octave);
  }
  return acc + letter.toLowerCase() + "'".repeat(octave - 1);
}

export function formatAbcDuration(units: number): string {
  const sixtyFourths = Math.max(1, Math.round(units * 64));
  const denom = 64;
  if (sixtyFourths === denom) return "";
  if (sixtyFourths % denom === 0) return String(sixtyFourths / denom);
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const g = gcd(sixtyFourths, denom);
  const num = sixtyFourths / g;
  const den = denom / g;
  return `${num === 1 ? "" : num}/${den}`;
}

export function parseAbcHeaders(source: string) {
  const titleMatch = source.match(/^T:\s*(.+)$/m);
  const meterMatch = source.match(/^M:\s*(\d+)\/(\d+)\s*$/m);
  const unitMatch = source.match(/^L:\s*(\d+)\/(\d+)\s*$/m);
  const tempoMatch = source.match(/^Q:\s*(?:(\d+)\/(\d+)\s*=\s*)?(\d+(?:\.\d+)?)\s*$/m);
  const keyMatch = source.match(/^K:\s*([^\r\n%]+)/m);

  const meterNum = meterMatch ? Number(meterMatch[1]) : 4;
  const meterDen = meterMatch ? Number(meterMatch[2]) : 4;
  const unitLength = unitMatch ? Number(unitMatch[1]) / Number(unitMatch[2]) : 1 / 8;

  let bpm = 120;
  if (tempoMatch) {
    const qNum = tempoMatch[1] ? Number(tempoMatch[1]) : 1;
    const qDen = tempoMatch[2] ? Number(tempoMatch[2]) : 4;
    const rawVal = Number(tempoMatch[3]);
    bpm = Math.round(rawVal * 4 * (qNum / qDen) * 10) / 10;
  }

  return {
    title: titleMatch?.[1]?.trim() || "Untitled Score",
    meter: `${meterNum}/${meterDen}`,
    meterNum,
    meterDen,
    unitLength,
    bpm: Number.isFinite(bpm) && bpm > 0 ? bpm : 120,
    key: keyMatch?.[1]?.trim() || "C",
  };
}

export function parseAbcScore(source: string, closed = true): ParsedScore | null {
  if (!source || !/^K:/m.test(source)) return null;
  const parsed = abcjs.parseOnly(source);
  const tune = parsed?.[0];
  if (!tune) return null;

  const headers = parseAbcHeaders(source);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sound = (tune as any).setUpAudio ? (tune as any).setUpAudio({}) : null;
  const rawAudioTempo = Number(sound?.tempo);
  const effectiveBpm =
    Number.isFinite(rawAudioTempo) && rawAudioTempo > 0
      ? rawAudioTempo
      : headers.bpm || 120;
  headers.bpm = effectiveBpm;
  const scale = 240 / effectiveBpm;

  // Extract bar boundaries and char offsets per voice from tune.lines
  interface RawElemInfo {
    charStart: number;
    charEnd: number;
    timeUnits: number;
  }

  const voiceLayouts = new Map<
    number,
    { bars: ParsedBar[]; noteOffsets: RawElemInfo[]; chords: ParsedChord[] }
  >();
  const ensureVoiceLayout = (vIdx: number) => {
    let v = voiceLayouts.get(vIdx);
    if (!v) {
      v = { bars: [], noteOffsets: [], chords: [] };
      voiceLayouts.set(vIdx, v);
    }
    return v;
  };

  const voiceCursors = new Map<number, { time: number; barStartSec: number; barNum: number }>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const line of (tune.lines as any[]) || []) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const staffs = (line.staff as any[]) || [];
    staffs.forEach((staff, sIdx) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const vs = (staff.voices as any[]) || [];
      vs.forEach((elems, vIdx) => {
        const keyIdx = staffs.length > 1 ? sIdx * 10 + vIdx : vIdx;
        const layout = ensureVoiceLayout(keyIdx);
        let cur = voiceCursors.get(keyIdx);
        if (!cur) {
          cur = { time: 0, barStartSec: 0, barNum: 1 };
          voiceCursors.set(keyIdx, cur);
        }

        for (const el of elems || []) {
          if (el.el_type === "note") {
            if (Array.isArray(el.chord)) {
              for (const ch of el.chord) {
                if (ch?.name) {
                  layout.chords.push({
                    text: String(ch.name),
                    startSec: cur.time * scale,
                    barIndex: cur.barNum,
                  });
                }
              }
            }
            if (Array.isArray(el.pitches) && el.pitches.length > 0) {
              layout.noteOffsets.push({
                charStart: Number(el.startChar ?? 0),
                charEnd: Number(el.endChar ?? 0),
                timeUnits: cur.time,
              });
            }
            cur.time += Number(el.duration || 0);
          } else if (el.el_type === "bar") {
            const endSec = cur.time * scale;
            if (endSec > cur.barStartSec + 1e-6 && Number(el.endChar ?? 0) > 0) {
              layout.bars.push({
                index: cur.barNum,
                startSec: cur.barStartSec,
                endSec,
                charEnd: Number(el.endChar),
              });
              cur.barStartSec = endSec;
              cur.barNum++;
            }
          }
        }
      });
    });
  }

  // Build tracks from sound.tracks
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tracks: any[][] = sound?.tracks || [];
  const voices: ParsedVoice[] = [];
  const allNotes: ParsedNote[] = [];
  const allChords: ParsedChord[] = [];
  const layoutEntries = Array.from(voiceLayouts.values());

  tracks.forEach((track, tIdx) => {
    const layout = layoutEntries[tIdx] || { bars: [], noteOffsets: [], chords: [] };
    for (const ch of layout.chords) allChords.push(ch);

    const bars = layout.bars;
    const audioNotes = track.filter((ev) => ev.cmd === "note");
    const voiceNotes: ParsedNote[] = [];

    audioNotes.forEach((ev, nIdx) => {
      const startSec = Number(ev.start || 0) * scale;
      const durationSec = Math.max(0.03, Number(ev.duration || 0.125) * scale);
      const midi = Number(ev.pitch ?? 60);

      // Find bar index
      let barIndex = 1;
      for (const b of bars) {
        if (startSec >= b.startSec - 1e-4 && startSec < b.endSec - 1e-4) {
          barIndex = b.index;
          break;
        }
        if (startSec >= b.endSec - 1e-4) {
          barIndex = b.index + 1;
        }
      }

      // Match nearest source offset by start units
      let charStart = 0;
      let charEnd = 0;
      if (layout.noteOffsets.length > 0) {
        const targetUnits = Number(ev.start || 0);
        let best = layout.noteOffsets[0];
        let bestDist = Math.abs(best.timeUnits - targetUnits);
        for (const off of layout.noteOffsets) {
          const d = Math.abs(off.timeUnits - targetUnits);
          if (d < bestDist) {
            best = off;
            bestDist = d;
          }
        }
        if (bestDist < 0.05) {
          charStart = best.charStart;
          charEnd = best.charEnd;
        }
      }

      const note: ParsedNote = {
        id: `v${tIdx}-n${nIdx}`,
        voice: tIdx,
        midi,
        startSec,
        durationSec,
        barIndex,
        charStart,
        charEnd,
        name: midiToNoteName(midi),
      };
      voiceNotes.push(note);
      allNotes.push(note);
    });

    if (voiceNotes.length > 0 || bars.length > 0) {
      voices.push({
        index: tIdx,
        name: tIdx === 0 ? "Lead / Melody" : `Voice ${tIdx + 1}`,
        bars,
        notes: voiceNotes,
      });
    }
  });

  const totalBars = voices.length
    ? Math.max(...voices.map((v) => v.bars.length), 0)
    : 0;
  const maxNoteEnd = allNotes.reduce((m, n) => Math.max(m, n.startSec + n.durationSec), 0);
  const totalSeconds = closed
    ? Math.max(maxNoteEnd, (sound?.totalDuration || 0) * scale)
    : voices.length && totalBars > 0
      ? Math.max(...voices.map((v) => v.bars.at(-1)?.endSec || 0))
      : maxNoteEnd;

  return {
    source,
    headers,
    voices,
    notes: allNotes.sort((a, b) => a.startSec - b.startSec),
    chords: allChords.sort((a, b) => a.startSec - b.startSec),
    totalBars,
    totalSeconds,
  };
}

/**
 * Replaces the pitch of a single ABC note token at [charStart, charEnd] while
 * keeping any chord annotations, ties, or rhythmic length intact.
 */
export function updateNotePitchInAbc(
  source: string,
  charStart: number,
  charEnd: number,
  newMidi: number
): string {
  if (charStart < 0 || charEnd <= charStart || charEnd > source.length) return source;
  const slice = source.slice(charStart, charEnd);
  // Skip leading quoted chord like "Cmaj7" or grace/whitespace
  const prefixMatch = slice.match(/^((?:"[^"]*"|\s)*)(.*)$/s);
  const lead = prefixMatch?.[1] ?? "";
  const body = prefixMatch?.[2] ?? slice;
  const m = body.match(NOTE_TOKEN_RE);
  if (!m) return source;
  const durPart = m[4] ?? "";
  const rest = body.slice(m[0].length);
  const newPitch = midiToAbcPitch(newMidi);
  const updated = `${lead}${newPitch}${durPart}${rest}`;
  return source.slice(0, charStart) + updated + source.slice(charEnd);
}

/**
 * Transposes every note token and K: header in an ABC score by `semitones`.
 */
export function transposeAbc(source: string, semitones: number): string {
  if (!semitones) return source;
  const parsed = parseAbcScore(source, true);
  if (!parsed) return source;

  // Replace note offsets from end -> start so positions don't shift
  const seenOffsets = new Set<string>();
  const edits: Array<{ start: number; end: number; newMidi: number }> = [];
  for (const n of parsed.notes) {
    if (n.charEnd <= n.charStart) continue;
    const key = `${n.charStart}:${n.charEnd}`;
    if (seenOffsets.has(key)) continue;
    seenOffsets.add(key);
    edits.push({
      start: n.charStart,
      end: n.charEnd,
      newMidi: Math.max(24, Math.min(108, n.midi + semitones)),
    });
  }
  edits.sort((a, b) => b.start - a.start);

  let out = source;
  for (const e of edits) {
    out = updateNotePitchInAbc(out, e.start, e.end, e.newMidi);
  }
  return out;
}

/**
 * Extracts a valid ABC prefix ending right after `barIndex` (1-based) so
 * POST /api/sessions/{id}/retake with { abc_prefix } can continue from bar N.
 */
export function extractAbcPrefixThroughBar(source: string, barIndex: number): string {
  const parsed = parseAbcScore(source, true);
  if (!parsed || parsed.voices.length === 0 || barIndex < 1) return source;

  const lines = source.split(/\r?\n/);
  const kLineIdx = lines.findIndex((l) => /^K:/i.test(l.trim()));
  if (kLineIdx === -1) return source;

  // Single-voice fast path using bar charEnd directly
  if (parsed.voices.length === 1) {
    const bars = parsed.voices[0].bars;
    const bar = bars.find((b) => b.index === barIndex) ?? bars[Math.min(barIndex - 1, bars.length - 1)];
    if (!bar) return source;
    let slice = source.slice(0, bar.charEnd).trimEnd();
    if (!slice.endsWith("|") && !slice.endsWith("|]")) slice += "|";
    return slice;
  }

  // Multi-voice: slice each voice block by counting barlines '|' up to barIndex
  const headerLines = lines.slice(0, kLineIdx + 1);
  const bodyLines = lines.slice(kLineIdx + 1);
  const outLines = [...headerLines];

  let currentVoiceHeader: string | null = null;
  let barsSeenInVoice = 0;

  for (const line of bodyLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^V:/i.test(trimmed)) {
      currentVoiceHeader = line;
      barsSeenInVoice = 0;
      outLines.push(line);
      continue;
    }
    if (/^[A-Za-z]:/.test(trimmed) || trimmed.startsWith("%")) {
      if (barsSeenInVoice < barIndex) outLines.push(line);
      continue;
    }
    if (barsSeenInVoice >= barIndex) continue;

    // Count barlines ignoring quoted chords
    let cutAt = line.length;
    let inQuote = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') inQuote = !inQuote;
      if (!inQuote && ch === "|") {
        // Check adjacent bar chars like ||, |], |:
        let j = i + 1;
        while (j < line.length && (line[j] === "|" || line[j] === "]" || line[j] === ":")) j++;
        // Ignore leading barline at very start of voice
        const before = line.slice(0, i).replace(/\[V:[^\]]+\]/g, "").trim();
        if (before.length > 0 || barsSeenInVoice > 0) {
          barsSeenInVoice++;
          if (barsSeenInVoice >= barIndex) {
            cutAt = j;
            break;
          }
        }
        i = j - 1;
      }
    }
    outLines.push(line.slice(0, cutAt).trimEnd());
    void currentVoiceHeader;
  }

  return outLines.join("\n").trim();
}

/**
 * Updates (or inserts) Q:1/4=<bpm> in an ABC score without altering note durations.
 */
export function scaleAbcTempo(source: string, targetBpm: number): string {
  const bpm = Math.max(30, Math.min(280, Math.round(targetBpm * 10) / 10));
  const bpmLabel = Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1);
  if (/^Q:/m.test(source)) {
    return source.replace(/^Q:.*$/m, `Q:1/4=${bpmLabel}`);
  }
  if (/^K:/m.test(source)) {
    return source.replace(/^K:/m, `Q:1/4=${bpmLabel}\nK:`);
  }
  return `Q:1/4=${bpmLabel}\n${source}`;
}

/**
 * Strips quoted chord symbols (e.g. "Cmaj7") from an ABC tune body so ACE Flash
 * can freely reharmonize the melody in a new style.
 */
export function stripAbcChords(source: string): string {
  const lines = source.split(/\r?\n/);
  const kIdx = lines.findIndex((l) => /^K:/i.test(l.trim()));
  if (kIdx === -1) return source;
  const header = lines.slice(0, kIdx + 1);
  const body = lines.slice(kIdx + 1).map((line) => {
    const trimmed = line.trim();
    if (!trimmed || /^[A-Za-z]:/.test(trimmed) || trimmed.startsWith("%")) return line;
    return line.replace(/"[^"]*"/g, "").replace(/[ \t]{2,}/g, " ");
  });
  return [...header, ...body].join("\n");
}

/**
 * Deletes a single note token span from ABC notation cleanly.
 */
export function deleteNoteInAbc(source: string, charStart: number, charEnd: number): string {
  if (charStart < 0 || charEnd <= charStart || charEnd > source.length) return source;
  const before = source.slice(0, charStart);
  const after = source.slice(charEnd);
  return `${before}${after}`.replace(/[ \t]{2,}/g, " ");
}

/**
 * Changes the rhythmic duration suffix of an existing ABC note token.
 */
export function updateNoteDurationInAbc(
  source: string,
  charStart: number,
  charEnd: number,
  durationUnits: number
): string {
  if (charStart < 0 || charEnd <= charStart || charEnd > source.length) return source;
  const token = source.slice(charStart, charEnd);
  const m = token.match(NOTE_TOKEN_RE);
  if (!m) return source;
  const [, acc, letter, oct] = m;
  const nextDur = formatAbcDuration(durationUnits);
  return `${source.slice(0, charStart)}${acc}${letter}${oct}${nextDur}${source.slice(charEnd)}`;
}

/**
 * Appends a quantized note token into the requested bar (or end of ABC body) for piano-roll drawing.
 */
export function insertNoteInAbc(
  source: string,
  midi: number,
  durationUnits = 1,
  barIndex?: number
): string {
  const token = `${midiToAbcPitch(midi)}${formatAbcDuration(durationUnits)}`;
  const parsed = parseAbcScore(source, true);
  if (parsed && barIndex && parsed.voices[0]?.bars.length) {
    const bar = parsed.voices[0].bars.find((b) => b.index === barIndex);
    if (bar && bar.charEnd > 0 && bar.charEnd <= source.length) {
      // Insert just before the barline '|'
      const slice = source.slice(0, bar.charEnd);
      const barPos = slice.lastIndexOf("|");
      if (barPos >= 0) {
        return `${source.slice(0, barPos).trimEnd()} ${token} ${source.slice(barPos)}`;
      }
    }
  }
  const trimmed = source.trimEnd();
  if (trimmed.endsWith("|]")) {
    return `${trimmed.slice(0, -2).trimEnd()} ${token} |]`;
  }
  if (trimmed.endsWith("|")) {
    return `${trimmed.slice(0, -1).trimEnd()} ${token} |`;
  }
  return `${trimmed} ${token} |]`;
}
