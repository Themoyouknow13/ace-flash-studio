import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findMediaBinary, runCommandAsync } from "../flacEncoder.js";
import { createMcpRouter } from "../mcpServer.js";
import { ReplayManager } from "../replayManager.js";
import { SoundAnalyzer, resolveAnalysisPython } from "../soundAnalyzer.js";
import { AceStepManager } from "../aceStepManager.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");

function makeStereoSineWav(durationSec = 2.0, freqL = 220, freqR = 440, amp = 0.35): Buffer {
  const sr = 48000;
  const frames = Math.round(sr * durationSec);
  const dataBytes = frames * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < frames; i++) {
    const t = i / sr;
    const env = i < 2000 ? i / 2000 : i > frames - 2000 ? (frames - i) / 2000 : 1.0;
    const l = Math.round(Math.sin(2 * Math.PI * freqL * t) * amp * env * 32767);
    const r = Math.round(Math.sin(2 * Math.PI * freqR * t) * amp * env * 32767);
    buf.writeInt16LE(l, 44 + i * 4);
    buf.writeInt16LE(r, 44 + i * 4 + 2);
  }
  return buf;
}

describe("Studio Upgrades End-to-End", () => {
  let tmpRoot = "";
  let wavA = "";
  let wavB = "";
  let pyExe = "";
  let ffmpegExe = "";

  beforeAll(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ace-upgrades-test-"));
    wavA = path.join(tmpRoot, "track_a.wav");
    wavB = path.join(tmpRoot, "track_b.wav");
    await fsp.writeFile(wavA, makeStereoSineWav(2.2, 220, 440, 0.35));
    await fsp.writeFile(wavB, makeStereoSineWav(2.2, 330, 660, 0.5));
    pyExe = resolveAnalysisPython(REPO_ROOT);
    ffmpegExe = findMediaBinary("ffmpeg");
  });

  afterAll(async () => {
    if (tmpRoot) {
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it("runs offline SoundAnalyzer diagnostics with 6 bands, indices, and Places to check", async () => {
    const analyzer = new SoundAnalyzer(REPO_ROOT, path.join(tmpRoot, "data"));
    const report = await analyzer.analyzeFile(wavA, "test_sess_a", "Test Sine A");

    expect(report.schema).toBe("ace-sound-analysis-v1");
    expect(report.durationSec).toBeCloseTo(2.2, 1);
    expect(report.spectralBands).toHaveLength(6);
    expect(report.placesToCheck.length).toBeGreaterThanOrEqual(4);
    expect(report.timelineCurve).toHaveLength(60);
    expect(report.richnessScore).toBeGreaterThanOrEqual(0);
    expect(report.masteringScore).toBeGreaterThanOrEqual(0);

    const cached = await analyzer.getCached("test_sess_a");
    expect(cached?.sessionId).toBe("test_sess_a");
  }, 20_000);

  it("serves HTTP MCP JSON-RPC protocol and executes studio tools", async () => {
    const recorded: string[] = [];
    const { router } = createMcpRouter({
      port: 4180,
      daemonUrl: "http://127.0.0.1:23765",
      getHealth: async () => ({ bridge: "ok", gpu: { gpuName: "RX 9070 XT" } }),
      listQueue: () => [],
      enqueueQueue: async () => ({ created: [] }),
      analyzeSound: async (sid) => ({ sessionId: sid, integratedLufs: -14.2 }),
      compareSound: async (sids) => ({ reports: sids }),
      inspectReplay: async (sid) => ({ hasReplayData: true, sessionId: sid, tokenCount: 1200 }),
      runReplay: async (sid) => ({ ok: true, newSessionId: `${sid}_r` }),
      splitStems: async (sid) => ({ sessionId: sid }),
      exportDawPack: async (sid) => ({ ok: true, sessionId: sid }),
      exportVibePack: async (sid) => ({ ok: true, sessionId: sid }),
      runMatchering: async (sid) => ({ ok: true, sessionId: sid }),
      exportVideo: async (sid) => ({ ok: true, sessionId: sid }),
      onActivity: (e) => recorded.push(`${e.method}:${e.tool ?? ""}`),
    });

    const app = express();
    app.use("/mcp", router);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}/mcp`;

    try {
      const initRes = await fetch(baseUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      });
      const initJson = (await initRes.json()) as { result: { serverInfo: { name: string } } };
      expect(initJson.result.serverInfo.name).toBe("ace-flash-studio");

      const listRes = await fetch(baseUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
      expect(listJson.result.tools.some((t) => t.name === "song_replay")).toBe(true);
      expect(listJson.result.tools.some((t) => t.name === "sound_analysis")).toBe(true);

      const callRes = await fetch(baseUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "sound_analysis", arguments: { session_id: "abc1234" } },
        }),
      });
      const callJson = (await callRes.json()) as {
        result: { content: Array<{ text: string }> };
      };
      expect(JSON.parse(callJson.result.content[0].text).integratedLufs).toBe(-14.2);
      expect(recorded).toContain("tools/call:sound_analysis");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("exports tagged 24-bit FLAC with Vorbis comments, embedded PNG cover, and loudness report", async () => {
    const outFlac = path.join(tmpRoot, "tagged_release.flac");
    const lyricsTxt = path.join(tmpRoot, "lyrics.txt");
    await fsp.writeFile(lyricsTxt, "[Verse 1]\nHello neon morning\n", "utf-8");

    const script = path.join(REPO_ROOT, "scripts", "tag_and_cover.py");
    const { stdout } = await runCommandAsync(pyExe, [
      script,
      "--input",
      wavA,
      "--output",
      outFlac,
      "--format",
      "flac24",
      "--ffmpeg",
      ffmpegExe,
      "--target-lufs",
      "-14",
      "--title",
      "Test Tagged Track",
      "--artist",
      "ACE Flash Studio",
      "--lyrics-file",
      lyricsTxt,
      "--bpm",
      "108",
      "--keyscale",
      "A minor",
      "--repo-dir",
      path.join(REPO_ROOT, "engine", "ACE-Music-V1-Flash"),
    ]);
    const parsed = JSON.parse(stdout) as {
      ok: boolean;
      tagged: boolean;
      after: { integratedLufs: number };
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.tagged).toBe(true);
    expect(fs.existsSync(outFlac)).toBe(true);

    const { stdout: tagOut } = await runCommandAsync(pyExe, [
      "-c",
      `import json; from mutagen.flac import FLAC; f=FLAC(r'${outFlac}'); print(json.dumps({'title': f.get('title'), 'artist': f.get('artist'), 'pics': len(f.pictures), 'bpm': f.get('bpm')}))`,
    ]);
    const tags = JSON.parse(tagOut) as { title: string[]; artist: string[]; pics: number; bpm: string[] };
    expect(tags.title).toEqual(["Test Tagged Track"]);
    expect(tags.artist).toEqual(["ACE Flash Studio"]);
    expect(tags.bpm).toEqual(["108"]);
    expect(tags.pics).toBe(1);
  }, 25_000);

  it("runs Matchering reference-track mastering end-to-end", async () => {
    const outWav = path.join(tmpRoot, "matched.wav");
    const outFlac = path.join(tmpRoot, "matched.flac");
    const script = path.join(REPO_ROOT, "scripts", "matchering_master.py");
    const { stdout } = await runCommandAsync(pyExe, [
      script,
      "--target",
      wavA,
      "--reference",
      wavB,
      "--out-wav",
      outWav,
      "--out-flac",
      outFlac,
      "--ffmpeg",
      ffmpegExe,
    ]);
    const res = JSON.parse(stdout) as { ok: boolean; after: { integratedLufs: number } };
    expect(res.ok).toBe(true);
    expect(fs.existsSync(outWav)).toBe(true);
    expect(fs.existsSync(outFlac)).toBe(true);
  }, 25_000);

  it("renders a 16:9 visualizer MP4 video via karaoke_video.py", async () => {
    const outMp4 = path.join(tmpRoot, "visualizer.mp4");
    const script = path.join(REPO_ROOT, "scripts", "karaoke_video.py");
    const { stdout } = await runCommandAsync(pyExe, [
      script,
      "--input",
      wavA,
      "--output",
      outMp4,
      "--ffmpeg",
      ffmpegExe,
      "--title",
      "Test Visualizer",
      "--aspect",
      "16:9",
      "--visualizer",
      "spectrum",
      "--no-karaoke",
    ]);
    const res = JSON.parse(stdout) as { ok: boolean; resolution: string; sizeBytes: number };
    expect(res.ok).toBe(true);
    expect(res.resolution).toBe("1920x1080");
    expect(res.sizeBytes).toBeGreaterThan(10_000);
    expect(fs.existsSync(outMp4)).toBe(true);
  }, 30_000);

  it("runs faster-whisper karaoke alignment and ASS generation cleanly", async () => {
    const assPath = path.join(tmpRoot, "test.ass");
    const { stdout } = await runCommandAsync(pyExe, [
      "-c",
      `import sys, json; sys.path.insert(0, r'${path.join(REPO_ROOT, "scripts")}'); import karaoke_video as kv; res = kv.align_karaoke_words(kv.Path(r'${wavA}'), lyrics_text='[Verse 1]\\nHello world'); kv.write_ass_karaoke(res['lines'], kv.Path(r'${assPath}'), 1920, 1080); print(json.dumps({'ok': True, 'lang': res['language'], 'lines': len(res['lines'])}))`,
    ]);
    const parsed = JSON.parse(stdout) as { ok: boolean; lang: string };
    expect(parsed.ok).toBe(true);
    expect(fs.existsSync(assPath)).toBe(true);
  }, 30_000);

  it("inspects saved replay checkpoint data and ACE-Step status cleanly", async () => {
    const songsDir = path.join(os.homedir(), ".local", "share", "acemusic", "songs");
    const modelsDir = path.join(os.homedir(), ".local", "share", "acemusic", "models");
    const enginePyCandidates = [
      path.join(REPO_ROOT, "engine", ".venv-cuda", "Scripts", "python.exe"),
      path.join(REPO_ROOT, "engine", ".venv-rocm", "Scripts", "python.exe"),
      path.join(REPO_ROOT, "engine", ".venv", "Scripts", "python.exe"),
    ];
    const enginePy = enginePyCandidates.find((p) => fs.existsSync(p)) || enginePyCandidates[1];
    const replayMgr = new ReplayManager(REPO_ROOT, songsDir, modelsDir, enginePy);

    const sampleDir = path.join(songsDir, "versions", "034ebc9d79d0426d8b123308d95a3265");
    if (fs.existsSync(sampleDir) && fs.existsSync(enginePy)) {
      const summary = await replayMgr.inspectSession("034ebc9d79d0426d8b123308d95a3265", false);
      expect(summary.hasReplayData).toBe(true);
      expect(summary.tokenCount).toBeGreaterThan(0);
    } else {
      const empty = await replayMgr.inspectSession("missing_session_id", false);
      expect(empty.hasReplayData).toBe(false);
    }

    const aceStep = new AceStepManager();
    const st = await aceStep.getStatus();
    expect(typeof st.installed).toBe("boolean");
    expect(typeof st.running).toBe("boolean");
    expect(st.url).toContain("127.0.0.1");
  }, 15_000);

  it("serves WAV files under dot-prefixed ancestor directories using basename and root", async () => {
    const dotDir = path.join(tmpRoot, ".local", "share", "acemusic", "stems", "cache", "sess123", "htdemucs");
    await fsp.mkdir(dotDir, { recursive: true });
    const stemPath = path.join(dotDir, "drums.wav");
    const wavBytes = await fsp.readFile(wavA);
    await fsp.writeFile(stemPath, wavBytes);

    const app = express();
    app.get("/stems/raw", (_req, res) => {
      res.sendFile(stemPath);
    });
    app.get("/stems/fixed", (_req, res) => {
      res.sendFile(path.basename(stemPath), { root: path.dirname(stemPath) });
    });

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const rawRes = await fetch(`${baseUrl}/stems/raw`);
      expect(rawRes.status).toBe(404);

      const fixedRes = await fetch(`${baseUrl}/stems/fixed`);
      expect(fixedRes.status).toBe(200);
      const got = Buffer.from(await fixedRes.arrayBuffer());
      expect(got.equals(wavBytes)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
