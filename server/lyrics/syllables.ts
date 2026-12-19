const WORD_SYLLABLE_OVERRIDES: Record<string, number> = {
  // Contractions
  "i'm": 1,
  "you're": 1,
  "we're": 1,
  "they're": 1,
  "it's": 1,
  "that's": 1,
  "there's": 1,
  "here's": 1,
  "what's": 1,
  "who's": 1,
  "he's": 1,
  "she's": 1,
  "i've": 1,
  "you've": 1,
  "we've": 1,
  "they've": 1,
  "i'll": 1,
  "you'll": 1,
  "we'll": 1,
  "they'll": 1,
  "i'd": 1,
  "you'd": 1,
  "don't": 1,
  "won't": 1,
  "can't": 1,
  "ain't": 1,
  "didn't": 2,
  "couldn't": 2,
  "wouldn't": 2,
  "shouldn't": 2,
  "isn't": 2,
  "wasn't": 2,
  "aren't": 2,
  "haven't": 2,
  "hasn't": 2,
  // Common lyric & edge words
  fire: 2,
  hour: 2,
  hours: 2,
  quiet: 2,
  every: 2,
  different: 3,
  people: 2,
  little: 2,
  rhythm: 2,
  real: 1,
  smile: 1,
  while: 1,
  mile: 1,
  bottle: 2,
  trouble: 2,
  double: 2,
  able: 2,
  table: 2,
  something: 2,
  nothing: 2,
  everything: 3,
  everyone: 3,
  someone: 2,
  tonight: 2,
  before: 2,
  alone: 2,
  outside: 2,
  inside: 2,
  mailbox: 2,
  apartment: 3,
  anymore: 3,
  breath: 1,
  breathe: 1,
  through: 1,
  though: 1,
  thought: 1,
  eyes: 1,
  close: 1,
  closer: 2,
  voice: 1,
  noise: 1,
  floor: 1,
  door: 1,
  more: 1,
  pour: 1,
  spare: 1,
  hallway: 2,
  headlights: 2,
  streetlight: 2,
  driveway: 2,
  morning: 2,
  sleeping: 2,
  awake: 2,
  talking: 2,
  station: 2,
  speakers: 2,
  bassline: 2,
  blackout: 2,
  shoulder: 2,
  breathing: 2,
  knocking: 2,
  stereo: 3,
  radio: 3,
  business: 2,
  evening: 2,
  camera: 3,
  memory: 3,
  history: 3,
  chocolate: 2,
};

function countSimpleTokenSyllables(rawToken: string): number {
  const token = rawToken.toLowerCase().replace(/^'+|'+$/g, "");
  if (!token) return 0;

  if (/^\d+$/.test(token)) {
    return 1;
  }

  const override = WORD_SYLLABLE_OVERRIDES[token];
  if (override !== undefined) {
    return override;
  }

  // Strip possessive 's after checking full-word contraction table
  let clean = token.replace(/'s$/i, "").replace(/[^a-z]/g, "");
  if (!clean) return 0;

  const cleanOverride = WORD_SYLLABLE_OVERRIDES[clean];
  if (cleanOverride !== undefined) {
    return cleanOverride;
  }

  if (clean.length <= 3) {
    return 1;
  }

  // Handle common silent inflection endings carefully before vowel-group counting
  if (clean.length > 4 && clean.endsWith("ed") && !/[td]ed$/.test(clean) && !/[^aeiouy]led$/.test(clean)) {
    clean = clean.slice(0, -2);
  } else if (
    clean.length > 4 &&
    clean.endsWith("es") &&
    !/(?:c|s|x|z|ch|sh|ge)es$/.test(clean) &&
    !/[^aeiouy]les$/.test(clean)
  ) {
    clean = clean.slice(0, -2);
  } else if (clean.length > 3 && clean.endsWith("e")) {
    const consonantLe = /[^aeiouy]le$/.test(clean);
    if (!consonantLe && !clean.endsWith("ee") && !clean.endsWith("ie") && !clean.endsWith("ye")) {
      clean = clean.slice(0, -1);
    }
  }

  const groups = clean.match(/[aeiouy]+/g);
  let count = groups ? groups.length : 1;

  // Vowel hiatus pairs that typically pronounce as two syllables
  const hiatusMatches = clean.match(/(?:ia|io|eo|ua|uo)(?!u)/g);
  if (hiatusMatches) {
    // Only split ia/io when not -tion/-sion (already 1 vowel group in tion/sion)
    for (const m of hiatusMatches) {
      if ((m === "io" || m === "ia") && /(?:t|s)i(?:o|a)/.test(clean)) {
        continue;
      }
      count += 1;
    }
  }

  return Math.max(1, count);
}

/**
 * Count syllables for a single lexical word (splitting hyphenated compounds cleanly).
 */
export function countWordSyllables(word: string): number {
  const trimmed = word.trim();
  if (!trimmed) return 0;

  const parts = trimmed.split(/[-–—/]+/).filter(Boolean);
  let total = 0;
  for (const part of parts) {
    total += countSimpleTokenSyllables(part);
  }
  return total;
}

/**
 * Count syllables across a single lyric line using whitespace tokenization.
 */
export function countLineSyllables(line: string): number {
  const cleaned = line
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[.,!?;:"()[\]{}]/g, " ")
    .trim();
  if (!cleaned) return 0;

  let total = 0;
  for (const token of cleaned.split(/\s+/)) {
    total += countWordSyllables(token);
  }
  return total;
}
