import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findMediaBinary, runCommandAsync } from "./flacEncoder.js";

export interface SpectralBandReport {
  name: string;
  lowHz: number;
  highHz: number;
  energyPct: number;
  relativeDb: number;
  sideMidDb: number | null;
}

export interface PlaceToCheck {
  kind: string;
  label: string;
  timeSec: number;
  metric: string;
  severity: "info" | "warn" | "alert";
}

export interface TimelineCurvePoint {
  tRatio: number;
  timeSec: number;
  rmsDb: number;
  brightPct: number;
  widthDb: number;
  correlation: number;
}

export interface SoundAnalysisReport {
  schema: "ace-sound-analysis-v1";
  sessionId: string;
  title?: string;
  analyzedAt: string;
  durationSec: number;
  sampleRate: number;
  integratedLufs: number;
  lraLu: number;
  truePeakDbTp: number;
  samplePeakDb: number;
  rmsDb: number;
  crestDb: number;
  correlation: number;
  centroidHz: number;
  hfRatioDb: number;
  flatPeakEvents: number;
  richnessScore: number;
  masteringScore: number;
  spectralBands: SpectralBandReport[];
  placesToCheck: PlaceToCheck[];
  timelineCurve: TimelineCurvePoint[];
}

export function validateSessionId(id: string): string {
  const clean = id.trim();
  if (!/^[a-z0-9_-]{4,64}$/i.test(clean)) {
    throw new Error(`Invalid session ID: "${id}"`);
  }
  return clean;
}

export function resolveAnalysisPython(repoRoot: string): string {
  const home = os.homedir();
  const candidates = [
    path.join(home, ".local", "share", "acemusic", "tools", ".venv", "Scripts", "python.exe"),
    path.join(repoRoot, "engine", ".venv-cuda", "Scripts", "python.exe"),
    path.join(repoRoot, "engine", ".venv-rocm", "Scripts", "python.exe"),
    path.join(repoRoot, "engine", ".venv", "Scripts", "python.exe"),
    path.join(home, ".local", "share", "acemusic", "vocal-rescue", ".venv", "Scripts", "python.exe"),
  ];
  for (const py of candidates) {
    if (fs.existsSync(py)) return py;
  }
  throw new Error(
    "No Python runtime with numpy/scipy/soundfile found. Run scripts/setup-studio-tools.ps1."
  );
}

export class SoundAnalyzer {
  private cacheDir: string;
  private scriptPath: string;
  private repoRoot: string;

  constructor(repoRoot: string, dataDir: string) {
    this.repoRoot = repoRoot;
    this.cacheDir = path.join(dataDir, "analysis");
    this.scriptPath = path.join(repoRoot, "scripts", "sound_analysis.py");
  }

  private cacheFile(sessionId: string): string {
    return path.join(this.cacheDir, `${validateSessionId(sessionId)}.json`);
  }

  async getCached(sessionId: string): Promise<SoundAnalysisReport | null> {
    const fp = this.cacheFile(sessionId);
    if (!fs.existsSync(fp)) return null;
    try {
      return JSON.parse(await fsp.readFile(fp, "utf-8")) as SoundAnalysisReport;
    } catch {
      return null;
    }
  }

  async analyzeFile(
    filePath: string,
    sessionId: string,
    title?: string
  ): Promise<SoundAnalysisReport> {
    const pyExe = resolveAnalysisPython(this.repoRoot);
    const ffmpegExe = findMediaBinary("ffmpeg");
    const { stdout } = await runCommandAsync(
      pyExe,
      [this.scriptPath, "--input", filePath, "--ffmpeg", ffmpegExe],
      this.repoRoot
    );
    const raw = JSON.parse(stdout) as Omit<
      SoundAnalysisReport,
      "sessionId" | "title" | "analyzedAt"
    >;
    const report: SoundAnalysisReport = {
      ...raw,
      sessionId,
      title,
      analyzedAt: new Date().toISOString(),
    };
    await fsp.mkdir(this.cacheDir, { recursive: true });
    await fsp.writeFile(this.cacheFile(sessionId), JSON.stringify(report, null, 2), "utf-8");
    return report;
  }

  async analyzeSession(
    sessionId: string,
    daemonUrl: string,
    opts?: { force?: boolean; title?: string }
  ): Promise<SoundAnalysisReport> {
    const sid = validateSessionId(sessionId);
    if (!opts?.force) {
      const cached = await this.getCached(sid);
      if (cached) return cached;
    }

    let title = opts?.title;
    if (!title) {
      try {
        const metaRes = await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(sid)}`, {
          signal: AbortSignal.timeout(5000),
        });
        if (metaRes.ok) {
          const d = (await metaRes.json()) as { song?: { title?: string } };
          title = d.song?.title;
        }
      } catch {
        // optional title lookup
      }
    }

    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ace-sound-"));
    try {
      const wavPath = path.join(tmpDir, `${sid}.wav`);
      const res = await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(sid)}/wav`, {
        signal: AbortSignal.timeout(90_000),
      });
      if (!res.ok) {
        throw new Error(`Unable to fetch session WAV for analysis (HTTP ${res.status})`);
      }
      await fsp.writeFile(wavPath, Buffer.from(await res.arrayBuffer()));
      return await this.analyzeFile(wavPath, sid, title);
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async compareSessions(
    sessionIds: string[],
    daemonUrl: string
  ): Promise<{ reports: SoundAnalysisReport[] }> {
    const unique = Array.from(new Set(sessionIds.map(validateSessionId))).slice(0, 6);
    const reports: SoundAnalysisReport[] = [];
    for (const sid of unique) {
      reports.push(await this.analyzeSession(sid, daemonUrl));
    }
    return { reports };
  }
}
