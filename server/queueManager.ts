import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { enforcePreRenderLyricGate } from "./lyrics/renderGate.js";
import type { LyricBrief, PreRenderGateResult, SemanticAuditor } from "./lyrics/types.js";

export class LyricValidationError extends Error {
  status = 422;
  lyricValidation: PreRenderGateResult;

  constructor(gate: PreRenderGateResult) {
    super(gate.summary);
    this.name = "LyricValidationError";
    this.lyricValidation = gate;
  }
}

export type QueueJobStatus = "queued" | "running" | "complete" | "failed" | "cancelled";

export interface QueueJobSpec {
  title: string;
  caption: string;
  lyrics: string;
  lyricBrief?: LyricBrief;
  bpm?: number | null;
  keyscale?: string | null;
  timesignature?: string | null;
  steps?: number;
  sampler?: string;
  redo?: number;
  score?: string;
  duration?: number | null;
  seed?: number;
  streaming?: boolean;
  sampling?: unknown;
  playlistId?: string;
  autoExport?: boolean;
}

export interface QueueJob extends QueueJobSpec {
  id: string;
  status: QueueJobStatus;
  sessionId?: string;
  durationSec?: number;
  exportedFiles?: string[];
  error?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

function sanitizeFilename(raw: string): string {
  return (
    raw
      .replace(/[^a-z0-9._-]+/gi, "_")
      .replace(/_+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 96) || "ace-track"
  );
}

export class QueueManager extends EventEmitter {
  private filePath: string;
  private daemonUrl: string;
  private exportDir: string;
  private jobs: QueueJob[] = [];
  private processing = false;
  private getSemanticAuditor?: () => SemanticAuditor | undefined;

  constructor(
    dataDir: string,
    daemonUrl: string,
    getSemanticAuditor?: () => SemanticAuditor | undefined
  ) {
    super();
    this.filePath = path.join(dataDir, "queue.json");
    this.daemonUrl = daemonUrl;
    this.exportDir = path.join(os.homedir(), "Music", "ACE Flash Studio");
    this.getSemanticAuditor = getSemanticAuditor;
  }

  async init(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const raw = await fs.readFile(this.filePath, "utf-8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.jobs = parsed.map((j: QueueJob) =>
          j.status === "running"
            ? {
                ...j,
                status: "failed",
                error: "Studio Bridge restarted while render was running",
                finishedAt: Date.now(),
              }
            : j
        );
        await this.persist();
      }
    } catch {
      this.jobs = [];
    }

    if (this.jobs.some((j) => j.status === "queued")) {
      void this.processLoop();
    }
  }

  list(): QueueJob[] {
    return this.jobs;
  }

  async enqueue(spec: QueueJobSpec, count = 1): Promise<QueueJob[]> {
    const gate = await enforcePreRenderLyricGate({
      caption: spec.caption,
      lyrics: spec.lyrics ?? "",
      lyricBrief: spec.lyricBrief,
      semanticAuditor: this.getSemanticAuditor?.(),
    });
    if (!gate.passed) {
      throw new LyricValidationError(gate);
    }

    const safeCount = Math.max(1, Math.min(8, Math.round(count || 1)));
    const created: QueueJob[] = [];
    const baseTitle = spec.title?.trim() || spec.caption.trim().slice(0, 40) || "Queued Take";

    for (let i = 0; i < safeCount; i++) {
      const title = safeCount > 1 ? `${baseTitle} (Take ${i + 1})` : baseTitle;
      const job: QueueJob = {
        ...spec,
        title,
        seed: safeCount > 1 ? -1 : spec.seed ?? -1,
        id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        status: "queued",
        createdAt: Date.now(),
      };
      this.jobs.push(job);
      created.push(job);
    }

    await this.persistAndEmit();
    void this.processLoop();
    return created;
  }

  async remove(jobId: string): Promise<QueueJob[]> {
    const idx = this.jobs.findIndex((j) => j.id === jobId);
    if (idx === -1) return this.jobs;
    const job = this.jobs[idx];

    if (job.status === "running") {
      job.status = "cancelled";
      job.finishedAt = Date.now();
      job.error = "Cancelled by user";
      if (job.sessionId) {
        await fetch(`${this.daemonUrl}/api/sessions/${encodeURIComponent(job.sessionId)}/stop`, {
          method: "POST",
          body: "{}",
          signal: AbortSignal.timeout(4000),
        }).catch(() => {});
      }
    } else {
      this.jobs.splice(idx, 1);
    }

    await this.persistAndEmit();
    return this.jobs;
  }

  async clearCompleted(): Promise<QueueJob[]> {
    this.jobs = this.jobs.filter((j) => j.status === "queued" || j.status === "running");
    await this.persistAndEmit();
    return this.jobs;
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.jobs, null, 2), "utf-8");
    await fs.rename(tmp, this.filePath);
  }

  private async persistAndEmit(): Promise<void> {
    await this.persist();
    this.emit("update", this.jobs);
  }

  private async waitForDaemonIdle(job: QueueJob): Promise<void> {
    while ((job.status as QueueJobStatus) === "running") {
      try {
        const res = await fetch(`${this.daemonUrl}/api/info`, {
          signal: AbortSignal.timeout(2500),
        });
        if (res.ok) {
          const info = (await res.json()) as { readiness?: string; busy?: boolean };
          if (info.readiness === "ready" && !info.busy) return;
        }
      } catch {
        // daemon offline or starting
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  private async processLoop(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      while (true) {
        const next = this.jobs.find((j) => j.status === "queued");
        if (!next) break;

        next.status = "running";
        next.startedAt = Date.now();
        await this.persistAndEmit();

        try {
          await this.runSingleJob(next);
        } catch (err) {
          if ((next.status as QueueJobStatus) !== "cancelled") {
            next.status = "failed";
            next.error = err instanceof Error ? err.message : String(err);
            next.finishedAt = Date.now();
          }
        }
        await this.persistAndEmit();
      }
    } finally {
      this.processing = false;
    }
  }

  private async runSingleJob(job: QueueJob): Promise<void> {
    const gate = await enforcePreRenderLyricGate({
      caption: job.caption,
      lyrics: job.lyrics ?? "",
      lyricBrief: job.lyricBrief,
      semanticAuditor: this.getSemanticAuditor?.(),
    });
    if (!gate.passed) {
      throw new LyricValidationError(gate);
    }

    await this.waitForDaemonIdle(job);
    if ((job.status as QueueJobStatus) === "cancelled") return;

    const createBody = {
      caption: job.caption,
      lyrics: job.lyrics,
      bpm: job.bpm ?? null,
      keyscale: job.keyscale ?? null,
      timesignature: job.timesignature ?? null,
      duration: job.duration ?? null,
      score: job.score || undefined,
      seed: job.seed ?? -1,
      abc: true,
      music: true,
      streaming: job.streaming ?? false,
      batch: 1,
      sampler: job.sampler || "ab3",
      steps: job.steps || 32,
      cfg_scale: 1.0,
      redo: job.redo || 16,
      ...(job.sampling ? { sampling: job.sampling } : {}),
    };

    const createRes = await fetch(`${this.daemonUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(createBody),
      signal: AbortSignal.timeout(15_000),
    });
    if (!createRes.ok) {
      throw new Error(`POST /api/sessions failed (${createRes.status}): ${await createRes.text()}`);
    }
    const created = (await createRes.json()) as { id: string };
    job.sessionId = created.id;
    await this.persistAndEmit();

    let finalStatus = "running";
    while (true) {
      if ((job.status as QueueJobStatus) === "cancelled") return;
      await new Promise((r) => setTimeout(r, 3000));
      const stRes = await fetch(`${this.daemonUrl}/api/sessions/${encodeURIComponent(created.id)}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!stRes.ok) continue;
      const stBody = (await stRes.json()) as { status: string };
      finalStatus = stBody.status;
      if (["complete", "failed", "stopped"].includes(finalStatus)) break;
    }

    if ((job.status as QueueJobStatus) === "cancelled") return;
    if (finalStatus !== "complete") {
      throw new Error(`Render ended with status=${finalStatus}`);
    }

    // Rename take cleanly
    await fetch(`${this.daemonUrl}/api/sessions/${encodeURIComponent(created.id)}/song`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ title: job.title }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => {});

    // Read duration from summary list
    try {
      const listRes = await fetch(`${this.daemonUrl}/api/sessions?sort=newest`, {
        signal: AbortSignal.timeout(5000),
      });
      if (listRes.ok) {
        const listData = (await listRes.json()) as {
          sessions?: Array<{ id: string; seconds?: number }>;
        };
        const match = listData.sessions?.find((s) => s.id === created.id);
        if (match?.seconds) job.durationSec = match.seconds;
      }
    } catch {
      // optional
    }

    // Add to playlist if requested
    if (job.playlistId) {
      await fetch(`${this.daemonUrl}/api/library`, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ action: "add_song", id: job.playlistId, song: created.id }),
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
    }

    // Auto-export MP3 + FLAC
    if (job.autoExport !== false) {
      await fs.mkdir(this.exportDir, { recursive: true });
      const baseRaw = sanitizeFilename(job.title);
      const conflictMp3 = path.join(this.exportDir, `${baseRaw}.mp3`);
      let baseName = baseRaw;
      try {
        await fs.access(conflictMp3);
        baseName = `${baseRaw}_${created.id.slice(0, 6)}`;
      } catch {
        // does not exist yet
      }

      const exported: string[] = [];
      for (const ext of ["mp3", "flac"] as const) {
        const dlRes = await fetch(
          `${this.daemonUrl}/api/sessions/${encodeURIComponent(created.id)}/${ext}`,
          { signal: AbortSignal.timeout(120_000) }
        );
        if (dlRes.ok) {
          const outPath = path.join(this.exportDir, `${baseName}.${ext}`);
          await fs.writeFile(outPath, Buffer.from(await dlRes.arrayBuffer()));
          exported.push(outPath);
        }
      }
      job.exportedFiles = exported;
    }

    job.status = "complete";
    job.finishedAt = Date.now();
  }
}
