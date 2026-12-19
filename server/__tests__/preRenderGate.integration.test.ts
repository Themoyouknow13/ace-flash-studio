import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LyricValidationError, QueueManager } from "../queueManager.js";
import {
  buildLyricBrief,
  CLUB_DJ_TOOL_TEMPLATE,
  TRAP_SOUL_NARRATIVE_TEMPLATE,
} from "../lyrics/referenceDeconstructor.js";
import { createSessionRenderHandler } from "../lyrics/renderGate.js";
import type { SemanticAuditor } from "../lyrics/types.js";

const VALID_DJ_LYRICS = `[Intro - 909 Kick and Sub Pulse]

[Pre-Drop - Drums Mute, Dry Spoken Cue]
Pocket your phone now

[Drop 1 - Rolling Sub and Off-Beat Hats]

[Breakdown - Stripped Sub, Filter Sweep]
Step back, feel the sub

[Drop 2 - Full Groove, Heavy Sub Bounce]

[Outro - DJ Mix-Out Drums]`;

const VALID_TRAP_LYRICS = `[Intro - Filtered Rhodes and Vinyl Crack]

[Verse 1 - Intimate Tenor Vocal, Sparse Sub]
Parked down the street with the engine off
Two in the morning and cold air bites
Brass spare key resting inside my palm
Climbed up the stairs with no sound at all

[Chorus - Sparse Half-Sung Hook, Deep 808]
Left your key in the box
You can sleep right on through

[Verse 2 - Half-Time Hats, Tight Conversational Rap]
We hid the cracks just to keep the peace
Slipped metal through the narrow slot
Heard traffic fade down the empty block
Now both of us can finally rest

[Chorus - Sparse Hook, Heavy Sub Weight]
Left your key in the box
You can sleep right on through

[Outro - 808 Tail and Piano Resolve]`;

async function startTestApp(getSemanticAuditor: () => SemanticAuditor | undefined) {
  const upstreamCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

  const mockFetch: typeof fetch = vi.fn(async (input, init) => {
    const rawBody = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    upstreamCalls.push({ url: String(input), body: rawBody as Record<string, unknown> });
    return new Response(
      JSON.stringify({
        id: "sess-mock-123",
        status: "created",
        options: rawBody,
        song: { title: "Mock Track", rating: 0, workspace: "default" },
        batch: ["sess-mock-123"],
      }),
      { status: 201, headers: { "Content-Type": "application/json" } }
    );
  });

  const app = express();
  app.post(
    "/api/sessions",
    express.json({ limit: "2mb" }),
    createSessionRenderHandler({
      daemonUrl: "http://127.0.0.1:23765",
      getSemanticAuditor,
      fetchImpl: mockFetch,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
  );

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    upstreamCalls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("Pre-Render Gate Integration (POST /api/sessions & QueueManager)", () => {
  const cleanupCallbacks: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanupCallbacks.length > 0) {
      const fn = cleanupCallbacks.pop()!;
      await fn();
    }
  });

  it("blocks invalid Fixture A lyrics (vocals in Drop) with HTTP 422 before calling ACE Flash", async () => {
    const brief = buildLyricBrief(CLUB_DJ_TOOL_TEMPLATE.breakdown, CLUB_DJ_TOOL_TEMPLATE.premise);
    const srv = await startTestApp(() => async () => ({
      executed: true,
      passed: true,
      violations: [],
    }));
    cleanupCallbacks.push(srv.close);

    const badLyrics = VALID_DJ_LYRICS.replace(
      "[Drop 1 - Rolling Sub and Off-Beat Hats]",
      "[Drop 1 - Rolling Sub and Off-Beat Hats]\nEverybody jump!"
    );

    const res = await fetch(`${srv.baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        caption: "Dark tech-house 126 BPM",
        lyrics: badLyrics,
        lyricBrief: brief,
      }),
    });

    expect(res.status).toBe(422);
    const payload = (await res.json()) as {
      error: string;
      lyricValidation: { passed: boolean; violations: Array<{ code: string }> };
    };
    expect(payload.lyricValidation.passed).toBe(false);
    expect(payload.lyricValidation.violations.some((v) => v.code === "VOCALS_IN_EMPTY_SECTION")).toBe(
      true
    );
    expect(srv.upstreamCalls.length).toBe(0);
  });

  it("forwards valid brief-attached lyrics and strips lyricBrief from daemon payload", async () => {
    const brief = buildLyricBrief(
      TRAP_SOUL_NARRATIVE_TEMPLATE.breakdown,
      TRAP_SOUL_NARRATIVE_TEMPLATE.premise
    );
    const srv = await startTestApp(() => async () => ({
      executed: true,
      passed: true,
      readerSummary: "Leaving a spare key at 2 AM without knocking.",
      violations: [],
    }));
    cleanupCallbacks.push(srv.close);

    const res = await fetch(`${srv.baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        caption: "60 BPM half-time dark ambient trap soul",
        lyrics: VALID_TRAP_LYRICS,
        lyricBrief: brief,
        bpm: 60,
        steps: 32,
      }),
    });

    expect(res.status).toBe(201);
    expect(srv.upstreamCalls.length).toBe(1);
    expect(srv.upstreamCalls[0].body.lyricBrief).toBeUndefined();
    expect(srv.upstreamCalls[0].body.lyrics).toBe(VALID_TRAP_LYRICS);
  });

  it("always passes pure instrumentals with empty lyrics", async () => {
    const srv = await startTestApp(() => undefined);
    cleanupCallbacks.push(srv.close);

    const res = await fetch(`${srv.baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        caption: "Pure instrumental 130 BPM minimal tech-house",
        lyrics: "",
        bpm: 130,
      }),
    });

    expect(res.status).toBe(201);
    expect(srv.upstreamCalls.length).toBe(1);
  });

  it("runs baseline checks on legacy/manual vocal renders without a brief and blocks severe stutter/crutch soup", async () => {
    const srv = await startTestApp(() => undefined);
    cleanupCallbacks.push(srv.close);

    const okManual = await fetch(`${srv.baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        caption: "Warm neo-soul EP",
        lyrics: "[Verse 1]\nMorning steam across the kitchen floor",
      }),
    });
    expect(okManual.status).toBe(201);

    const badManual = await fetch(`${srv.baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        caption: "Club vocal",
        lyrics:
          "[Chorus]\nTalk-talk-talk in the neon shadows\nMidnight echoes inside the static void",
      }),
    });
    expect(badManual.status).toBe(422);
    expect(srv.upstreamCalls.length).toBe(1); // Only the clean manual track forwarded
  });

  it("blocks invalid brief-attached jobs in QueueManager.enqueue and allows valid ones", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ace-queue-gate-"));

    // Tiny mock ACE daemon on an ephemeral port so QueueManager completes cleanly without waiting 3s
    const mockDaemon = http.createServer((req, res) => {
      if (req.url === "/api/info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ readiness: "ready", busy: false }));
        return;
      }
      if (req.url === "/api/sessions" && req.method === "POST") {
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "q-sess-1" }));
        return;
      }
      if (req.url?.startsWith("/api/sessions/")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "complete" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });

    await new Promise<void>((resolve) => mockDaemon.listen(0, "127.0.0.1", () => resolve()));
    const dAddr = mockDaemon.address();
    const dPort = typeof dAddr === "object" && dAddr ? dAddr.port : 0;

    cleanupCallbacks.push(async () => {
      await new Promise<void>((resolve) => mockDaemon.close(() => resolve()));
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    const qm = new QueueManager(tmpDir, `http://127.0.0.1:${dPort}`);
    await qm.init();

    const djBrief = buildLyricBrief(CLUB_DJ_TOOL_TEMPLATE.breakdown, CLUB_DJ_TOOL_TEMPLATE.premise);

    await expect(
      qm.enqueue({
        title: "Bad DJ Job",
        caption: "Dark tech-house",
        lyrics: VALID_DJ_LYRICS.replace("Pocket your phone now", "Put your hands in the air right now"),
        lyricBrief: djBrief,
        autoExport: false,
      })
    ).rejects.toBeInstanceOf(LyricValidationError);

    expect(qm.list().length).toBe(0);

    const created = await qm.enqueue({
      title: "Clean DJ Job",
      caption: "Dark tech-house",
      lyrics: VALID_DJ_LYRICS,
      lyricBrief: djBrief,
      autoExport: false,
    });
    expect(created.length).toBe(1);
    expect(qm.list().length).toBe(1);

    // Wait for background runSingleJob (incl. 3s status poll) to finish cleanly before temp cleanup
    for (let i = 0; i < 100; i++) {
      if (qm.list()[0]?.status === "complete") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(qm.list()[0]?.status).toBe("complete");
  }, 10_000);
});
