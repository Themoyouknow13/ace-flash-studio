import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";

export interface GpuSnapshot {
  ts: number;
  gpuName: string;
  arch: string;
  backend?: "cuda" | "rocm" | "cpu" | "unknown";
  vramUsedBytes: number;
  vramTotalBytes: number;
  gpuUtilPct: number;
  computeUtilPct: number;
  ramUsedBytes: number;
  ramTotalBytes: number;
  tempC: number | null;
  powerW: number | null;
  clockMhz: number | null;
  fanRpm: number | null;
}

export class GpuTelemetryMonitor extends EventEmitter {
  private workerPath: string;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private latest: GpuSnapshot | null = null;
  private buffer = "";
  private stopped = false;

  constructor(repoRoot: string) {
    super();
    this.workerPath = path.join(repoRoot, "scripts", "gpu-telemetry-worker.py");
  }

  start(): void {
    if (this.proc) return;
    this.stopped = false;
    const pythonCmd = process.env.STUDIO_SYS_PYTHON || "python";
    const child = spawn(pythonCmd, ["-u", this.workerPath], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.proc = child;

    child.stdout.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf-8");
      let nl = this.buffer.indexOf("\n");
      while (nl !== -1) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line) {
          try {
            const snap = JSON.parse(line) as GpuSnapshot;
            this.latest = snap;
            this.emit("snapshot", snap);
          } catch {
            // ignore partial line
          }
        }
        nl = this.buffer.indexOf("\n");
      }
    });

    child.stderr.on("data", () => {
      // suppress non-fatal driver probe warnings
    });

    child.on("exit", () => {
      this.proc = null;
      if (!this.stopped) {
        setTimeout(() => this.start(), 3000);
      }
    });
  }

  getLatest(): GpuSnapshot | null {
    return this.latest;
  }

  stop(): void {
    this.stopped = true;
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
  }
}
