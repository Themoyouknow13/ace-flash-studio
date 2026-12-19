import { create } from "zustand";
import { audioEngine, type DeckId } from "../audio/masteringChain.ts";
import { aceClient } from "../api/aceClient.ts";
import type { MasteringParams, MasteringPreset } from "./types.ts";

export const DEFAULT_MASTERING: MasteringParams = {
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

interface AudioStore {
  playbackState: "playing" | "buffering" | "paused" | "ended";
  positionSec: number;
  frontierASec: number;
  frontierBSec: number;
  peaksA: number[];
  peaksB: number[];
  loopEnabled: boolean;
  loopStartSec: number;
  loopEndSec: number;
  abCrossfade: number; // 0 = A, 1 = B
  activeDeck: DeckId;
  levelMatchAB: boolean;
  deckBMatchGain: number;
  bounceTargetLufs: number | null;
  analyzerMode: "dual" | "pro" | "mastering" | "stems" | "rescue" | "analysis" | "replay";
  bypassMastering: boolean;
  mastering: MasteringParams;
  presets: MasteringPreset[];
  activePresetId: string;
  midiSyncMode: "midi" | "audio" | "both";
  midiSyncOffsetMs: number;

  initEngineHooks: () => void;
  togglePlay: () => Promise<void>;
  stopPlayback: () => void;
  seek: (sec: number) => void;
  setLoop: (enabled: boolean, startSec?: number, endSec?: number) => void;
  setCrossfade: (val: number) => void;
  toggleDeckAB: () => void;
  setLevelMatchAB: (on: boolean) => void;
  setDeckBMatchGain: (gain: number) => void;
  setBounceTargetLufs: (lufs: number | null) => void;
  setAnalyzerMode: (
    mode: "dual" | "pro" | "mastering" | "stems" | "rescue" | "analysis" | "replay"
  ) => void;
  setMidiSyncMode: (mode: "midi" | "audio" | "both") => void;
  setMidiSyncOffsetMs: (ms: number) => void;
  setBypass: (bypass: boolean) => void;
  updateMastering: (patch: Partial<MasteringParams>) => void;
  applyPreset: (presetId: string) => void;
  saveCustomPreset: (name: string) => Promise<void>;
  loadPresetsFromServer: () => Promise<void>;
}

let hooksRegistered = false;

export const useAudioStore = create<AudioStore>((set, get) => ({
  playbackState: "paused",
  positionSec: 0,
  frontierASec: 0,
  frontierBSec: 0,
  peaksA: [],
  peaksB: [],
  loopEnabled: false,
  loopStartSec: 0,
  loopEndSec: 0,
  abCrossfade: 0,
  activeDeck: "A",
  levelMatchAB: true,
  deckBMatchGain: 1.0,
  bounceTargetLufs: null,
  analyzerMode: "dual",
  bypassMastering: false,
  mastering: { ...DEFAULT_MASTERING },
  presets: [],
  activePresetId: "warm-analog",
  midiSyncMode: "both",
  midiSyncOffsetMs: 0,

  initEngineHooks: () => {
    if (hooksRegistered) return;
    hooksRegistered = true;
    audioEngine.setStatusCallback((st) => {
      set({
        playbackState: st.state,
        positionSec: st.positionSec,
        frontierASec: st.frontierASec,
        frontierBSec: st.frontierBSec,
      });
    });
    void get().loadPresetsFromServer();
  },

  togglePlay: async () => {
    get().initEngineHooks();
    const { playbackState, positionSec, frontierASec } = get();
    const playing = playbackState === "playing" || playbackState === "buffering";
    if (!playing) {
      if (frontierASec > 0 && positionSec >= frontierASec - 0.05) {
        audioEngine.seek(0);
      }
      await audioEngine.setPlaying(true);
    } else {
      await audioEngine.setPlaying(false);
    }
  },

  stopPlayback: () => {
    void audioEngine.setPlaying(false);
    audioEngine.seek(0);
  },

  seek: (sec) => {
    const maxSec = Math.max(get().frontierASec, get().frontierBSec);
    const clamped = Math.max(0, Math.min(sec, maxSec));
    audioEngine.seek(clamped);
    set({ positionSec: clamped });
  },

  setLoop: (enabled, startSec, endSec) => {
    const s = startSec ?? get().loopStartSec;
    const e = endSec ?? get().loopEndSec;
    set({ loopEnabled: enabled, loopStartSec: s, loopEndSec: e });
    audioEngine.setLoop(enabled, s, e);
  },

  setCrossfade: (val) => {
    const clamped = Math.max(0, Math.min(1, val));
    set({
      abCrossfade: clamped,
      activeDeck: clamped >= 0.5 ? "B" : "A",
    });
    audioEngine.setCrossfade(clamped);
  },

  toggleDeckAB: () => {
    const next = get().abCrossfade >= 0.5 ? 0 : 1;
    get().setCrossfade(next);
  },

  setLevelMatchAB: (on) => {
    set({ levelMatchAB: on });
    audioEngine.setDeckBGain(on ? get().deckBMatchGain : 1.0);
  },

  setDeckBMatchGain: (gain) => {
    const clamped = Math.max(0.25, Math.min(4.0, gain));
    set({ deckBMatchGain: clamped });
    if (get().levelMatchAB) {
      audioEngine.setDeckBGain(clamped);
    }
  },

  setBounceTargetLufs: (bounceTargetLufs) => set({ bounceTargetLufs }),

  setAnalyzerMode: (analyzerMode) => set({ analyzerMode }),

  setMidiSyncMode: (midiSyncMode) => set({ midiSyncMode }),

  setMidiSyncOffsetMs: (ms) =>
    set({ midiSyncOffsetMs: Math.max(-2000, Math.min(2000, Math.round(ms))) }),

  setBypass: (bypassMastering) => {
    set({ bypassMastering });
    audioEngine.setBypass(bypassMastering);
  },

  updateMastering: (patch) => {
    const next = { ...get().mastering, ...patch };
    set({ mastering: next, activePresetId: "custom" });
    audioEngine.setParams(next);
  },

  applyPreset: (presetId) => {
    const preset = get().presets.find((p) => p.id === presetId);
    if (!preset) return;
    set({ mastering: { ...preset.params }, activePresetId: preset.id });
    audioEngine.setParams(preset.params);
  },

  saveCustomPreset: async (name) => {
    const id = `custom-${Date.now()}`;
    const nextPreset: MasteringPreset = {
      id,
      name: name.trim() || "Custom Master",
      builtin: false,
      params: { ...get().mastering },
    };
    const nextList = [...get().presets, nextPreset];
    set({ presets: nextList, activePresetId: id });
    try {
      await aceClient.saveStudioState({
        masteringPresets: nextList,
        activePresetId: id,
      });
    } catch {
      // ignore if bridge offline
    }
  },

  loadPresetsFromServer: async () => {
    try {
      const state = await aceClient.getStudioState();
      const active =
        state.masteringPresets.find((p) => p.id === state.activePresetId) ??
        state.masteringPresets[0];
      set({
        presets: state.masteringPresets.map((p) => ({
          ...p,
          params: { ...DEFAULT_MASTERING, ...p.params },
        })),
        activePresetId: active?.id ?? "warm-analog",
        mastering: active ? { ...DEFAULT_MASTERING, ...active.params } : { ...DEFAULT_MASTERING },
      });
      if (active) audioEngine.setParams({ ...DEFAULT_MASTERING, ...active.params });
    } catch {
      // bridge offline fallback
    }
  },
}));
