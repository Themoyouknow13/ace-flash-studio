import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DaemonPrefs } from "./studioStore.js";

export interface DaemonLogLine {
  ts: number;
  stream: "stdout" | "stderr" | "system";
  line: string;
}

export interface DaemonPaths {
  aceExe: string;
  rocmPython: string;
  enginePython: string;
  engineBackend: "cuda" | "rocm" | "unknown";
  modelsDir: string;
  songsDir: string;
  sheetsageDir: string;
  stemsDir: string;
  vocalRescueDir: string;
  daemonUrl: string;
}

function resolveEnginePython(repoRoot: string): {
  pythonPath: string;
  backend: "cuda" | "rocm" | "unknown";
} {
  if (process.env.ACEMUSIC_PYTHON) {
    const p = process.env.ACEMUSIC_PYTHON;
    const low = p.toLowerCase();
    return {
      pythonPath: p,
      backend: low.includes("rocm") ? "rocm" : low.includes("cuda") ? "cuda" : "unknown",
    };
  }
  const candidates: Array<{ path: string; backend: "cuda" | "rocm" | "unknown" }> = [
    { path: path.join(repoRoot, "engine", ".venv-cuda", "Scripts", "python.exe"), backend: "cuda" },
    { path: path.join(repoRoot, "engine", ".venv-rocm", "Scripts", "python.exe"), backend: "rocm" },
    { path: path.join(repoRoot, "engine", ".venv", "Scripts", "python.exe"), backend: "unknown" },
  ];
  for (const c of candidates) {
    if (fs.existsSync(c.path)) {
      return { pythonPath: c.path, backend: c.backend };
    }
  }
  return {
    pythonPath: path.join(repoRoot, "engine", ".venv-rocm", "Scripts", "python.exe"),
    backend: "unknown",
  };
}

export class DaemonManager extends EventEmitter {
  private paths: DaemonPaths;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private mode: "stopped" | "starting" | "managed" | "attached" = "stopped";
  private logs: DaemonLogLine[] = [];
  private maxLogs = 500;
  private activePrefs: DaemonPrefs | null = null;
  private hasMsvc: boolean;

  constructor(repoRoot: string) {
    super();
    const whereCl = spawnSync("where", ["cl.exe"], { stdio: "ignore", windowsHide: true });
    this.hasMsvc = whereCl.status === 0;
    const home = os.homedir();
    const resolved = resolveEnginePython(repoRoot);
    this.paths = {
      aceExe: process.env.ACEMUSIC_BIN || path.join(home, ".local", "bin", "acemusic.exe"),
      rocmPython: resolved.pythonPath,
      enginePython: resolved.pythonPath,
      engineBackend: resolved.backend,
      modelsDir:
        process.env.ACEMUSIC_MODELS || path.join(home, ".local", "share", "acemusic", "models"),
      songsDir:
        process.env.ACEMUSIC_SONGS || path.join(home, ".local", "share", "acemusic", "songs"),
      sheetsageDir:
        process.env.ACEMUSIC_SHEETSAGE2 ||
        path.join(home, ".local", "share", "acemusic", "sheetsage2"),
      stemsDir:
        process.env.ACEMUSIC_STEMS || path.join(home, ".local", "share", "acemusic", "stems"),
      vocalRescueDir:
        process.env.ACEMUSIC_VOCAL_RESCUE ||
        path.join(home, ".local", "share", "acemusic", "vocal-rescue"),
      daemonUrl: process.env.ACEMUSIC_HOST || "http://127.0.0.1:23765",
    };
  }

  getPaths(): DaemonPaths {
    return this.paths;
  }

  getInstalledStatus() {
    const enginePythonExists = fs.existsSync(this.paths.enginePython);
    return {
      aceExeExists: fs.existsSync(this.paths.aceExe),
      rocmPythonExists: enginePythonExists,
      enginePythonExists,
      modelsComplete:
        fs.existsSync(path.join(this.paths.modelsDir, "dit", "config.json")) &&
        fs.existsSync(path.join(this.paths.modelsDir, "decoder", "config.json")) &&
        (["lm-int4", "lm-int8", "lm", "lm-fp8", "lm-mxfp8"].some((d) =>
          fs.existsSync(path.join(this.paths.modelsDir, d, "config.json"))
        )),
      hasInt4: fs.existsSync(path.join(this.paths.modelsDir, "lm-int4", "config.json")),
      hasInt8: fs.existsSync(path.join(this.paths.modelsDir, "lm-int8", "config.json")),
      sheetsageReady:
        fs.existsSync(path.join(this.paths.sheetsageDir, "SheetSage2", "infer.py")) &&
        fs.existsSync(path.join(this.paths.sheetsageDir, ".venv", "Scripts", "python.exe")),
      stemsReady: fs.existsSync(
        path.join(this.paths.stemsDir, ".venv", "Scripts", "python.exe")
      ),
      vocalRescueReady:
        fs.existsSync(path.join(this.paths.vocalRescueDir, ".venv", "Scripts", "python.exe")) &&
        fs.existsSync(
          path.join(this.paths.vocalRescueDir, "models", "apollo", "model_apollo_vocals_ep_54.ckpt")
        ),
      seedVcReady:
        fs.existsSync(path.join(this.paths.vocalRescueDir, ".venv", "Scripts", "python.exe")) &&
        fs.existsSync(path.join(this.paths.vocalRescueDir, "seed-vc", "inference.py")),
      toolsReady: fs.existsSync(
        path.join(os.homedir(), ".local", "share", "acemusic", "tools", ".venv", "Scripts", "python.exe")
      ),
      aceStepReady:
        fs.existsSync(
          path.join(os.homedir(), ".local", "share", "acemusic", "acestep-1.5", ".venv", "Scripts", "python.exe")
        ) &&
        fs.existsSync(
          path.join(os.homedir(), ".local", "share", "acemusic", "acestep-1.5", "repo", "acestep", "api_server.py")
        ),
      hasMsvc: this.hasMsvc,
    } as Record<string, boolean>;
  }

  getLogs(): DaemonLogLine[] {
    return this.logs;
  }

  async isReachable(): Promise<boolean> {
    try {
      const res = await fetch(`${this.paths.daemonUrl}/api/identity`, {
        signal: AbortSignal.timeout(500),
      });
      if (!res.ok) return false;
      const body = (await res.json()) as { service?: string };
      return body.service === "acemusic";
    } catch {
      return false;
    }
  }

  async getStatus() {
    const reachable = await this.isReachable();
    if (reachable && !this.proc && this.mode === "stopped") {
      this.mode = "attached";
    } else if (!reachable && !this.proc && this.mode === "attached") {
      this.mode = "stopped";
    } else if (reachable && this.proc && this.mode === "starting") {
      this.mode = "managed";
    }
    return {
      mode: this.mode,
      reachable,
      pid: this.proc?.pid ?? null,
      prefs: this.activePrefs,
      paths: this.paths,
    };
  }

  private pushLog(stream: "stdout" | "stderr" | "system", text: string): void {
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (!line) continue;
      const entry: DaemonLogLine = { ts: Date.now(), stream, line };
      this.logs.push(entry);
      if (this.logs.length > this.maxLogs) {
        this.logs.shift();
      }
      this.emit("log", entry);
    }
  }

  async start(prefs: DaemonPrefs): Promise<{ started: boolean; alreadyRunning: boolean }> {
    if (await this.isReachable()) {
      if (!this.proc) this.mode = "attached";
      return { started: false, alreadyRunning: true };
    }
    if (!fs.existsSync(this.paths.aceExe)) {
      throw new Error(`acemusic.exe not found at ${this.paths.aceExe}. Run scripts/setup-engine.ps1.`);
    }
    if (!fs.existsSync(this.paths.enginePython)) {
      throw new Error(
        `Engine Python not found at ${this.paths.enginePython}. Run scripts/setup-engine.ps1.`
      );
    }
    fs.mkdirSync(this.paths.songsDir, { recursive: true });

    const port = new URL(this.paths.daemonUrl).port || "23765";
    const targetSub =
      prefs.bits === 8 ? "lm-int8" : prefs.bits === 16 ? "lm" : "lm-int4";
    const targetDir = path.join(this.paths.modelsDir, targetSub);
    const args = [
      "serve",
      "--models",
      this.paths.modelsDir,
      "--out",
      this.paths.songsDir,
      "--port",
      port,
      "--loop-depth",
      String(prefs.loopDepth),
    ];
    if (fs.existsSync(path.join(targetDir, "config.json"))) {
      args.push("--target", targetDir);
    } else {
      args.push("--bits", String(prefs.bits));
    }
    if (prefs.staged) {
      args.push("--staged");
    }

    const effectiveCompile = Boolean(prefs.compile && this.hasMsvc);
    if (prefs.compile && !this.hasMsvc) {
      this.pushLog("system", "Ignoring compile=true because MSVC (cl.exe) is not installed on Windows.");
    }

    const isRocm = this.paths.engineBackend === "rocm";
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ACEMUSIC_PYTHON: this.paths.enginePython,
      ACEMUSIC_LOW_VRAM: prefs.lowVram ? "1" : "0",
      ACEMUSIC_AUDIO_VRAM_GIB: prefs.lowVram ? "5.0" : "",
      ACEMUSIC_DECODER_HALF: prefs.decoderHalf ? "1" : "0",
      ACEMUSIC_COMPILE: effectiveCompile ? "1" : "0",
      PYTHONIOENCODING: "utf-8",
    };
    if (isRocm) {
      env.TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL = "1";
      env.MIOPEN_FIND_MODE = "FAST";
    }
    if (!prefs.lowVram) delete env.ACEMUSIC_AUDIO_VRAM_GIB;

    this.activePrefs = prefs;
    this.mode = "starting";
    this.pushLog("system", `Starting: ${this.paths.aceExe} ${args.join(" ")}`);

    const child = spawn(this.paths.aceExe, args, {
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.proc = child;

    child.stdout.on("data", (buf: Buffer) => {
      this.pushLog("stdout", buf.toString("utf-8"));
    });
    child.stderr.on("data", (buf: Buffer) => {
      this.pushLog("stderr", buf.toString("utf-8"));
    });
    child.on("exit", (code) => {
      this.pushLog("system", `acemusic.exe exited with code ${code ?? "null"}`);
      this.proc = null;
      this.mode = "stopped";
    });

    // Wait briefly until port binds (readiness may still be "warming")
    for (let i = 0; i < 20; i++) {
      if (!this.proc) break;
      if (await this.isReachable()) {
        this.mode = "managed";
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    return { started: true, alreadyRunning: false };
  }

  async stop(): Promise<void> {
    if (await this.isReachable()) {
      this.pushLog("system", "Requesting graceful shutdown via POST /api/shutdown...");
      try {
        await fetch(`${this.paths.daemonUrl}/api/shutdown`, {
          method: "POST",
          body: "{}",
          signal: AbortSignal.timeout(3000),
        });
      } catch {
        // continue polling port
      }
      for (let i = 0; i < 60; i++) {
        if (!(await this.isReachable())) break;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
    this.mode = "stopped";
  }

  async restart(prefs: DaemonPrefs): Promise<void> {
    await this.stop();
    await this.start(prefs);
  }
}
