import { aceClient } from "../api/aceClient.ts";
import { dbToGain, makeTapeCurve, type MasteringParams } from "./masteringChain.ts";

export type MasterBounceFormat = "wav" | "flac";

/**
 * Builds a sanitized mastered export filename including optional LUFS suffix.
 */
export function buildMasteredFilename(
  title: string | undefined,
  targetLufs: number | null,
  format: MasterBounceFormat,
  fallback = "ace-track"
): string {
  const clean =
    ((title ?? "").trim() || fallback)
      .replace(/[^a-z0-9_-]+/gi, "_")
      .replace(/^_+|_+$/g, "") || fallback;
  const lufsTag = targetLufs !== null ? `_${Math.abs(targetLufs)}LUFS` : "";
  return `${clean}${lufsTag}-mastered-24bit.${format}`;
}

/**
 * Encodes an AudioBuffer (48 kHz stereo) into a standard 24-bit PCM stereo WAV Blob.
 */
export function encodeWav24(buffer: AudioBuffer): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const length = buffer.length;
  const sampleRate = buffer.sampleRate;
  const bytesPerSample = 3; // 24-bit
  const blockAlign = numChannels * bytesPerSample;
  const dataBytes = length * blockAlign;
  const out = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(out);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // linear PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 24, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  const ch0 = buffer.getChannelData(0);
  const ch1 = numChannels > 1 ? buffer.getChannelData(1) : ch0;

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = c === 0 ? ch0[i] : ch1[i];
      // TPDF dither at +/- 1 LSB (24-bit)
      const dither = (Math.random() - Math.random()) / 8388607;
      const clamped = Math.max(-1, Math.min(1, sample + dither));
      const intVal = Math.max(-8388608, Math.min(8388607, Math.round(clamped * 8388607)));
      view.setUint8(offset, intVal & 0xff);
      view.setUint8(offset + 1, (intVal >> 8) & 0xff);
      view.setUint8(offset + 2, (intVal >> 16) & 0xff);
      offset += 3;
    }
  }

  return new Blob([out], { type: "audio/wav" });
}

const S1B = [1.53512485958697, -2.69169618940638, 1.19839281085285];
const S1A = [-1.69065929318241, 0.73248077421585];
const S2B = [1.0, -2.0, 1.0];
const S2A = [-1.99004745483398, 0.99007225036621];

function meanPowerToLufs(meanPower: number): number {
  if (meanPower <= 1e-10) return -70;
  return Math.max(-70, -0.691 + 10 * Math.log10(meanPower));
}

/**
 * Measures integrated ITU-R BS.1770-4 K-weighted LUFS across stereo channels.
 */
export function measureIntegratedLufs(
  left: Float32Array,
  right: Float32Array,
  sampleRate = 48000
): number {
  const n = Math.min(left.length, right.length);
  if (n === 0) return -70;

  let l1x1 = 0, l1x2 = 0, l1y1 = 0, l1y2 = 0, l2x1 = 0, l2x2 = 0, l2y1 = 0, l2y2 = 0;
  let r1x1 = 0, r1x2 = 0, r1y1 = 0, r1y2 = 0, r2x1 = 0, r2x2 = 0, r2y1 = 0, r2y2 = 0;

  const blockSize = Math.max(1, Math.round(sampleRate * 0.1));
  const blocks: number[] = [];
  let acc = 0;
  let count = 0;
  let totalEnergy = 0;

  for (let i = 0; i < n; i++) {
    const xl = left[i];
    const yl1 = S1B[0] * xl + S1B[1] * l1x1 + S1B[2] * l1x2 - S1A[0] * l1y1 - S1A[1] * l1y2;
    l1x2 = l1x1; l1x1 = xl; l1y2 = l1y1; l1y1 = yl1;
    const yl2 = S2B[0] * yl1 + S2B[1] * l2x1 + S2B[2] * l2x2 - S2A[0] * l2y1 - S2A[1] * l2y2;
    l2x2 = l2x1; l2x1 = yl1; l2y2 = l2y1; l2y1 = yl2;

    const xr = right[i];
    const yr1 = S1B[0] * xr + S1B[1] * r1x1 + S1B[2] * r1x2 - S1A[0] * r1y1 - S1A[1] * r1y2;
    r1x2 = r1x1; r1x1 = xr; r1y2 = r1y1; r1y1 = yr1;
    const yr2 = S2B[0] * yr1 + S2B[1] * r2x1 + S2B[2] * r2x2 - S2A[0] * r2y1 - S2A[1] * r2y2;
    r2x2 = r2x1; r2x1 = yr1; r2y2 = r2y1; r2y1 = yr2;

    const p = yl2 * yl2 + yr2 * yr2;
    acc += p;
    totalEnergy += p;
    count++;
    if (count >= blockSize) {
      const meanP = acc / count;
      if (meanPowerToLufs(meanP) > -70) blocks.push(meanP);
      acc = 0;
      count = 0;
    }
  }

  if (blocks.length === 0) {
    return meanPowerToLufs(totalEnergy / n);
  }
  const ungatedMean = blocks.reduce((a, b) => a + b, 0) / blocks.length;
  const relThreshLufs = meanPowerToLufs(ungatedMean) - 10;
  const relThreshPow = Math.pow(10, (relThreshLufs + 0.691) / 10);
  const gated = blocks.filter((b) => b >= relThreshPow);
  const finalMean = gated.length
    ? gated.reduce((a, b) => a + b, 0) / gated.length
    : ungatedMean;
  return Number(meanPowerToLufs(finalMean).toFixed(2));
}

/**
 * Scales stereo buffers in-place to hit a target LUFS loudness and enforces
 * a brickwall true-peak ceiling via instant-attack / 40ms-release limiting.
 */
export function applyLoudnessTargetAndCeiling(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  targetLufs: number | null,
  ceilingDb: number | null
): { appliedGainDb: number; peakBeforeDb: number; peakAfterDb: number } {
  const n = Math.min(left.length, right.length);
  let peakBefore = 0;
  for (let i = 0; i < n; i++) {
    const p = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    if (p > peakBefore) peakBefore = p;
  }

  let appliedGainDb = 0;
  if (targetLufs !== null && Number.isFinite(targetLufs)) {
    const curLufs = measureIntegratedLufs(left, right, sampleRate);
    if (curLufs > -65) {
      appliedGainDb = Math.max(-24, Math.min(24, targetLufs - curLufs));
      const gainLin = Math.pow(10, appliedGainDb / 20);
      for (let i = 0; i < n; i++) {
        left[i] *= gainLin;
        right[i] *= gainLin;
      }
    }
  }

  if (ceilingDb !== null && Number.isFinite(ceilingDb)) {
    const clampedDb = Math.min(0, Math.max(-12, ceilingDb));
    const ceilingLin = Math.pow(10, clampedDb / 20);
    const releaseCoeff = Math.exp(-1 / (Math.max(1, sampleRate) * 0.04));
    let envGain = 1.0;

    for (let i = 0; i < n; i++) {
      const p = Math.max(Math.abs(left[i]), Math.abs(right[i]));
      const desired = p > ceilingLin ? ceilingLin / p : 1.0;
      if (desired < envGain) {
        envGain = desired;
      } else {
        envGain = envGain * releaseCoeff + (1 - releaseCoeff);
      }
      left[i] = Math.max(-ceilingLin, Math.min(ceilingLin, left[i] * envGain));
      right[i] = Math.max(-ceilingLin, Math.min(ceilingLin, right[i] * envGain));
    }
  }

  let peakAfter = 0;
  for (let i = 0; i < n; i++) {
    const p = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    if (p > peakAfter) peakAfter = p;
  }

  return {
    appliedGainDb: Number(appliedGainDb.toFixed(2)),
    peakBeforeDb: peakBefore > 1e-6 ? Number((20 * Math.log10(peakBefore)).toFixed(2)) : -70,
    peakAfterDb: peakAfter > 1e-6 ? Number((20 * Math.log10(peakAfter)).toFixed(2)) : -70,
  };
}

/**
 * Computes linear gain multiplier for Deck B so its perceived RMS matches Deck A.
 */
export function computeLevelMatchGain(
  chunksA: Array<{ samples: Float32Array }>,
  chunksB: Array<{ samples: Float32Array }>
): number {
  const rmsOf = (chunks: Array<{ samples: Float32Array }>) => {
    let sum = 0;
    let cnt = 0;
    for (const c of chunks) {
      const arr = c.samples;
      for (let i = 0; i < arr.length; i += 8) {
        const s = arr[i];
        sum += s * s;
        cnt++;
      }
    }
    return cnt > 0 ? Math.sqrt(sum / cnt) : 0;
  };
  const rmsA = rmsOf(chunksA);
  const rmsB = rmsOf(chunksB);
  if (rmsA <= 1e-5 || rmsB <= 1e-5) return 1.0;
  return Math.max(0.25, Math.min(4.0, Math.round((rmsA / rmsB) * 1000) / 1000));
}

/**
 * Fetches full 48 kHz track-normalized stereo PCM from the acemusic daemon,
 * processes it faster-than-real-time through an OfflineAudioContext with the
 * active Mastering Rack parameters, optionally normalizes to target LUFS + ceiling,
 * and returns a 24-bit stereo WAV Blob.
 */
export async function bounceMasteredWavFromSession(
  sessionId: string,
  totalFrames: number,
  params: MasteringParams,
  bypassed: boolean,
  onProgress?: (pct: number) => void,
  targetLufs: number | null = null
): Promise<Blob> {
  if (totalFrames <= 0) throw new Error("Song has no audio frames yet");
  onProgress?.(0.05);

  const sliceMax = 1_152_000; // 24s per request (< 32s API limit)
  const leftAll = new Float32Array(totalFrames);
  const rightAll = new Float32Array(totalFrames);

  let cursor = 0;
  while (cursor < totalFrames) {
    const end = Math.min(totalFrames, cursor + sliceMax);
    const res = await fetch(
      `/api/sessions/${encodeURIComponent(sessionId)}/pcm?start=${cursor}&end=${end}&mix=track`
    );
    if (!res.ok) throw new Error(`Failed fetching PCM slice (${res.status})`);
    const ab = await res.arrayBuffer();
    const interleaved = new Float32Array(ab);
    const framesRead = Math.floor(interleaved.length / 2);
    for (let i = 0; i < framesRead; i++) {
      leftAll[cursor + i] = interleaved[i * 2];
      rightAll[cursor + i] = interleaved[i * 2 + 1];
    }
    cursor = end;
    onProgress?.(0.05 + 0.45 * (cursor / totalFrames));
  }

  const offline = new OfflineAudioContext(2, totalFrames, 48000);
  const srcBuf = offline.createBuffer(2, totalFrames, 48000);
  srcBuf.copyToChannel(leftAll, 0);
  srcBuf.copyToChannel(rightAll, 1);

  const src = offline.createBufferSource();
  src.buffer = srcBuf;

  const masterGain = offline.createGain();
  masterGain.gain.value = bypassed ? 1 : dbToGain(params.masterGainDb);
  masterGain.connect(offline.destination);

  if (bypassed) {
    src.connect(masterGain);
  } else {
    const inputGain = offline.createGain();
    inputGain.gain.value = dbToGain(params.inputTrimDb);

    const eqLow = offline.createBiquadFilter();
    eqLow.type = "lowshelf";
    eqLow.frequency.value = 90;
    eqLow.gain.value = params.eqLowDb;

    const eqMid = offline.createBiquadFilter();
    eqMid.type = "peaking";
    eqMid.frequency.value = params.eqMidFreq;
    eqMid.Q.value = params.eqMidQ;
    eqMid.gain.value = params.eqMidDb;

    const eqHigh = offline.createBiquadFilter();
    eqHigh.type = "highshelf";
    eqHigh.frequency.value = 8000;
    eqHigh.gain.value = params.eqHighDb;

    const dh = Math.max(-6, Math.min(0, params.deHarshDb ?? 0));
    const deHarsh = offline.createBiquadFilter();
    deHarsh.type = "peaking";
    deHarsh.frequency.value = 3800;
    deHarsh.Q.value = 1.6;
    deHarsh.gain.value = dh;

    // M/S Stereo Width
    const msSplit = offline.createChannelSplitter(2);
    const sumMid = offline.createGain();
    sumMid.gain.value = 0.5;
    const sumSide = offline.createGain();
    sumSide.gain.value = 0.5;
    const invR = offline.createGain();
    invR.gain.value = -1;
    const sideGain = offline.createGain();
    sideGain.gain.value = params.stereoWidth;
    const sideHighShelf = offline.createBiquadFilter();
    sideHighShelf.type = "highshelf";
    sideHighShelf.frequency.value = 2200;
    sideHighShelf.gain.value = dh * 0.65;
    const negSide = offline.createGain();
    negSide.gain.value = -1;
    const msMerge = offline.createChannelMerger(2);

    msSplit.connect(sumMid, 0);
    msSplit.connect(sumMid, 1);
    msSplit.connect(sumSide, 0);
    msSplit.connect(invR, 1);
    invR.connect(sumSide);
    sumSide.connect(sideGain);
    sideGain.connect(sideHighShelf);
    sumMid.connect(msMerge, 0, 0);
    sumMid.connect(msMerge, 0, 1);
    sideHighShelf.connect(msMerge, 0, 0);
    sideHighShelf.connect(negSide);
    negSide.connect(msMerge, 0, 1);

    const comp = offline.createDynamicsCompressor();
    comp.threshold.value = params.compThresholdDb;
    comp.ratio.value = params.compRatio;
    comp.knee.value = 6;
    comp.attack.value = 0.012;
    comp.release.value = 0.16;

    const shaper = offline.createWaveShaper();
    shaper.oversample = "4x";
    shaper.curve = makeTapeCurve(params.tapeWarmth);

    const limiter = offline.createDynamicsCompressor();
    limiter.knee.value = 0;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.04;
    limiter.threshold.value = params.limiterEnabled
      ? Math.min(0, Math.max(-12, params.limiterCeilingDb ?? -1.0))
      : 0;
    limiter.ratio.value = params.limiterEnabled ? 20 : 1;

    src.connect(inputGain);
    inputGain.connect(eqLow);
    eqLow.connect(eqMid);
    eqMid.connect(eqHigh);
    eqHigh.connect(deHarsh);
    deHarsh.connect(msSplit);
    msMerge.connect(comp);
    comp.connect(shaper);
    shaper.connect(limiter);
    limiter.connect(masterGain);
  }

  src.start(0);
  onProgress?.(0.65);
  const rendered = await offline.startRendering();
  onProgress?.(0.85);
  const chL = rendered.getChannelData(0);
  const chR = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : chL;
  const ceiling = bypassed
    ? targetLufs !== null
      ? -1.0
      : null
    : params.limiterEnabled
      ? params.limiterCeilingDb ?? -1.0
      : targetLufs !== null
        ? -1.0
        : null;
  applyLoudnessTargetAndCeiling(chL, chR, 48000, targetLufs, ceiling);
  onProgress?.(0.94);
  const blob = encodeWav24(rendered);
  onProgress?.(1.0);
  return blob;
}

/**
 * Renders a mastered 24-bit stereo WAV or lossless 24-bit FLAC Blob from a session.
 */
export async function bounceMasteredFromSession(
  sessionId: string,
  totalFrames: number,
  params: MasteringParams,
  bypassed: boolean,
  format: MasterBounceFormat = "wav",
  onProgress?: (pct: number) => void,
  targetLufs: number | null = null,
  filename?: string
): Promise<Blob> {
  if (format === "wav") {
    return bounceMasteredWavFromSession(
      sessionId,
      totalFrames,
      params,
      bypassed,
      onProgress,
      targetLufs
    );
  }
  const wavBlob = await bounceMasteredWavFromSession(
    sessionId,
    totalFrames,
    params,
    bypassed,
    (pct) => onProgress?.(pct * 0.88),
    targetLufs
  );
  onProgress?.(0.9);
  const flacBlob = await aceClient.encodeMasteredFlac(wavBlob, filename);
  onProgress?.(1.0);
  return flacBlob;
}
