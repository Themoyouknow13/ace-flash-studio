import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { GpuSnapshot } from "./gpuTelemetry.js";

export type DereverbMode = "gentle" | "studio" | "aggressive" | "off";
export type RescueDeviceMode = "auto" | "cuda" | "cpu";

export interface VocalRescueOptions {
  dereverb?: DereverbMode;
  apollo?: boolean;
  deMetallic?: number;
  centerFocus?: number;
  reverbWet?: number;
  vocalGainDb?: number;
  device?: RescueDeviceMode;
  forceReseparate?: boolean;
}

export interface SeedVcOptions {
  refAudio?: string;
  diffusionSteps?: number;
  semiToneShift?: number;
  autoF0Adjust?: boolean;
  reverbWet?: number;
  vocalGainDb?: number;
  device?: RescueDeviceMode;
}

export interface VocalRescueProgressEvent {
  sessionId: string;
  mode: "rescue" | "seedvc";
  stage: string;
  pct: number;
  message: string;
}

export interface VocalRescueFileInfo {
  name: string;
  file: string;
  bytes: number;
  sampleRate: number;
  durationSec: number;
  url: string;
}

export interface VocalClarityMetrics {
  activeSec: number;
  flatness15to8k: number;
  sideMid2to8kDb: number;
}

export interface VocalRescueState {
  sessionId: string;
  ready: boolean;
  deviceUsed?: string;
  elapsedSec?: number;
  durationSec?: number;
  seedVcDeviceUsed?: string;
  seedVcElapsedSec?: number;
  rescueOptions?: Record<string, unknown>;
  seedVcOptions?: Record<string, unknown>;
  metrics?: {
    raw?: VocalClarityMetrics;
    rescued?: VocalClarityMetrics;
    seedvc?: VocalClarityMetrics;
  };
  files: VocalRescueFileInfo[];
}

export interface VoiceRefInfo {
  file: string;
  name: string;
  bytes: number;
  url: string;
  updatedAt: number;
}

const SESSION_ID_RE = /^[a-f0-9]{8,64}$/i;
const SAFE_OUTPUT_WAV_RE = /^[a-z0-9_-]+\.wav$/i;
const SAFE_REF_RE = /^[a-z0-9._-]+\.(?:wav|mp3|flac|m4a|ogg)$/i;

const EXPOSED_FILES: Array<{ file: string; name: string }> = [
  { file: "rescued_mix.wav", name: "Rescued Full Mix (48kHz)" },
  { file: "vocals_rescued.wav", name: "Rescued Dry Vocal" },
  { file: "vc_mix.wav", name: "Seed-VC Full Mix (48kHz)" },
  { file: "vocals_vc.wav", name: "Seed-VC Singing Vocal" },
  { file: "vocals_dereverb.wav", name: "De-Reverbed Vocal" },
  { file: "vocals_apollo.wav", name: "Apollo Restored Vocal" },
  { file: "vocals_raw.wav", name: "Raw Extracted Vocal" },
  { file: "instrumental.wav", name: "Untouched Instrumental" },
  { file: "vocal_reverb_tail.wav", name: "Stripped Metallic Reverb Tail" },
];

async function readWavStats(filePath: string): Promise<{ bytes: number; sampleRate: number; durationSec: number }> {
  const st = await fsp.stat(filePath);
  let sampleRate = 44100;
  let durationSec = 0;
  try {
    const fh = await fsp.open(filePath, "r");
    try {
      const hdr = Buffer.alloc(44);
      const { bytesRead } = await fh.read(hdr, 0, 44, 0);
      if (bytesRead >= 36 && hdr.toString("ascii", 0, 4) === "RIFF") {
        const sr = hdr.readUInt32LE(24);
        const byteRate = hdr.readUInt32LE(28);
        if (sr > 0) sampleRate = sr;
        if (byteRate > 0) {
          durationSec = Math.round(((Math.max(0, st.size - 44)) / byteRate) * 100) / 100;
        }
      }
    } finally {
      await fh.close();
    }
  } catch {
    // ignore header parse errors
  }
  return { bytes: st.size, sampleRate, durationSec };
}

function sanitizeRefName(raw: string): string {
  const base = path.basename(raw).replace(/[^a-z0-9._-]+/gi, "_").replace(/^_+|_+$/g, "");
  if (!SAFE_REF_RE.test(base)) {
    const stem = (base.replace(/\.[^.]+$/, "") || "voice_ref").slice(0, 48);
    const extMatch = base.match(/\.(wav|mp3|flac|m4a|ogg)$/i);
    return `${stem}${extMatch ? extMatch[0].toLowerCase() : ".wav"}`;
  }
  return base.slice(0, 72);
}

export class VocalRescueManager {
  private repoRoot: string;
  private rootDir: string;
  private modelsDir: string;
  private seedVcDir: string;
  private cacheRoot: string;
  private voiceRefsDir: string;
  private rescuedExportDir: string;
  private activeJob: { sessionId: string; mode: "rescue" | "seedvc" } | null = null;

  constructor(repoRoot: string, vocalRescueDir: string) {
    this.repoRoot = repoRoot;
    this.rootDir = vocalRescueDir;
    this.modelsDir = path.join(vocalRescueDir, "models");
    this.seedVcDir = path.join(vocalRescueDir, "seed-vc");
    this.cacheRoot = path.join(vocalRescueDir, "cache");
    this.voiceRefsDir = path.join(vocalRescueDir, "voice-refs");
    this.rescuedExportDir = path.join(os.homedir(), "Music", "ACE Flash Studio", "Rescued");
  }

  private getPythonPath(): string {
    return path.join(this.rootDir, ".venv", "Scripts", "python.exe");
  }

  private getScriptPath(): string {
    return path.join(this.repoRoot, "scripts", "vocal-rescue.py");
  }

  getRescuedExportDir(): string {
    return this.rescuedExportDir;
  }

  validateSessionId(sessionId: string): string {
    if (!SESSION_ID_RE.test(sessionId)) {
      throw new Error(`Invalid sessionId: ${sessionId}`);
    }
    return sessionId;
  }

  validateOutputFile(file: string): string {
    if (!SAFE_OUTPUT_WAV_RE.test(file) || file.startsWith("_")) {
      throw new Error(`Invalid rescue file: ${file}`);
    }
    return file;
  }

  validateVoiceRefFile(file: string): string {
    if (!SAFE_REF_RE.test(file)) {
      throw new Error(`Invalid voice reference filename: ${file}`);
    }
    return file;
  }

  getStatus() {
    const py = this.getPythonPath();
    const apolloCkpt = path.join(this.modelsDir, "apollo", "model_apollo_vocals_ep_54.ckpt");
    const script = this.getScriptPath();
    return {
      ready: fs.existsSync(py) && fs.existsSync(apolloCkpt) && fs.existsSync(script),
      seedVcReady:
        fs.existsSync(py) &&
        fs.existsSync(path.join(this.seedVcDir, "inference.py")) &&
        fs.existsSync(script),
      vocalRescueDir: this.rootDir,
      activeJob: this.activeJob,
    };
  }

  async getSessionRescue(sessionId: string): Promise<VocalRescueState> {
    const sid = this.validateSessionId(sessionId);
    const outDir = path.join(this.cacheRoot, sid);
    const files: VocalRescueFileInfo[] = [];
    let meta: Record<string, unknown> = {};

    if (fs.existsSync(outDir)) {
      const metaPath = path.join(outDir, "meta.json");
      if (fs.existsSync(metaPath)) {
        try {
          meta = JSON.parse(await fsp.readFile(metaPath, "utf-8")) as Record<string, unknown>;
        } catch {
          meta = {};
        }
      }

      for (const spec of EXPOSED_FILES) {
        const fp = path.join(outDir, spec.file);
        if (!fs.existsSync(fp)) continue;
        const st = await readWavStats(fp);
        files.push({
          name: spec.name,
          file: spec.file,
          bytes: st.bytes,
          sampleRate: st.sampleRate,
          durationSec: st.durationSec,
          url: `/studio-api/vocal-rescue/${encodeURIComponent(sid)}/file/${encodeURIComponent(spec.file)}`,
        });
      }
    }

    return {
      sessionId: sid,
      ready: files.length > 0,
      deviceUsed: typeof meta.deviceUsed === "string" ? meta.deviceUsed : undefined,
      elapsedSec: typeof meta.elapsedSec === "number" ? meta.elapsedSec : undefined,
      durationSec: typeof meta.durationSec === "number" ? meta.durationSec : undefined,
      seedVcDeviceUsed: typeof meta.seedVcDeviceUsed === "string" ? meta.seedVcDeviceUsed : undefined,
      seedVcElapsedSec: typeof meta.seedVcElapsedSec === "number" ? meta.seedVcElapsedSec : undefined,
      rescueOptions:
        meta.rescueOptions && typeof meta.rescueOptions === "object"
          ? (meta.rescueOptions as Record<string, unknown>)
          : undefined,
      seedVcOptions:
        meta.seedVcOptions && typeof meta.seedVcOptions === "object"
          ? (meta.seedVcOptions as Record<string, unknown>)
          : undefined,
      metrics:
        meta.metrics && typeof meta.metrics === "object"
          ? (meta.metrics as VocalRescueState["metrics"])
          : undefined,
      files,
    };
  }

  getRescueFilePath(sessionId: string, fileName: string): string {
    const sid = this.validateSessionId(sessionId);
    const file = this.validateOutputFile(fileName);
    const resolved = path.resolve(this.cacheRoot, sid, file);
    const allowedRoot = path.resolve(this.cacheRoot);
    if (!resolved.startsWith(allowedRoot + path.sep)) {
      throw new Error("Path escapes vocal rescue cache");
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`File not found: ${file}`);
    }
    return resolved;
  }

  async listVoiceRefs(): Promise<VoiceRefInfo[]> {
    if (!fs.existsSync(this.voiceRefsDir)) return [];
    const entries = await fsp.readdir(this.voiceRefsDir, { withFileTypes: true });
    const out: VoiceRefInfo[] = [];
    for (const ent of entries) {
      if (!ent.isFile() || !SAFE_REF_RE.test(ent.name)) continue;
      const fp = path.join(this.voiceRefsDir, ent.name);
      const st = await fsp.stat(fp);
      out.push({
        file: ent.name,
        name: path.basename(ent.name, path.extname(ent.name)).replace(/_/g, " "),
        bytes: st.size,
        updatedAt: st.mtimeMs,
        url: `/studio-api/vocal-rescue/voice-refs/${encodeURIComponent(ent.name)}`,
      });
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }

  async saveVoiceRef(originalName: string, buffer: Buffer): Promise<VoiceRefInfo> {
    if (!buffer || buffer.length < 1024) {
      throw new Error("Uploaded voice reference audio is empty or too short");
    }
    await fsp.mkdir(this.voiceRefsDir, { recursive: true });
    const file = sanitizeRefName(originalName);
    const dest = path.resolve(this.voiceRefsDir, file);
    if (!dest.startsWith(path.resolve(this.voiceRefsDir) + path.sep)) {
      throw new Error("Invalid voice reference path");
    }
    await fsp.writeFile(dest, buffer);
    const st = await fsp.stat(dest);
    return {
      file,
      name: path.basename(file, path.extname(file)).replace(/_/g, " "),
      bytes: st.size,
      updatedAt: st.mtimeMs,
      url: `/studio-api/vocal-rescue/voice-refs/${encodeURIComponent(file)}`,
    };
  }

  async deleteVoiceRef(fileName: string): Promise<void> {
    const file = this.validateVoiceRefFile(fileName);
    const target = path.resolve(this.voiceRefsDir, file);
    if (!target.startsWith(path.resolve(this.voiceRefsDir) + path.sep)) {
      throw new Error("Invalid voice reference path");
    }
    await fsp.rm(target, { force: true });
  }

  private async pickDevice(
    requested: RescueDeviceMode | undefined,
    daemonUrl: string,
    gpu: GpuSnapshot | null
  ): Promise<"cuda" | "cpu"> {
    if (requested === "cuda" || requested === "cpu") return requested;
    try {
      const res = await fetch(`${daemonUrl}/api/info`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const info = (await res.json()) as { busy?: boolean };
        if (info.busy) return "cpu";
      }
    } catch {
      // daemon offline -> GPU free
    }
    if (gpu && gpu.vramTotalBytes > 0) {
      const freeGb = (gpu.vramTotalBytes - gpu.vramUsedBytes) / 1024 ** 3;
      if (freeGb < 2.2) return "cpu";
    }
    return "cuda";
  }

  private async runWorker(
    sessionId: string,
    mode: "rescue" | "seedvc",
    pyArgs: string[],
    daemonUrl: string,
    onProgress?: (ev: VocalRescueProgressEvent) => void
  ): Promise<VocalRescueState> {
    if (this.activeJob) {
      throw new Error(
        `A vocal ${this.activeJob.mode} job is already running for session ${this.activeJob.sessionId}`
      );
    }

    const outDir = path.join(this.cacheRoot, sessionId);
    const cachedSrc = path.join(outDir, "_source_44k.wav");
    const tmpSrc = path.join(os.tmpdir(), `ace-vr-src-${sessionId}-${Date.now()}.wav`);
    let inputPath = tmpSrc;
    let needsDownload = true;

    if (fs.existsSync(cachedSrc)) {
      inputPath = cachedSrc;
      needsDownload = false;
    }

    this.activeJob = { sessionId, mode };
    try {
      await fsp.mkdir(outDir, { recursive: true });
      if (needsDownload) {
        onProgress?.({
          sessionId,
          mode,
          stage: "fetch",
          pct: 2,
          message: "Fetching master 24-bit WAV from acemusic daemon...",
        });
        const wavRes = await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(sessionId)}/wav`, {
          signal: AbortSignal.timeout(90_000),
        });
        if (!wavRes.ok) {
          throw new Error(`Failed fetching track audio (HTTP ${wavRes.status})`);
        }
        await fsp.writeFile(tmpSrc, Buffer.from(await wavRes.arrayBuffer()));
      }

      const fullArgs = [
        this.getScriptPath(),
        inputPath,
        outDir,
        "--mode",
        mode,
        "--models-dir",
        this.modelsDir,
        ...pyArgs,
      ];

      await new Promise<void>((resolve, reject) => {
        const child = spawn(this.getPythonPath(), fullArgs, {
          cwd: this.repoRoot,
          windowsHide: true,
        });
        let stderrBuf = "";
        let stdoutRemainder = "";

        child.stdout.on("data", (buf: Buffer) => {
          stdoutRemainder += buf.toString("utf-8");
          const lines = stdoutRemainder.split(/\r?\n/);
          stdoutRemainder = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("PROGRESS:")) continue;
            try {
              const p = JSON.parse(line.slice("PROGRESS:".length)) as {
                stage: string;
                pct: number;
                message: string;
              };
              onProgress?.({
                sessionId,
                mode,
                stage: p.stage,
                pct: p.pct,
                message: p.message,
              });
            } catch {
              // ignore malformed progress JSON
            }
          }
        });

        child.stderr.on("data", (buf: Buffer) => {
          stderrBuf += buf.toString("utf-8");
        });

        child.on("error", reject);
        child.on("exit", (code) => {
          if (code === 0) resolve();
          else reject(new Error(stderrBuf.trim() || `vocal-rescue.py exited with code ${code ?? -1}`));
        });
      });

      return await this.getSessionRescue(sessionId);
    } finally {
      this.activeJob = null;
      await fsp.rm(tmpSrc, { force: true }).catch(() => {});
    }
  }

  async runRescue(
    sessionId: string,
    opts: VocalRescueOptions,
    daemonUrl: string,
    gpu: GpuSnapshot | null,
    onProgress?: (ev: VocalRescueProgressEvent) => void
  ): Promise<VocalRescueState> {
    const sid = this.validateSessionId(sessionId);
    const status = this.getStatus();
    if (!status.ready) {
      throw new Error("Vocal Rescue runtime is not installed yet. Click Install Vocal Rescue first.");
    }
    const dev = await this.pickDevice(opts.device, daemonUrl, gpu);
    const args = [
      "--device",
      dev,
      "--dereverb",
      opts.dereverb || "studio",
      "--apollo",
      opts.apollo === false ? "off" : "on",
      "--de-metallic",
      String(Math.max(0, Math.min(1, opts.deMetallic ?? 0.6))),
      "--center-focus",
      String(Math.max(0, Math.min(1, opts.centerFocus ?? 0.75))),
      "--reverb-wet",
      String(Math.max(0, Math.min(0.4, opts.reverbWet ?? 0.06))),
      "--vocal-gain-db",
      String(Math.max(-6, Math.min(6, opts.vocalGainDb ?? 0))),
    ];
    if (opts.forceReseparate) args.push("--force-reseparate");
    return this.runWorker(sid, "rescue", args, daemonUrl, onProgress);
  }

  async runSeedVc(
    sessionId: string,
    opts: SeedVcOptions,
    daemonUrl: string,
    gpu: GpuSnapshot | null,
    onProgress?: (ev: VocalRescueProgressEvent) => void
  ): Promise<VocalRescueState> {
    const sid = this.validateSessionId(sessionId);
    const status = this.getStatus();
    if (!status.seedVcReady) {
      throw new Error("Seed-VC runtime is not installed yet. Run setup-vocal-rescue.ps1 first.");
    }
    let refArg = "self";
    if (opts.refAudio && opts.refAudio !== "self") {
      const refFile = this.validateVoiceRefFile(opts.refAudio);
      const refResolved = path.resolve(this.voiceRefsDir, refFile);
      if (!refResolved.startsWith(path.resolve(this.voiceRefsDir) + path.sep) || !fs.existsSync(refResolved)) {
        throw new Error(`Voice reference not found: ${refFile}`);
      }
      refArg = refResolved;
    }

    const dev = await this.pickDevice(opts.device, daemonUrl, gpu);
    const args = [
      "--seedvc-dir",
      this.seedVcDir,
      "--device",
      dev,
      "--ref-audio",
      refArg,
      "--diffusion-steps",
      String(Math.max(15, Math.min(60, Math.round(opts.diffusionSteps ?? 35)))),
      "--semi-tone-shift",
      String(Math.max(-12, Math.min(12, Math.round(opts.semiToneShift ?? 0)))),
      "--auto-f0-adjust",
      opts.autoF0Adjust ? "true" : "false",
      "--reverb-wet",
      String(Math.max(0, Math.min(0.4, opts.reverbWet ?? 0.08))),
      "--vocal-gain-db",
      String(Math.max(-6, Math.min(6, opts.vocalGainDb ?? 0))),
    ];
    return this.runWorker(sid, "seedvc", args, daemonUrl, onProgress);
  }

  async exportRescued(
    sessionId: string,
    sourceFile: string,
    title: string,
    ffmpegExe: string,
    runCommandAsync: (cmd: string, args: string[]) => Promise<unknown>
  ): Promise<{ folderPath: string; files: string[] }> {
    const srcPath = this.getRescueFilePath(sessionId, sourceFile || "rescued_mix.wav");
    await fsp.mkdir(this.rescuedExportDir, { recursive: true });
    const cleanTitle =
      title
        .replace(/[^a-z0-9._-]+/gi, "_")
        .replace(/_+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 80) || sessionId.slice(0, 8);
    const suffix = sourceFile.startsWith("vc_") ? "_SeedVC" : "_Rescued";
    const baseName = `${cleanTitle}${suffix}`;
    const files: string[] = [];

    const flacOut = path.join(this.rescuedExportDir, `${baseName}.flac`);
    await runCommandAsync(ffmpegExe, ["-y", "-v", "error", "-i", srcPath, "-c:a", "flac", "-sample_fmt", "s32", flacOut]);
    files.push(`${baseName}.flac`);

    const mp3Out = path.join(this.rescuedExportDir, `${baseName}.mp3`);
    await runCommandAsync(ffmpegExe, ["-y", "-v", "error", "-i", srcPath, "-c:a", "libmp3lame", "-b:a", "320k", mp3Out]);
    files.push(`${baseName}.mp3`);

    const wavOut = path.join(this.rescuedExportDir, `${baseName}.wav`);
    await fsp.copyFile(srcPath, wavOut);
    files.push(`${baseName}.wav`);

    return { folderPath: this.rescuedExportDir, files };
  }
}
