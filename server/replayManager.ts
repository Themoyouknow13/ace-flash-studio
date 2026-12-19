import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCommandAsync } from "./flacEncoder.js";
import { validateSessionId } from "./soundAnalyzer.js";

export interface ReplayDataSummary {
  hasReplayData: boolean;
  checkpoint?: string;
  tokenCount: number;
  estimatedDurationSec: number;
  planText: string;
  metadata?: {
    bpm?: number;
    keyscale?: string;
    timesignature?: number | string;
    duration?: number;
  };
  abc: string;
  options: {
    sampler: string;
    steps: number;
    seed: number;
    redo: number;
    cfg_scale: number;
  };
  musicTokensCsv?: string;
}

export interface ReplayRenderOptions {
  sampler?: string;
  steps?: number;
  seed?: number;
  redo?: number;
  musicTokensCsv?: string;
  title?: string;
}

export interface ReplayRenderResult {
  ok: boolean;
  newSessionId: string;
  title: string;
  tokenCount: number;
  durationSec: number;
  sampler: string;
  steps: number;
  seed: number;
  redo: number;
  ditSeconds: number;
}

export class ReplayManager {
  private repoRoot: string;
  private songsDir: string;
  private modelsDir: string;
  private rocmPython: string;
  private scriptPath: string;
  private aceRepoDir: string;
  private activeJob: string | null = null;

  constructor(repoRoot: string, songsDir: string, modelsDir: string, rocmPython: string) {
    this.repoRoot = repoRoot;
    this.songsDir = songsDir;
    this.modelsDir = modelsDir;
    this.rocmPython = rocmPython;
    this.scriptPath = path.join(repoRoot, "scripts", "replay_session.py");
    this.aceRepoDir = path.join(repoRoot, "engine", "ACE-Music-V1-Flash");
  }

  private sessionDir(sessionId: string): string {
    return path.join(this.songsDir, "versions", validateSessionId(sessionId));
  }

  async inspectSession(sessionId: string, includeCsv = false): Promise<ReplayDataSummary> {
    const dir = this.sessionDir(sessionId);
    if (!fs.existsSync(dir)) {
      return {
        hasReplayData: false,
        tokenCount: 0,
        estimatedDurationSec: 0,
        planText: "",
        abc: "",
        options: { sampler: "ab3", steps: 32, seed: -1, redo: 16, cfg_scale: 1.0 },
      };
    }

    const args = [this.scriptPath, "inspect", "--session-dir", dir];
    if (includeCsv) args.push("--include-csv");
    try {
      const { stdout } = await runCommandAsync(this.rocmPython, args, this.repoRoot);
      return JSON.parse(stdout) as ReplayDataSummary;
    } catch {
      return {
        hasReplayData: false,
        tokenCount: 0,
        estimatedDurationSec: 0,
        planText: "",
        abc: "",
        options: { sampler: "ab3", steps: 32, seed: -1, redo: 16, cfg_scale: 1.0 },
      };
    }
  }

  async replaySession(
    sessionId: string,
    opts: ReplayRenderOptions,
    daemonUrl: string
  ): Promise<ReplayRenderResult> {
    if (this.activeJob) {
      throw new Error(`Another exact replay is already running (${this.activeJob})`);
    }
    const sid = validateSessionId(sessionId);
    const dir = this.sessionDir(sid);
    if (!fs.existsSync(dir)) {
      throw new Error(`Session directory not found for ${sid}`);
    }

    // Fetch original song metadata so title, caption, lyrics, and workspace carry over
    let origTitle = opts.title || `Replay_${sid.slice(0, 6)}`;
    let origCaption = "";
    let origLyrics = "";
    let origWorkspace = "default";
    try {
      const detRes = await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(sid)}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (detRes.ok) {
        const d = (await detRes.json()) as {
          song?: { title?: string; caption?: string; lyrics?: string; workspace?: string };
          options?: { caption?: string; lyrics?: string };
        };
        if (!opts.title && d.song?.title) origTitle = `${d.song.title} (Replay)`;
        origCaption = d.song?.caption || d.options?.caption || "";
        origLyrics = d.song?.lyrics ?? d.options?.lyrics ?? "";
        origWorkspace = d.song?.workspace || "default";
      }
    } catch {
      // fallback metadata ok
    }

    // Refuse if daemon is actively running a generation job to avoid GPU OOM on 16GB RX 9070 XT
    try {
      const infoRes = await fetch(`${daemonUrl}/api/info`, { signal: AbortSignal.timeout(2500) });
      if (infoRes.ok) {
        const info = (await infoRes.json()) as { busy?: boolean };
        if (info.busy) {
          throw new Error("Pause or finish the active daemon generation before running Exact Replay.");
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("Pause or finish")) throw err;
    }

    this.activeJob = sid;
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ace-replay-"));
    try {
      const outWav = path.join(tmpDir, `${sid}_replay.wav`);
      const args = [
        this.scriptPath,
        "replay",
        "--session-dir",
        dir,
        "--repo-dir",
        this.aceRepoDir,
        "--models-dir",
        this.modelsDir,
        "--out-wav",
        outWav,
      ];
      if (opts.sampler) args.push("--sampler", opts.sampler);
      if (opts.steps !== undefined && Number.isFinite(opts.steps)) {
        args.push("--steps", String(Math.round(opts.steps)));
      }
      if (opts.seed !== undefined && Number.isFinite(opts.seed) && opts.seed >= 0) {
        args.push("--seed", String(Math.round(opts.seed)));
      }
      if (opts.redo !== undefined && [12, 16, 32].includes(opts.redo)) {
        args.push("--redo", String(opts.redo));
      }
      if (opts.musicTokensCsv && opts.musicTokensCsv.trim()) {
        const tokensFile = path.join(tmpDir, "tokens.csv");
        await fsp.writeFile(tokensFile, opts.musicTokensCsv.trim(), "utf-8");
        args.push("--tokens-file", tokensFile);
      }

      const { stdout } = await runCommandAsync(this.rocmPython, args, this.repoRoot);
      const parsed = JSON.parse(stdout) as {
        ok: boolean;
        tokenCount: number;
        durationSec: number;
        sampler: string;
        steps: number;
        seed: number;
        redo: number;
        ditSeconds: number;
      };

      // Upload re-rendered WAV back into daemon library so it appears directly in Takes
      const wavBuf = await fsp.readFile(outWav);
      const safeName = `${origTitle.replace(/[^a-z0-9._ -]+/gi, "_")}.wav`;
      const upRes = await fetch(`${daemonUrl}/api/library/upload`, {
        method: "POST",
        headers: {
          "X-Filename": encodeURIComponent(safeName),
          "X-Workspace": encodeURIComponent(origWorkspace),
        },
        body: wavBuf,
        signal: AbortSignal.timeout(60_000),
      });
      if (!upRes.ok) {
        throw new Error(`Re-rendered WAV failed library import (HTTP ${upRes.status})`);
      }
      const uploaded = (await upRes.json()) as { id: string };

      // Preserve title/caption/lyrics metadata on the uploaded replay take
      await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(uploaded.id)}/song`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: origTitle,
          caption: origCaption,
          lyrics: origLyrics,
        }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);

      return {
        ok: true,
        newSessionId: uploaded.id,
        title: origTitle,
        tokenCount: parsed.tokenCount,
        durationSec: parsed.durationSec,
        sampler: parsed.sampler,
        steps: parsed.steps,
        seed: parsed.seed,
        redo: parsed.redo,
        ditSeconds: parsed.ditSeconds,
      };
    } finally {
      this.activeJob = null;
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
