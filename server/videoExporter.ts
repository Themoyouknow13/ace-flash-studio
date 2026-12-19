import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findMediaBinary, runCommandAsync } from "./flacEncoder.js";
import { resolveAnalysisPython, validateSessionId } from "./soundAnalyzer.js";

export type VideoAspect = "16:9" | "9:16" | "1:1";
export type VisualizerStyle = "waveform" | "spectrum" | "ring" | "sleeve";

export interface VideoExportOptions {
  aspect?: VideoAspect;
  visualizer?: VisualizerStyle;
  burnKaraoke?: boolean;
  title?: string;
  subtitle?: string;
  lyrics?: string;
}

export interface VideoExportResult {
  ok: boolean;
  sessionId: string;
  fileName: string;
  lrcFileName: string | null;
  mp4Path: string;
  aspect: VideoAspect;
  resolution: string;
  visualizer: VisualizerStyle;
  durationSec: number;
  wordCount: number;
  sizeBytes: number;
}

export class VideoExporter {
  private repoRoot: string;
  private outRoot: string;
  private scriptPath: string;

  constructor(repoRoot: string, videosDir: string) {
    this.repoRoot = repoRoot;
    this.outRoot = videosDir;
    this.scriptPath = path.join(repoRoot, "scripts", "karaoke_video.py");
  }

  getVideoFilePath(sessionId: string, fileName: string): string {
    const sid = validateSessionId(sessionId);
    const clean = path.basename(fileName);
    if (!clean || clean !== fileName) throw new Error("Invalid file name");
    const full = path.join(this.outRoot, sid, clean);
    if (!fs.existsSync(full)) throw new Error("Video artifact not found");
    return full;
  }

  async exportSessionVideo(
    sessionId: string,
    opts: VideoExportOptions,
    daemonUrl: string
  ): Promise<VideoExportResult> {
    const sid = validateSessionId(sessionId);
    const pyExe = resolveAnalysisPython(this.repoRoot);
    const ffmpegExe = findMediaBinary("ffmpeg");

    let title = opts.title || `ACE_Flash_${sid.slice(0, 8)}`;
    let lyrics = opts.lyrics ?? "";
    let subtitle = opts.subtitle || "ACE Music V1 Flash";
    try {
      const detRes = await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(sid)}`, {
        signal: AbortSignal.timeout(6000),
      });
      if (detRes.ok) {
        const d = (await detRes.json()) as {
          song?: { title?: string; lyrics?: string };
          options?: { lyrics?: string; bpm?: number; keyscale?: string };
        };
        if (!opts.title && d.song?.title) title = d.song.title;
        if (!opts.lyrics) lyrics = d.song?.lyrics ?? d.options?.lyrics ?? "";
        if (!opts.subtitle && (d.options?.bpm || d.options?.keyscale)) {
          subtitle = [
            d.options.bpm ? `${Math.round(d.options.bpm)} BPM` : "",
            d.options.keyscale || "",
          ]
            .filter(Boolean)
            .join(" · ");
        }
      }
    } catch {
      // optional metadata
    }

    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ace-vid-"));
    try {
      const wavPath = path.join(tmpDir, `${sid}.wav`);
      const wavRes = await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(sid)}/wav`, {
        signal: AbortSignal.timeout(90_000),
      });
      if (!wavRes.ok) {
        throw new Error(`Failed loading session WAV (HTTP ${wavRes.status})`);
      }
      await fsp.writeFile(wavPath, Buffer.from(await wavRes.arrayBuffer()));

      const coverPng = path.join(tmpDir, "cover.png");
      const covRes = await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(sid)}/cover`, {
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null);
      const hasCover = Boolean(covRes && covRes.ok);
      if (hasCover && covRes) {
        await fsp.writeFile(coverPng, Buffer.from(await covRes.arrayBuffer()));
      }

      const lyricsFile = path.join(tmpDir, "lyrics.txt");
      await fsp.writeFile(lyricsFile, lyrics, "utf-8");

      const aspect = opts.aspect || "16:9";
      const visualizer = opts.visualizer || "waveform";
      const safeTitle = title.replace(/[^a-z0-9._-]+/gi, "_").slice(0, 64) || sid.slice(0, 8);
      const aspectTag = aspect.replace(":", "x");
      const fileName = `${safeTitle}_${aspectTag}_${visualizer}.mp4`;
      const outDir = path.join(this.outRoot, sid);
      await fsp.mkdir(outDir, { recursive: true });
      const outMp4 = path.join(outDir, fileName);

      const args = [
        this.scriptPath,
        "--input",
        wavPath,
        "--output",
        outMp4,
        "--ffmpeg",
        ffmpegExe,
        "--title",
        title,
        "--subtitle",
        subtitle,
        "--aspect",
        aspect,
        "--visualizer",
        visualizer,
        "--lyrics-file",
        lyricsFile,
      ];
      if (opts.burnKaraoke === false) args.push("--no-karaoke");
      if (hasCover) args.push("--cover-png", coverPng);

      const { stdout } = await runCommandAsync(pyExe, args, this.repoRoot);
      const parsed = JSON.parse(stdout) as {
        ok: boolean;
        mp4Path: string;
        lrcPath: string | null;
        aspect: VideoAspect;
        resolution: string;
        visualizer: VisualizerStyle;
        durationSec: number;
        wordCount: number;
        sizeBytes: number;
      };

      return {
        ok: true,
        sessionId: sid,
        fileName,
        lrcFileName: parsed.lrcPath ? path.basename(parsed.lrcPath) : null,
        mp4Path: parsed.mp4Path,
        aspect: parsed.aspect,
        resolution: parsed.resolution,
        visualizer: parsed.visualizer,
        durationSec: parsed.durationSec,
        wordCount: parsed.wordCount,
        sizeBytes: parsed.sizeBytes,
      };
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
