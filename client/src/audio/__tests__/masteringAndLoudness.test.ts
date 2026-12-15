import { describe, expect, it } from "vitest";
import { makeTapeCurve } from "../masteringChain.ts";
import { DEFAULT_MASTERING } from "../../stores/useAudioStore.ts";
import {
  applyLoudnessTargetAndCeiling,
  buildMasteredFilename,
  computeLevelMatchGain,
  encodeWav24,
  measureIntegratedLufs,
} from "../offlineBounce.ts";

function makeStereoSine(amp: number, durationSec = 1.0, sampleRate = 48000, freq = 1000) {
  const n = Math.round(durationSec * sampleRate);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
    left[i] = v;
    right[i] = v;
  }
  return { left, right };
}

describe("masteringAndLoudness", () => {
  it("measures integrated LUFS and scales cleanly to -14 LUFS and -9 LUFS with -1 dBTP ceiling", () => {
    // Low-level signal (~-25 dBFS stereo sine)
    const { left, right } = makeStereoSine(0.05, 1.0);
    const lufsBefore = measureIntegratedLufs(left, right, 48000);
    expect(lufsBefore).toBeLessThan(-20);

    const streamRes = applyLoudnessTargetAndCeiling(left, right, 48000, -14, -1.0);
    const lufsAfter14 = measureIntegratedLufs(left, right, 48000);
    expect(streamRes.appliedGainDb).toBeGreaterThan(5);
    expect(lufsAfter14).toBeCloseTo(-14, 0);
    expect(streamRes.peakAfterDb).toBeLessThanOrEqual(-0.98);

    // Hot signal pushed toward -9 LUFS while ceiling enforces <= -1.0 dBTP
    const hot = makeStereoSine(0.85, 1.0);
    const clubRes = applyLoudnessTargetAndCeiling(hot.left, hot.right, 48000, -9, -1.0);
    expect(clubRes.peakAfterDb).toBeLessThanOrEqual(-0.99);
  });

  it("computes clamped Deck B level-match gain relative to Deck A", () => {
    const loud = new Float32Array(4800).fill(0.4);
    const quiet = new Float32Array(4800).fill(0.1);
    const gainUp = computeLevelMatchGain([{ samples: loud }], [{ samples: quiet }]);
    expect(gainUp).toBeCloseTo(4.0, 2);

    const tiny = new Float32Array(4800).fill(0.01);
    const clampedUp = computeLevelMatchGain([{ samples: loud }], [{ samples: tiny }]);
    expect(clampedUp).toBe(4.0);

    const clampedDown = computeLevelMatchGain([{ samples: tiny }], [{ samples: loud }]);
    expect(clampedDown).toBe(0.25);
  });

  it("produces an odd-symmetric monotonic inline-blended tape curve with deHarshDb default", () => {
    expect(DEFAULT_MASTERING.deHarshDb).toBe(0);
    const dry = makeTapeCurve(0);
    expect(dry.length).toBe(4096);
    expect(dry[0]).toBeCloseTo(-1, 5);
    expect(dry[dry.length - 1]).toBeCloseTo(1, 5);

    const warm = makeTapeCurve(0.42);
    expect(warm[0]).toBeCloseTo(-1, 5);
    expect(warm[warm.length - 1]).toBeCloseTo(1, 5);
    // Odd symmetry: curve[i] + curve[n - 1 - i] == 0
    for (const idx of [100, 750, 1500]) {
      expect(warm[idx] + warm[warm.length - 1 - idx]).toBeCloseTo(0, 5);
    }
    // Strictly increasing (no foldback)
    for (let i = 1; i < warm.length; i++) {
      expect(warm[i]).toBeGreaterThan(warm[i - 1]);
    }
  });

  it("builds sanitized mastered WAV and FLAC filenames for all LUFS targets", () => {
    expect(buildMasteredFilename("Sleighula (Remix!)", null, "wav")).toBe(
      "Sleighula_Remix-mastered-24bit.wav"
    );
    expect(buildMasteredFilename("Sleighula (Remix!)", null, "flac")).toBe(
      "Sleighula_Remix-mastered-24bit.flac"
    );
    expect(buildMasteredFilename("Midnight Drive", -14, "flac")).toBe(
      "Midnight_Drive_14LUFS-mastered-24bit.flac"
    );
    expect(buildMasteredFilename("Club Weapon", -9, "wav")).toBe(
      "Club_Weapon_9LUFS-mastered-24bit.wav"
    );
    expect(buildMasteredFilename("   ", -14, "flac", "ace-flash-track")).toBe(
      "ace-flash-track_14LUFS-mastered-24bit.flac"
    );
  });

  it("writes a valid 48 kHz stereo 24-bit PCM WAV header in encodeWav24", async () => {
    const { left, right } = makeStereoSine(0.25, 0.1, 48000);
    const mockBuffer = {
      numberOfChannels: 2,
      length: left.length,
      sampleRate: 48000,
      getChannelData: (ch: number) => (ch === 0 ? left : right),
    } as unknown as AudioBuffer;

    const blob = encodeWav24(mockBuffer);
    const ab = await blob.arrayBuffer();
    const view = new DataView(ab);
    const readTag = (off: number) =>
      String.fromCharCode(
        view.getUint8(off),
        view.getUint8(off + 1),
        view.getUint8(off + 2),
        view.getUint8(off + 3)
      );

    expect(blob.type).toBe("audio/wav");
    expect(ab.byteLength).toBe(44 + left.length * 2 * 3);
    expect(readTag(0)).toBe("RIFF");
    expect(readTag(8)).toBe("WAVE");
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint16(34, true)).toBe(24);
    expect(readTag(36)).toBe("data");
  });
});
