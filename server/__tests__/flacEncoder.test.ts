import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeWav24BufferToFlac, findMediaBinary, runCommandAsync } from "../flacEncoder.js";

function makeStereoWav24Buffer(durationSec = 0.25, sampleRate = 48000): Buffer {
  const numChannels = 2;
  const bytesPerSample = 3;
  const blockAlign = numChannels * bytesPerSample;
  const length = Math.round(durationSec * sampleRate);
  const dataBytes = length * blockAlign;
  const buf = Buffer.alloc(44 + dataBytes);

  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * blockAlign, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(24, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    const sampleL = Math.round(0.6 * Math.sin((2 * Math.PI * 1000 * i) / sampleRate) * 8388607);
    const sampleR = Math.round(0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 8388607);
    for (const s of [sampleL, sampleR]) {
      buf[offset] = s & 0xff;
      buf[offset + 1] = (s >> 8) & 0xff;
      buf[offset + 2] = (s >> 16) & 0xff;
      offset += 3;
    }
  }
  return buf;
}

function extractWavDataChunk(wavBuf: Buffer): Buffer {
  let offset = 12;
  while (offset + 8 <= wavBuf.length) {
    const id = wavBuf.toString("ascii", offset, offset + 4);
    const size = wavBuf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    if (id === "data") {
      return wavBuf.subarray(dataStart, dataStart + size);
    }
    offset = dataStart + size + (size % 2);
  }
  throw new Error("WAV data chunk not found");
}

async function probeFlac(flacPath: string) {
  const ffprobe = findMediaBinary("ffprobe");
  const { stdout } = await runCommandAsync(ffprobe, [
    "-v",
    "error",
    "-show_entries",
    "stream=codec_name,sample_rate,channels,bits_per_raw_sample",
    "-of",
    "json",
    flacPath,
  ]);
  const parsed = JSON.parse(stdout) as {
    streams: Array<{
      codec_name: string;
      sample_rate: string;
      channels: number;
      bits_per_raw_sample: string;
    }>;
  };
  return parsed.streams[0];
}

describe("flacEncoder", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) {
      await fs.rm(d, { recursive: true, force: true });
    }
  });

  it("encodes 24-bit 48 kHz stereo WAV to bit-exact lossless 24-bit FLAC via ffmpeg", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ace-flac-test-"));
    dirs.push(dir);

    const wavBuf = makeStereoWav24Buffer(0.25, 48000);
    const flacBuf = await encodeWav24BufferToFlac(wavBuf, { compressionLevel: 8 });

    expect(flacBuf.toString("ascii", 0, 4)).toBe("fLaC");
    expect(flacBuf.length).toBeLessThan(wavBuf.length);

    const flacPath = path.join(dir, "out.flac");
    const decodedWavPath = path.join(dir, "decoded.wav");
    await fs.writeFile(flacPath, flacBuf);

    const stream = await probeFlac(flacPath);
    expect(stream.codec_name).toBe("flac");
    expect(stream.sample_rate).toBe("48000");
    expect(stream.channels).toBe(2);
    expect(stream.bits_per_raw_sample).toBe("24");

    await runCommandAsync(findMediaBinary("ffmpeg"), [
      "-y",
      "-v",
      "error",
      "-i",
      flacPath,
      "-c:a",
      "pcm_s24le",
      decodedWavPath,
    ]);
    const decodedWavBuf = await fs.readFile(decodedWavPath);
    const origPcm = extractWavDataChunk(wavBuf);
    const roundTripPcm = extractWavDataChunk(decodedWavBuf);
    expect(Buffer.compare(roundTripPcm, origPcm)).toBe(0);
  });

  it("falls back to python soundfile PCM_24 FLAC encoding when ffmpeg is missing", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ace-flac-fallback-"));
    dirs.push(dir);

    const wavBuf = makeStereoWav24Buffer(0.25, 48000);
    const fsSync = await import("node:fs");
    const pyCandidates = [
      path.resolve(process.cwd(), "engine", ".venv-cuda", "Scripts", "python.exe"),
      path.resolve(process.cwd(), "engine", ".venv-rocm", "Scripts", "python.exe"),
      path.resolve(process.cwd(), "engine", ".venv", "Scripts", "python.exe"),
      path.join(os.homedir(), ".local", "share", "acemusic", "tools", ".venv", "Scripts", "python.exe"),
    ];
    const pythonExe = pyCandidates.find((p) => fsSync.existsSync(p)) || pyCandidates[1];
    const flacBuf = await encodeWav24BufferToFlac(wavBuf, {
      ffmpegExe: "nonexistent-ffmpeg-binary-xyz",
      pythonExe,
    });

    expect(flacBuf.toString("ascii", 0, 4)).toBe("fLaC");

    const flacPath = path.join(dir, "fallback.flac");
    const decodedWavPath = path.join(dir, "fallback_decoded.wav");
    await fs.writeFile(flacPath, flacBuf);

    const stream = await probeFlac(flacPath);
    expect(stream.codec_name).toBe("flac");
    expect(stream.sample_rate).toBe("48000");
    expect(stream.channels).toBe(2);
    expect(stream.bits_per_raw_sample).toBe("24");

    await runCommandAsync(findMediaBinary("ffmpeg"), [
      "-y",
      "-v",
      "error",
      "-i",
      flacPath,
      "-c:a",
      "pcm_s24le",
      decodedWavPath,
    ]);
    const decodedWavBuf = await fs.readFile(decodedWavPath);
    expect(Buffer.compare(extractWavDataChunk(decodedWavBuf), extractWavDataChunk(wavBuf))).toBe(0);
  });

  it("rejects non-WAV buffers cleanly", async () => {
    await expect(encodeWav24BufferToFlac(Buffer.from("not a wav file"))).rejects.toThrow(
      /Invalid WAV payload/
    );
  });
});
