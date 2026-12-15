import { audioEngine } from "./masteringChain.ts";
import type { ParsedNote } from "../music/abcModel.ts";

export type SynthPatch = "grand-piano" | "rhodes-ep" | "analog-saw" | "nylon-pluck";

interface ActiveVoice {
  midi: number;
  stop: (atTime?: number) => void;
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export class PolySynth {
  private patch: SynthPatch = "rhodes-ep";
  private voices = new Map<number, ActiveVoice>();
  private sustained = new Set<number>();
  private sustainDown = false;
  private pitchBendSemitones = 0;
  private masterGain: GainNode | null = null;
  private ctx: AudioContext | null = null;

  private async ensureBus(): Promise<AudioContext> {
    const ctx = await audioEngine.ensureInitialized();
    if (!this.masterGain || this.ctx !== ctx) {
      this.ctx = ctx;
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = 0.35;

      // Subtle stereo slap/ambience
      const delay = ctx.createDelay(0.5);
      delay.delayTime.value = 0.022;
      const wet = ctx.createGain();
      wet.gain.value = 0.14;
      this.masterGain.connect(ctx.destination);
      this.masterGain.connect(delay);
      delay.connect(wet);
      wet.connect(ctx.destination);
    }
    return ctx;
  }

  setPatch(patch: SynthPatch) {
    this.patch = patch;
  }

  getPatch(): SynthPatch {
    return this.patch;
  }

  setPitchBend(norm: number) {
    // norm in -1..+1 -> +/- 2 semitones
    this.pitchBendSemitones = norm * 2;
  }

  setSustain(down: boolean) {
    this.sustainDown = down;
    if (!down) {
      for (const midi of Array.from(this.sustained)) {
        this.sustained.delete(midi);
        this.releaseVoice(midi);
      }
    }
  }

  async noteOn(midi: number, velocity = 0.8) {
    const ctx = await this.ensureBus();
    if (!this.masterGain) return;
    if (this.voices.has(midi)) {
      this.releaseVoice(midi);
    }
    this.sustained.delete(midi);

    const now = ctx.currentTime;
    const freq = midiToHz(midi + this.pitchBendSemitones);
    const vel = Math.max(0.08, Math.min(1, velocity));

    const env = ctx.createGain();
    env.connect(this.masterGain);

    const oscs: OscillatorNode[] = [];
    const nodes: AudioNode[] = [env];

    if (this.patch === "rhodes-ep") {
      // Warm Rhodes tine + fundamental body
      const fund = ctx.createOscillator();
      fund.type = "sine";
      fund.frequency.value = freq;
      const tine = ctx.createOscillator();
      tine.type = "triangle";
      tine.frequency.value = freq * 4;
      const tineGain = ctx.createGain();
      tineGain.gain.setValueAtTime(0.22 * vel, now);
      tineGain.gain.exponentialRampToValueAtTime(0.004, now + 0.25);

      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.48 * vel, now + 0.006);
      env.gain.exponentialRampToValueAtTime(0.18 * vel, now + 0.55);

      fund.connect(env);
      tine.connect(tineGain);
      tineGain.connect(env);
      fund.start(now);
      tine.start(now);
      oscs.push(fund, tine);
      nodes.push(tineGain);
    } else if (this.patch === "grand-piano") {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(Math.min(14000, freq * (4 + vel * 6)), now);
      filter.frequency.exponentialRampToValueAtTime(Math.max(400, freq * 2.2), now + 1.2);
      filter.connect(env);

      const o1 = ctx.createOscillator();
      o1.type = "triangle";
      o1.frequency.value = freq;
      const o2 = ctx.createOscillator();
      o2.type = "sawtooth";
      o2.frequency.value = freq * 2;
      const g2 = ctx.createGain();
      g2.gain.value = 0.16;

      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.5 * vel, now + 0.004);
      env.gain.exponentialRampToValueAtTime(0.12 * vel, now + 1.1);

      o1.connect(filter);
      o2.connect(g2);
      g2.connect(filter);
      o1.start(now);
      o2.start(now);
      oscs.push(o1, o2);
      nodes.push(filter, g2);
    } else if (this.patch === "analog-saw") {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.Q.value = 3.2;
      filter.frequency.setValueAtTime(Math.min(10000, freq * 6), now);
      filter.frequency.exponentialRampToValueAtTime(Math.max(300, freq * 1.8), now + 0.4);
      filter.connect(env);

      const o1 = ctx.createOscillator();
      o1.type = "sawtooth";
      o1.frequency.value = freq;
      o1.detune.value = -7;
      const o2 = ctx.createOscillator();
      o2.type = "sawtooth";
      o2.frequency.value = freq;
      o2.detune.value = 7;

      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.28 * vel, now + 0.014);
      env.gain.linearRampToValueAtTime(0.22 * vel, now + 0.25);

      o1.connect(filter);
      o2.connect(filter);
      o1.start(now);
      o2.start(now);
      oscs.push(o1, o2);
      nodes.push(filter);
    } else {
      // Nylon Pluck
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(Math.min(9000, freq * 7), now);
      filter.frequency.exponentialRampToValueAtTime(Math.max(250, freq * 1.3), now + 0.32);
      filter.connect(env);

      const o1 = ctx.createOscillator();
      o1.type = "triangle";
      o1.frequency.value = freq;
      const o2 = ctx.createOscillator();
      o2.type = "sine";
      o2.frequency.value = freq * 2;
      const g2 = ctx.createGain();
      g2.gain.value = 0.28;

      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.45 * vel, now + 0.002);
      env.gain.exponentialRampToValueAtTime(0.015 * vel, now + 0.75);

      o1.connect(filter);
      o2.connect(g2);
      g2.connect(filter);
      o1.start(now);
      o2.start(now);
      oscs.push(o1, o2);
      nodes.push(filter, g2);
    }

    const stop = (atTime?: number) => {
      const t = atTime ?? ctx.currentTime;
      try {
        env.gain.cancelScheduledValues(t);
        env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), t);
        env.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
        for (const o of oscs) o.stop(t + 0.14);
        setTimeout(() => {
          for (const n of nodes) {
            try {
              n.disconnect();
            } catch {
              // ignore
            }
          }
        }, 250);
      } catch {
        // ignore
      }
    };

    this.voices.set(midi, { midi, stop });
  }

  noteOff(midi: number) {
    if (this.sustainDown) {
      this.sustained.add(midi);
      return;
    }
    this.releaseVoice(midi);
  }

  private releaseVoice(midi: number) {
    const v = this.voices.get(midi);
    if (v) {
      v.stop();
      this.voices.delete(midi);
    }
  }

  allNotesOff() {
    this.sustained.clear();
    for (const v of this.voices.values()) v.stop();
    this.voices.clear();
  }

  async playToneForDuration(midi: number, durationSec: number, velocity = 0.7) {
    await this.noteOn(midi, velocity);
    setTimeout(() => this.releaseVoice(midi), Math.max(80, durationSec * 1000));
  }
}

export const polySynth = new PolySynth();

export interface ScoreNoteSink {
  noteOn: (midi: number, velocity: number, durationSec: number) => void;
  allNotesOff: () => void;
}

export class ScorePlaybackScheduler {
  private timer: number | null = null;
  private startPerf = 0;
  private notes: ParsedNote[] = [];
  private cursor = 0;
  private totalSec = 0;
  private active = false;
  private activeSink: ScoreNoteSink | null = null;

  start(
    notes: ParsedNote[],
    totalSec: number,
    fromSec: number,
    onCursor: (sec: number, playing: boolean) => void,
    noteSink?: ScoreNoteSink | null
  ) {
    this.stop();
    this.notes = [...notes].sort((a, b) => a.startSec - b.startSec);
    this.totalSec = totalSec;
    this.cursor = this.notes.findIndex((n) => n.startSec >= fromSec);
    if (this.cursor === -1) this.cursor = this.notes.length;
    this.startPerf = performance.now() - fromSec * 1000;
    this.active = true;
    this.activeSink = noteSink ?? null;

    const tick = () => {
      if (!this.active) return;
      const elapsed = (performance.now() - this.startPerf) / 1000;
      while (this.cursor < this.notes.length && this.notes[this.cursor].startSec <= elapsed + 0.025) {
        const n = this.notes[this.cursor++];
        const dur = Math.max(0.08, n.durationSec * 0.9);
        if (this.activeSink) {
          this.activeSink.noteOn(n.midi, 0.78, dur);
        } else {
          void polySynth.playToneForDuration(n.midi, dur, 0.65);
        }
      }
      if (elapsed >= this.totalSec + 0.2) {
        this.active = false;
        this.activeSink?.allNotesOff();
        this.activeSink = null;
        onCursor(0, false);
        return;
      }
      onCursor(elapsed, true);
      this.timer = window.setTimeout(tick, 24);
    };
    tick();
  }

  stop() {
    this.active = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.activeSink?.allNotesOff();
    this.activeSink = null;
    polySynth.allNotesOff();
  }
}
