import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface EssentiaTempoResult {
  ok: boolean;
  codec: string;
  sampleRate: number;
  channels: number;
  bitrate: number;
  durationSec: number;
  bpm: number;
  medianIntervalBpm: number;
  beatJitterMs: number;
  beatsConfidence: number;
  beats: number[];
  key: string;
  keyStrength: number;
  keyKrumhansl: string;
  keyKrumhanslStrength: number;
  integratedLufs: number;
  lraLu: number;
  samplePeakDbfs: number;
}

export interface BasicPitchFileResult {
  input: string;
  output: string;
  preset: string;
  notes: number;
}

export interface BasicPitchResult {
  ok: boolean;
  model: string;
  bpm: number;
  beatsUsed: number;
  files: BasicPitchFileResult[];
  skipped: Array<{ file: string; reason: string }>;
}

export interface TimedEventsLike {
  notes?: Array<{ startSec: number; endSec: number; midi: number; track: number }>;
  chords?: Array<{ startSec: number; endSec: number; label: string }>;
  beats?: Array<{ timeSec: number; beat: number; meterNum: number; meterDen: number }>;
  structures?: Array<{ startSec: number; endSec: number; label: string }>;
}

interface TempoSegment {
  startSec: number;
  startTick: number;
  usPerQuarter: number;
}

export function windowsPathToWsl(winPath: string): string {
  const abs = path.resolve(winPath);
  const m = abs.match(/^([A-Za-z]):[\\/](.*)$/);
  if (m) {
    const drive = m[1].toLowerCase();
    const rest = m[2].replace(/\\/g, "/");
    return `/mnt/${drive}/${rest}`;
  }
  return abs.replace(/\\/g, "/");
}

function writeVlq(value: number): number[] {
  let v = Math.max(0, Math.floor(value));
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function pushU32(arr: number[], v: number): void {
  arr.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
}

function pushU16(arr: number[], v: number): void {
  arr.push((v >>> 8) & 0xff, v & 0xff);
}

function makeChunk(tag: string, data: number[]): number[] {
  const out = [tag.charCodeAt(0), tag.charCodeAt(1), tag.charCodeAt(2), tag.charCodeAt(3)];
  pushU32(out, data.length);
  for (const b of data) out.push(b);
  return out;
}

function encodeMetaText(type: number, text: string): number[] {
  const bytes = Array.from(Buffer.from(text, "utf-8"));
  return [0xff, type & 0xff, ...writeVlq(bytes.length), ...bytes];
}

function encodeSetTempo(usPerQuarter: number): number[] {
  const u = Math.max(200_000, Math.min(1_500_000, Math.round(usPerQuarter)));
  return [0xff, 0x51, 0x03, (u >> 16) & 0xff, (u >> 8) & 0xff, u & 0xff];
}

function encodeTimeSig(meterNum: number, meterDen: number): number[] {
  const num = Math.max(1, Math.min(32, Math.round(meterNum || 4)));
  const den = Math.max(1, Math.round(meterDen || 4));
  const pow = Math.max(0, Math.min(8, Math.round(Math.log2(den))));
  return [0xff, 0x58, 0x04, num & 0xff, pow & 0xff, 24, 8];
}

function buildTempoSegments(
  beatsSec: number[],
  ppq: number,
  fallbackBpm = 120,
  meterDen = 4
): TempoSegment[] {
  const safeBpm = Number.isFinite(fallbackBpm) && fallbackBpm > 0 ? fallbackBpm : 120;
  const fallbackUs = Math.max(200_000, Math.min(1_500_000, Math.round(60_000_000 / safeBpm)));
  const beatQFrac = 4 / Math.max(1, meterDen || 4);
  const clean = beatsSec
    .filter((t) => Number.isFinite(t) && t >= 0)
    .sort((a, b) => a - b)
    .filter((t, i, arr) => i === 0 || t - arr[i - 1] > 0.08);
  if (clean.length < 2) return [{ startSec: 0, startTick: 0, usPerQuarter: fallbackUs }];

  const dts: number[] = [];
  for (let i = 1; i < clean.length; i++) {
    const dt = clean[i] - clean[i - 1];
    if (dt > 0.08 && dt < 4.0) dts.push(dt);
  }
  if (dts.length === 0) return [{ startSec: 0, startTick: 0, usPerQuarter: fallbackUs }];
  const sorted = [...dts].sort((a, b) => a - b);
  const medianDt = sorted[Math.floor(sorted.length / 2)];
  const medianUs = Math.max(
    200_000,
    Math.min(1_500_000, Math.round((medianDt * 1_000_000) / beatQFrac))
  );

  const pts: Array<{ startSec: number; usPerQuarter: number }> = [];
  if (clean[0] > 0.005) pts.push({ startSec: 0, usPerQuarter: medianUs });
  for (let i = 0; i < clean.length - 1; i++) {
    const dt = clean[i + 1] - clean[i];
    const us = Math.max(200_000, Math.min(1_500_000, Math.round((dt * 1_000_000) / beatQFrac)));
    const prev = pts.at(-1);
    if (!prev || Math.abs(us - prev.usPerQuarter) >= 1500) {
      pts.push({ startSec: clean[i], usPerQuarter: us });
    }
  }
  if (pts.length === 0) return [{ startSec: 0, startTick: 0, usPerQuarter: medianUs }];

  const segs: TempoSegment[] = [];
  let curTick = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) {
      segs.push({ startSec: 0, startTick: 0, usPerQuarter: pts[i].usPerQuarter });
      continue;
    }
    const prev = segs[segs.length - 1];
    curTick += (Math.max(0, pts[i].startSec - prev.startSec) * 1_000_000 * ppq) / prev.usPerQuarter;
    segs.push({
      startSec: pts[i].startSec,
      startTick: Math.round(curTick),
      usPerQuarter: pts[i].usPerQuarter,
    });
  }
  return segs;
}

function secToTick(sec: number, segs: TempoSegment[], ppq: number): number {
  const t = Math.max(0, sec);
  let seg = segs[0];
  for (let i = 1; i < segs.length; i++) {
    if (segs[i].startSec <= t) seg = segs[i];
    else break;
  }
  return Math.max(
    0,
    Math.round(seg.startTick + (Math.max(0, t - seg.startSec) * 1_000_000 * ppq) / seg.usPerQuarter)
  );
}

export function encodeTempoMapMidiServer(
  beatsSec: number[],
  opts: { title?: string; fallbackBpm?: number; meterNum?: number; meterDen?: number; offsetMs?: number } = {}
): Buffer {
  const ppq = 480;
  const shiftSec = (opts.offsetMs || 0) / 1000;
  const shifted = beatsSec.map((t) => t + shiftSec).filter((t) => t >= 0);
  const segs = buildTempoSegments(shifted, ppq, opts.fallbackBpm || 120, opts.meterDen || 4);

  const evs: Array<{ tick: number; order: number; bytes: number[] }> = [
    { tick: 0, order: 0, bytes: encodeMetaText(0x03, opts.title || "Tempo Map") },
    { tick: 0, order: 1, bytes: encodeTimeSig(opts.meterNum || 4, opts.meterDen || 4) },
  ];
  for (const s of segs) evs.push({ tick: s.startTick, order: 2, bytes: encodeSetTempo(s.usPerQuarter) });
  evs.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const trk: number[] = [];
  let prev = 0;
  for (const ev of evs) {
    trk.push(...writeVlq(Math.max(0, ev.tick - prev)), ...ev.bytes);
    prev = ev.tick;
  }
  trk.push(0x00, 0xff, 0x2f, 0x00);

  const header: number[] = [];
  pushU16(header, 1);
  pushU16(header, 1);
  pushU16(header, ppq);
  return Buffer.from([...makeChunk("MThd", header), ...makeChunk("MTrk", trk)]);
}

export function encodeTimedEventsMidiServer(
  timed: TimedEventsLike,
  opts: { title?: string; fallbackBpm?: number; meterNum?: number; meterDen?: number; offsetMs?: number } = {}
): Buffer {
  const ppq = 480;
  const shiftSec = (opts.offsetMs || 0) / 1000;
  const firstBeat = timed.beats?.[0];
  const meterNum = opts.meterNum || firstBeat?.meterNum || 4;
  const meterDen = opts.meterDen || firstBeat?.meterDen || 4;
  const beats = (timed.beats || []).map((b) => b.timeSec + shiftSec).filter((t) => t >= 0);
  const segs = buildTempoSegments(beats, ppq, opts.fallbackBpm || 120, meterDen);

  const metaEvs: Array<{ tick: number; order: number; bytes: number[] }> = [
    { tick: 0, order: 0, bytes: encodeMetaText(0x03, `${opts.title || "Track"} (Tempo Map)`) },
    { tick: 0, order: 1, bytes: encodeTimeSig(meterNum, meterDen) },
  ];
  for (const s of segs) metaEvs.push({ tick: s.startTick, order: 2, bytes: encodeSetTempo(s.usPerQuarter) });
  for (const st of timed.structures || []) {
    if (st.startSec + shiftSec >= 0 && st.label) {
      metaEvs.push({
        tick: secToTick(st.startSec + shiftSec, segs, ppq),
        order: 3,
        bytes: encodeMetaText(0x06, st.label),
      });
    }
  }
  metaEvs.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const metaTrk: number[] = [];
  let prev = 0;
  for (const ev of metaEvs) {
    metaTrk.push(...writeVlq(Math.max(0, ev.tick - prev)), ...ev.bytes);
    prev = ev.tick;
  }
  metaTrk.push(0x00, 0xff, 0x2f, 0x00);

  const byTrack = new Map<number, NonNullable<TimedEventsLike["notes"]>>();
  for (const n of timed.notes || []) {
    const tid = Number.isFinite(n.track) ? n.track : 0;
    const arr = byTrack.get(tid) || [];
    arr.push(n);
    byTrack.set(tid, arr);
  }
  const entries = Array.from(byTrack.entries()).sort((a, b) => a[0] - b[0]);
  const writeList = entries.length ? entries : [[0, []] as [number, NonNullable<TimedEventsLike["notes"]>]];

  const header: number[] = [];
  pushU16(header, 1);
  pushU16(header, 1 + writeList.length);
  pushU16(header, ppq);
  const out: number[] = [...makeChunk("MThd", header), ...makeChunk("MTrk", metaTrk)];

  writeList.forEach(([tid, notes], idx) => {
    const slot = idx % 15;
    const ch = slot >= 9 ? slot + 1 : slot;
    const label = tid === 0 ? "Melody (Timed)" : tid === 1 ? "Harmony (Timed)" : `Track ${tid + 1} (Timed)`;
    const evs: Array<{ tick: number; order: number; bytes: number[] }> = [
      { tick: 0, order: 0, bytes: encodeMetaText(0x03, label) },
    ];
    for (const n of notes) {
      const s = n.startSec + shiftSec;
      const e = n.endSec + shiftSec;
      if (e <= 0) continue;
      const st = secToTick(Math.max(0, s), segs, ppq);
      const et = Math.max(st + 15, secToTick(Math.max(0, e), segs, ppq));
      const p = Math.max(0, Math.min(127, Math.round(n.midi)));
      evs.push({ tick: st, order: 2, bytes: [0x90 | ch, p, 96] });
      evs.push({ tick: et, order: 1, bytes: [0x80 | ch, p, 0] });
    }
    evs.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const trk: number[] = [];
    let pTick = 0;
    for (const ev of evs) {
      trk.push(...writeVlq(Math.max(0, ev.tick - pTick)), ...ev.bytes);
      pTick = ev.tick;
    }
    trk.push(0x00, 0xff, 0x2f, 0x00);
    out.push(...makeChunk("MTrk", trk));
  });

  return Buffer.from(out);
}

function runProcess(
  cmd: string,
  args: string[],
  timeoutMs = 180_000
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${cmd} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf-8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf-8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function parseTrailingJson<T>(stdout: string): T {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith("{") && lines[i].endsWith("}")) {
      return JSON.parse(lines[i]) as T;
    }
  }
  throw new Error(`Expected JSON output, got: ${stdout.slice(0, 300)}`);
}

export class MidiToolsManager {
  private repoRoot: string;
  private midiToolsDir: string;
  private wslDistro: string;
  private wslEssentiaPython: string | null;
  private resolvedWslEssentiaPython: string | null = null;
  private cachedEssentiaOk: { ok: boolean; ts: number } | null = null;

  constructor(repoRoot: string, acemusicShareRoot?: string) {
    this.repoRoot = repoRoot;
    const shareRoot = acemusicShareRoot || path.join(os.homedir(), ".local", "share", "acemusic");
    this.midiToolsDir = process.env.ACEMUSIC_MIDI_TOOLS || path.join(shareRoot, "midi-tools");
    this.wslDistro = process.env.ESSENTIA_WSL_DISTRO || "Ubuntu";
    this.wslEssentiaPython = process.env.ESSENTIA_WSL_PYTHON || null;
  }

  private async resolveWslEssentiaPython(): Promise<string> {
    if (this.wslEssentiaPython) return this.wslEssentiaPython;
    if (this.resolvedWslEssentiaPython) return this.resolvedWslEssentiaPython;
    try {
      const res = await runProcess(
        "wsl",
        ["-d", this.wslDistro, "--", "sh", "-c", 'printf "%s" "$HOME"'],
        5_000
      );
      const home = res.stdout.trim();
      if (res.code === 0 && home) {
        this.resolvedWslEssentiaPython = `${home.replace(/\/+$/, "")}/.venvs/essentia/bin/python`;
        return this.resolvedWslEssentiaPython;
      }
    } catch {
      // WSL unavailable or distro missing
    }
    return "$HOME/.venvs/essentia/bin/python";
  }

  getPythonPath(): string {
    return path.join(this.midiToolsDir, ".venv", "Scripts", "python.exe");
  }

  getStemToMidiScript(): string {
    return path.join(this.repoRoot, "scripts", "stem-to-midi.py");
  }

  getEssentiaScript(): string {
    return path.join(this.repoRoot, "scripts", "essentia_tempo_map.py");
  }

  async checkEssentiaReady(force = false): Promise<boolean> {
    if (!fs.existsSync(this.getEssentiaScript())) return false;
    if (!force && this.cachedEssentiaOk && Date.now() - this.cachedEssentiaOk.ts < 60_000) {
      return this.cachedEssentiaOk.ok;
    }
    try {
      const py = await this.resolveWslEssentiaPython();
      const res = await runProcess(
        "wsl",
        ["-d", this.wslDistro, "--", py, "-c", "import essentia"],
        10_000
      );
      const ok = res.code === 0;
      this.cachedEssentiaOk = { ok, ts: Date.now() };
      return ok;
    } catch {
      this.cachedEssentiaOk = { ok: false, ts: Date.now() };
      return false;
    }
  }

  async getStatus() {
    const basicPitchReady =
      fs.existsSync(this.getPythonPath()) && fs.existsSync(this.getStemToMidiScript());
    const essentiaReady = await this.checkEssentiaReady();
    return {
      basicPitchReady,
      essentiaReady,
      midiToolsDir: this.midiToolsDir,
      wslDistro: this.wslDistro,
      wslEssentiaPython:
        this.wslEssentiaPython ||
        this.resolvedWslEssentiaPython ||
        "$HOME/.venvs/essentia/bin/python",
    };
  }

  async extractEssentiaTempo(audioPath: string): Promise<EssentiaTempoResult> {
    const scriptWsl = windowsPathToWsl(this.getEssentiaScript());
    const audioWsl = windowsPathToWsl(audioPath);
    const py = await this.resolveWslEssentiaPython();
    const res = await runProcess(
      "wsl",
      ["-d", this.wslDistro, "--", py, scriptWsl, "--input", audioWsl],
      120_000
    );
    if (res.code !== 0) {
      throw new Error(`Essentia failed (exit ${res.code}): ${res.stderr.slice(-400)}`);
    }
    return parseTrailingJson<EssentiaTempoResult>(res.stdout);
  }

  async transcribeToMidi(opts: {
    inputPath?: string;
    outputPath?: string;
    stemsDir?: string;
    outDir?: string;
    tempoJsonPath?: string;
    fallbackBpm?: number;
    meterNum?: number;
    meterDen?: number;
    offsetMs?: number;
  }): Promise<BasicPitchResult> {
    const py = this.getPythonPath();
    if (!fs.existsSync(py)) {
      throw new Error("Basic Pitch runtime not installed. Run scripts/setup-midi-tools.ps1 first.");
    }
    const args = [this.getStemToMidiScript()];
    if (opts.inputPath) {
      args.push("--input", opts.inputPath);
      if (opts.outputPath) args.push("--output", opts.outputPath);
    } else if (opts.stemsDir) {
      args.push("--stems-dir", opts.stemsDir);
      if (opts.outDir) args.push("--out-dir", opts.outDir);
    } else {
      throw new Error("Provide inputPath or stemsDir");
    }
    if (opts.tempoJsonPath && fs.existsSync(opts.tempoJsonPath)) {
      args.push("--tempo-json", opts.tempoJsonPath);
    }
    if (opts.fallbackBpm && Number.isFinite(opts.fallbackBpm)) {
      args.push("--fallback-bpm", String(opts.fallbackBpm));
    }
    if (opts.meterNum) args.push("--meter-num", String(opts.meterNum));
    if (opts.meterDen) args.push("--meter-den", String(opts.meterDen));
    if (opts.offsetMs) args.push("--offset-ms", String(opts.offsetMs));

    const res = await runProcess(py, args, 300_000);
    if (res.code !== 0) {
      throw new Error(`Basic Pitch failed (exit ${res.code}): ${res.stderr.slice(-500)}`);
    }
    return parseTrailingJson<BasicPitchResult>(res.stdout);
  }

  async ensureDir(dir: string): Promise<void> {
    await fsp.mkdir(dir, { recursive: true });
  }
}
