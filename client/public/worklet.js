// Dual-deck 48 kHz streaming AudioWorklet + ITU-R BS.1770-4 LUFS / Correlation Meter

class AceStudioPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.decks = {
      A: { chunks: [], cursor: 0, finished: false, frontier: 0 },
      B: { chunks: [], cursor: 0, finished: false, frontier: 0 },
    };
    this.position = 0; // in 48 kHz source frames
    this.play = false;
    this.loopEnabled = false;
    this.loopStart = 0;
    this.loopEnd = 0;
    this.crossfade = 0; // 0 = 100% A, 1 = 100% B
    this.deckBGain = 1.0;
    this.state = "paused";
    this.report = 0;

    this.port.onmessage = ({ data }) => {
      const deckKey = data.deck === "B" ? "B" : "A";
      const deck = this.decks[deckKey];

      if (data.kind === "chunk") {
        deck.chunks.push({ start: data.start, end: data.end, samples: data.samples });
        if (data.end > deck.frontier) deck.frontier = data.end;
      } else if (data.kind === "recording") {
        deck.chunks = data.chunks || [];
        deck.cursor = 0;
        deck.frontier = deck.chunks.length ? deck.chunks[deck.chunks.length - 1].end : 0;
      } else if (data.kind === "end") {
        deck.finished = true;
      } else if (data.kind === "reset_deck") {
        this.decks[deckKey] = { chunks: [], cursor: 0, finished: false, frontier: 0 };
        if (deckKey === "A") {
          this.position = 0;
          this.play = false;
          this.state = "paused";
          this.emitStatus();
        }
      } else if (data.kind === "reset") {
        this.decks.A = { chunks: [], cursor: 0, finished: false, frontier: 0 };
        this.decks.B = { chunks: [], cursor: 0, finished: false, frontier: 0 };
        this.position = 0;
        this.play = false;
        this.loopEnabled = false;
        this.loopStart = 0;
        this.loopEnd = 0;
        this.state = "paused";
        this.emitStatus();
      } else if (data.kind === "play") {
        this.play = Boolean(data.value);
      } else if (data.kind === "seek") {
        this.position = Math.max(0, Number(data.position) || 0);
        this.decks.A.cursor = 0;
        this.decks.B.cursor = 0;
        this.emitStatus();
      } else if (data.kind === "loop") {
        this.loopEnabled = Boolean(data.enabled);
        this.loopStart = Math.max(0, Number(data.start) || 0);
        this.loopEnd = Math.max(0, Number(data.end) || 0);
      } else if (data.kind === "crossfade") {
        this.crossfade = Math.min(1, Math.max(0, Number(data.value) || 0));
      } else if (data.kind === "deck_b_gain") {
        this.deckBGain = Math.max(0.1, Math.min(4.0, Number(data.value) || 1.0));
      }
    };
  }

  sampleDeck(deck, frame, outPair) {
    const chunks = deck.chunks;
    if (!chunks.length) return false;
    if (deck.cursor >= chunks.length) deck.cursor = chunks.length - 1;
    if (frame < chunks[deck.cursor].start) {
      deck.cursor = 0;
    }
    while (deck.cursor < chunks.length && frame >= chunks[deck.cursor].end) {
      deck.cursor++;
    }
    if (deck.cursor >= chunks.length) return false;
    const c = chunks[deck.cursor];
    if (frame < c.start || frame >= c.end) return false;
    const idx = (frame - c.start) * 2;
    outPair[0] = c.samples[idx];
    outPair[1] = c.samples[idx + 1];
    return true;
  }

  emitStatus() {
    this.port.postMessage({
      state: this.state,
      position: this.position,
      frontierA: this.decks.A.frontier,
      frontierB: this.decks.B.frontier,
    });
  }

  process(_inputs, outputs) {
    const channels = outputs[0];
    if (!channels || !channels.length) return true;
    const numSamples = channels[0].length;
    const primary = this.crossfade >= 0.5 && this.decks.B.chunks.length > 0 ? this.decks.B : this.decks.A;
    const atEnd = primary.finished && this.position >= primary.frontier;
    let nextState = this.play ? "buffering" : atEnd ? "ended" : "paused";

    const stride = 48000 / sampleRate;
    const gA = Math.cos(this.crossfade * Math.PI * 0.5);
    const gB = Math.sin(this.crossfade * Math.PI * 0.5);
    const hasB = this.decks.B.chunks.length > 0;
    const pairA = [0, 0];
    const pairB = [0, 0];

    if (this.play) {
      for (let i = 0; i < numSamples; i++) {
        if (this.loopEnabled && this.loopEnd > this.loopStart && this.position >= this.loopEnd) {
          this.position = this.loopStart;
          this.decks.A.cursor = 0;
          this.decks.B.cursor = 0;
        }
        const frame = Math.floor(this.position);
        const okA = this.sampleDeck(this.decks.A, frame, pairA);
        const okB = hasB ? this.sampleDeck(this.decks.B, frame, pairB) : false;

        const primaryOk = this.crossfade >= 0.5 && hasB ? okB : okA;
        if (!primaryOk) {
          nextState = primary.finished ? "ended" : "buffering";
          if (primary.finished) this.play = false;
          for (let j = i; j < numSamples; j++) {
            for (let c = 0; c < channels.length; c++) channels[c][j] = 0;
          }
          break;
        }

        const l = hasB
          ? (okA ? pairA[0] * gA : 0) + (okB ? pairB[0] * this.deckBGain * gB : 0)
          : pairA[0];
        const r = hasB
          ? (okA ? pairA[1] * gA : 0) + (okB ? pairB[1] * this.deckBGain * gB : 0)
          : pairA[1];

        channels[0][i] = l;
        if (channels.length > 1) channels[1][i] = r;
        this.position += stride;
        nextState = "playing";
      }
    } else {
      for (let c = 0; c < channels.length; c++) channels[c].fill(0);
    }

    if (nextState !== this.state || ++this.report >= 12) {
      this.state = nextState;
      this.report = 0;
      this.emitStatus();
    }
    return true;
  }
}

registerProcessor("ace-studio-player", AceStudioPlayer);

// ITU-R BS.1770-4 K-weighted LUFS + True Peak + Stereo Correlation meter
class LufsMeterProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // 48 kHz K-weighting biquad coefficients (BS.1770-4)
    this.s1b = [1.53512485958697, -2.69169618940638, 1.19839281085285];
    this.s1a = [-1.69065929318241, 0.73248077421585];
    this.s2b = [1.0, -2.0, 1.0];
    this.s2a = [-1.99004745483398, 0.99007225036621];
    this.resetState();

    this.port.onmessage = ({ data }) => {
      if (data && data.kind === "reset") {
        this.resetState();
      }
    };
  }

  resetState() {
    this.z = [
      { s1x1: 0, s1x2: 0, s1y1: 0, s1y2: 0, s2x1: 0, s2x2: 0, s2y1: 0, s2y2: 0 },
      { s1x1: 0, s1x2: 0, s1y1: 0, s1y2: 0, s2x1: 0, s2x2: 0, s2y1: 0, s2y2: 0 },
    ];
    this.blockSize = Math.round(sampleRate * 0.1); // 100 ms blocks
    this.accL = 0;
    this.accR = 0;
    this.accCount = 0;
    this.blocks100ms = []; // rolling 30 blocks (3s)
    this.integratedBlocks = []; // ungated blocks above -70 LUFS
    this.truePeak = 0;
    this.corrLL = 0;
    this.corrRR = 0;
    this.corrLR = 0;
    this.emitFrames = 0;
  }

  kFilter(ch, x) {
    const s = this.z[ch];
    const y1 =
      this.s1b[0] * x +
      this.s1b[1] * s.s1x1 +
      this.s1b[2] * s.s1x2 -
      this.s1a[0] * s.s1y1 -
      this.s1a[1] * s.s1y2;
    s.s1x2 = s.s1x1;
    s.s1x1 = x;
    s.s1y2 = s.s1y1;
    s.s1y1 = y1;

    const y2 =
      this.s2b[0] * y1 +
      this.s2b[1] * s.s2x1 +
      this.s2b[2] * s.s2x2 -
      this.s2a[0] * s.s2y1 -
      this.s2a[1] * s.s2y2;
    s.s2x2 = s.s2x1;
    s.s2x1 = y1;
    s.s2y2 = s.s2y1;
    s.s2y1 = y2;
    return y2;
  }

  meanToLufs(meanPower) {
    if (meanPower <= 1e-10) return -70;
    return Math.max(-70, -0.691 + 10 * Math.log10(meanPower));
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const chL = input[0];
    const chR = input.length > 1 ? input[1] : input[0];
    const n = chL.length;

    let sumLL = 0;
    let sumRR = 0;
    let sumLR = 0;
    let peak = this.truePeak * 0.992;

    for (let i = 0; i < n; i++) {
      const l = chL[i];
      const r = chR[i];
      const al = Math.abs(l);
      const ar = Math.abs(r);
      if (al > peak) peak = al;
      if (ar > peak) peak = ar;

      sumLL += l * l;
      sumRR += r * r;
      sumLR += l * r;

      const kl = this.kFilter(0, l);
      const kr = this.kFilter(1, r);
      this.accL += kl * kl;
      this.accR += kr * kr;
      this.accCount++;

      if (this.accCount >= this.blockSize) {
        const blockPower = (this.accL + this.accR) / this.accCount;
        this.blocks100ms.push(blockPower);
        if (this.blocks100ms.length > 30) this.blocks100ms.shift();
        const blockLufs = this.meanToLufs(blockPower);
        if (blockLufs > -70) {
          this.integratedBlocks.push(blockPower);
          if (this.integratedBlocks.length > 6000) this.integratedBlocks.shift();
        }
        this.accL = 0;
        this.accR = 0;
        this.accCount = 0;
      }
    }

    this.truePeak = peak;
    this.corrLL = this.corrLL * 0.85 + sumLL * 0.15;
    this.corrRR = this.corrRR * 0.85 + sumRR * 0.15;
    this.corrLR = this.corrLR * 0.85 + sumLR * 0.15;

    if (++this.emitFrames >= 25) {
      this.emitFrames = 0;
      const mBlocks = this.blocks100ms.slice(-4);
      const momentary = mBlocks.length
        ? this.meanToLufs(mBlocks.reduce((a, b) => a + b, 0) / mBlocks.length)
        : -70;
      const shortTerm = this.blocks100ms.length
        ? this.meanToLufs(this.blocks100ms.reduce((a, b) => a + b, 0) / this.blocks100ms.length)
        : -70;

      let integrated = -70;
      if (this.integratedBlocks.length > 0) {
        const ungatedMean =
          this.integratedBlocks.reduce((a, b) => a + b, 0) / this.integratedBlocks.length;
        const relThreshLufs = this.meanToLufs(ungatedMean) - 10;
        const relThreshPow = Math.pow(10, (relThreshLufs + 0.691) / 10);
        const gated = this.integratedBlocks.filter((p) => p >= relThreshPow);
        if (gated.length > 0) {
          integrated = this.meanToLufs(gated.reduce((a, b) => a + b, 0) / gated.length);
        }
      }

      const denom = Math.sqrt(this.corrLL * this.corrRR);
      const correlation = denom > 1e-12 ? Math.max(-1, Math.min(1, this.corrLR / denom)) : 1;
      const truePeakDb = peak > 1e-6 ? 20 * Math.log10(peak) : -70;

      this.port.postMessage({
        momentary: Number(momentary.toFixed(1)),
        shortTerm: Number(shortTerm.toFixed(1)),
        integrated: Number(integrated.toFixed(1)),
        truePeakDb: Number(truePeakDb.toFixed(1)),
        correlation: Number(correlation.toFixed(2)),
      });
    }
    return true;
  }
}

registerProcessor("lufs-meter-processor", LufsMeterProcessor);
