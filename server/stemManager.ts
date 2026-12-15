import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type StemModel = "htdemucs" | "htdemucs_6s";

export interface StemInfo {
  name: string;
  file: string;
  bytes: number;
  sampleRate: number;
  durationSec: number;
  url: string;
}

export interface StemProgressEvent {
  sessionId: string;
  model: StemModel;
  stage: string;
  pct: number;
  message: string;
}

const SESSION_ID_RE = /^[a-f0-9]{8,64}$/i;
const STEM_FILE_RE = /^[a-z0-9_-]+\.wav$/i;

export class StemManager {
  private repoRoot: string;
  private stemsDir: string;
  private cacheRoot: string;
  private activeSessionId: string | null = null;

  constructor(repoRoot: string, stemsDir: string) {
    this.repoRoot = repoRoot;
    this.stemsDir = stemsDir;
    this.cacheRoot = path.join(stemsDir, "cache");
  }

  private getPythonPath(): string {
    return path.join(this.stemsDir, ".venv", "Scripts", "python.exe");
  }

  private getSplitScriptPath(): string {
    return path.join(this.repoRoot, "scripts", "split-stems.py");
  }

  validateSessionId(sessionId: string): string {
    if (!SESSION_ID_RE.test(sessionId)) {
      throw new Error(`Invalid sessionId: ${sessionId}`);
    }
    return sessionId;
  }

  validateModel(model: string): StemModel {
    if (model !== "htdemucs" && model !== "htdemucs_6s") {
      throw new Error(`Invalid stem model: ${model}`);
    }
    return model;
  }

  validateStemFile(stemFile: string): string {
    if (!STEM_FILE_RE.test(stemFile)) {
      throw new Error(`Invalid stem filename: ${stemFile}`);
    }
    return stemFile;
  }

  getStatus() {
    const pythonExe = this.getPythonPath();
    const splitScript = this.getSplitScriptPath();
    return {
      ready: fs.existsSync(pythonExe) && fs.existsSync(splitScript),
      stemsDir: this.stemsDir,
      activeSessionId: this.activeSessionId,
    };
  }

  async getSessionStems(sessionId: string): Promise<{
    sessionId: string;
    models: Partial<Record<StemModel, StemInfo[]>>;
  }> {
    this.validateSessionId(sessionId);
    const result: Partial<Record<StemModel, StemInfo[]>> = {};

    for (const model of ["htdemucs", "htdemucs_6s"] as StemModel[]) {
      const dir = path.join(this.cacheRoot, sessionId, model);
      if (!fs.existsSync(dir)) continue;

      const metaPath = path.join(dir, "meta.json");
      if (fs.existsSync(metaPath)) {
        try {
          const meta = JSON.parse(await fsp.readFile(metaPath, "utf-8")) as {
            stems?: Array<{
              name: string;
              file: string;
              bytes: number;
              sampleRate: number;
              durationSec: number;
            }>;
          };
          if (Array.isArray(meta.stems) && meta.stems.length > 0) {
            result[model] = meta.stems
              .filter((st) => fs.existsSync(path.join(dir, st.file)))
              .map((st) => ({
                ...st,
                url: `/studio-api/stems/${encodeURIComponent(sessionId)}/${model}/${encodeURIComponent(st.file)}`,
              }));
            continue;
          }
        } catch {
          // fallback to scanning directory
        }
      }

      const entries = await fsp.readdir(dir);
      const wavs = entries.filter((f) => f.toLowerCase().endsWith(".wav"));
      if (wavs.length > 0) {
        result[model] = await Promise.all(
          wavs.map(async (f) => {
            const st = await fsp.stat(path.join(dir, f));
            return {
              name: path.basename(f, ".wav"),
              file: f,
              bytes: st.size,
              sampleRate: 44100,
              durationSec: 0,
              url: `/studio-api/stems/${encodeURIComponent(sessionId)}/${model}/${encodeURIComponent(f)}`,
            };
          })
        );
      }
    }

    return { sessionId, models: result };
  }

  getStemFilePath(sessionId: string, model: string, stemFile: string): string {
    const sid = this.validateSessionId(sessionId);
    const mod = this.validateModel(model);
    const file = this.validateStemFile(stemFile);
    const resolved = path.resolve(this.cacheRoot, sid, mod, file);
    const allowedRoot = path.resolve(this.cacheRoot);
    if (!resolved.startsWith(allowedRoot + path.sep)) {
      throw new Error("Path escapes stem cache directory");
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`Stem file not found: ${file}`);
    }
    return resolved;
  }

  async splitSession(
    sessionId: string,
    modelInput: string,
    daemonUrl: string,
    onProgress?: (ev: StemProgressEvent) => void
  ): Promise<{ sessionId: string; model: StemModel; stems: StemInfo[] }> {
    const sid = this.validateSessionId(sessionId);
    const model = this.validateModel(modelInput || "htdemucs");
    const status = this.getStatus();
    if (!status.ready) {
      throw new Error("Demucs stem splitter is not installed yet. Click Install Demucs first.");
    }
    if (this.activeSessionId) {
      throw new Error(`Stem split already running for session ${this.activeSessionId}`);
    }

    const existing = await this.getSessionStems(sid);
    if (existing.models[model]?.length) {
      return { sessionId: sid, model, stems: existing.models[model]! };
    }

    this.activeSessionId = sid;
    const tmpWav = path.join(os.tmpdir(), `ace-stem-${sid}-${Date.now()}.wav`);
    const outDir = path.join(this.cacheRoot, sid, model);

    try {
      onProgress?.({
        sessionId: sid,
        model,
        stage: "fetch",
        pct: 2,
        message: "Downloading full track WAV from acemusic daemon...",
      });

      const wavRes = await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(sid)}/wav`, {
        signal: AbortSignal.timeout(60_000),
      });
      if (!wavRes.ok) {
        throw new Error(`Failed fetching track audio (HTTP ${wavRes.status})`);
      }
      const ab = await wavRes.arrayBuffer();
      await fsp.writeFile(tmpWav, Buffer.from(ab));
      await fsp.mkdir(outDir, { recursive: true });

      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          this.getPythonPath(),
          [this.getSplitScriptPath(), tmpWav, outDir, "--model", model],
          { cwd: this.repoRoot, windowsHide: true }
        );

        let stderrBuf = "";
        let stdoutRemainder = "";

        child.stdout.on("data", (buf: Buffer) => {
          stdoutRemainder += buf.toString("utf-8");
          const lines = stdoutRemainder.split(/\r?\n/);
          stdoutRemainder = lines.pop() ?? "";
          for (const line of lines) {
            if (line.startsWith("PROGRESS:")) {
              try {
                const parsed = JSON.parse(line.slice("PROGRESS:".length)) as {
                  stage: string;
                  pct: number;
                  message: string;
                };
                onProgress?.({
                  sessionId: sid,
                  model,
                  stage: parsed.stage,
                  pct: parsed.pct,
                  message: parsed.message,
                });
              } catch {
                // ignore malformed progress JSON
              }
            }
          }
        });

        child.stderr.on("data", (buf: Buffer) => {
          stderrBuf += buf.toString("utf-8");
        });

        child.on("error", (err) => reject(err));
        child.on("exit", (code) => {
          if (code === 0) resolve();
          else reject(new Error(stderrBuf.trim() || `Demucs exited with code ${code ?? -1}`));
        });
      });

      const refreshed = await this.getSessionStems(sid);
      const stems = refreshed.models[model] ?? [];
      if (stems.length === 0) {
        throw new Error("Demucs finished without producing WAV stems");
      }
      return { sessionId: sid, model, stems };
    } finally {
      this.activeSessionId = null;
      await fsp.rm(tmpWav, { force: true }).catch(() => {});
    }
  }
}
