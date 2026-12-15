import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import { createProxyMiddleware } from "http-proxy-middleware";
import { WebSocket, WebSocketServer } from "ws";
import { DaemonManager } from "./daemonManager.js";
import { GpuTelemetryMonitor } from "./gpuTelemetry.js";
import { QueueManager, type QueueJobSpec } from "./queueManager.js";
import { StemManager, type StemModel } from "./stemManager.js";
import { StudioStore, type StudioState } from "./studioStore.js";
import { encodeWav24BufferToFlac, findMediaBinary, runCommandAsync } from "./flacEncoder.js";
import {
  VocalRescueManager,
  type SeedVcOptions,
  type VocalRescueOptions,
} from "./vocalRescueManager.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.STUDIO_PORT || 4180);
const DAEMON_URL = process.env.ACEMUSIC_HOST || "http://127.0.0.1:23765";

function sanitizeSegment(raw: string, fallback = "ace-track"): string {
  return (
    raw
      .replace(/[^a-z0-9._ -]+/gi, "")
      .trim()
      .replace(/\s+/g, "_")
      .slice(0, 80) || fallback
  );
}

async function readSessionEventsArtifacts(
  songsDir: string,
  sessionId: string
): Promise<{
  abc: string;
  plan?: { bpm?: number; keyscale?: string; timesignature?: number | string; duration?: number };
}> {
  const evPath = path.join(songsDir, "versions", sessionId, "events.jsonl");
  if (!fs.existsSync(evPath)) return { abc: "" };
  try {
    const raw = await fsp.readFile(evPath, "utf-8");
    let abc = "";
    let plan:
      | { bpm?: number; keyscale?: string; timesignature?: number | string; duration?: number }
      | undefined;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line) as {
          event?: string;
          text?: string;
          metadata?: {
            bpm?: number;
            keyscale?: string;
            timesignature?: number | string;
            duration?: number;
          };
        };
        if ((ev.event === "abc" || ev.event === "abc_final") && typeof ev.text === "string") {
          abc = ev.text;
        } else if (ev.event === "metadata" && ev.metadata) {
          plan = ev.metadata;
        }
      } catch {
        // ignore partial line
      }
    }
    return { abc, plan };
  } catch {
    return { abc: "" };
  }
}

async function main() {
  const dataDir = path.join(REPO_ROOT, "studio-data");
  const store = new StudioStore(dataDir);
  await store.init();

  const daemon = new DaemonManager(REPO_ROOT);
  const stems = new StemManager(REPO_ROOT, daemon.getPaths().stemsDir);
  const vocalRescue = new VocalRescueManager(REPO_ROOT, daemon.getPaths().vocalRescueDir);
  const queue = new QueueManager(dataDir, DAEMON_URL);
  await queue.init();

  const gpu = new GpuTelemetryMonitor(REPO_ROOT);
  gpu.start();

  let shuttingDown = false;
  let wss: WebSocketServer | null = null;

  const app = express();
  app.use(cors());

  // IMPORTANT: Proxy /api/* and /examples.json BEFORE express.json() so raw binary
  // 300 MB audio uploads and 48 kHz PCM streams pass through unmodified.
  const proxy = createProxyMiddleware({
    target: DAEMON_URL,
    changeOrigin: true,
    proxyTimeout: 120_000,
    timeout: 120_000,
    on: {
      error: (_err, _req, res) => {
        if ("writeHead" in res && !res.headersSent) {
          res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "acemusic daemon is offline or warming up" }));
        }
      },
    },
  });

  app.use("/api", (req, res, next) => {
    // Restore original /api prefix because app.use("/api") strips it
    req.url = `/api${req.url}`;
    return proxy(req, res, next);
  });
  app.use("/examples.json", (req, res, next) => {
    req.url = `/examples.json${req.url === "/" ? "" : req.url}`;
    return proxy(req, res, next);
  });

  // Raw binary voice-ref upload route mounted BEFORE studioRouter's express.json()
  app.post(
    "/studio-api/vocal-rescue/voice-refs",
    express.raw({ type: "*/*", limit: "60mb" }),
    async (req, res) => {
      try {
        const rawHeader = req.headers["x-filename"];
        const name = decodeURIComponent(
          String(Array.isArray(rawHeader) ? rawHeader[0] : rawHeader || "voice_ref.wav")
        );
        const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const saved = await vocalRescue.saveVoiceRef(name, buf);
        res.status(201).json(saved);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  );

  // Raw binary 24-bit mastered WAV -> lossless 24-bit FLAC conversion route
  app.post(
    "/studio-api/master/flac",
    express.raw({ type: "*/*", limit: "250mb" }),
    async (req, res) => {
      req.setTimeout(180_000);
      res.setTimeout(180_000);
      try {
        const wavBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (wavBuf.length < 44) {
          res.status(400).json({ error: "Expected 24-bit WAV audio body" });
          return;
        }
        const rawHeader = req.headers["x-filename"];
        const requestedName = decodeURIComponent(
          String(Array.isArray(rawHeader) ? rawHeader[0] : rawHeader || "mastered-24bit.flac")
        );
        const base = sanitizeSegment(requestedName.replace(/\.flac$/i, ""), "mastered-24bit");
        const cleanFilename = `${base}.flac`;
        const pythonExe = path.join(REPO_ROOT, "engine", ".venv-rocm", "Scripts", "python.exe");
        const flacBuf = await encodeWav24BufferToFlac(wavBuf, {
          ffmpegExe: findMediaBinary("ffmpeg"),
          pythonExe,
          compressionLevel: 8,
        });
        res.setHeader("Content-Type", "audio/flac");
        res.setHeader("Content-Disposition", `attachment; filename="${cleanFilename}"`);
        res.setHeader("Content-Length", String(flacBuf.length));
        res.status(200).send(flacBuf);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const status = msg.startsWith("Invalid WAV payload") ? 400 : 500;
        res.status(status).json({ error: msg });
      }
    }
  );

  // Studio-specific control plane
  const studioRouter = express.Router();
  studioRouter.use(express.json({ limit: "10mb" }));

  studioRouter.get("/health", async (_req, res) => {
    const daemonStatus = await daemon.getStatus();
    const installed = daemon.getInstalledStatus();
    const activeQueueCount = queue
      .list()
      .filter((j) => j.status === "queued" || j.status === "running").length;
    res.json({
      bridge: "ok",
      wsClients: wss ? wss.clients.size : 0,
      shuttingDown,
      daemon: daemonStatus,
      installed,
      stems: stems.getStatus(),
      vocalRescue: vocalRescue.getStatus(),
      queueCount: activeQueueCount,
      gpu: gpu.getLatest(),
    });
  });

  studioRouter.get("/gpu", (_req, res) => {
    res.json(gpu.getLatest());
  });

  studioRouter.get("/daemon/status", async (_req, res) => {
    res.json(await daemon.getStatus());
  });

  studioRouter.get("/daemon/logs", (_req, res) => {
    res.json({ logs: daemon.getLogs() });
  });

  studioRouter.post("/daemon/start", async (req, res) => {
    if (shuttingDown) {
      return res.status(503).json({ error: "Studio bridge is shutting down" });
    }
    try {
      const prefs = { ...store.getState().daemonPrefs, ...(req.body || {}) };
      await store.updateState({ daemonPrefs: prefs });
      const result = await daemon.start(prefs);
      res.json({ ok: true, ...result, status: await daemon.getStatus() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/daemon/stop", async (_req, res) => {
    try {
      await daemon.stop();
      res.json({ ok: true, status: await daemon.getStatus() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/daemon/restart", async (req, res) => {
    try {
      const prefs = { ...store.getState().daemonPrefs, ...(req.body || {}) };
      await store.updateState({ daemonPrefs: prefs });
      await daemon.restart(prefs);
      res.json({ ok: true, status: await daemon.getStatus() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/shutdown", async (_req, res) => {
    shuttingDown = true;
    try {
      await daemon.stop();
      res.json({ ok: true, shuttingDown: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err), shuttingDown: true });
    }
  });

  studioRouter.get("/state", (_req, res) => {
    res.json(store.getState());
  });

  studioRouter.put("/state", async (req, res) => {
    try {
      const updated = await store.updateState(req.body as Partial<StudioState>);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  let activeTask: string | null = null;
  const runPowerShellTask = (taskName: string, scriptPath: string, extraArgs: string[] = []) => {
    if (activeTask) return false;
    activeTask = taskName;
    const child = spawn(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...extraArgs],
      { cwd: REPO_ROOT, windowsHide: true }
    );
    const emitLine = (text: string) => {
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) {
          broadcast({ type: "task_log", task: taskName, line, done: false });
        }
      }
    };
    child.stdout.on("data", (d: Buffer) => emitLine(d.toString("utf-8")));
    child.stderr.on("data", (d: Buffer) => emitLine(d.toString("utf-8")));
    child.on("exit", (code) => {
      activeTask = null;
      broadcast({
        type: "task_log",
        task: taskName,
        line: `Task ${taskName} exited with code ${code ?? 0}`,
        done: true,
        exitCode: code ?? 0,
      });
    });
    return true;
  };

  studioRouter.post("/sheetsage2/install", (_req, res) => {
    const started = runPowerShellTask(
      "sheetsage2",
      path.join(REPO_ROOT, "scripts", "setup-sheetsage2.ps1")
    );
    if (!started) {
      return res.status(409).json({ error: `Another background setup task (${activeTask}) is running` });
    }
    res.status(202).json({ accepted: true, task: "sheetsage2" });
  });

  studioRouter.post("/models/download-int8", (_req, res) => {
    const started = runPowerShellTask(
      "download-int8",
      path.join(REPO_ROOT, "scripts", "download-models.ps1"),
      ["-IncludeInt8"]
    );
    if (!started) {
      return res.status(409).json({ error: `Another background setup task (${activeTask}) is running` });
    }
    res.status(202).json({ accepted: true, task: "download-int8" });
  });

  // ---- Local Demucs Stems ----
  studioRouter.get("/stems/status", (_req, res) => {
    res.json(stems.getStatus());
  });

  studioRouter.post("/stems/install", (_req, res) => {
    const started = runPowerShellTask(
      "stems",
      path.join(REPO_ROOT, "scripts", "setup-stems.ps1")
    );
    if (!started) {
      return res.status(409).json({ error: `Another background setup task (${activeTask}) is running` });
    }
    res.status(202).json({ accepted: true, task: "stems" });
  });

  studioRouter.get("/stems/:sessionId", async (req, res) => {
    try {
      res.json(await stems.getSessionStems(req.params.sessionId));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/stems/:sessionId/split", async (req, res) => {
    try {
      const model = (req.body?.model as StemModel) || "htdemucs";
      const result = await stems.splitSession(req.params.sessionId, model, DAEMON_URL, (ev) => {
        broadcast({ type: "stem_progress", ...ev });
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes("already running") ? 409 : 400).json({ error: msg });
    }
  });

  studioRouter.get("/stems/:sessionId/:model/:stemFile", (req, res) => {
    try {
      const filePath = stems.getStemFilePath(
        req.params.sessionId,
        req.params.model,
        req.params.stemFile
      );
      res.sendFile(filePath);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- 4-Tier Studio Vocal Rescue & Seed-VC ----
  studioRouter.get("/vocal-rescue/status", (_req, res) => {
    res.json(vocalRescue.getStatus());
  });

  studioRouter.post("/vocal-rescue/install", (_req, res) => {
    const started = runPowerShellTask(
      "vocal-rescue",
      path.join(REPO_ROOT, "scripts", "setup-vocal-rescue.ps1")
    );
    if (!started) {
      return res.status(409).json({ error: `Another background setup task (${activeTask}) is running` });
    }
    res.status(202).json({ accepted: true, task: "vocal-rescue" });
  });

  studioRouter.get("/vocal-rescue/voice-refs", async (_req, res) => {
    try {
      res.json({ refs: await vocalRescue.listVoiceRefs() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.delete("/vocal-rescue/voice-refs/:fileName", async (req, res) => {
    try {
      await vocalRescue.deleteVoiceRef(req.params.fileName);
      res.json({ refs: await vocalRescue.listVoiceRefs() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.get("/vocal-rescue/:sessionId", async (req, res) => {
    try {
      res.json(await vocalRescue.getSessionRescue(req.params.sessionId));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/vocal-rescue/:sessionId/run", async (req, res) => {
    try {
      const opts = (req.body || {}) as VocalRescueOptions;
      const result = await vocalRescue.runRescue(
        req.params.sessionId,
        opts,
        DAEMON_URL,
        gpu.getLatest(),
        (ev) => broadcast({ type: "vocal_rescue_progress", ...ev })
      );
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes("already running") ? 409 : 400).json({ error: msg });
    }
  });

  studioRouter.post("/vocal-rescue/:sessionId/seedvc", async (req, res) => {
    try {
      const opts = (req.body || {}) as SeedVcOptions;
      const result = await vocalRescue.runSeedVc(
        req.params.sessionId,
        opts,
        DAEMON_URL,
        gpu.getLatest(),
        (ev) => broadcast({ type: "vocal_rescue_progress", ...ev })
      );
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes("already running") ? 409 : 400).json({ error: msg });
    }
  });

  studioRouter.get("/vocal-rescue/:sessionId/file/:fileName", (req, res) => {
    try {
      const fp = vocalRescue.getRescueFilePath(req.params.sessionId, req.params.fileName);
      res.sendFile(fp);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/vocal-rescue/:sessionId/export", async (req, res) => {
    try {
      const sid = vocalRescue.validateSessionId(req.params.sessionId);
      const sourceFile = String(req.body?.sourceFile || "rescued_mix.wav");
      const title = String(req.body?.title || `Take_${sid.slice(0, 8)}`);
      const ffmpegExe = findMediaBinary("ffmpeg");
      const out = await vocalRescue.exportRescued(sid, sourceFile, title, ffmpegExe, runCommandAsync);
      res.json({ ok: true, ...out });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Advanced Cover Transcription (Clip Trim + SheetSage2 --melody-only) ----
  studioRouter.post("/cover/transcribe", async (req, res) => {
    try {
      const sessionId = stems.validateSessionId(String(req.body?.sessionId || ""));
      const melodyOnly = Boolean(req.body?.melodyOnly);
      const startSec =
        req.body?.startSec !== undefined && req.body?.startSec !== null && req.body?.startSec !== ""
          ? Number(req.body.startSec)
          : null;
      const endSec =
        req.body?.endSec !== undefined && req.body?.endSec !== null && req.body?.endSec !== ""
          ? Number(req.body.endSec)
          : null;

      const hasTrim =
        (startSec !== null && Number.isFinite(startSec) && startSec > 0) ||
        (endSec !== null && Number.isFinite(endSec) && endSec > 0);

      if (!melodyOnly && !hasTrim) {
        const up = await fetch(`${DAEMON_URL}/api/sessions/${encodeURIComponent(sessionId)}/score`, {
          method: "POST",
          body: "{}",
          signal: AbortSignal.timeout(300_000),
        });
        const text = await up.text();
        res.status(up.status).type("application/json").send(text);
        return;
      }

      if (!daemon.getInstalledStatus().sheetsageReady) {
        res.status(409).json({ error: "Install SheetSage2 first", install: true });
        return;
      }

      const ssDir = daemon.getPaths().sheetsageDir;
      const ssPy = path.join(ssDir, ".venv", "Scripts", "python.exe");
      const runnerPy = path.join(
        REPO_ROOT,
        "engine",
        "ACE-Music-V1-Flash",
        "acemusic",
        "cover",
        "sheetsage2_runner.py"
      );
      if (!fs.existsSync(runnerPy)) {
        throw new Error(`SheetSage2 runner script missing at ${runnerPy}`);
      }

      const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ace-cover-"));
      try {
        const srcWav = path.join(tmpDir, "source.wav");
        const audioRes = await fetch(`${DAEMON_URL}/api/sessions/${encodeURIComponent(sessionId)}/wav`, {
          signal: AbortSignal.timeout(60_000),
        });
        if (!audioRes.ok) {
          throw new Error(`Failed loading session WAV (HTTP ${audioRes.status})`);
        }
        await fsp.writeFile(srcWav, Buffer.from(await audioRes.arrayBuffer()));

        let targetWav = srcWav;
        if (hasTrim) {
          const clippedWav = path.join(tmpDir, "trimmed.wav");
          const ffmpegExe = findMediaBinary("ffmpeg");
          const ffArgs = ["-y", "-v", "error"];
          if (startSec !== null && Number.isFinite(startSec) && startSec > 0) {
            ffArgs.push("-ss", String(startSec));
          }
          ffArgs.push("-i", srcWav);
          if (endSec !== null && Number.isFinite(endSec) && endSec > 0) {
            const clipDur = endSec - Math.max(0, startSec ?? 0);
            if (clipDur <= 1) {
              throw new Error("Clip end time must be at least 1 second after start time.");
            }
            ffArgs.push("-t", String(clipDur));
          }
          ffArgs.push("-c:a", "pcm_s16le", clippedWav);
          await runCommandAsync(ffmpegExe, ffArgs);
          targetWav = clippedWav;
        }

        const outDir = path.join(tmpDir, "out");
        const resultJson = path.join(tmpDir, "result.json");
        await fsp.mkdir(outDir, { recursive: true });

        const pyArgs = [
          runnerPy,
          "--root",
          ssDir,
          "--audio",
          targetWav,
          "--out",
          outDir,
          "--result",
          resultJson,
        ];
        if (melodyOnly) pyArgs.push("--melody-only");

        await runCommandAsync(ssPy, pyArgs, tmpDir);
        const parsed = JSON.parse(await fsp.readFile(resultJson, "utf-8")) as {
          abc?: string;
          abc_error?: string;
          seconds?: number;
          warnings?: string[];
        };
        if (!parsed.abc) {
          throw new Error(parsed.abc_error || "SheetSage2 failed to transcribe an ABC score");
        }
        res.json({
          abc: parsed.abc,
          source: "sheetsage2",
          seconds: parsed.seconds || 0,
          melodyOnly,
          warnings: parsed.warnings || [],
        });
      } finally {
        await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Cubase DAW Pack & Vibe-Pack Exporters ----
  studioRouter.post("/daw-pack/:sessionId", async (req, res) => {
    try {
      const sid = stems.validateSessionId(req.params.sessionId);
      const detailRes = await fetch(`${DAEMON_URL}/api/sessions/${encodeURIComponent(sid)}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!detailRes.ok) {
        throw new Error(`Unknown session ${sid} (HTTP ${detailRes.status})`);
      }
      const detail = (await detailRes.json()) as {
        options?: {
          caption?: string;
          lyrics?: string;
          bpm?: number | null;
          keyscale?: string | null;
          timesignature?: string | null;
          seed?: number;
        };
        song?: { title?: string; caption?: string; lyrics?: string };
      };
      const evArt = await readSessionEventsArtifacts(daemon.getPaths().songsDir, sid);

      const title = String(req.body?.title || detail.song?.title || `Take_${sid.slice(0, 8)}`);
      const bpm = req.body?.bpm || detail.options?.bpm || evArt.plan?.bpm || "";
      const keyscale = req.body?.keyscale || detail.options?.keyscale || evArt.plan?.keyscale || "";
      const timesig =
        req.body?.timesignature || detail.options?.timesignature || evArt.plan?.timesignature || "4";
      const caption = String(req.body?.caption || detail.song?.caption || detail.options?.caption || "");
      const lyrics = String(req.body?.lyrics ?? detail.song?.lyrics ?? detail.options?.lyrics ?? "");
      const abc = String(req.body?.abc || evArt.abc || "");

      const cleanTitle = sanitizeSegment(title, sid.slice(0, 8));
      const suffixParts = [
        bpm ? `${Math.round(Number(bpm))}BPM` : "",
        keyscale ? sanitizeSegment(String(keyscale), "") : "",
      ].filter(Boolean);
      const folderName = suffixParts.length ? `${cleanTitle}_${suffixParts.join("_")}` : cleanTitle;

      const dawRoot = store.getState().dawPacksDir;
      const packDir = path.join(dawRoot, folderName);
      await fsp.mkdir(packDir, { recursive: true });

      const files: string[] = [];

      // Full Mix FLAC + 24-bit WAV
      for (const fmt of ["flac", "wav"] as const) {
        const audioRes = await fetch(`${DAEMON_URL}/api/sessions/${encodeURIComponent(sid)}/${fmt}`, {
          signal: AbortSignal.timeout(120_000),
        });
        if (audioRes.ok) {
          const outName = `${cleanTitle}_FullMix.${fmt}`;
          await fsp.writeFile(path.join(packDir, outName), Buffer.from(await audioRes.arrayBuffer()));
          files.push(outName);
        }
      }

      // Copy stems if cached (or split if requested)
      let sessionStems = await stems.getSessionStems(sid);
      const requestedModel = (req.body?.stemModel as StemModel) || "htdemucs";
      let chosenModel: StemModel | null = sessionStems.models.htdemucs_6s?.length
        ? "htdemucs_6s"
        : sessionStems.models.htdemucs?.length
          ? "htdemucs"
          : null;

      if (!chosenModel && req.body?.splitIfMissing && stems.getStatus().ready) {
        const splitRes = await stems.splitSession(sid, requestedModel, DAEMON_URL, (ev) => {
          broadcast({ type: "stem_progress", ...ev });
        });
        chosenModel = splitRes.model;
        sessionStems = await stems.getSessionStems(sid);
      }

      if (chosenModel && sessionStems.models[chosenModel]?.length) {
        const stemsOut = path.join(packDir, "Stems");
        await fsp.mkdir(stemsOut, { recursive: true });
        for (const st of sessionStems.models[chosenModel]!) {
          const srcFile = stems.getStemFilePath(sid, chosenModel, st.file);
          const dstName = `${cleanTitle}_${st.file}`;
          await fsp.copyFile(srcFile, path.join(stemsOut, dstName));
          files.push(`Stems/${dstName}`);
        }
      }

      // Include any cached Vocal Rescue / Seed-VC clean studio vocal & mixes if present
      const rescueState = await vocalRescue.getSessionRescue(sid).catch(() => null);
      if (rescueState?.files?.length) {
        const stemsOut = path.join(packDir, "Stems");
        await fsp.mkdir(stemsOut, { recursive: true });
        for (const rfName of ["vocals_rescued.wav", "vocals_vc.wav", "instrumental.wav", "rescued_mix.wav"]) {
          if (rescueState.files.some((f) => f.file === rfName)) {
            const srcFile = vocalRescue.getRescueFilePath(sid, rfName);
            const dstName = `${cleanTitle}_${rfName}`;
            await fsp.copyFile(srcFile, path.join(stemsOut, dstName));
            files.push(`Stems/${dstName}`);
          }
        }
      }

      if (typeof req.body?.midiBase64 === "string" && req.body.midiBase64.length > 0) {
        const midName = `${cleanTitle}.mid`;
        await fsp.writeFile(path.join(packDir, midName), Buffer.from(req.body.midiBase64, "base64"));
        files.push(midName);
      }
      if (typeof req.body?.musicXml === "string" && req.body.musicXml.trim().length > 0) {
        const xmlName = `${cleanTitle}.musicxml`;
        await fsp.writeFile(path.join(packDir, xmlName), req.body.musicXml, "utf-8");
        files.push(xmlName);
      }
      if (abc.trim().length > 0) {
        const abcName = `${cleanTitle}.abc`;
        await fsp.writeFile(path.join(packDir, abcName), abc, "utf-8");
        files.push(abcName);
      }

      await fsp.writeFile(path.join(packDir, "lyrics.txt"), lyrics, "utf-8");
      files.push("lyrics.txt");

      const readme = [
        `ACE FLASH STUDIO — STEINBERG CUBASE DAW PACK`,
        `============================================`,
        `Title:          ${title}`,
        `Session ID:     ${sid}`,
        `Tempo (BPM):    ${bpm || "Auto"}`,
        `Key / Scale:    ${keyscale || "Auto"}`,
        `Time Signature: ${timesig}/4`,
        `Seed:           ${detail.options?.seed ?? ""}`,
        ``,
        `Style Caption:`,
        caption,
        ``,
        `How to open in Steinberg Cubase:`,
        `1. Create a new Cubase project and set Project Tempo to ${bpm || "the song BPM"} BPM.`,
        `2. Drag Stems/*.wav (or ${cleanTitle}_FullMix.wav) onto Audio Tracks (align at Bar 1.1.1.0).`,
        `   Note: If you ran Studio Vocal Rescue / Seed-VC, dry studio vocals (*_vocals_rescued.wav, *_vocals_vc.wav) and untouched *_instrumental.wav are included in Stems/.`,
        `3. Drag ${cleanTitle}.mid into Cubase and route MIDI tracks to HALion, Retrologue, Groove Agent, or Padshop.`,
        `4. Mute instrumental stems and keep *_vocals_rescued.wav (or vocals.wav) to add your own Steinberg VSTs or studio vocal reverb chain.`,
        ``,
        `Included files:`,
        ...files.map((f) => `- ${f}`),
        ``,
      ].join("\r\n");
      await fsp.writeFile(path.join(packDir, "README_CUBASE_IMPORT.txt"), readme, "utf-8");
      files.push("README_CUBASE_IMPORT.txt");

      res.json({ ok: true, folderPath: packDir, files });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/vibe-pack/:sessionId", async (req, res) => {
    try {
      const sid = stems.validateSessionId(req.params.sessionId);
      const detailRes = await fetch(`${DAEMON_URL}/api/sessions/${encodeURIComponent(sid)}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!detailRes.ok) {
        throw new Error(`Unknown session ${sid} (HTTP ${detailRes.status})`);
      }
      const detail = (await detailRes.json()) as {
        options?: {
          caption?: string;
          lyrics?: string;
          bpm?: number | null;
          keyscale?: string | null;
          timesignature?: string | null;
          seed?: number;
          steps?: number;
          sampler?: string;
        };
        song?: { title?: string; caption?: string; lyrics?: string };
      };
      const evArt = await readSessionEventsArtifacts(daemon.getPaths().songsDir, sid);

      const packName = sanitizeSegment(String(req.body?.packName || "Default_Vibe_Pack"), "Default_Vibe_Pack");
      const title = String(req.body?.title || detail.song?.title || `Take_${sid.slice(0, 8)}`);
      const base = sanitizeSegment(title, sid.slice(0, 8));
      const caption = String(req.body?.caption || detail.song?.caption || detail.options?.caption || "");
      const lyrics = String(req.body?.lyrics ?? detail.song?.lyrics ?? detail.options?.lyrics ?? "");
      const abc = String(req.body?.abc || evArt.abc || "");

      const packDir = path.join(store.getState().vibePacksDir, packName);
      await fsp.mkdir(packDir, { recursive: true });

      const flacRes = await fetch(`${DAEMON_URL}/api/sessions/${encodeURIComponent(sid)}/flac`, {
        signal: AbortSignal.timeout(120_000),
      });
      if (!flacRes.ok) {
        throw new Error(`Failed downloading FLAC (HTTP ${flacRes.status})`);
      }

      const flacName = `${base}.flac`;
      const lyricsName = `${base}.lyrics.txt`;
      const jsonName = `${base}.json`;
      const files: string[] = [flacName, lyricsName, jsonName];

      await fsp.writeFile(path.join(packDir, flacName), Buffer.from(await flacRes.arrayBuffer()));
      await fsp.writeFile(path.join(packDir, lyricsName), lyrics, "utf-8");

      if (abc.trim()) {
        const abcName = `${base}.abc`;
        await fsp.writeFile(path.join(packDir, abcName), abc, "utf-8");
        files.push(abcName);
      }

      const meta = {
        schema: "ace-vibe-pack-v1",
        sessionId: sid,
        title,
        caption,
        bpm: req.body?.bpm ?? detail.options?.bpm ?? evArt.plan?.bpm ?? null,
        keyscale: req.body?.keyscale ?? detail.options?.keyscale ?? evArt.plan?.keyscale ?? null,
        timesignature:
          req.body?.timesignature ?? detail.options?.timesignature ?? evArt.plan?.timesignature ?? null,
        duration: evArt.plan?.duration ?? null,
        seed: req.body?.seed ?? detail.options?.seed ?? null,
        steps: detail.options?.steps ?? null,
        sampler: detail.options?.sampler ?? null,
        hasAbc: Boolean(abc.trim()),
        exportedAt: new Date().toISOString(),
      };
      await fsp.writeFile(path.join(packDir, jsonName), JSON.stringify(meta, null, 2), "utf-8");

      res.json({ ok: true, folderPath: packDir, files });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/open-folder", (req, res) => {
    try {
      const requested = String(req.body?.folderPath || "");
      if (!requested) {
        return res.status(400).json({ error: "folderPath is required" });
      }
      const resolved = path.resolve(requested);
      const allowedRoots = [
        path.resolve(os.homedir(), "Music", "ACE Flash Studio"),
        path.resolve(store.getState().dawPacksDir),
        path.resolve(store.getState().vibePacksDir),
        path.resolve(daemon.getPaths().stemsDir),
        path.resolve(daemon.getPaths().vocalRescueDir),
      ];
      const isAllowed = allowedRoots.some(
        (root) => resolved === root || resolved.startsWith(root + path.sep)
      );
      if (!isAllowed) {
        return res.status(403).json({ error: "Folder path outside allowed Studio directories" });
      }
      if (!fs.existsSync(resolved)) {
        return res.status(404).json({ error: "Folder does not exist" });
      }
      const child = spawn("explorer.exe", [resolved], { detached: true, stdio: "ignore" });
      child.unref();
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Sequential Render Queue ----
  studioRouter.get("/queue", (_req, res) => {
    res.json({ jobs: queue.list() });
  });

  studioRouter.post("/queue/enqueue", async (req, res) => {
    try {
      const spec = req.body?.spec as QueueJobSpec | undefined;
      const count = Number(req.body?.count ?? 1);
      if (!spec || !spec.caption || !String(spec.caption).trim()) {
        return res.status(400).json({ error: "spec.caption is required" });
      }
      const created = await queue.enqueue(spec, count);
      res.status(201).json({ created, jobs: queue.list() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.delete("/queue/:jobId", async (req, res) => {
    const jobs = await queue.remove(req.params.jobId);
    res.json({ jobs });
  });

  studioRouter.post("/queue/clear", async (_req, res) => {
    const jobs = await queue.clearCompleted();
    res.json({ jobs });
  });

  app.use("/studio-api", studioRouter);

  // Serve built frontend in production
  const distClient = path.join(REPO_ROOT, "dist", "client");
  if (fs.existsSync(distClient)) {
    app.use(express.static(distClient));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(distClient, "index.html"));
    });
  }

  const server = http.createServer(app);
  wss = new WebSocketServer({ server, path: "/studio-ws" });

  function broadcast(msg: unknown) {
    if (!wss) return;
    const payload = JSON.stringify(msg);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  wss.on("connection", (ws) => {
    const snap = gpu.getLatest();
    if (snap) {
      ws.send(JSON.stringify({ type: "gpu", data: snap }));
    }
    ws.send(JSON.stringify({ type: "daemon_logs_init", logs: daemon.getLogs().slice(-100) }));
    ws.send(JSON.stringify({ type: "queue_init", jobs: queue.list() }));
  });

  gpu.on("snapshot", (snap) => broadcast({ type: "gpu", data: snap }));
  daemon.on("log", (entry) => broadcast({ type: "daemon_log", ...entry }));
  queue.on("update", (jobs) => broadcast({ type: "queue_update", jobs }));

  // Debounced filesystem watcher so external/API renders appear live without Ctrl+R
  const watchers: fs.FSWatcher[] = [];
  let libDebounce: NodeJS.Timeout | null = null;
  const triggerLibraryChanged = () => {
    if (libDebounce) clearTimeout(libDebounce);
    libDebounce = setTimeout(() => {
      broadcast({ type: "library_changed", ts: Date.now() });
    }, 800);
  };
  for (const dir of [daemon.getPaths().songsDir, path.join(daemon.getPaths().songsDir, "versions")]) {
    try {
      if (fs.existsSync(dir)) {
        watchers.push(fs.watch(dir, { persistent: false }, triggerLibraryChanged));
      }
    } catch {
      // ignore watch unsupported
    }
  }

  const shutdown = () => {
    shuttingDown = true;
    if (libDebounce) clearTimeout(libDebounce);
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    gpu.stop();
    wss?.close();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  server.listen(PORT, "127.0.0.1", () => {
    console.log(`ACE Flash Studio Bridge listening on http://127.0.0.1:${PORT}`);
  });
}

main().catch((err) => {
  console.error("Fatal bridge error:", err);
  process.exit(1);
});
