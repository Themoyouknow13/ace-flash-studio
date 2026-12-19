export interface GuitarChordShape {
  name: string;
  /** 6 strings E A D G B e: -1 = muted (x), 0 = open, >0 = fret */
  frets: [number, number, number, number, number, number];
  baseFret: number;
}

const NOTE_SEMITONES: Record<string, number> = {
  C: 0,
  "B#": 0,
  "C#": 1,
  Db: 1,
  D: 2,
  "D#": 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  F: 5,
  "E#": 5,
  "F#": 6,
  Gb: 6,
  G: 7,
  "G#": 8,
  Ab: 8,
  A: 9,
  "A#": 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

const OPEN_SHAPES: Record<string, GuitarChordShape> = {
  C: { name: "C", frets: [-1, 3, 2, 0, 1, 0], baseFret: 1 },
  Cm: { name: "Cm", frets: [-1, 3, 5, 5, 4, 3], baseFret: 3 },
  Cmaj7: { name: "Cmaj7", frets: [-1, 3, 2, 0, 0, 0], baseFret: 1 },
  C7: { name: "C7", frets: [-1, 3, 2, 3, 1, 0], baseFret: 1 },
  Cm7: { name: "Cm7", frets: [-1, 3, 5, 3, 4, 3], baseFret: 3 },
  "C#": { name: "C#", frets: [-1, 4, 6, 6, 6, 4], baseFret: 4 },
  "C#m": { name: "C#m", frets: [-1, 4, 6, 6, 5, 4], baseFret: 4 },
  Db: { name: "Db", frets: [-1, 4, 6, 6, 6, 4], baseFret: 4 },
  D: { name: "D", frets: [-1, -1, 0, 2, 3, 2], baseFret: 1 },
  Dm: { name: "Dm", frets: [-1, -1, 0, 2, 3, 1], baseFret: 1 },
  D7: { name: "D7", frets: [-1, -1, 0, 2, 1, 2], baseFret: 1 },
  Dm7: { name: "Dm7", frets: [-1, -1, 0, 2, 1, 1], baseFret: 1 },
  Dmaj7: { name: "Dmaj7", frets: [-1, -1, 0, 2, 2, 2], baseFret: 1 },
  Eb: { name: "Eb", frets: [-1, 6, 8, 8, 8, 6], baseFret: 6 },
  Ebm: { name: "Ebm", frets: [-1, 6, 8, 8, 7, 6], baseFret: 6 },
  E: { name: "E", frets: [0, 2, 2, 1, 0, 0], baseFret: 1 },
  Em: { name: "Em", frets: [0, 2, 2, 0, 0, 0], baseFret: 1 },
  E7: { name: "E7", frets: [0, 2, 0, 1, 0, 0], baseFret: 1 },
  Em7: { name: "Em7", frets: [0, 2, 2, 0, 3, 0], baseFret: 1 },
  F: { name: "F", frets: [1, 3, 3, 2, 1, 1], baseFret: 1 },
  Fm: { name: "Fm", frets: [1, 3, 3, 1, 1, 1], baseFret: 1 },
  Fmaj7: { name: "Fmaj7", frets: [-1, -1, 3, 2, 1, 0], baseFret: 1 },
  Fm7: { name: "Fm7", frets: [1, 3, 1, 1, 1, 1], baseFret: 1 },
  "F#": { name: "F#", frets: [2, 4, 4, 3, 2, 2], baseFret: 2 },
  "F#m": { name: "F#m", frets: [2, 4, 4, 2, 2, 2], baseFret: 2 },
  G: { name: "G", frets: [3, 2, 0, 0, 0, 3], baseFret: 1 },
  Gm: { name: "Gm", frets: [3, 5, 5, 3, 3, 3], baseFret: 3 },
  G7: { name: "G7", frets: [3, 2, 0, 0, 0, 1], baseFret: 1 },
  Gm7: { name: "Gm7", frets: [3, 5, 3, 3, 3, 3], baseFret: 3 },
  Ab: { name: "Ab", frets: [4, 6, 6, 5, 4, 4], baseFret: 4 },
  Abm: { name: "Abm", frets: [4, 6, 6, 4, 4, 4], baseFret: 4 },
  A: { name: "A", frets: [-1, 0, 2, 2, 2, 0], baseFret: 1 },
  Am: { name: "Am", frets: [-1, 0, 2, 2, 1, 0], baseFret: 1 },
  A7: { name: "A7", frets: [-1, 0, 2, 0, 2, 0], baseFret: 1 },
  Am7: { name: "Am7", frets: [-1, 0, 2, 0, 1, 0], baseFret: 1 },
  Amaj7: { name: "Amaj7", frets: [-1, 0, 2, 1, 2, 0], baseFret: 1 },
  Bb: { name: "Bb", frets: [-1, 1, 3, 3, 3, 1], baseFret: 1 },
  Bbm: { name: "Bbm", frets: [-1, 1, 3, 3, 2, 1], baseFret: 1 },
  Bbmaj7: { name: "Bbmaj7", frets: [-1, 1, 3, 2, 3, 1], baseFret: 1 },
  B: { name: "B", frets: [-1, 2, 4, 4, 4, 2], baseFret: 2 },
  Bm: { name: "Bm", frets: [-1, 2, 4, 4, 3, 2], baseFret: 2 },
  B7: { name: "B7", frets: [-1, 2, 1, 2, 0, 2], baseFret: 1 },
  Bm7: { name: "Bm7", frets: [-1, 2, 4, 2, 3, 2], baseFret: 2 },
};

export function transposeChordSymbol(chord: string, semitones: number, preferFlats = false): string {
  const m = chord.trim().match(/^([A-G][#b]?)(.*)$/);
  if (!m) return chord;
  const [, root, rest] = m;
  const idx = NOTE_SEMITONES[root];
  if (idx === undefined) return chord;
  const nextIdx = ((idx + semitones) % 12 + 12) % 12;
  const table = preferFlats || root.includes("b") ? FLAT_NAMES : SHARP_NAMES;

  // Handle slash bass notes like G/B
  const slashIdx = rest.indexOf("/");
  if (slashIdx !== -1) {
    const quality = rest.slice(0, slashIdx);
    const bass = rest.slice(slashIdx + 1);
    const bIdx = NOTE_SEMITONES[bass];
    const nextBass =
      bIdx !== undefined ? table[((bIdx + semitones) % 12 + 12) % 12] : bass;
    return `${table[nextIdx]}${quality}/${nextBass}`;
  }
  return `${table[nextIdx]}${rest}`;
}

export function getGuitarChordShape(chord: string): GuitarChordShape {
  const clean = chord.split("/")[0].trim();
  if (OPEN_SHAPES[clean]) return OPEN_SHAPES[clean];

  const m = clean.match(/^([A-G][#b]?)(m|min|maj7|m7|7|sus2|sus4|dim|add9)?/);
  if (!m) return { name: chord, frets: [-1, -1, -1, -1, -1, -1], baseFret: 1 };
  const root = m[1];
  const qual = m[2] === "min" ? "m" : m[2] || "";
  const exactKey = `${root}${qual}`;
  if (OPEN_SHAPES[exactKey]) return { ...OPEN_SHAPES[exactKey], name: chord };

  // Compute movable E-shape or A-shape barre chord
  const semi = NOTE_SEMITONES[root] ?? 0;
  const fretE = ((semi - 4) % 12 + 12) % 12;
  const isMinor = qual.startsWith("m") && qual !== "maj7";
  const isDom7 = qual === "7";
  const isMin7 = qual === "m7";

  const base = fretE === 0 ? 1 : fretE;
  const third = isMinor || isMin7 ? base : base + 1;
  const sevenOrOct = isDom7 || isMin7 ? base : base + 2;
  return {
    name: chord,
    baseFret: Math.max(1, base),
    frets: [base, base + 2, sevenOrOct, third, base, base],
  };
}

export interface SongbookLine {
  section?: string;
  lyric: string;
  chords: string[];
}

export function buildSongbookLines(
  lyrics: string,
  chords: string[],
  transposeSemitones = 0,
  capo = 0
): SongbookLine[] {
  const effectiveShift = transposeSemitones - capo;
  const displayChords = chords.map((c) => transposeChordSymbol(c, effectiveShift));
  const rawLines = lyrics.split(/\r?\n/);
  const result: SongbookLine[] = [];
  let chordCursor = 0;

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      result.push({ section: trimmed.slice(1, -1), lyric: "", chords: [] });
      continue;
    }
    const lineChords =
      displayChords.length > 0
        ? [
            displayChords[chordCursor % displayChords.length],
            displayChords[(chordCursor + 1) % displayChords.length],
          ]
        : [];
    chordCursor += 2;
    result.push({ lyric: trimmed, chords: Array.from(new Set(lineChords)) });
  }
  return result;
}
