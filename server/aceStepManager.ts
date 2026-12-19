import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { validateSessionId } from "./soundAnalyzer.js";

export type AceStepTaskType = "text2music" | "repaint" | "cover" | "extract";

export interface AceStepTaskRequest {
  taskType: AceStepTaskType;
  prompt: string;
  lyrics?: string;
  srcSessionId?: string;
  referenceSessionId?: string;
  repaintingStart?: number;
  repaintingEnd?: number;
  repaintMode?: "conservative" | "balanced" | "aggressive";
  repaintStrength?: number;
  audioCoverStrength?: number;
  trackName?: string;
  bpm?: number | null;
  keyScale?: string;
  timeSignature?: string;
  vocalLanguage?: string;
  duration?: number | null;
  inferenceSteps?: number;
  guidanceScale?: number;
  seed?: number;
  model?: string;
  title?: string;
}

export interface AceStepStatus {
  installed: boolean;
  running: boolean;
  url: string;
  installDir: string;
  pid: number | null;
  lastError: string | null;
}

export interface AceStepJobResult {
  ok: boolean;
  taskId: string;
  taskType: AceStepTaskType;
  importedSessionId: string;
  title: string;
}

export class AceStepManager {
  private installDir: string;
  private url: string;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private lastError: string | null = null;
  private logs: string[] = [];

  constructor() {
    this.installDir =
      process.env.ACESTEP_DIR ||
      path.join(os.homedir(), ".local", "share", "acemusic", "acestep-1.5");
    this.url = process.env.ACESTEP_URL || "http://127.0.0.1:23766";
  }

  private get repoDir(): string {
    return path.join(this.installDir, "repo");
  }

  private get pythonExe(): string {
    return path.join(this.installDir, ".venv", "Scripts", "python.exe");
  }

  isInstalled(): boolean {
    return (
      fs.existsSync(this.pythonExe) &&
      fs.existsSync(path.join(this.repoDir, "acestep", "api_server.py"))
    );
  }

  async isReachable(timeoutMs = 450): Promise<boolean> {
    try {
      const res = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) return true;
      const mRes = await fetch(`${this.url}/v1/models`, { signal: AbortSignal.timeout(timeoutMs) });
      return mRes.ok;
    } catch {
      return false;
    }
  }

  async getStatus(): Promise<AceStepStatus> {
    const installed = this.isInstalled();
    const shouldProbe = installed || Boolean(this.proc) || Boolean(process.env.ACESTEP_URL);
    return {
      installed,
      running: shouldProbe ? await this.isReachable(450) : false,
      url: this.url,
      installDir: this.installDir,
      pid: this.proc?.pid ?? null,
      lastError: this.lastError,
    };
  }

  getLogs(): string[] {
    return this.logs.slice(-100);
  }

  async start(): Promise<AceStepStatus> {
    if (await this.isReachable()) return await this.getStatus();
    if (!this.isInstalled()) {
      throw new Error(
        `ACE-Step 1.5 is not installed at ${this.installDir}. Run scripts/setup-acestep.ps1 first.`
      );
    }

    const parsedUrl = new URL(this.url);
    const port = parsedUrl.port || "23766";
    const host = parsedUrl.hostname || "127.0.0.1";
    this.lastError = null;

    const child = spawn(
      this.pythonExe,
      ["-m", "acestep.api_server", "--host", host, "--port", port],
      {
        cwd: this.repoDir,
        env: {
          ...process.env,
          TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL: "1",
          MIOPEN_FIND_MODE: "FAST",
          PYTHONIOENCODING: "utf-8",
          ACESTEP_LM_BACKEND: "pt",
        },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      }
    );
    this.proc = child;
    const appendLog = (chunk: Buffer) => {
      for (const ln of chunk.toString("utf-8").split(/\r?\n/)) {
        if (ln.trim()) {
          this.logs.push(ln);
          if (this.logs.length > 300) this.logs.shift();
        }
      }
    };
    child.stdout.on("data", appendLog);
    child.stderr.on("data", appendLog);
    child.on("exit", (code) => {
      if (code && code !== 0) {
        this.lastError = `ACE-Step 1.5 exited with code ${code}`;
      }
      this.proc = null;
    });

    for (let i = 0; i < 60; i++) {
      if (!this.proc) break;
      if (await this.isReachable()) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    return await this.getStatus();
  }

  async stop(): Promise<AceStepStatus> {
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
    return await this.getStatus();
  }

  async runTask(req: AceStepTaskRequest, daemonUrl: string): Promise<AceStepJobResult> {
    if (!(await this.isReachable())) {
      await this.start();
      if (!(await this.isReachable())) {
        throw new Error(this.lastError || "ACE-Step 1.5 API server is not reachable.");
      }
    }

    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ace-step15-"));
    try {
      let srcAudioPath: string | undefined;
      if (req.srcSessionId) {
        const sid = validateSessionId(req.srcSessionId);
        const wRes = await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(sid)}/wav`, {
          signal: AbortSignal.timeout(60_000),
        });
        if (!wRes.ok) throw new Error(`Failed loading source WAV (${wRes.status})`);
        srcAudioPath = path.join(tmpDir, `src_${sid}.wav`);
        await fsp.writeFile(srcAudioPath, Buffer.from(await wRes.arrayBuffer()));
      }

      let refAudioPath: string | undefined;
      if (req.referenceSessionId) {
        const rSid = validateSessionId(req.referenceSessionId);
        const wRes = await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(rSid)}/wav`, {
          signal: AbortSignal.timeout(60_000),
        });
        if (!wRes.ok) throw new Error(`Failed loading reference WAV (${wRes.status})`);
        refAudioPath = path.join(tmpDir, `ref_${rSid}.wav`);
        await fsp.writeFile(refAudioPath, Buffer.from(await wRes.arrayBuffer()));
      }

      const payload: Record<string, unknown> = {
        task_type: req.taskType,
        prompt: req.prompt,
        lyrics: req.lyrics ?? "",
        thinking: req.taskType === "text2music",
        lm_backend: "pt",
        audio_format: "wav",
        vocal_language: req.vocalLanguage || "en",
        inference_steps: req.inferenceSteps ?? (req.taskType === "text2music" ? 8 : 24),
        guidance_scale: req.guidanceScale ?? 7.0,
        use_random_seed: req.seed === undefined || req.seed < 0,
        seed: req.seed !== undefined && req.seed >= 0 ? req.seed : -1,
      };
      if (req.model) payload.model = req.model;
      if (req.bpm) payload.bpm = Math.round(req.bpm);
      if (req.keyScale) payload.key_scale = req.keyScale;
      if (req.timeSignature) payload.time_signature = req.timeSignature;
      if (req.duration) payload.audio_duration = req.duration;
      if (srcAudioPath) payload.src_audio_path = srcAudioPath;
      if (refAudioPath) payload.reference_audio_path = refAudioPath;
      if (req.taskType === "repaint") {
        payload.repainting_start = req.repaintingStart ?? 0;
        if (req.repaintingEnd !== undefined) payload.repainting_end = req.repaintingEnd;
        payload.repaint_mode = req.repaintMode || "balanced";
        payload.repaint_strength = req.repaintStrength ?? 0.5;
      }
      if (req.taskType === "cover") {
        payload.audio_cover_strength = req.audioCoverStrength ?? 0.85;
      }
      if (req.taskType === "extract" && req.trackName) {
        payload.track_name = req.trackName;
      }

      const submitRes = await fetch(`${this.url}/release_task`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30_000),
      });
      const submitJson = (await submitRes.json()) as {
        data?: { task_id?: string };
        error?: string;
      };
      const taskId = submitJson.data?.task_id;
      if (!submitRes.ok || !taskId) {
        throw new Error(submitJson.error || `ACE-Step /release_task failed (${submitRes.status})`);
      }

      // Poll /query_result up to 10 minutes
      let audioResultPathOrUrl = "";
      for (let i = 0; i < 300; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const qRes = await fetch(`${this.url}/query_result`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ task_id_list: [taskId] }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!qRes.ok) continue;
        const qJson = (await qRes.json()) as {
          data?: Array<{ task_id?: string; status?: number | string; result?: unknown }>;
        };
        const item = qJson.data?.[0];
        if (!item) continue;
        if (item.status === 2 || item.status === "failed") {
          throw new Error(`ACE-Step task ${taskId} failed`);
        }
        if (item.status === 1 || item.status === "succeeded") {
          const parsedRes =
            typeof item.result === "string"
              ? (JSON.parse(item.result) as Array<{ file?: string; url?: string }>)
              : (item.result as Array<{ file?: string; url?: string }>);
          const first = Array.isArray(parsedRes) ? parsedRes[0] : undefined;
          audioResultPathOrUrl = first?.url || first?.file || "";
          break;
        }
      }

      if (!audioResultPathOrUrl) {
        throw new Error(`ACE-Step task ${taskId} produced no audio file`);
      }

      let audioBuf: Buffer;
      if (/^https?:\/\//i.test(audioResultPathOrUrl) || audioResultPathOrUrl.startsWith("/")) {
        const fullUrl = audioResultPathOrUrl.startsWith("/")
          ? `${this.url}${audioResultPathOrUrl}`
          : audioResultPathOrUrl;
        const fRes = await fetch(fullUrl, { signal: AbortSignal.timeout(60_000) });
        if (!fRes.ok) throw new Error(`Failed downloading ACE-Step output (${fRes.status})`);
        audioBuf = Buffer.from(await fRes.arrayBuffer());
      } else {
        audioBuf = await fsp.readFile(audioResultPathOrUrl);
      }

      const title = req.title || `ACEStep15_${req.taskType}_${taskId.slice(0, 6)}`;
      const upRes = await fetch(`${daemonUrl}/api/library/upload`, {
        method: "POST",
        headers: {
          "X-Filename": encodeURIComponent(`${title.replace(/[^a-z0-9._ -]+/gi, "_")}.wav`),
          "X-Workspace": encodeURIComponent("default"),
        },
        body: audioBuf,
        signal: AbortSignal.timeout(60_000),
      });
      if (!upRes.ok) {
        throw new Error(`Failed importing ACE-Step output into Studio library (${upRes.status})`);
      }
      const up = (await upRes.json()) as { id: string };
      await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(up.id)}/song`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          caption: req.prompt,
          lyrics: req.lyrics ?? "",
        }),
      }).catch(() => undefined);

      return {
        ok: true,
        taskId,
        taskType: req.taskType,
        importedSessionId: up.id,
        title,
      };
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
