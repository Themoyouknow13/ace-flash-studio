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

export interface LufsTelemetry {
  momentary: number;
  shortTerm: number;
  integrated: number;
  truePeakDb: number;
  correlation: number;
}

export interface AudioMeterSnapshot {
  scope: Float32Array;
  scopeL: Float32Array;
  scopeR: Float32Array;
  fftBands: Float32Array; // 64 log-spaced bands 0..1
  peakL: number; // 0..1
  peakR: number; // 0..1
  compReductionDb: number;
  lufs: LufsTelemetry;
}

export function dbToGain(db: number): number {
  if (db <= -60) return 0;
  return Math.pow(10, db / 20);
}

export function makeTapeCurve(warmth: number): Float32Array<ArrayBuffer> {
  const n = 4096;
  const buf = new ArrayBuffer(n * 4);
  const curve = new Float32Array(buf);
  const w = Math.max(0, Math.min(1, warmth));
  const drive = 1 + w * 3.8;
  const norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    if (w <= 0.005) {
      curve[i] = x;
    } else {
      const sat = Math.tanh(x * drive) / norm;
      // Blend dry + saturated inside the transfer curve so a single series 4x-oversampled
      // WaveShaperNode introduces zero parallel group-delay comb filtering.
      curve[i] = (1 - w) * x + w * sat;
    }
  }
  return curve;
}

export type DeckId = "A" | "B";

export interface PcmChunk {
  start: number;
  end: number;
  samples: Float32Array;
}

export class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private setupPromise: Promise<void> | null = null;
  private worklet: AudioWorkletNode | null = null;
  private lufsNode: AudioWorkletNode | null = null;

  // Mastering nodes
  private inputGain: GainNode | null = null;
  private eqLow: BiquadFilterNode | null = null;
  private eqMid: BiquadFilterNode | null = null;
  private eqHigh: BiquadFilterNode | null = null;
  private deHarsh: BiquadFilterNode | null = null;
  private msMidGain: GainNode | null = null;
  private msSideGain: GainNode | null = null;
  private msSideHighShelf: BiquadFilterNode | null = null;
  private comp: DynamicsCompressorNode | null = null;
  private shaper: WaveShaperNode | null = null;
  private wetBus: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private dryBypassBus: GainNode | null = null;
  private masterGain: GainNode | null = null;

  // Analyzers
  private analyserL: AnalyserNode | null = null;
  private analyserR: AnalyserNode | null = null;
  private analyserFFT: AnalyserNode | null = null;

  private pendingChunks: Array<{ deck: DeckId; chunk: PcmChunk }> = [];
  private params: MasteringParams = {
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
  private bypassed = false;
  private crossfade = 0;
  private deckBGain = 1.0;
  private loopState = { enabled: false, start: 0, end: 0 };

  private scopeL = new Float32Array(512);
  private scopeR = new Float32Array(512);
  private scopeMono = new Float32Array(512);
  private fftRaw = new Uint8Array(1024);
  private fftBands = new Float32Array(64);
  private lufs: LufsTelemetry = {
    momentary: -70,
    shortTerm: -70,
    integrated: -70,
    truePeakDb: -70,
    correlation: 1,
  };

  private onStatus?: (status: {
    state: "playing" | "buffering" | "paused" | "ended";
    positionSec: number;
    frontierASec: number;
    frontierBSec: number;
  }) => void;

  setStatusCallback(
    cb: (status: {
      state: "playing" | "buffering" | "paused" | "ended";
      positionSec: number;
      frontierASec: number;
      frontierBSec: number;
    }) => void
  ) {
    this.onStatus = cb;
  }

  getContext(): AudioContext | null {
    return this.ctx;
  }

  async ensureInitialized(): Promise<AudioContext> {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: 48000 });
      this.setupPromise = this.buildGraph(this.ctx);
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    if (this.setupPromise) {
      await this.setupPromise;
    }
    return this.ctx;
  }

  private async buildGraph(ctx: AudioContext): Promise<void> {
    await ctx.audioWorklet.addModule("/worklet.js");

    this.worklet = new AudioWorkletNode(ctx, "ace-studio-player", {
      outputChannelCount: [2],
    });
    this.lufsNode = new AudioWorkletNode(ctx, "lufs-meter-processor", {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 2,
    });

    this.inputGain = ctx.createGain();
    this.eqLow = ctx.createBiquadFilter();
    this.eqLow.type = "lowshelf";
    this.eqLow.frequency.value = 90;

    this.eqMid = ctx.createBiquadFilter();
    this.eqMid.type = "peaking";
    this.eqMid.frequency.value = 1200;
    this.eqMid.Q.value = 1.1;

    this.eqHigh = ctx.createBiquadFilter();
    this.eqHigh.type = "highshelf";
    this.eqHigh.frequency.value = 8000;

    this.deHarsh = ctx.createBiquadFilter();
    this.deHarsh.type = "peaking";
    this.deHarsh.frequency.value = 3800;
    this.deHarsh.Q.value = 1.6;
    this.deHarsh.gain.value = this.params.deHarshDb ?? 0;

    // M/S Stereo Width Matrix:
    // Mid = 0.5*(L+R), Side = 0.5*(L-R)*width -> L' = Mid+Side, R' = Mid-Side
    const msSplit = ctx.createChannelSplitter(2);
    const msSumMid = ctx.createGain();
    msSumMid.gain.value = 0.5;
    const msSumSide = ctx.createGain();
    msSumSide.gain.value = 0.5;
    const msInvR = ctx.createGain();
    msInvR.gain.value = -1;

    this.msMidGain = ctx.createGain();
    this.msMidGain.gain.value = 1;
    this.msSideGain = ctx.createGain();
    this.msSideGain.gain.value = this.params.stereoWidth;
    this.msSideHighShelf = ctx.createBiquadFilter();
    this.msSideHighShelf.type = "highshelf";
    this.msSideHighShelf.frequency.value = 2200;
    this.msSideHighShelf.gain.value = (this.params.deHarshDb ?? 0) * 0.65;

    const msNegSide = ctx.createGain();
    msNegSide.gain.value = -1;
    const msMerge = ctx.createChannelMerger(2);

    msSplit.connect(msSumMid, 0);
    msSplit.connect(msSumMid, 1);
    msSplit.connect(msSumSide, 0);
    msSplit.connect(msInvR, 1);
    msInvR.connect(msSumSide);

    msSumMid.connect(this.msMidGain);
    msSumSide.connect(this.msSideGain);
    this.msSideGain.connect(this.msSideHighShelf);

    this.msMidGain.connect(msMerge, 0, 0);
    this.msMidGain.connect(msMerge, 0, 1);
    this.msSideHighShelf.connect(msMerge, 0, 0);
    this.msSideHighShelf.connect(msNegSide);
    msNegSide.connect(msMerge, 0, 1);

    this.comp = ctx.createDynamicsCompressor();
    this.comp.knee.value = 6;
    this.comp.attack.value = 0.012;
    this.comp.release.value = 0.16;

    this.shaper = ctx.createWaveShaper();
    this.shaper.oversample = "4x";

    this.wetBus = ctx.createGain();
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.knee.value = 0;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.04;
    this.dryBypassBus = ctx.createGain();
    this.masterGain = ctx.createGain();

    // Analyzers
    const tapSplit = ctx.createChannelSplitter(2);
    this.analyserL = ctx.createAnalyser();
    this.analyserL.fftSize = 1024;
    this.analyserL.smoothingTimeConstant = 0.5;
    this.analyserR = ctx.createAnalyser();
    this.analyserR.fftSize = 1024;
    this.analyserR.smoothingTimeConstant = 0.5;
    this.analyserFFT = ctx.createAnalyser();
    this.analyserFFT.fftSize = 2048;
    this.analyserFFT.smoothingTimeConstant = 0.65;

    // Routing
    this.worklet.connect(this.inputGain);
    this.worklet.connect(this.dryBypassBus);

    this.inputGain.connect(this.eqLow);
    this.eqLow.connect(this.eqMid);
    this.eqMid.connect(this.eqHigh);
    this.eqHigh.connect(this.deHarsh);
    this.deHarsh.connect(msSplit);
    msMerge.connect(this.comp);

    this.comp.connect(this.shaper);
    this.shaper.connect(this.wetBus);

    this.wetBus.connect(this.limiter);
    this.limiter.connect(this.masterGain);
    this.dryBypassBus.connect(this.masterGain);

    this.masterGain.connect(ctx.destination);
    this.masterGain.connect(this.analyserFFT);
    this.masterGain.connect(tapSplit);
    this.masterGain.connect(this.lufsNode);
    tapSplit.connect(this.analyserL, 0);
    tapSplit.connect(this.analyserR, 1);

    this.worklet.port.onmessage = ({ data }) => {
      if (this.onStatus) {
        this.onStatus({
          state: data.state,
          positionSec: (data.position || 0) / 48000,
          frontierASec: (data.frontierA || 0) / 48000,
          frontierBSec: (data.frontierB || 0) / 48000,
        });
      }
    };

    this.lufsNode.port.onmessage = ({ data }) => {
      this.lufs = data as LufsTelemetry;
    };

    // Flush queued chunks and state
    this.applyParamsToNodes();
    this.applyBypass();
    this.worklet.port.postMessage({ kind: "crossfade", value: this.crossfade });
    this.worklet.port.postMessage({ kind: "deck_b_gain", value: this.deckBGain });
    this.worklet.port.postMessage({
      kind: "loop",
      enabled: this.loopState.enabled,
      start: Math.round(this.loopState.start * 48000),
      end: Math.round(this.loopState.end * 48000),
    });

    for (const item of this.pendingChunks) {
      this.worklet.port.postMessage(
        { kind: "chunk", deck: item.deck, ...item.chunk },
        [item.chunk.samples.buffer]
      );
    }
    this.pendingChunks = [];
  }

  setParams(next: MasteringParams) {
    this.params = { ...next };
    this.applyParamsToNodes();
  }

  setBypass(bypass: boolean) {
    this.bypassed = bypass;
    this.applyBypass();
  }

  private applyBypass() {
    if (!this.wetBus || !this.dryBypassBus || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.wetBus.gain.setTargetAtTime(this.bypassed ? 0 : 1, now, 0.012);
    this.dryBypassBus.gain.setTargetAtTime(this.bypassed ? 1 : 0, now, 0.012);
  }

  private applyParamsToNodes() {
    if (!this.ctx || !this.inputGain) return;
    const now = this.ctx.currentTime;
    const p = this.params;
    this.inputGain.gain.setTargetAtTime(dbToGain(p.inputTrimDb), now, 0.015);
    this.eqLow?.gain.setTargetAtTime(p.eqLowDb, now, 0.015);
    this.eqMid?.gain.setTargetAtTime(p.eqMidDb, now, 0.015);
    this.eqMid?.frequency.setTargetAtTime(p.eqMidFreq, now, 0.015);
    this.eqMid?.Q.setTargetAtTime(p.eqMidQ, now, 0.015);
    this.eqHigh?.gain.setTargetAtTime(p.eqHighDb, now, 0.015);
    const dh = Math.max(-6, Math.min(0, p.deHarshDb ?? 0));
    this.deHarsh?.gain.setTargetAtTime(dh, now, 0.015);
    this.msSideHighShelf?.gain.setTargetAtTime(dh * 0.65, now, 0.015);
    this.msSideGain?.gain.setTargetAtTime(p.stereoWidth, now, 0.015);
    this.comp?.threshold.setTargetAtTime(p.compThresholdDb, now, 0.015);
    this.comp?.ratio.setTargetAtTime(p.compRatio, now, 0.015);

    if (this.shaper) {
      this.shaper.curve = makeTapeCurve(p.tapeWarmth);
    }

    if (this.limiter) {
      const ceil = Math.min(0, Math.max(-12, p.limiterCeilingDb ?? -1.0));
      this.limiter.threshold.setTargetAtTime(p.limiterEnabled ? ceil : 0, now, 0.015);
      this.limiter.ratio.setTargetAtTime(p.limiterEnabled ? 20 : 1, now, 0.015);
    }

    this.masterGain?.gain.setTargetAtTime(dbToGain(p.masterGainDb), now, 0.015);
  }

  getEqCurve(freqs: Float32Array): Float32Array {
    const totalDb = new Float32Array(freqs.length);
    if (!this.eqLow || !this.eqMid || !this.eqHigh || !this.deHarsh) return totalDb;
    const mag = new Float32Array(freqs.length);
    const phase = new Float32Array(freqs.length);
    for (const node of [this.eqLow, this.eqMid, this.eqHigh, this.deHarsh]) {
      node.getFrequencyResponse(freqs as Float32Array<ArrayBuffer>, mag, phase);
      for (let i = 0; i < freqs.length; i++) {
        totalDb[i] += 20 * Math.log10(Math.max(1e-5, mag[i]));
      }
    }
    return totalDb;
  }

  appendChunk(deck: DeckId, chunk: PcmChunk) {
    if (this.worklet) {
      this.worklet.port.postMessage(
        { kind: "chunk", deck, ...chunk },
        [chunk.samples.buffer]
      );
    } else {
      this.pendingChunks.push({ deck, chunk });
    }
  }

  replaceRecording(deck: DeckId, chunks: PcmChunk[]) {
    if (this.worklet) {
      this.worklet.port.postMessage(
        { kind: "recording", deck, chunks },
        chunks.map((c) => c.samples.buffer)
      );
    } else {
      this.pendingChunks = this.pendingChunks.filter((p) => p.deck !== deck);
      for (const c of chunks) this.pendingChunks.push({ deck, chunk: c });
    }
  }

  markEnded(deck: DeckId) {
    this.worklet?.port.postMessage({ kind: "end", deck });
  }

  resetDeck(deck: DeckId) {
    this.pendingChunks = this.pendingChunks.filter((p) => p.deck !== deck);
    this.worklet?.port.postMessage({ kind: "reset_deck", deck });
    if (deck === "A") this.lufsNode?.port.postMessage({ kind: "reset" });
  }

  resetAll() {
    this.pendingChunks = [];
    this.worklet?.port.postMessage({ kind: "reset" });
    this.lufsNode?.port.postMessage({ kind: "reset" });
  }

  async setPlaying(play: boolean) {
    await this.ensureInitialized();
    this.worklet?.port.postMessage({ kind: "play", value: play });
  }

  seek(seconds: number) {
    this.worklet?.port.postMessage({ kind: "seek", position: Math.round(seconds * 48000) });
  }

  setLoop(enabled: boolean, startSec: number, endSec: number) {
    this.loopState = { enabled, start: startSec, end: endSec };
    this.worklet?.port.postMessage({
      kind: "loop",
      enabled,
      start: Math.round(startSec * 48000),
      end: Math.round(endSec * 48000),
    });
  }

  setCrossfade(value: number) {
    this.crossfade = Math.min(1, Math.max(0, value));
    this.worklet?.port.postMessage({ kind: "crossfade", value: this.crossfade });
  }

  setDeckBGain(gain: number) {
    this.deckBGain = Math.max(0.1, Math.min(4.0, gain));
    this.worklet?.port.postMessage({ kind: "deck_b_gain", value: this.deckBGain });
  }

  getTelemetry(): AudioMeterSnapshot {
    if (this.analyserL && this.analyserR && this.analyserFFT) {
      this.analyserL.getFloatTimeDomainData(this.scopeL);
      this.analyserR.getFloatTimeDomainData(this.scopeR);
      this.analyserFFT.getByteFrequencyData(this.fftRaw);

      let peakL = 0;
      let peakR = 0;
      for (let i = 0; i < this.scopeL.length; i++) {
        const al = Math.abs(this.scopeL[i]);
        const ar = Math.abs(this.scopeR[i]);
        if (al > peakL) peakL = al;
        if (ar > peakR) peakR = ar;
        this.scopeMono[i] = 0.5 * (this.scopeL[i] + this.scopeR[i]);
      }

      // Map 1024 FFT bins (up to 24 kHz) into 64 logarithmic musical bands (30 Hz - 18 kHz)
      const nyquist = (this.ctx?.sampleRate ?? 48000) / 2;
      const binCount = this.fftRaw.length;
      const minF = 30;
      const maxF = 18000;
      for (let b = 0; b < 64; b++) {
        const f0 = minF * Math.pow(maxF / minF, b / 64);
        const f1 = minF * Math.pow(maxF / minF, (b + 1) / 64);
        const i0 = Math.max(1, Math.floor((f0 / nyquist) * binCount));
        const i1 = Math.min(binCount - 1, Math.max(i0, Math.ceil((f1 / nyquist) * binCount)));
        let sum = 0;
        for (let k = i0; k <= i1; k++) sum += this.fftRaw[k];
        this.fftBands[b] = sum / ((i1 - i0 + 1) * 255);
      }

      return {
        scope: this.scopeMono,
        scopeL: this.scopeL,
        scopeR: this.scopeR,
        fftBands: this.fftBands,
        peakL: Math.min(1, peakL),
        peakR: Math.min(1, peakR),
        compReductionDb: this.comp ? this.comp.reduction : 0,
        lufs: this.lufs,
      };
    }

    return {
      scope: this.scopeMono,
      scopeL: this.scopeL,
      scopeR: this.scopeR,
      fftBands: this.fftBands,
      peakL: 0,
      peakR: 0,
      compReductionDb: 0,
      lufs: this.lufs,
    };
  }
}

export const audioEngine = new StudioAudioEngine();
