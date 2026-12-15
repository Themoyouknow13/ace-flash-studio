import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Locates local ffmpeg or ffprobe binaries via PATH or WinGet packages.
 */
export function findMediaBinary(name: "ffmpeg" | "ffprobe"): string {
  const exe = `${name}.exe`;
  const where = spawnSync("where", [exe], { encoding: "utf-8", windowsHide: true });
  if (where.status === 0 && where.stdout) {
    const first = where.stdout
      .split(/\r?\n/)
      .find((l) => l.trim().toLowerCase().endsWith(exe));
    if (first && fs.existsSync(first.trim())) return first.trim();
  }
  const localApp = process.env.LOCALAPPDATA || "";
  if (localApp) {
    const wingetRoot = path.join(localApp, "Microsoft", "WinGet", "Packages");
    if (fs.existsSync(wingetRoot)) {
      const stack = [wingetRoot];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
          const full = path.join(cur, ent.name);
          if (ent.isDirectory()) stack.push(full);
          else if (ent.name.toLowerCase() === exe) return full;
        }
      }
    }
  }
  return exe;
}

/**
 * Executes a child process asynchronously without showing a console window on Windows.
 */
export function runCommandAsync(
  cmd: string,
  args: string[],
  cwd?: string
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf-8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf-8");
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr.trim() || `${path.basename(cmd)} exited with code ${code ?? -1}`));
    });
  });
}

export interface FlacEncodeOptions {
  ffmpegExe?: string;
  pythonExe?: string;
  compressionLevel?: number;
}

/**
 * Encodes a 24-bit PCM stereo WAV Buffer into a lossless 24-bit FLAC Buffer
 * using ffmpeg (primary) with soundfile fallback.
 */
export async function encodeWav24BufferToFlac(
  wavBuffer: Buffer,
  options?: FlacEncodeOptions
): Promise<Buffer> {
  if (
    wavBuffer.length < 44 ||
    wavBuffer.toString("ascii", 0, 4) !== "RIFF" ||
    wavBuffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("Invalid WAV payload: expected RIFF/WAVE header");
  }

  const rawLevel = options?.compressionLevel;
  const level =
    rawLevel !== undefined && Number.isFinite(rawLevel)
      ? Math.max(0, Math.min(12, Math.round(rawLevel)))
      : 8;

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ace-master-flac-"));
  const inWav = path.join(tmpDir, "input.wav");
  const outFlac = path.join(tmpDir, "output.flac");

  try {
    await fsp.writeFile(inWav, wavBuffer);

    const ffmpegExe = options?.ffmpegExe || findMediaBinary("ffmpeg");
    try {
      await runCommandAsync(ffmpegExe, [
        "-y",
        "-v",
        "error",
        "-i",
        inWav,
        "-c:a",
        "flac",
        "-sample_fmt",
        "s32",
        "-bits_per_raw_sample",
        "24",
        "-compression_level",
        String(level),
        outFlac,
      ]);
    } catch (primaryErr) {
      const primaryMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
      const pyExe = options?.pythonExe;
      if (pyExe && fs.existsSync(pyExe)) {
        try {
          const pyScript = [
            "import sys, soundfile as sf",
            "data, sr = sf.read(sys.argv[1], dtype='int32')",
            "sf.write(sys.argv[2], data, sr, format='FLAC', subtype='PCM_24')",
          ].join("; ");
          await runCommandAsync(pyExe, ["-c", pyScript, inWav, outFlac]);
        } catch (fallbackErr) {
          const fallbackMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
          throw new Error(
            `24-bit FLAC encoding failed (ffmpeg: ${primaryMsg}; soundfile fallback: ${fallbackMsg})`
          );
        }
      } else {
        throw new Error(`24-bit FLAC encoding failed (${primaryMsg})`);
      }
    }

    const flacBuf = await fsp.readFile(outFlac);
    if (flacBuf.length < 42 || flacBuf.toString("ascii", 0, 4) !== "fLaC") {
      throw new Error("Encoded output is not a valid FLAC stream");
    }
    return flacBuf;
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
