import { create } from "zustand";
import { CLEAN_VOCAL_SAMPLING } from "../music/vocalPromptGuard.ts";
import type {
  LyricBrief,
  PreRenderGateResult,
  PromptMeta,
  SamplingConfig,
} from "./types.ts";

export interface LyricSection {
  id: string;
  tag: string; // e.g. "Verse 1"
  cue: string; // e.g. "Whispered Female Vocal, Piano Only"
  body: string;
}

export type QualityPreset = "draft15" | "janek32" | "ultra50" | "clean_vocal" | "custom";
export type GenerationMode = "score_audio" | "audio" | "score_only";

export const DEFAULT_SAMPLING: SamplingConfig = {
  plan: { temperature: 1.0, top_k: 30, top_p: 0.9, penalty: 1.0, window: 0 },
  abc: { temperature: 0.7, top_k: 30, top_p: 0.9, penalty: 1.005, window: 100 },
  music: { temperature: 1.0, top_k: 100, top_p: 0.95, penalty: 1.2, window: 50 },
};

export function parseLyricsToSections(raw: string): LyricSection[] {
  const lines = raw.split(/\r?\n/);
  const sections: LyricSection[] = [];
  let current: LyricSection | null = null;
  let counter = 1;

  for (const line of lines) {
    const m = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (m) {
      if (current) {
        current.body = current.body.trim();
        sections.push(current);
      }
      const inside = m[1].trim();
      const dashIdx = inside.indexOf(" - ");
      const tag = dashIdx >= 0 ? inside.slice(0, dashIdx).trim() : inside;
      const cue = dashIdx >= 0 ? inside.slice(dashIdx + 3).trim() : "";
      current = { id: `sec-${counter++}-${Date.now()}`, tag, cue, body: "" };
    } else {
      if (!current) {
        if (!line.trim()) continue;
        current = { id: `sec-${counter++}-${Date.now()}`, tag: "Verse 1", cue: "", body: "" };
      }
      current.body += (current.body ? "\n" : "") + line;
    }
  }
  if (current) {
    current.body = current.body.trim();
    sections.push(current);
  }
  return sections;
}

export function serializeSectionsToLyrics(sections: LyricSection[]): string {
  return sections
    .map((s) => {
      const header = s.cue.trim() ? `[${s.tag.trim()} - ${s.cue.trim()}]` : `[${s.tag.trim()}]`;
      return s.body.trim() ? `${header}\n${s.body.trim()}` : header;
    })
    .join("\n\n");
}

interface ComposerStore {
  caption: string;
  lyrics: string;
  sections: LyricSection[];
  lyricsMode: "blocks" | "raw";
  bpm: string; // "" = AUTO
  duration: string; // "" = AUTO
  keyscale: string; // "" = AUTO
  timesignature: "" | "2" | "3" | "4" | "6";
  seed: number; // -1 = random
  seedLocked: boolean;
  mode: GenerationMode;
  streaming: boolean;
  batch: number;
  qualityPreset: QualityPreset;
  sampler: "ab3" | "euler16" | "euler50";
  steps: number;
  cfgScale: number;
  redo: 12 | 16 | 32;
  dryBoothGuard: boolean;
  sampling: SamplingConfig;
  referenceScore: string;
  referenceTitle: string;
  lyricBrief: LyricBrief | null;
  lastLyricValidation: PreRenderGateResult | null;

  setCaption: (caption: string) => void;
  appendCaptionTag: (tag: string) => void;
  setLyrics: (lyrics: string) => void;
  setSections: (sections: LyricSection[]) => void;
  setLyricsMode: (m: "blocks" | "raw") => void;
  addSection: (tag: string, cue?: string) => void;
  setField: <K extends keyof ComposerStore>(key: K, value: ComposerStore[K]) => void;
  applyQualityPreset: (preset: QualityPreset) => void;
  randomizeSeed: () => void;
  setReferenceScore: (abc: string, title?: string) => void;
  clearReferenceScore: () => void;
  setLyricBrief: (brief: LyricBrief | null) => void;
  setLastLyricValidation: (res: PreRenderGateResult | null) => void;
  clearLyricBrief: () => void;
  updateSampling: (stage: keyof SamplingConfig, key: string, value: number) => void;
  loadExample: (caption: string, lyrics: string) => void;
  loadPresetWithMeta: (caption: string, lyrics: string, meta?: PromptMeta) => void;
}

const INITIAL_CAPTION =
  "Neo-soul Rhodes electric piano with warm vinyl crackle, deep pocket bass, crisp brushed snare, airy female vocal harmonies, 94 BPM";
const INITIAL_LYRICS = `[Intro - Warm Rhodes Chords, Vinyl Crackle]

[Verse 1 - Soft Intimate Female Vocal, Pocket Bass]
Morning steam across the kitchen floor
Slippers resting by the bedroom door
Every kettle hums a quiet tune
Sharing toast before the afternoon

[Chorus - Stacked Harmonies, Brushed Drums]
Turn the dial and let the record play
Sunlight settling on another day
We don't rush when the weather's warm
Wrapped in linen inside our own room`;

export const useComposerStore = create<ComposerStore>((set, get) => ({
  caption: INITIAL_CAPTION,
  lyrics: INITIAL_LYRICS,
  sections: parseLyricsToSections(INITIAL_LYRICS),
  lyricsMode: "blocks",
  bpm: "",
  duration: "",
  keyscale: "",
  timesignature: "",
  seed: -1,
  seedLocked: false,
  mode: "score_audio",
  streaming: true,
  batch: 1,
  qualityPreset: "janek32",
  sampler: "ab3",
  steps: 32,
  cfgScale: 1.0,
  redo: 16,
  dryBoothGuard: false,
  sampling: structuredClone(DEFAULT_SAMPLING),
  referenceScore: "",
  referenceTitle: "",
  lyricBrief: null,
  lastLyricValidation: null,

  setCaption: (caption) => set({ caption }),

  appendCaptionTag: (tag) => {
    const cur = get().caption.trim();
    const low = cur.toLowerCase();
    if (low.includes(tag.toLowerCase())) return;
    set({ caption: cur ? `${cur}, ${tag}` : tag });
  },

  setLyrics: (lyrics) =>
    set({ lyrics, sections: parseLyricsToSections(lyrics), lastLyricValidation: null }),

  setSections: (sections) =>
    set({
      sections,
      lyrics: serializeSectionsToLyrics(sections),
      lastLyricValidation: null,
    }),

  setLyricsMode: (lyricsMode) => set({ lyricsMode }),

  addSection: (tag, cue = "") => {
    const next: LyricSection = {
      id: `sec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      tag,
      cue,
      body: "",
    };
    const updated = [...get().sections, next];
    set({
      sections: updated,
      lyrics: serializeSectionsToLyrics(updated),
      lastLyricValidation: null,
    });
  },

  setField: (key, value) => {
    if (key === "cfgScale") {
      set({ cfgScale: 1.0 });
      return;
    }
    set({ [key]: value } as Partial<ComposerStore>);
  },

  applyQualityPreset: (preset) => {
    if (preset === "draft15") {
      set({ qualityPreset: "draft15", sampler: "ab3", steps: 15, cfgScale: 1.0 });
    } else if (preset === "janek32") {
      set({ qualityPreset: "janek32", sampler: "ab3", steps: 32, cfgScale: 1.0 });
    } else if (preset === "ultra50") {
      set({ qualityPreset: "ultra50", sampler: "euler50", steps: 50, cfgScale: 1.0 });
    } else if (preset === "clean_vocal") {
      set({
        qualityPreset: "clean_vocal",
        sampler: "euler50",
        steps: 50,
        cfgScale: 1.0,
        streaming: false,
        redo: 32,
        dryBoothGuard: true,
        sampling: structuredClone(CLEAN_VOCAL_SAMPLING),
      });
    } else {
      set({ qualityPreset: "custom" });
    }
  },

  randomizeSeed: () =>
    set({ seed: Math.floor(Math.random() * 2_000_000_000), seedLocked: true }),

  setReferenceScore: (abc, title = "Custom Score") =>
    set({ referenceScore: abc, referenceTitle: title, mode: "score_audio" }),

  clearReferenceScore: () => set({ referenceScore: "", referenceTitle: "" }),

  setLyricBrief: (lyricBrief) => set({ lyricBrief, lastLyricValidation: null }),

  setLastLyricValidation: (lastLyricValidation) => set({ lastLyricValidation }),

  clearLyricBrief: () => set({ lyricBrief: null, lastLyricValidation: null }),

  updateSampling: (stage, key, value) =>
    set((s) => ({
      sampling: {
        ...s.sampling,
        [stage]: { ...s.sampling[stage], [key]: value },
      },
    })),

  loadExample: (caption, lyrics) =>
    set({
      caption,
      lyrics,
      sections: parseLyricsToSections(lyrics),
      referenceScore: "",
      referenceTitle: "",
      lyricBrief: null,
      lastLyricValidation: null,
    }),

  loadPresetWithMeta: (caption, lyrics, meta) => {
    const q = meta?.qualityPreset as QualityPreset | undefined;
    set({
      caption,
      lyrics,
      sections: parseLyricsToSections(lyrics),
      referenceScore: "",
      referenceTitle: "",
      lyricBrief: null,
      lastLyricValidation: null,
      bpm: meta?.bpm ?? "",
      keyscale: meta?.keyscale ?? "",
      timesignature: (meta?.timesignature as "" | "2" | "3" | "4" | "6") ?? "",
    });
    if (q === "draft15" || q === "janek32" || q === "ultra50" || q === "clean_vocal") {
      get().applyQualityPreset(q);
    }
  },
}));
