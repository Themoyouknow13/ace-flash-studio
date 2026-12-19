import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findMediaBinary, runCommandAsync } from "./flacEncoder.js";
import { resolveAnalysisPython, validateSessionId } from "./soundAnalyzer.js";

export interface MatcheringResult {
  ok: boolean;
  sessionId: string;
  wavFileName: string;
  flacFileName: string;
  before: { integratedLufs: number; truePeakDbTp: number };
  reference: { integratedLufs: number; truePeakDbTp: number };
  after: { integratedLufs: number; truePeakDbTp: number };
  importedSessionId?: string;
}

export class MatcheringManager {
  private repoRoot: string;
  private outRoot: string;
  private refsDir: string;
  private scriptPath: string;

  constructor(repoRoot: string, dataDir: string) {
    this.repoRoot = repoRoot;
    this.outRoot = path.join(dataDir, "matchering");
    this.refsDir = path.join(this.outRoot, "refs");
    this.scriptPath = path.join(repoRoot, "scripts", "matchering_master.py");
  }

  async saveReferenceFile(fileName: string, buf: Buffer): Promise<{ fileName: string; path: string; sizeBytes: number }> {
    const clean = path.basename(fileName).replace(/[^a-z0-9._-]+/gi, "_");
    if (!clean) throw new Error("Invalid reference filename");
    await fsp.mkdir(this.refsDir, { recursive: true });
    const dest = path.join(this.refsDir, clean);
    await fsp.writeFile(dest, buf);
    return { fileName: clean, path: dest, sizeBytes: buf.length };
  }

  async listReferences(): Promise<Array<{ fileName: string; sizeBytes: number }>> {
    if (!fs.existsSync(this.refsDir)) return [];
    const entries = await fsp.readdir(this.refsDir, { withFileTypes: true });
    const out: Array<{ fileName: string; sizeBytes: number }> = [];
    for (const e of entries) {
      if (!e.isFile()) continue;
      const st = await fsp.stat(path.join(this.refsDir, e.name));
      out.push({ fileName: e.name, sizeBytes: st.size });
    }
    return out;
  }

  getMasterFilePath(sessionId: string, fileName: string): string {
    const sid = validateSessionId(sessionId);
    const clean = path.basename(fileName);
    const full = path.join(this.outRoot, sid, clean);
    if (!fs.existsSync(full)) throw new Error("Matchering output not found");
    return full;
  }

  async runMatchering(
    sessionId: string,
    opts: {
      referenceSessionId?: string;
      referenceFileName?: string;
      referencePath?: string;
      importToLibrary?: boolean;
    },
    daemonUrl: string
  ): Promise<MatcheringResult> {
    const sid = validateSessionId(sessionId);
    const pyExe = resolveAnalysisPython(this.repoRoot);
    const ffmpegExe = findMediaBinary("ffmpeg");

    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ace-matchering-"));
    try {
      const targetWav = path.join(tmpDir, `${sid}.wav`);
      const tRes = await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(sid)}/wav`, {
        signal: AbortSignal.timeout(90_000),
      });
      if (!tRes.ok) throw new Error(`Failed loading target WAV (HTTP ${tRes.status})`);
      await fsp.writeFile(targetWav, Buffer.from(await tRes.arrayBuffer()));

      let refPath = "";
      if (opts.referenceSessionId) {
        const refSid = validateSessionId(opts.referenceSessionId);
        refPath = path.join(tmpDir, `ref_${refSid}.wav`);
        const rRes = await fetch(`${daemonUrl}/api/sessions/${encodeURIComponent(refSid)}/wav`, {
          signal: AbortSignal.timeout(90_000),
        });
        if (!rRes.ok) throw new Error(`Failed loading reference session WAV (HTTP ${rRes.status})`);
        await fsp.writeFile(refPath, Buffer.from(await rRes.arrayBuffer()));
      } else if (opts.referenceFileName) {
        const cleanRef = path.basename(opts.referenceFileName);
        refPath = path.join(this.refsDir, cleanRef);
      } else if (opts.referencePath) {
        refPath = opts.referencePath;
      }

      if (!refPath || !fs.existsSync(refPath)) {
        throw new Error("Provide a valid referenceSessionId, uploaded referenceFileName, or referencePath");
      }

      const outDir = path.join(this.outRoot, sid);
      await fsp.mkdir(outDir, { recursive: true });
      const wavFileName = "matched_master_24bit.wav";
      const flacFileName = "matched_master_24bit.flac";
      const outWav = path.join(outDir, wavFileName);
      const outFlac = path.join(outDir, flacFileName);

      const { stdout } = await runCommandAsync(
        pyExe,
        [
          this.scriptPath,
          "--target",
          targetWav,
          "--reference",
          refPath,
          "--out-wav",
          outWav,
          "--out-flac",
          outFlac,
          "--ffmpeg",
          ffmpegExe,
        ],
        this.repoRoot
      );
      const parsed = JSON.parse(stdout) as {
        before: { integratedLufs: number; truePeakDbTp: number };
        reference: { integratedLufs: number; truePeakDbTp: number };
        after: { integratedLufs: number; truePeakDbTp: number };
      };

      let importedSessionId: string | undefined;
      if (opts.importToLibrary !== false) {
        try {
          const wavBuf = await fsp.readFile(outWav);
          const upRes = await fetch(`${daemonUrl}/api/library/upload`, {
            method: "POST",
            headers: {
              "X-Filename": encodeURIComponent(`Matchered_${sid.slice(0, 6)}.wav`),
              "X-Workspace": encodeURIComponent("default"),
            },
            body: wavBuf,
            signal: AbortSignal.timeout(60_000),
          });
          if (upRes.ok) {
            const up = (await upRes.json()) as { id: string };
            importedSessionId = up.id;
          }
        } catch {
          // optional library import
        }
      }

      return {
        ok: true,
        sessionId: sid,
        wavFileName,
        flacFileName,
        before: parsed.before,
        reference: parsed.reference,
        after: parsed.after,
        importedSessionId,
      };
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
