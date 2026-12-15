import { audioEngine } from "./masteringChain.ts";

export interface StemChannelState {
  name: string;
  file: string;
  url: string;
  gain: number;
  muted: boolean;
  solo: boolean;
}

export class StemMixerEngine {
  private ctx: AudioContext | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private channels = new Map<string, StemChannelState>();
  private gainNodes = new Map<string, GainNode>();
  private sources: AudioBufferSourceNode[] = [];
  private playing = false;
  private offsetSec = 0;
  private startCtxTime = 0;
  private durationSec = 0;
  private rafId: number | null = null;
  private onProgress?: (posSec: number, playing: boolean) => void;

  setProgressCallback(cb: (posSec: number, playing: boolean) => void) {
    this.onProgress = cb;
  }

  async loadStems(stems: Array<{ name: string; file: string; url: string }>): Promise<number> {
    this.stop();
    this.buffers.clear();
    this.channels.clear();
    this.gainNodes.clear();

    const ctx = await audioEngine.ensureInitialized();
    this.ctx = ctx;

    let maxDur = 0;
    await Promise.all(
      stems.map(async (st) => {
        const res = await fetch(st.url);
        if (!res.ok) throw new Error(`Failed loading stem ${st.file} (${res.status})`);
        const ab = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(ab);
        this.buffers.set(st.name, decoded);
        this.channels.set(st.name, {
          name: st.name,
          file: st.file,
          url: st.url,
          gain: 1.0,
          muted: false,
          solo: false,
        });
        maxDur = Math.max(maxDur, decoded.duration);
      })
    );

    this.durationSec = maxDur;
    this.offsetSec = 0;
    this.onProgress?.(0, false);
    return maxDur;
  }

  getChannels(): StemChannelState[] {
    return Array.from(this.channels.values());
  }

  getDuration(): number {
    return this.durationSec;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  setChannel(name: string, patch: Partial<Pick<StemChannelState, "gain" | "muted" | "solo">>) {
    const ch = this.channels.get(name);
    if (!ch) return;
    Object.assign(ch, patch);
    this.refreshAllGains();
  }

  private effectiveGain(ch: StemChannelState, anySolo: boolean): number {
    if (ch.muted) return 0;
    if (anySolo && !ch.solo) return 0;
    return ch.gain;
  }

  private refreshAllGains() {
    if (!this.ctx) return;
    const anySolo = Array.from(this.channels.values()).some((c) => c.solo);
    const now = this.ctx.currentTime;
    for (const [name, ch] of this.channels.entries()) {
      const node = this.gainNodes.get(name);
      if (node) {
        node.gain.setTargetAtTime(this.effectiveGain(ch, anySolo), now, 0.015);
      }
    }
  }

  private stopSourcesOnly() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    for (const src of this.sources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore already stopped
      }
    }
    this.sources = [];
    for (const g of this.gainNodes.values()) {
      try {
        g.disconnect();
      } catch {
        // ignore
      }
    }
    this.gainNodes.clear();
  }

  async play(fromSec?: number): Promise<void> {
    if (!this.buffers.size) return;
    const ctx = await audioEngine.ensureInitialized();
    this.ctx = ctx;

    if (typeof fromSec === "number") {
      this.offsetSec = Math.max(0, Math.min(this.durationSec, fromSec));
    } else if (this.offsetSec >= this.durationSec - 0.05) {
      this.offsetSec = 0;
    }

    this.stopSourcesOnly();
    const anySolo = Array.from(this.channels.values()).some((c) => c.solo);
    const startTime = ctx.currentTime + 0.025;
    this.startCtxTime = startTime;

    for (const [name, buffer] of this.buffers.entries()) {
      const ch = this.channels.get(name);
      if (!ch || this.offsetSec >= buffer.duration) continue;

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const gainNode = ctx.createGain();
      gainNode.gain.value = this.effectiveGain(ch, anySolo);

      src.connect(gainNode);
      gainNode.connect(ctx.destination);
      src.start(startTime, this.offsetSec);
      this.sources.push(src);
      this.gainNodes.set(name, gainNode);
    }

    this.playing = true;
    const tick = () => {
      if (!this.playing || !this.ctx) return;
      const pos = this.offsetSec + Math.max(0, this.ctx.currentTime - this.startCtxTime);
      if (pos >= this.durationSec) {
        this.offsetSec = 0;
        this.playing = false;
        this.stopSourcesOnly();
        this.onProgress?.(0, false);
        return;
      }
      this.onProgress?.(pos, true);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  pause() {
    if (!this.playing || !this.ctx) return;
    this.offsetSec = Math.min(
      this.durationSec,
      this.offsetSec + Math.max(0, this.ctx.currentTime - this.startCtxTime)
    );
    this.playing = false;
    this.stopSourcesOnly();
    this.onProgress?.(this.offsetSec, false);
  }

  seek(sec: number) {
    const clamped = Math.max(0, Math.min(this.durationSec, sec));
    this.offsetSec = clamped;
    if (this.playing) {
      void this.play(clamped);
    } else {
      this.onProgress?.(clamped, false);
    }
  }

  stop() {
    this.playing = false;
    this.offsetSec = 0;
    this.stopSourcesOnly();
    this.onProgress?.(0, false);
  }
}

export const stemMixer = new StemMixerEngine();
