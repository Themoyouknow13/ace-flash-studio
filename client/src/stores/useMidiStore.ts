import { create } from "zustand";
import { aceClient } from "../api/aceClient.ts";
import { polySynth, type SynthPatch } from "../audio/polySynth.ts";
import { findMapping, mapNormalizedToTarget, MidiSketchRecorder, WebMidiController, type MidiDeviceInfo, type MidiOutputInfo } from "../music/midiController.ts";
import { applyDryBoothPrompt } from "../music/vocalPromptGuard.ts";
import { useAudioStore } from "./useAudioStore.ts";
import { useComposerStore } from "./useComposerStore.ts";
import { useSessionStore } from "./useSessionStore.ts";
import type { MidiMapping, MidiTarget } from "./types.ts";

interface MidiStore {
  supported: boolean;
  devices: MidiDeviceInfo[];
  outputs: MidiOutputInfo[];
  selectedOutputId: string;
  midiOutChannel: number;
  muteLocalWhenMidiOut: boolean;
  padTransportMode: boolean;
  lastPadAction: { label: string; ts: number } | null;
  activeNotes: Set<number>;
  learnTarget: MidiTarget | null;
  mappings: MidiMapping[];
  patch: SynthPatch;
  recording: boolean;
  metronomeOn: boolean;
  sketchBpm: number;
  sketchTimeSig: "4/4" | "3/4" | "6/8";
  sketchKey: string;
  quantizeDiv: 8 | 16;
  lastCcEvent: { cc: number; channel: number; value: number } | null;
  lastSketchedAbc: string;

  initMidi: () => Promise<void>;
  setPatch: (p: SynthPatch) => void;
  setLearnTarget: (target: MidiTarget | null) => void;
  setSelectedOutputId: (id: string) => void;
  setMidiOutChannel: (ch: number) => void;
  setMuteLocalWhenMidiOut: (mute: boolean) => void;
  togglePadTransportMode: () => Promise<void>;
  triggerExternalNoteForDuration: (midi: number, velocity: number, durationSec: number) => void;
  allExternalNotesOff: () => void;
  pressNote: (midi: number, velocity?: number) => void;
  releaseNote: (midi: number) => void;
  startSketchRecording: () => void;
  stopSketchRecording: () => string;
  setField: <K extends keyof MidiStore>(k: K, v: MidiStore[K]) => void;
}

const controller = new WebMidiController();
const recorder = new MidiSketchRecorder();
let initialized = false;
let metroTimer: number | null = null;

function playClick(accent: boolean) {
  void polySynth.playToneForDuration(accent ? 88 : 76, 0.04, accent ? 0.5 : 0.25);
}

function handleStudioPadCommand(midi: number): string | null {
  const audio = useAudioStore.getState();
  const sess = useSessionStore.getState();
  const comp = useComposerStore.getState();

  switch (midi) {
    case 36:
      void audio.togglePlay();
      return "PAD 1 · Play / Pause";
    case 37:
      audio.stopPlayback();
      return "PAD 2 · Stop / RTZ";
    case 38:
      audio.toggleDeckAB();
      return "PAD 3 · Deck A/B Swap";
    case 39:
      audio.setLoop(!audio.loopEnabled);
      return `PAD 4 · Loop ${!audio.loopEnabled ? "ON" : "OFF"}`;
    case 40:
      if (sess.activeId && audio.positionSec > 1) {
        void sess.forkRetake(sess.activeId, { seconds: audio.positionSec });
        return `PAD 5 · Fork Retake @ ${audio.positionSec.toFixed(1)}s`;
      }
      return "PAD 5 · Seek >1s to Fork";
    case 41:
      audio.setBypass(!audio.bypassMastering);
      return `PAD 6 · Mastering FX ${!audio.bypassMastering ? "BYPASSED" : "ACTIVE"}`;
    case 42:
      if (sess.activeId) {
        void sess.rateSong(sess.activeId, 1);
        return "PAD 7 · Liked Active Take";
      }
      return "PAD 7 · No Take Loaded";
    case 43:
      if (comp.caption.trim()) {
        const finalPrompt = comp.dryBoothGuard
          ? applyDryBoothPrompt(comp.caption.trim(), comp.lyrics.trim())
          : { caption: comp.caption.trim(), lyrics: comp.lyrics.trim() };
        void sess.generateSong({
          caption: finalPrompt.caption,
          lyrics: finalPrompt.lyrics,
          duration: comp.duration ? Number(comp.duration) : null,
          bpm: comp.bpm ? Number(comp.bpm) : null,
          keyscale: comp.keyscale.trim() || null,
          timesignature: comp.timesignature || null,
          seed: comp.seedLocked && comp.seed >= 0 ? comp.seed : -1,
          abc: comp.mode !== "audio",
          music: comp.mode !== "score_only",
          score: comp.referenceScore.trim() || undefined,
          streaming: comp.streaming,
          batch: comp.batch,
          sampler: comp.sampler,
          steps: comp.steps,
          cfg_scale: 1.0,
          redo: comp.redo,
          sampling: comp.sampling,
        });
        return "PAD 8 · Generating Song";
      }
      return "PAD 8 · Empty Caption";
    default:
      return null;
  }
}

export const useMidiStore = create<MidiStore>((set, get) => ({
  supported: controller.isSupported(),
  devices: [],
  outputs: [],
  selectedOutputId: "",
  midiOutChannel: 0,
  muteLocalWhenMidiOut: true,
  padTransportMode: true,
  lastPadAction: null,
  activeNotes: new Set<number>(),
  learnTarget: null,
  mappings: [],
  patch: "rhodes-ep",
  recording: false,
  metronomeOn: true,
  sketchBpm: 110,
  sketchTimeSig: "4/4",
  sketchKey: "C",
  quantizeDiv: 8,
  lastCcEvent: null,
  lastSketchedAbc: "",

  initMidi: async () => {
    if (initialized) return;
    initialized = true;

    try {
      const state = await aceClient.getStudioState();
      set({
        mappings: state.midiMappings,
        padTransportMode:
          typeof state.padTransportMode === "boolean" ? state.padTransportMode : true,
      });
    } catch {
      // bridge offline
    }

    await controller.connect({
      onDevicesChanged: (devices) => set({ devices }),
      onOutputsChanged: (outputs) =>
        set((s) => ({
          outputs,
          selectedOutputId:
            s.selectedOutputId && outputs.some((o) => o.id === s.selectedOutputId)
              ? s.selectedOutputId
              : "",
        })),
      onNoteOn: (midi, vel, channel) => {
        // Akai MPK Mini pads transmit on Channel 10 (0-based channel 9, notes 36..43)
        if (get().padTransportMode && channel === 9 && midi >= 36 && midi <= 43) {
          const label = handleStudioPadCommand(midi);
          if (label) {
            set({ lastPadAction: { label, ts: Date.now() } });
          }
          return;
        }
        get().pressNote(midi, vel);
      },
      onNoteOff: (midi, channel) => {
        if (get().padTransportMode && channel === 9 && midi >= 36 && midi <= 43) {
          return;
        }
        get().releaseNote(midi);
      },
      onSustain: (down) => {
        polySynth.setSustain(down);
        const outId = get().selectedOutputId;
        if (outId) controller.sendSustain(outId, get().midiOutChannel, down);
      },
      onPitchBend: (norm) => {
        polySynth.setPitchBend(norm);
        const outId = get().selectedOutputId;
        if (outId) controller.sendPitchBend(outId, get().midiOutChannel, norm);
      },
      onCC: (cc, channel, normValue) => {
        set({ lastCcEvent: { cc, channel, value: Math.round(normValue * 127) } });
        const learn = get().learnTarget;
        if (learn) {
          const updated = get().mappings.filter((m) => m.target !== learn);
          updated.push({ cc, channel, target: learn, label: `CC ${cc} → ${learn}` });
          set({ mappings: updated, learnTarget: null });
          void aceClient.saveStudioState({ midiMappings: updated }).catch(() => {});
          return;
        }
        const match = findMapping(get().mappings, cc, channel);
        if (!match) return;
        const val = mapNormalizedToTarget(match.target, normValue);
        const audio = useAudioStore.getState();
        const comp = useComposerStore.getState();
        switch (match.target) {
          case "masterGainDb":
          case "eqLowDb":
          case "eqMidDb":
          case "eqHighDb":
          case "compThresholdDb":
          case "stereoWidth":
          case "tapeWarmth":
            audio.updateMastering({ [match.target]: val });
            break;
          case "abCrossfade":
            audio.setCrossfade(val);
            break;
          case "steps":
            comp.setField("steps", val);
            comp.setField("qualityPreset", "custom");
            break;
          case "cfgScale":
            comp.setField("cfgScale", val);
            break;
        }
      },
    });
  },

  setPatch: (patch) => {
    polySynth.setPatch(patch);
    set({ patch });
  },

  setLearnTarget: (learnTarget) => set({ learnTarget }),
  setSelectedOutputId: (selectedOutputId) => set({ selectedOutputId }),
  setMidiOutChannel: (midiOutChannel) =>
    set({ midiOutChannel: Math.max(0, Math.min(15, midiOutChannel)) }),
  setMuteLocalWhenMidiOut: (muteLocalWhenMidiOut) => set({ muteLocalWhenMidiOut }),

  togglePadTransportMode: async () => {
    const next = !get().padTransportMode;
    set({ padTransportMode: next });
    try {
      await aceClient.saveStudioState({ padTransportMode: next });
    } catch {
      // ignore if bridge offline
    }
  },

  triggerExternalNoteForDuration: (midi, velocity, durationSec) => {
    const outId = get().selectedOutputId;
    if (!outId) return;
    const ch = get().midiOutChannel;
    controller.sendNoteOn(outId, ch, midi, velocity);
    window.setTimeout(() => {
      controller.sendNoteOff(outId, ch, midi);
    }, Math.max(60, durationSec * 1000));
  },

  allExternalNotesOff: () => {
    const outId = get().selectedOutputId;
    if (outId) controller.allNotesOff(outId, get().midiOutChannel);
  },

  pressNote: (midi, velocity = 0.8) => {
    const outId = get().selectedOutputId;
    if (outId) {
      controller.sendNoteOn(outId, get().midiOutChannel, midi, velocity);
    }
    if (!outId || !get().muteLocalWhenMidiOut) {
      void polySynth.noteOn(midi, velocity);
    }
    if (recorder.isArmed()) recorder.recordNoteOn(midi, velocity);
    set((s) => {
      const next = new Set(s.activeNotes);
      next.add(midi);
      return { activeNotes: next };
    });
  },

  releaseNote: (midi) => {
    const outId = get().selectedOutputId;
    if (outId) {
      controller.sendNoteOff(outId, get().midiOutChannel, midi);
    }
    polySynth.noteOff(midi);
    if (recorder.isArmed()) recorder.recordNoteOff(midi);
    set((s) => {
      const next = new Set(s.activeNotes);
      next.delete(midi);
      return { activeNotes: next };
    });
  },

  startSketchRecording: () => {
    if (metroTimer) {
      clearInterval(metroTimer);
      metroTimer = null;
    }
    recorder.start();
    set({ recording: true });
    if (get().metronomeOn) {
      const bpm = get().sketchBpm || 110;
      const beatsPerBar = Number(get().sketchTimeSig.split("/")[0]) || 4;
      let beat = 0;
      playClick(true);
      metroTimer = window.setInterval(() => {
        beat = (beat + 1) % beatsPerBar;
        playClick(beat === 0);
      }, 60000 / bpm);
    }
  },

  stopSketchRecording: () => {
    if (metroTimer) {
      clearInterval(metroTimer);
      metroTimer = null;
    }
    const abc = recorder.stop({
      bpm: get().sketchBpm,
      timeSig: get().sketchTimeSig,
      key: get().sketchKey,
      quantizeDiv: get().quantizeDiv,
    });
    set({ recording: false, lastSketchedAbc: abc });
    return abc;
  },

  setField: (k, v) => set({ [k]: v } as Partial<MidiStore>),
}));
