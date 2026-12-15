import type { SamplingConfig } from "../stores/types.ts";

export const CLEAN_VOCAL_SAMPLING: SamplingConfig = {
  plan: { temperature: 1.0, top_k: 30, top_p: 0.9, penalty: 1.0, window: 0 },
  abc: { temperature: 0.7, top_k: 30, top_p: 0.9, penalty: 1.005, window: 100 },
  music: { temperature: 0.85, top_k: 70, top_p: 0.92, penalty: 1.15, window: 50 },
};

export const DRY_BOOTH_SUFFIX =
  "bone-dry intimate close-mic studio lead vocal recorded in a dead vocal booth, single clean lead voice, zero vocal reverb, zero echo, crisp natural chest resonance";

const TRAP_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: "reverb-soaked", re: /\breverb[- ]soaked\b/gi },
  { label: "drenched in reverb", re: /\bdrenched in [a-z0-9 -]{0,24}reverb\b/gi },
  {
    label: "reverb",
    re: /\b(?:(?:warm|dark|lush|cathedral|hall|plate|huge|spacious|long|heavy|wet)\s+){0,2}reverb\b/gi,
  },
  { label: "cathedral", re: /\bcathedral\b/gi },
  { label: "stacked harmonies", re: /\b(?:wide\s+|lush\s+)?stacked(?: vocal)? harmonies\b/gi },
  { label: "harmony stacks", re: /\b(?:vocal\s+|falsetto\s+)?harmony stacks\b/gi },
  { label: "wide spacious", re: /\bwide[, ]+spacious\b/gi },
  { label: "chopped vocal echoes", re: /\bchopped vocal echoes\b/gi },
  { label: "vocal echoes", re: /\b(?:slapback\s+)?vocal echo(?:es)?\b/gi },
  { label: "ethereal", re: /\bethereal\b/gi },
  { label: "shimmering", re: /\bshimmering\b/gi },
];

const NEGATION_PREFIX_RE = /\b(?:zero|no|without)\s+(?:vocal\s+|natural\s+|room\s+)?$/i;

function isNegated(full: string, offset: number): boolean {
  const before = full.slice(Math.max(0, offset - 28), offset);
  return NEGATION_PREFIX_RE.test(before);
}

function hasSungLyrics(lyrics: string): boolean {
  for (const rawLine of lyrics.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^\[[^\]]*\]$/.test(trimmed)) continue;
    return true;
  }
  return false;
}

export function isLikelyInstrumental(caption: string, lyrics: string): boolean {
  const sung = hasSungLyrics(lyrics);
  if (sung) return false;
  if (/\b(?:pure\s+|solo\s+)?instrumental\b/i.test(caption)) return true;
  if (/\[instrumental/i.test(lyrics)) return true;
  return !/\b(?:vocal|voice|singer|singing|baritone|tenor|soprano|alto|contralto|rap|rapper|choir|falsetto)\b/i.test(
    caption
  );
}

export function detectReverbTraps(text: string): string[] {
  const found: string[] = [];
  for (const rule of TRAP_PATTERNS) {
    rule.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.re.exec(text)) !== null) {
      if (!isNegated(text, m.index)) {
        found.push(m[0].trim());
        break;
      }
    }
  }
  return found;
}

function cleanCommasAndSpaces(text: string): string {
  return text
    .replace(/\(\s*\)/g, "")
    .replace(/,\s*,+/g, ", ")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+,/g, ",")
    .replace(/^[,\s-]+|[,\s]+$/g, "")
    .replace(/\b(?:with|in|and|featuring)\s*(?=,|$)/gi, "")
    .replace(/,\s*,+/g, ", ")
    .replace(/^[,\s]+|[,\s]+$/g, "");
}

function stripTrapsFromText(text: string): { text: string; stripped: string[] } {
  let out = text;
  const stripped: string[] = [];

  for (const rule of TRAP_PATTERNS) {
    rule.re.lastIndex = 0;
    out = out.replace(rule.re, (match, offset: number, full: string) => {
      if (isNegated(full, offset)) return match;
      stripped.push(match.trim());
      return "";
    });
  }

  return { text: cleanCommasAndSpaces(out), stripped };
}

function sanitizeLyricSectionCues(lyrics: string): string {
  return lyrics
    .split(/\r?\n/)
    .map((line) => {
      const m = line.match(/^(\s*\[)([^\]-]+?)\s*-\s*([^\]]+)(\]\s*)$/);
      if (!m) return line;
      const [, open, tag, cue, close] = m;
      const cleanedCue = stripTrapsFromText(cue).text;
      if (!cleanedCue) return `${open}${tag.trim()}${close}`;
      return `${open}${tag.trim()} - ${cleanedCue}${close}`;
    })
    .join("\n");
}

export function applyDryBoothPrompt(
  caption: string,
  lyrics: string
): { caption: string; lyrics: string; stripped: string[] } {
  const capRes = stripTrapsFromText(caption);
  let nextCaption = capRes.text;
  const nextLyrics = sanitizeLyricSectionCues(lyrics);

  const instrumental = isLikelyInstrumental(nextCaption, nextLyrics);
  if (!instrumental && !nextCaption.toLowerCase().includes("dead vocal booth")) {
    nextCaption = nextCaption ? `${nextCaption}, ${DRY_BOOTH_SUFFIX}` : DRY_BOOTH_SUFFIX;
  }

  return {
    caption: nextCaption,
    lyrics: nextLyrics,
    stripped: capRes.stripped,
  };
}
