import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface MasteringParams {
  inputTrimDb: number;
  eqLowDb: number;
  eqMidDb: number;
  eqMidFreq: number;
  eqMidQ: number;
  eqHighDb: number;
  stereoWidth: number;
  compThresholdDb: number;
  compRatio: number;
  tapeWarmth: number;
  deHarshDb: number;
  masterGainDb: number;
  limiterEnabled: boolean;
  limiterCeilingDb: number;
}

export interface MasteringPreset {
  id: string;
  name: string;
  builtin?: boolean;
  params: MasteringParams;
}

export type MidiTarget =
  | "masterGainDb"
  | "eqLowDb"
  | "eqMidDb"
  | "eqHighDb"
  | "compThresholdDb"
  | "stereoWidth"
  | "tapeWarmth"
  | "abCrossfade"
  | "steps"
  | "cfgScale";

export interface MidiMapping {
  cc: number;
  channel: number | null; // null = any channel
  target: MidiTarget;
  label: string;
}

export interface RetakeNote {
  label?: string;
  color?: string;
  cutBar?: number;
}

export interface DaemonPrefs {
  bits: 4 | 8 | 16;
  loopDepth: 1 | 2 | 3;
  lowVram: boolean;
  staged: boolean;
  decoderHalf: boolean;
  compile: boolean;
}

export interface PromptMeta {
  bpm?: string;
  keyscale?: string;
  timesignature?: string;
  qualityPreset?: string;
  category?: string;
  tags?: string[];
}

export interface StudioState {
  masteringPresets: MasteringPreset[];
  activePresetId: string;
  midiMappings: MidiMapping[];
  retakeNotes: Record<string, RetakeNote>;
  customTags: {
    genres: string[];
    moods: string[];
    instruments: string[];
  };
  daemonPrefs: DaemonPrefs;
  promptMeta: Record<string, PromptMeta>;
  hiddenTakeIds: string[];
  padTransportMode: boolean;
  vibePacksDir: string;
  dawPacksDir: string;
}

export const DEFAULT_MASTERING_PARAMS: MasteringParams = {
  inputTrimDb: 0,
  eqLowDb: 0,
  eqMidDb: 0,
  eqMidFreq: 1200,
  eqMidQ: 1.1,
  eqHighDb: 0,
  stereoWidth: 1.0,
  compThresholdDb: -14,
  compRatio: 2.5,
  tapeWarmth: 0.12,
  deHarshDb: 0,
  masterGainDb: -1,
  limiterEnabled: true,
  limiterCeilingDb: -1.0,
};

export const BUILTIN_PRESETS: MasteringPreset[] = [
  {
    id: "transparent",
    name: "Transparent",
    builtin: true,
    params: { ...DEFAULT_MASTERING_PARAMS, tapeWarmth: 0 },
  },
  {
    id: "warm-analog",
    name: "Warm Analog Tape",
    builtin: true,
    params: {
      ...DEFAULT_MASTERING_PARAMS,
      inputTrimDb: 0.5,
      eqLowDb: 1.5,
      eqMidDb: -0.6,
      eqMidFreq: 1100,
      eqMidQ: 1.0,
      eqHighDb: 0.9,
      stereoWidth: 1.08,
      compThresholdDb: -15,
      compRatio: 2.2,
      tapeWarmth: 0.42,
      masterGainDb: -1,
    },
  },
  {
    id: "club-punch",
    name: "Club Punch",
    builtin: true,
    params: {
      ...DEFAULT_MASTERING_PARAMS,
      inputTrimDb: 1.0,
      eqLowDb: 3.0,
      eqMidDb: -1.4,
      eqMidFreq: 850,
      eqMidQ: 1.2,
      eqHighDb: 2.2,
      stereoWidth: 1.22,
      compThresholdDb: -18,
      compRatio: 4.0,
      tapeWarmth: 0.3,
      masterGainDb: -1,
    },
  },
  {
    id: "wide-cinematic",
    name: "Wide Cinematic",
    builtin: true,
    params: {
      ...DEFAULT_MASTERING_PARAMS,
      inputTrimDb: 0,
      eqLowDb: 1.2,
      eqMidDb: 0.5,
      eqMidFreq: 1600,
      eqMidQ: 0.8,
      eqHighDb: 2.5,
      stereoWidth: 1.45,
      compThresholdDb: -12,
      compRatio: 2.0,
      tapeWarmth: 0.18,
      masterGainDb: -1,
    },
  },
  {
    id: "lofi-vinyl",
    name: "Lo-Fi Vinyl",
    builtin: true,
    params: {
      ...DEFAULT_MASTERING_PARAMS,
      inputTrimDb: 0,
      eqLowDb: 2.4,
      eqMidDb: 1.8,
      eqMidFreq: 950,
      eqMidQ: 1.6,
      eqHighDb: -4.5,
      stereoWidth: 0.85,
      compThresholdDb: -20,
      compRatio: 3.5,
      tapeWarmth: 0.68,
      masterGainDb: -1.5,
    },
  },
  {
    id: "clean-vocal",
    name: "Clean Vocal Studio",
    builtin: true,
    params: {
      ...DEFAULT_MASTERING_PARAMS,
      inputTrimDb: 0,
      eqLowDb: 0.6,
      eqMidDb: -0.5,
      eqMidFreq: 3400,
      eqMidQ: 1.8,
      eqHighDb: -0.4,
      stereoWidth: 1.0,
      compThresholdDb: -14,
      compRatio: 2.2,
      tapeWarmth: 0.14,
      deHarshDb: -2.0,
      masterGainDb: -1,
      limiterEnabled: true,
      limiterCeilingDb: -1.0,
    },
  },
];

// Pre-seeded Akai MPK Mini MK3 hardware knobs K1..K8 (default factory CC 70..77)
export const DEFAULT_MIDI_MAPPINGS: MidiMapping[] = [
  { cc: 70, channel: null, target: "masterGainDb", label: "MPK K1 · Master Gain" },
  { cc: 71, channel: null, target: "eqLowDb", label: "MPK K2 · EQ Low" },
  { cc: 72, channel: null, target: "eqMidDb", label: "MPK K3 · EQ Mid" },
  { cc: 73, channel: null, target: "eqHighDb", label: "MPK K4 · EQ High" },
  { cc: 74, channel: null, target: "compThresholdDb", label: "MPK K5 · Comp Thresh" },
  { cc: 75, channel: null, target: "stereoWidth", label: "MPK K6 · Stereo Width" },
  { cc: 76, channel: null, target: "tapeWarmth", label: "MPK K7 · Tape Warmth" },
  { cc: 77, channel: null, target: "abCrossfade", label: "MPK K8 · A/B Crossfade" },
];

export function createDefaultState(): StudioState {
  const studioMusicDir = path.join(os.homedir(), "Music", "ACE Flash Studio");
  return {
    masteringPresets: structuredClone(BUILTIN_PRESETS),
    activePresetId: "warm-analog",
    midiMappings: structuredClone(DEFAULT_MIDI_MAPPINGS),
    retakeNotes: {},
    customTags: {
      genres: [],
      moods: [],
      instruments: [],
    },
    daemonPrefs: {
      bits: 4,
      loopDepth: 2,
      lowVram: true,
      staged: false,
      decoderHalf: true,
      compile: false,
    },
    promptMeta: {},
    hiddenTakeIds: [],
    padTransportMode: true,
    vibePacksDir: path.join(studioMusicDir, "Vibe Packs"),
    dawPacksDir: path.join(studioMusicDir, "DAW Packs"),
  };
}

function normalizeCustomPresets(list: MasteringPreset[] | undefined): MasteringPreset[] {
  return (list ?? [])
    .filter((p) => !p.builtin)
    .map((p) => ({
      ...p,
      params: {
        ...DEFAULT_MASTERING_PARAMS,
        ...(p.params || {}),
      },
    }));
}

export class StudioStore {
  private filePath: string;
  private state: StudioState;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "state.json");
    this.state = createDefaultState();
  }

  async init(): Promise<StudioState> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const raw = await fs.readFile(this.filePath, "utf-8");
      const parsed = JSON.parse(raw) as Partial<StudioState>;
      const defaults = createDefaultState();
      const customPresets = normalizeCustomPresets(parsed.masteringPresets);
      this.state = {
        masteringPresets: [...BUILTIN_PRESETS, ...customPresets],
        activePresetId: parsed.activePresetId ?? defaults.activePresetId,
        midiMappings:
          Array.isArray(parsed.midiMappings) && parsed.midiMappings.length > 0
            ? parsed.midiMappings
            : defaults.midiMappings,
        retakeNotes: parsed.retakeNotes ?? {},
        customTags: {
          genres: parsed.customTags?.genres ?? [],
          moods: parsed.customTags?.moods ?? [],
          instruments: parsed.customTags?.instruments ?? [],
        },
        daemonPrefs: {
          ...defaults.daemonPrefs,
          ...(parsed.daemonPrefs ?? {}),
        },
        promptMeta: parsed.promptMeta ?? {},
        hiddenTakeIds: Array.isArray(parsed.hiddenTakeIds) ? parsed.hiddenTakeIds : [],
        padTransportMode:
          typeof parsed.padTransportMode === "boolean"
            ? parsed.padTransportMode
            : defaults.padTransportMode,
        vibePacksDir: parsed.vibePacksDir || defaults.vibePacksDir,
        dawPacksDir: parsed.dawPacksDir || defaults.dawPacksDir,
      };
    } catch {
      await this.save(this.state);
    }
    return this.state;
  }

  getState(): StudioState {
    return this.state;
  }

  async updateState(patch: Partial<StudioState>): Promise<StudioState> {
    const customPresets = patch.masteringPresets
      ? normalizeCustomPresets(patch.masteringPresets)
      : normalizeCustomPresets(this.state.masteringPresets);
    const merged: StudioState = {
      masteringPresets: [...BUILTIN_PRESETS, ...customPresets],
      activePresetId: patch.activePresetId ?? this.state.activePresetId,
      midiMappings: patch.midiMappings ?? this.state.midiMappings,
      retakeNotes: patch.retakeNotes ?? this.state.retakeNotes,
      customTags: patch.customTags ?? this.state.customTags,
      daemonPrefs: patch.daemonPrefs
        ? { ...this.state.daemonPrefs, ...patch.daemonPrefs }
        : this.state.daemonPrefs,
      promptMeta: patch.promptMeta ?? this.state.promptMeta,
      hiddenTakeIds: patch.hiddenTakeIds ?? this.state.hiddenTakeIds,
      padTransportMode: patch.padTransportMode ?? this.state.padTransportMode,
      vibePacksDir: patch.vibePacksDir ?? this.state.vibePacksDir,
      dawPacksDir: patch.dawPacksDir ?? this.state.dawPacksDir,
    };
    await this.save(merged);
    this.state = merged;
    return this.state;
  }

  private async save(state: StudioState): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(state, null, 2), "utf-8");
    await fs.rename(tmp, this.filePath);
  }
}
