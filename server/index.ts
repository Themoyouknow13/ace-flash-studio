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
import { AceStepManager, type AceStepTaskRequest } from "./aceStepManager.js";
import { DaemonManager } from "./daemonManager.js";
import { GpuTelemetryMonitor } from "./gpuTelemetry.js";
import { MatcheringManager } from "./matcheringManager.js";
import {
  MidiToolsManager,
  encodeTempoMapMidiServer,
  encodeTimedEventsMidiServer,
  type EssentiaTempoResult,
  type TimedEventsLike,
} from "./midiToolsManager.js";
import { createMcpRouter } from "./mcpServer.js";
import { LyricValidationError, QueueManager, type QueueJobSpec } from "./queueManager.js";
import { ReplayManager } from "./replayManager.js";
import { SoundAnalyzer, resolveAnalysisPython } from "./soundAnalyzer.js";
import { StemManager, type StemModel } from "./stemManager.js";
import { StudioStore, type StudioState } from "./studioStore.js";
import { VideoExporter, type VideoExportOptions } from "./videoExporter.js";
import { encodeWav24BufferToFlac, findMediaBinary, runCommandAsync } from "./flacEncoder.js";
import {
  DEFAULT_GEMINI_LYRIC_MODEL,
  GeminiLyricProvider,
  isGeminiConfigured,
} from "./lyrics/geminiClient.js";
import { generateValidatedLyrics } from "./lyrics/pipeline.js";
import { compileLyricPrompt } from "./lyrics/promptCompiler.js";
import {
  CLUB_DJ_TOOL_TEMPLATE,
  TRAP_SOUL_NARRATIVE_TEMPLATE,
  buildLyricBrief,
  deconstructReferenceMetadata,
  validateSongPremise,
} from "./lyrics/referenceDeconstructor.js";
import { createSessionRenderHandler, enforcePreRenderLyricGate } from "./lyrics/renderGate.js";
import type {
  BuildLyricBriefOptions,
  LyricBrief,
  ReferenceBreakdown,
  SemanticAuditor,
  SongPremise,
} from "./lyrics/types.js";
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

/**
 * Serves a validated file by basename with `root` set to its parent directory so
 * Express `dotfiles: "ignore"` does not 404 on dot-prefixed ancestors (e.g. `.local`, `.gemini`).
 */
function sendValidatedFile(res: express.Response, filePath: string): void {
  res.sendFile(path.basename(filePath), { root: path.dirname(filePath) });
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
  const soundAnalyzer = new SoundAnalyzer(REPO_ROOT, dataDir);
  const replayManager = new ReplayManager(
    REPO_ROOT,
    daemon.getPaths().songsDir,
    daemon.getPaths().modelsDir,
    daemon.getPaths().enginePython
  );
  const videosDir = path.join(os.homedir(), "Music", "ACE Flash Studio", "Videos");
  const videoExporter = new VideoExporter(REPO_ROOT, videosDir);
  const matchering = new MatcheringManager(REPO_ROOT, dataDir);
  const midiTools = new MidiToolsManager(REPO_ROOT);
  const aceStep = new AceStepManager();
  const scoresCacheDir = path.join(dataDir, "scores");

  let cachedGeminiKey: string | undefined;
  let cachedGeminiProvider: GeminiLyricProvider | null = null;
  const getGeminiProvider = (): GeminiLyricProvider | null => {
    const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    if (!key || !key.trim()) {
      cachedGeminiProvider = null;
      cachedGeminiKey = undefined;
      return null;
    }
    if (!cachedGeminiProvider || cachedGeminiKey !== key) {
      cachedGeminiProvider = new GeminiLyricProvider({ apiKey: key });
      cachedGeminiKey = key;
    }
    return cachedGeminiProvider;
  };
  const getSemanticAuditor = (): SemanticAuditor | undefined => {
    const provider = getGeminiProvider();
    return provider ? (l, b) => provider.auditSemantics(l, b) : undefined;
  };

  const queue = new QueueManager(dataDir, DAEMON_URL, getSemanticAuditor);
  await queue.init();

  const gpu = new GpuTelemetryMonitor(REPO_ROOT);
  gpu.start();

  let shuttingDown = false;
  let wss: WebSocketServer | null = null;

  const app = express();
  app.use(cors());

  // Enforce Stage 4 pre-render lyric gate on POST /api/sessions BEFORE the binary proxy
  app.post(
    "/api/sessions",
    express.json({ limit: "10mb" }),
    createSessionRenderHandler({ daemonUrl: DAEMON_URL, getSemanticAuditor })
  );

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

  // Raw binary reference upload for Matchering mounted BEFORE studioRouter's express.json()
  app.post(
    "/studio-api/matchering/refs",
    express.raw({ type: "*/*", limit: "120mb" }),
    async (req, res) => {
      try {
        const rawHeader = req.headers["x-filename"];
        const name = decodeURIComponent(
          String(Array.isArray(rawHeader) ? rawHeader[0] : rawHeader || "reference.wav")
        );
        const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const saved = await matchering.saveReferenceFile(name, buf);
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
        const pythonExe = daemon.getPaths().enginePython;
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
    const [daemonStatus, aceStepStatus] = await Promise.all([
      daemon.getStatus(),
      aceStep.getStatus(),
    ]);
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
      aceStep: aceStepStatus,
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

  // ---- MIDI Tools (Basic Pitch ONNX + WSL Essentia Tempo Map) ----
  studioRouter.get("/midi-tools/status", async (_req, res) => {
    res.json(await midiTools.getStatus());
  });

  studioRouter.post("/midi-tools/install", (_req, res) => {
    const started = runPowerShellTask(
      "midi-tools",
      path.join(REPO_ROOT, "scripts", "setup-midi-tools.ps1")
    );
    if (!started) {
      return res.status(409).json({ error: `Another background setup task (${activeTask}) is running` });
    }
    res.status(202).json({ accepted: true, task: "midi-tools" });
  });

  studioRouter.post("/stems/:sessionId/to-midi", async (req, res) => {
    try {
      const sid = stems.validateSessionId(req.params.sessionId);
      const offsetMs = Number(req.body?.offsetMs || 0) || 0;
      const fallbackBpm = Number(req.body?.bpm || 120) || 120;
      const meterNum = Number(req.body?.meterNum || 4) || 4;
      const meterDen = Number(req.body?.meterDen || 4) || 4;

      const outDir = path.join(dataDir, "midi-cache", sid);
      await midiTools.ensureDir(outDir);

      // Grab FullMix.wav to compute Essentia tempo map if available
      const tmpDir = path.join(os.tmpdir(), `ace-miditools-${sid}-${Date.now()}`);
      await fsp.mkdir(tmpDir, { recursive: true });
      let tempoJsonPath: string | undefined;
      let essentiaInfo: EssentiaTempoResult | null = null;
      const warnings: string[] = [];

      try {
        const wavRes = await fetch(`${DAEMON_URL}/api/sessions/${encodeURIComponent(sid)}/wav`, {
          signal: AbortSignal.timeout(120_000),
        });
        const fullMixPath = path.join(tmpDir, "fullmix.wav");
        if (wavRes.ok) {
          await fsp.writeFile(fullMixPath, Buffer.from(await wavRes.arrayBuffer()));
          if (await midiTools.checkEssentiaReady()) {
            try {
              essentiaInfo = await midiTools.extractEssentiaTempo(fullMixPath);
              tempoJsonPath = path.join(outDir, "essentia_analysis.json");
              await fsp.writeFile(tempoJsonPath, JSON.stringify(essentiaInfo, null, 2), "utf-8");
              await fsp.writeFile(
                path.join(outDir, "TempoMap.mid"),
                encodeTempoMapMidiServer(essentiaInfo.beats, {
                  title: "Tempo Map (Essentia)",
                  fallbackBpm: essentiaInfo.bpm,
                  meterNum,
                  meterDen,
                  offsetMs,
                })
              );
            } catch (e) {
              warnings.push(`Essentia tempo map skipped: ${e instanceof Error ? e.message : String(e)}`);
            }
          }
        }

        const sessionStems = await stems.getSessionStems(sid);
        const chosenModel: StemModel | null = sessionStems.models.htdemucs_6s?.length
          ? "htdemucs_6s"
          : sessionStems.models.htdemucs?.length
            ? "htdemucs"
            : null;

        let bpResult;
        if (chosenModel) {
          const stemsFolder = path.dirname(
            stems.getStemFilePath(sid, chosenModel, sessionStems.models[chosenModel]![0].file)
          );
          bpResult = await midiTools.transcribeToMidi({
            stemsDir: stemsFolder,
            outDir,
            tempoJsonPath,
            fallbackBpm: essentiaInfo?.bpm || fallbackBpm,
            meterNum,
            meterDen,
            offsetMs,
          });
        } else if (fs.existsSync(fullMixPath)) {
          bpResult = await midiTools.transcribeToMidi({
            inputPath: fullMixPath,
            outputPath: path.join(outDir, "FullMix_BasicPitch.mid"),
            tempoJsonPath,
            fallbackBpm: essentiaInfo?.bpm || fallbackBpm,
            meterNum,
            meterDen,
            offsetMs,
          });
        } else {
          throw new Error("Neither Demucs stems nor FullMix WAV are available for this session.");
        }

        res.json({ ok: true, outDir, essentia: essentiaInfo, midi: bpResult, warnings });
      } finally {
        await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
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
      sendValidatedFile(res, filePath);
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
      sendValidatedFile(res, fp);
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

      const includeTimed = req.body?.includeTimed !== false;
      const preset = req.body?.preset === "paper" ? "paper" : "default";

      if (!melodyOnly && !hasTrim && !includeTimed) {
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
      const studioRunner = path.join(REPO_ROOT, "scripts", "sheetsage2_studio_runner.py");
      const fallbackRunner = path.join(
        REPO_ROOT,
        "engine",
        "ACE-Music-V1-Flash",
        "acemusic",
        "cover",
        "sheetsage2_runner.py"
      );
      const runnerPy = fs.existsSync(studioRunner) ? studioRunner : fallbackRunner;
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
        if (runnerPy.endsWith("sheetsage2_studio_runner.py")) {
          pyArgs.push("--preset", preset);
        }

        await runCommandAsync(ssPy, pyArgs, tmpDir);
        const parsed = JSON.parse(await fsp.readFile(resultJson, "utf-8")) as {
          abc?: string;
          abc_error?: string;
          seconds?: number;
          warnings?: string[];
          timedEvents?: {
            notes: Array<{ startSec: number; endSec: number; midi: number; track: number }>;
            chords: Array<{ startSec: number; endSec: number; label: string }>;
            beats: Array<{ timeSec: number; beat: number; meterNum: number; meterDen: number }>;
            structures: Array<{ startSec: number; endSec: number; label: string }>;
          };
        };
        if (!parsed.abc) {
          throw new Error(parsed.abc_error || "SheetSage2 failed to transcribe an ABC score");
        }
        if (parsed.timedEvents && !hasTrim) {
          await fsp.mkdir(scoresCacheDir, { recursive: true });
          await fsp.writeFile(
            path.join(scoresCacheDir, `${sessionId}.json`),
            JSON.stringify({ abc: parsed.abc, timedEvents: parsed.timedEvents }, null, 2),
            "utf-8"
          );
        }
        res.json({
          abc: parsed.abc,
          source: "sheetsage2",
          seconds: parsed.seconds || 0,
          melodyOnly,
          warnings: parsed.warnings || [],
          timedEvents: parsed.timedEvents,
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

      const offsetMs = Number(req.body?.midiSyncOffsetMs || 0) || 0;
      const meterNum = Math.max(1, Number(timesig) || 4);
      const meterDen = 4;
      const dawWarnings: string[] = [];

      // Load cached SheetSage2 timedEvents if present
      let cachedTimed: TimedEventsLike | null = null;
      const cachedScorePath = path.join(scoresCacheDir, `${sid}.json`);
      if (fs.existsSync(cachedScorePath)) {
        try {
          const parsedCache = JSON.parse(await fsp.readFile(cachedScorePath, "utf-8")) as {
            timedEvents?: TimedEventsLike;
          };
          if (parsedCache?.timedEvents) cachedTimed = parsedCache.timedEvents;
        } catch {
          // ignore malformed cache
        }
      }

      // 1. Timed MIDI (from SheetSage2 real-world timestamps + dynamic tempo map)
      let hasTimedMidi = false;
      if (typeof req.body?.timedMidiBase64 === "string" && req.body.timedMidiBase64.length > 0) {
        const timedMidName = `${cleanTitle}_Timed.mid`;
        await fsp.writeFile(path.join(packDir, timedMidName), Buffer.from(req.body.timedMidiBase64, "base64"));
        files.push(timedMidName);
        hasTimedMidi = true;
      } else if (cachedTimed?.notes?.length) {
        const timedMidName = `${cleanTitle}_Timed.mid`;
        await fsp.writeFile(
          path.join(packDir, timedMidName),
          encodeTimedEventsMidiServer(cachedTimed, {
            title,
            fallbackBpm: Number(bpm) || 120,
            meterNum,
            meterDen,
            offsetMs,
          })
        );
        files.push(timedMidName);
        hasTimedMidi = true;
      }

      // 2. ABC score-plan MIDI (explicitly labeled _Score.mid when timed MIDI is also exported)
      if (typeof req.body?.midiBase64 === "string" && req.body.midiBase64.length > 0) {
        const midName = hasTimedMidi ? `${cleanTitle}_Score.mid` : `${cleanTitle}.mid`;
        await fsp.writeFile(path.join(packDir, midName), Buffer.from(req.body.midiBase64, "base64"));
        files.push(midName);
      }

      // 3. Essentia real-world Tempo Map + Key/LUFS analysis (fallback to SheetSage2 beat.lab)
      const fullMixWavPath = path.join(packDir, `${cleanTitle}_FullMix.wav`);
      let essentiaInfo: EssentiaTempoResult | null = null;
      let tempoJsonPath: string | undefined;
      if (req.body?.generateTempoMap !== false) {
        if (fs.existsSync(fullMixWavPath) && (await midiTools.checkEssentiaReady())) {
          try {
            essentiaInfo = await midiTools.extractEssentiaTempo(fullMixWavPath);
            tempoJsonPath = path.join(packDir, "essentia_analysis.json");
            await fsp.writeFile(tempoJsonPath, JSON.stringify(essentiaInfo, null, 2), "utf-8");
            files.push("essentia_analysis.json");
            const tempoMidName = `${cleanTitle}_TempoMap.mid`;
            await fsp.writeFile(
              path.join(packDir, tempoMidName),
              encodeTempoMapMidiServer(essentiaInfo.beats, {
                title: `${title} Tempo Map`,
                fallbackBpm: essentiaInfo.bpm,
                meterNum,
                meterDen,
                offsetMs,
              })
            );
            files.push(tempoMidName);
          } catch (err) {
            dawWarnings.push(
              `Essentia tempo map skipped: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        } else if (cachedTimed?.beats?.length) {
          const tempoMidName = `${cleanTitle}_TempoMap.mid`;
          await fsp.writeFile(
            path.join(packDir, tempoMidName),
            encodeTempoMapMidiServer(
              cachedTimed.beats.map((b) => b.timeSec),
              {
                title: `${title} Tempo Map`,
                fallbackBpm: Number(bpm) || 120,
                meterNum: cachedTimed.beats[0]?.meterNum || meterNum,
                meterDen: cachedTimed.beats[0]?.meterDen || meterDen,
                offsetMs,
              }
            )
          );
          files.push(tempoMidName);
        }
      }

      // 4. Spotify Basic Pitch per-stem audio-to-MIDI (aligned to the same Tempo Map!)
      if (req.body?.generateStemMidi !== false && fs.existsSync(midiTools.getPythonPath())) {
        try {
          const midiOutDir = path.join(packDir, "Midi");
          const stemsOutDir = path.join(packDir, "Stems");
          if (fs.existsSync(stemsOutDir) && (await fsp.readdir(stemsOutDir)).some((f) => f.endsWith(".wav"))) {
            const bpRes = await midiTools.transcribeToMidi({
              stemsDir: stemsOutDir,
              outDir: midiOutDir,
              tempoJsonPath,
              fallbackBpm: essentiaInfo?.bpm || Number(bpm) || 120,
              meterNum,
              meterDen,
              offsetMs,
            });
            for (const f of bpRes.files) files.push(`Midi/${path.basename(f.output)}`);
          } else if (fs.existsSync(fullMixWavPath)) {
            const outMid = path.join(midiOutDir, `${cleanTitle}_FullMix_BasicPitch.mid`);
            await midiTools.transcribeToMidi({
              inputPath: fullMixWavPath,
              outputPath: outMid,
              tempoJsonPath,
              fallbackBpm: essentiaInfo?.bpm || Number(bpm) || 120,
              meterNum,
              meterDen,
              offsetMs,
            });
            files.push(`Midi/${path.basename(outMid)}`);
          }
        } catch (err) {
          dawWarnings.push(
            `Basic Pitch MIDI conversion skipped: ${err instanceof Error ? err.message : String(err)}`
          );
        }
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

      const detectedBpmLine = essentiaInfo
        ? `${essentiaInfo.bpm} BPM (Essentia conf ${essentiaInfo.beatsConfidence}, jitter ±${essentiaInfo.beatJitterMs} ms)`
        : `${bpm || "Auto"}`;
      const detectedKeyLine = essentiaInfo
        ? `${essentiaInfo.key} (Essentia edma ${essentiaInfo.keyStrength}) / plan: ${keyscale || "Auto"}`
        : `${keyscale || "Auto"}`;
      const detectedLufsLine = essentiaInfo
        ? `${essentiaInfo.integratedLufs} LUFS, LRA ${essentiaInfo.lraLu} LU, peak ${essentiaInfo.samplePeakDbfs} dBFS`
        : "n/a";

      const readme = [
        `ACE FLASH STUDIO — STEINBERG CUBASE DAW PACK`,
        `============================================`,
        `Title:          ${title}`,
        `Session ID:     ${sid}`,
        `Tempo (BPM):    ${detectedBpmLine}`,
        `Key / Scale:    ${detectedKeyLine}`,
        `Loudness:       ${detectedLufsLine}`,
        `Time Signature: ${timesig}/4`,
        `Sync Offset:    ${offsetMs} ms`,
        `Seed:           ${detail.options?.seed ?? ""}`,
        ``,
        `Style Caption:`,
        caption,
        ``,
        `How to open cleanly aligned in Steinberg Cubase:`,
        `1. Create a new Cubase project. If ${cleanTitle}_TempoMap.mid is included, use File -> Import -> MIDI File first (into the Tempo Track) so Cubase follows real audio beats/drift; otherwise set Project Tempo to ${essentiaInfo?.bpm || bpm || "the song BPM"} BPM.`,
        `2. Drag Stems/*.wav (or ${cleanTitle}_FullMix.wav) onto Audio Tracks at Bar 1.1.1.0 with MUSICAL MODE OFF (Linear Time Base) so Cubase does not warp the WAVs.`,
        `3. Prefer Midi/*.mid (Spotify Basic Pitch from real audio stems) or ${cleanTitle}_Timed.mid (SheetSage2 real-world timestamps) over *_Score.mid (rigid pre-render ABC plan).`,
        `   Import MIDI at 0:00.000 in Linear Time Base while checking alignment, then switch tracks back to Musical Time Base once locked.`,
        `4. Drums stem is intentionally skipped by Basic Pitch—in Cubase, open *_drums.wav -> Hitpoints -> Create MIDI Notes.`,
        `   For solo bass/vocal stems, Cubase VariAudio -> Extract MIDI also gives clean monophonic lines.`,
        ``,
        ...(dawWarnings.length ? [`Warnings:`, ...dawWarnings.map((w) => `- ${w}`), ``] : []),
        `Included files:`,
        ...files.map((f) => `- ${f}`),
        ``,
      ].join("\r\n");
      await fsp.writeFile(path.join(packDir, "README_CUBASE_IMPORT.txt"), readme, "utf-8");
      files.push("README_CUBASE_IMPORT.txt");

      res.json({ ok: true, folderPath: packDir, files, essentia: essentiaInfo, warnings: dawWarnings });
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
        path.resolve(videosDir),
        path.resolve(dataDir, "matchering"),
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

  // ---- 4-Stage Lyric Pipeline & Pre-Render Gate ----
  studioRouter.get("/lyrics/status", (_req, res) => {
    res.json({
      geminiConfigured: isGeminiConfigured(),
      model: process.env.GEMINI_LYRIC_MODEL || DEFAULT_GEMINI_LYRIC_MODEL,
      templates: {
        clubDjTool: CLUB_DJ_TOOL_TEMPLATE,
        trapSoulNarrative: TRAP_SOUL_NARRATIVE_TEMPLATE,
      },
    });
  });

  studioRouter.post("/lyrics/deconstruct", async (req, res) => {
    try {
      const breakdown = await deconstructReferenceMetadata(
        req.body || {},
        getGeminiProvider() ?? undefined
      );
      res.json({ breakdown });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/lyrics/brief", (req, res) => {
    try {
      const { breakdown, songPremise, options } = (req.body || {}) as {
        breakdown: ReferenceBreakdown;
        songPremise: SongPremise;
        options?: BuildLyricBriefOptions;
      };
      if (!breakdown || !songPremise) {
        return res.status(400).json({ error: "breakdown and songPremise are required" });
      }
      const brief = buildLyricBrief(breakdown, songPremise, options);
      res.json({ brief });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/lyrics/compile-prompt", (req, res) => {
    try {
      const { brief } = (req.body || {}) as { brief?: LyricBrief };
      if (!brief) {
        return res.status(400).json({ error: "brief is required" });
      }
      const prompt = compileLyricPrompt(brief);
      res.json({ prompt });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/lyrics/validate", async (req, res) => {
    try {
      const gate = await enforcePreRenderLyricGate({
        caption: String(req.body?.caption ?? ""),
        lyrics: String(req.body?.lyrics ?? ""),
        lyricBrief: req.body?.lyricBrief as LyricBrief | undefined,
        requireSemanticAudit: Boolean(req.body?.requireSemanticAudit),
        requireBrief: Boolean(req.body?.requireBrief),
        syllableTolerance:
          typeof req.body?.syllableTolerance === "number" ? req.body.syllableTolerance : undefined,
        semanticAuditor: getSemanticAuditor(),
      });
      res.status(gate.passed ? 200 : 422).json({ gate });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/lyrics/generate", async (req, res) => {
    try {
      const body = (req.body || {}) as {
        brief?: LyricBrief;
        breakdown?: ReferenceBreakdown;
        songPremise?: SongPremise;
        options?: BuildLyricBriefOptions;
        maxAttempts?: number;
        syllableTolerance?: number;
        requireSemanticAudit?: boolean;
      };

      let brief: LyricBrief;
      if (body.brief) {
        const premiseErrors = validateSongPremise(body.brief.song_premise, body.brief.vocal_role);
        if (premiseErrors.length > 0) {
          return res.status(400).json({ error: `Invalid song_premise: ${premiseErrors.join("; ")}` });
        }
        brief = body.brief;
      } else if (body.breakdown && body.songPremise) {
        brief = buildLyricBrief(body.breakdown, body.songPremise, body.options);
      } else {
        return res
          .status(400)
          .json({ error: "Provide either brief OR (breakdown + songPremise)" });
      }

      const provider = getGeminiProvider();
      if (!provider) {
        return res.status(503).json({
          error:
            "GEMINI_API_KEY (or GOOGLE_API_KEY) is not configured in the Studio environment for Gemini lyric generation.",
        });
      }

      const result = await generateValidatedLyrics(brief, provider, {
        maxAttempts: body.maxAttempts,
        syllableTolerance: body.syllableTolerance,
        requireSemanticAudit: body.requireSemanticAudit,
      });

      res.status(result.ok ? 200 : 422).json(result);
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
      if (err instanceof LyricValidationError) {
        return res.status(422).json({
          error: err.message,
          lyricValidation: err.lyricValidation,
        });
      }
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

  // ---- Cached Timed SheetSage2 Score ----
  studioRouter.get("/scores/:sessionId/timed", async (req, res) => {
    try {
      const sid = stems.validateSessionId(req.params.sessionId);
      const fp = path.join(scoresCacheDir, `${sid}.json`);
      if (!fs.existsSync(fp)) return res.json({ cached: false, timedEvents: null });
      const data = JSON.parse(await fsp.readFile(fp, "utf-8")) as Record<string, unknown>;
      res.json({ cached: true, ...data });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Offline Sound Analysis & Multi-Track Comparison ----
  studioRouter.post("/analysis/compare", async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.sessionIds) ? req.body.sessionIds.map(String) : [];
      if (ids.length === 0) return res.status(400).json({ error: "sessionIds array required" });
      res.json(await soundAnalyzer.compareSessions(ids, DAEMON_URL));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.get("/analysis/:sessionId", async (req, res) => {
    try {
      const report = await soundAnalyzer.getCached(req.params.sessionId);
      res.json({ cached: Boolean(report), report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/analysis/:sessionId", async (req, res) => {
    try {
      const report = await soundAnalyzer.analyzeSession(req.params.sessionId, DAEMON_URL, {
        force: Boolean(req.body?.force),
        title: typeof req.body?.title === "string" ? req.body.title : undefined,
      });
      res.json({ cached: false, report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Exact Plan & Music-Code Replay ----
  studioRouter.get("/sessions/:sessionId/replay-data", async (req, res) => {
    try {
      const includeCsv = req.query.csv === "1" || req.query.csv === "true";
      res.json(await replayManager.inspectSession(req.params.sessionId, includeCsv));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/sessions/:sessionId/replay", async (req, res) => {
    try {
      const result = await replayManager.replaySession(
        req.params.sessionId,
        {
          sampler: req.body?.sampler,
          steps: req.body?.steps !== undefined ? Number(req.body.steps) : undefined,
          seed: req.body?.seed !== undefined ? Number(req.body.seed) : undefined,
          redo: req.body?.redo !== undefined ? Number(req.body.redo) : undefined,
          musicTokensCsv: req.body?.musicTokensCsv,
          title: req.body?.title,
        },
        DAEMON_URL
      );
      broadcast({ type: "library_changed", ts: Date.now() });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Tagged Release Exporter (Vorbis/ID3 + Cover Art + Pre/Post Loudness Report) ----
  studioRouter.post("/export/release/:sessionId", async (req, res) => {
    try {
      const sid = stems.validateSessionId(req.params.sessionId);
      const format = String(req.body?.format || "flac24");
      const sampleRate = Number(req.body?.sampleRate || 48000);
      const targetLufs =
        req.body?.targetLufs === null || req.body?.targetLufs === undefined || req.body?.targetLufs === ""
          ? null
          : Number(req.body.targetLufs);
      const mp3Kbps = Number(req.body?.mp3Kbps || 320);

      const detRes = await fetch(`${DAEMON_URL}/api/sessions/${encodeURIComponent(sid)}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!detRes.ok) throw new Error(`Unknown session ${sid} (${detRes.status})`);
      const detail = (await detRes.json()) as {
        song?: { title?: string; caption?: string; lyrics?: string };
        options?: { caption?: string; lyrics?: string; bpm?: number; keyscale?: string; seed?: number };
      };

      const title = String(req.body?.title || detail.song?.title || `ACE_Flash_${sid.slice(0, 8)}`);
      const artist = String(req.body?.artist || "ACE Flash Studio");
      const album = String(req.body?.album || "ACE Flash Studio Sessions");
      const lyrics = String(req.body?.lyrics ?? detail.song?.lyrics ?? detail.options?.lyrics ?? "");
      const caption = String(req.body?.caption ?? detail.song?.caption ?? detail.options?.caption ?? "");
      const bpm = detail.options?.bpm ? String(Math.round(detail.options.bpm)) : "";
      const keyscale = detail.options?.keyscale || "";
      const seed = Number(detail.options?.seed ?? 42);

      const pyExe = resolveAnalysisPython(REPO_ROOT);
      const ffmpegExe = findMediaBinary("ffmpeg");
      const scriptPy = path.join(REPO_ROOT, "scripts", "tag_and_cover.py");
      const releasesDir = path.join(os.homedir(), "Music", "ACE Flash Studio", "Releases");
      await fsp.mkdir(releasesDir, { recursive: true });

      const ext = format.startsWith("flac") ? "flac" : format === "mp3" ? "mp3" : "wav";
      const lufsTag = targetLufs !== null ? `_${Math.round(Math.abs(targetLufs))}LUFS` : "";
      const outName = `${sanitizeSegment(title, sid.slice(0, 8))}_${format}${lufsTag}.${ext}`;
      const outPath = path.join(releasesDir, outName);

      const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ace-rel-"));
      try {
        const srcWav = path.join(tmpDir, "src.wav");
        const wRes = await fetch(`${DAEMON_URL}/api/sessions/${encodeURIComponent(sid)}/wav`, {
          signal: AbortSignal.timeout(90_000),
        });
        if (!wRes.ok) throw new Error(`Failed reading session WAV (${wRes.status})`);
        await fsp.writeFile(srcWav, Buffer.from(await wRes.arrayBuffer()));

        const lyricsFile = path.join(tmpDir, "lyrics.txt");
        await fsp.writeFile(lyricsFile, lyrics, "utf-8");

        const coverPng = path.join(tmpDir, "cover.png");
        const covRes = await fetch(`${DAEMON_URL}/api/sessions/${encodeURIComponent(sid)}/cover`, {
          signal: AbortSignal.timeout(15_000),
        }).catch(() => null);
        const hasCover = Boolean(covRes && covRes.ok);
        if (hasCover && covRes) {
          await fsp.writeFile(coverPng, Buffer.from(await covRes.arrayBuffer()));
        }

        const args = [
          scriptPy,
          "--input",
          srcWav,
          "--output",
          outPath,
          "--format",
          format,
          "--ffmpeg",
          ffmpegExe,
          "--sample-rate",
          String(sampleRate),
          "--mp3-kbps",
          String(mp3Kbps),
          "--title",
          title,
          "--artist",
          artist,
          "--album",
          album,
          "--lyrics-file",
          lyricsFile,
          "--caption",
          caption,
          "--bpm",
          bpm,
          "--keyscale",
          keyscale,
          "--seed",
          String(seed),
          "--repo-dir",
          path.join(REPO_ROOT, "engine", "ACE-Music-V1-Flash"),
        ];
        if (targetLufs !== null && Number.isFinite(targetLufs)) {
          args.push("--target-lufs", String(targetLufs));
        }
        if (hasCover) args.push("--cover-png", coverPng);

        const { stdout } = await runCommandAsync(pyExe, args, REPO_ROOT);
        const report = JSON.parse(stdout) as Record<string, unknown>;
        res.json({
          ...report,
          fileName: outName,
          folderPath: releasesDir,
        });
      } finally {
        await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
      }
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Matchering Reference-Track Mastering ----
  studioRouter.get("/matchering/refs", async (_req, res) => {
    res.json({ refs: await matchering.listReferences() });
  });

  studioRouter.post("/matchering/:sessionId/run", async (req, res) => {
    try {
      const result = await matchering.runMatchering(
        req.params.sessionId,
        {
          referenceSessionId: req.body?.referenceSessionId,
          referenceFileName: req.body?.referenceFileName,
          referencePath: req.body?.referencePath,
          importToLibrary: req.body?.importToLibrary !== false,
        },
        DAEMON_URL
      );
      if (result.importedSessionId) {
        broadcast({ type: "library_changed", ts: Date.now() });
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.get("/matchering/:sessionId/file/:fileName", (req, res) => {
    try {
      sendValidatedFile(res, matchering.getMasterFilePath(req.params.sessionId, req.params.fileName));
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Word-Level Karaoke + MP4 Visualizer Video Export ----
  studioRouter.post("/video/:sessionId/export", async (req, res) => {
    try {
      const opts = (req.body || {}) as VideoExportOptions;
      const result = await videoExporter.exportSessionVideo(req.params.sessionId, opts, DAEMON_URL);
      res.json({ ...result, folderPath: path.dirname(result.mp4Path) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.get("/video/:sessionId/file/:fileName", (req, res) => {
    try {
      sendValidatedFile(res, videoExporter.getVideoFilePath(req.params.sessionId, req.params.fileName));
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- ACE-Step 1.5 Engine (Generate, Repaint, Audio Cover, Extract) ----
  studioRouter.get("/acestep/status", async (_req, res) => {
    res.json({ ...(await aceStep.getStatus()), logs: aceStep.getLogs() });
  });

  studioRouter.post("/acestep/install", (_req, res) => {
    const started = runPowerShellTask(
      "acestep-1.5",
      path.join(REPO_ROOT, "scripts", "setup-acestep.ps1")
    );
    if (!started) {
      return res.status(409).json({ error: `Another background setup task (${activeTask}) is running` });
    }
    res.status(202).json({ accepted: true, task: "acestep-1.5" });
  });

  studioRouter.post("/acestep/start", async (_req, res) => {
    try {
      res.json(await aceStep.start());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  studioRouter.post("/acestep/stop", async (_req, res) => {
    res.json(await aceStep.stop());
  });

  studioRouter.post("/acestep/task", async (req, res) => {
    try {
      const result = await aceStep.runTask(req.body as AceStepTaskRequest, DAEMON_URL);
      broadcast({ type: "library_changed", ts: Date.now() });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- HTTP MCP Server & Activity ----
  const mcp = createMcpRouter({
    port: PORT,
    daemonUrl: DAEMON_URL,
    getHealth: async () => ({
      bridge: "ok",
      daemon: await daemon.getStatus(),
      installed: daemon.getInstalledStatus(),
      aceStep: await aceStep.getStatus(),
      queueCount: queue.list().filter((j) => j.status === "queued" || j.status === "running").length,
      gpu: gpu.getLatest(),
    }),
    listQueue: () => queue.list(),
    enqueueQueue: (spec, count = 1) => queue.enqueue(spec as unknown as QueueJobSpec, count),
    analyzeSound: (sid, force) => soundAnalyzer.analyzeSession(sid, DAEMON_URL, { force }),
    compareSound: (sids) => soundAnalyzer.compareSessions(sids, DAEMON_URL),
    inspectReplay: (sid) => replayManager.inspectSession(sid, false),
    runReplay: (sid, opts) => replayManager.replaySession(sid, opts, DAEMON_URL),
    splitStems: (sid, model = "htdemucs") => stems.splitSession(sid, model, DAEMON_URL),
    exportDawPack: async (sid, body) => {
      const resp = await fetch(`http://127.0.0.1:${PORT}/studio-api/daw-pack/${encodeURIComponent(sid)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      return await resp.json();
    },
    exportVibePack: async (sid, body) => {
      const resp = await fetch(`http://127.0.0.1:${PORT}/studio-api/vibe-pack/${encodeURIComponent(sid)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return await resp.json();
    },
    runMatchering: (sid, body) => matchering.runMatchering(sid, body, DAEMON_URL),
    exportVideo: (sid, body) => videoExporter.exportSessionVideo(sid, body as VideoExportOptions, DAEMON_URL),
    onActivity: (entry) => broadcast({ type: "mcp_activity", entry }),
  });

  app.use("/mcp", mcp.router);
  studioRouter.get("/mcp/info", (_req, res) => {
    res.json({
      endpoint: `http://127.0.0.1:${PORT}/mcp`,
      activity: mcp.getActivity(),
    });
  });

  app.use("/studio-api", studioRouter);

  // Serve built frontend in production
  const distClient = path.join(REPO_ROOT, "dist", "client");
  if (fs.existsSync(distClient)) {
    app.use(express.static(distClient));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile("index.html", { root: distClient });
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
