import express, { type Router } from "express";

export interface McpActivityEntry {
  ts: number;
  method: string;
  tool?: string;
  ok: boolean;
  summary: string;
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpContext {
  port: number;
  daemonUrl: string;
  getHealth: () => Promise<Record<string, unknown>>;
  listQueue: () => unknown[];
  enqueueQueue: (spec: Record<string, unknown>, count?: number) => Promise<unknown>;
  analyzeSound: (sessionId: string, force?: boolean) => Promise<unknown>;
  compareSound: (sessionIds: string[]) => Promise<unknown>;
  inspectReplay: (sessionId: string) => Promise<unknown>;
  runReplay: (sessionId: string, opts: Record<string, unknown>) => Promise<unknown>;
  splitStems: (sessionId: string, model?: "htdemucs" | "htdemucs_6s") => Promise<unknown>;
  exportDawPack: (sessionId: string, body: Record<string, unknown>) => Promise<unknown>;
  exportVibePack: (sessionId: string, body: Record<string, unknown>) => Promise<unknown>;
  runMatchering: (sessionId: string, body: Record<string, unknown>) => Promise<unknown>;
  exportVideo: (sessionId: string, body: Record<string, unknown>) => Promise<unknown>;
  onActivity?: (entry: McpActivityEntry) => void;
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: "studio_status",
    description: "Get ACE Flash Studio health, local GPU metrics, queue depth, and installed runtimes.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "sessions_list",
    description: "List generated and imported songs in the ACE Flash Studio library.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Optional search query" },
        sort: { type: "string", enum: ["newest", "oldest", "liked"] },
        workspace: { type: "string" },
      },
    },
  },
  {
    name: "session_get",
    description: "Inspect full session details, options, lyrics, caption, and ABC score.",
    inputSchema: {
      type: "object",
      properties: { session_id: { type: "string" } },
      required: ["session_id"],
    },
  },
  {
    name: "song_create",
    description:
      "Queue or start a new ACE Music V1 Flash generation (enforces pre-render lyric gate).",
    inputSchema: {
      type: "object",
      properties: {
        caption: { type: "string" },
        lyrics: { type: "string" },
        bpm: { type: "number" },
        keyscale: { type: "string" },
        timesignature: { type: "string" },
        duration: { type: "number" },
        seed: { type: "number" },
        sampler: { type: "string", enum: ["ab3", "euler16", "euler50"] },
        steps: { type: "number" },
        redo: { type: "number", enum: [12, 16, 32] },
        streaming: { type: "boolean" },
      },
      required: ["caption"],
    },
  },
  {
    name: "song_replay",
    description:
      "Re-render an existing session strictly from its saved Plan + Music Tokens (bypassing LM) with updated DiT steps, sampler, or seed.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        sampler: { type: "string", enum: ["ab3", "euler16", "euler50"] },
        steps: { type: "number" },
        seed: { type: "number" },
        redo: { type: "number", enum: [12, 16, 32] },
        title: { type: "string" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "queue_enqueue",
    description: "Enqueue 1..8 sequential renders (supports random-seed sweeps) into the persistent Studio Render Queue.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        caption: { type: "string" },
        lyrics: { type: "string" },
        bpm: { type: "number" },
        keyscale: { type: "string" },
        duration: { type: "number" },
        steps: { type: "number" },
        sampler: { type: "string" },
        count: { type: "number", minimum: 1, maximum: 8 },
      },
      required: ["caption"],
    },
  },
  {
    name: "queue_list",
    description: "List all queued, active, and completed sequential render jobs.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "vault_list",
    description: "List saved recipes in the Studio Prompt Vault.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "vault_save",
    description: "Save a new recipe to the Studio Prompt Vault.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        style: { type: "string" },
        caption: { type: "string" },
        lyrics: { type: "string" },
      },
      required: ["name", "caption"],
    },
  },
  {
    name: "sound_analysis",
    description:
      "Run offline MixLens-style sound diagnostics (LUFS, True Peak, 6-band frequency & Side/Mid width, Richness/Mastering indices, Places to check timestamps).",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        force: { type: "boolean" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "sound_compare",
    description: "Compare 2-6 library sessions across frequency, stereo width, and loudness dynamics.",
    inputSchema: {
      type: "object",
      properties: {
        session_ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 6 },
      },
      required: ["session_ids"],
    },
  },
  {
    name: "stems_split",
    description: "Separate a session into 4-stem (htdemucs) or 6-stem (htdemucs_6s) WAVs.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        model: { type: "string", enum: ["htdemucs", "htdemucs_6s"] },
      },
      required: ["session_id"],
    },
  },
  {
    name: "daw_pack_export",
    description: "Export a Steinberg Cubase DAW Pack (FullMix FLAC/WAV, Stems, MIDI, MusicXML, ABC, lyrics).",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        title: { type: "string" },
        split_if_missing: { type: "boolean" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "vibe_pack_export",
    description: "Export a LoRA training Vibe Pack triplet (.flac + .lyrics.txt + .abc + .json).",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        pack_name: { type: "string" },
        title: { type: "string" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "matchering_master",
    description: "Master a session against a reference session or local reference audio file using Matchering.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        reference_session_id: { type: "string" },
        reference_path: { type: "string" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "video_export",
    description: "Render a visualizer MP4 music video with optional Faster-Whisper word-level karaoke lyrics.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        aspect: { type: "string", enum: ["16:9", "9:16", "1:1"] },
        visualizer: { type: "string", enum: ["spectrum", "ring", "waveform", "sleeve"] },
        burn_karaoke: { type: "boolean" },
      },
      required: ["session_id"],
    },
  },
];

export function createMcpRouter(ctx: McpContext): {
  router: Router;
  getActivity: () => McpActivityEntry[];
} {
  const router = express.Router();
  router.use(express.json({ limit: "4mb" }));
  const activity: McpActivityEntry[] = [];

  const record = (method: string, ok: boolean, summary: string, tool?: string) => {
    const entry: McpActivityEntry = { ts: Date.now(), method, tool, ok, summary };
    activity.push(entry);
    if (activity.length > 100) activity.shift();
    ctx.onActivity?.(entry);
  };

  async function callTool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    switch (name) {
      case "studio_status":
        return await ctx.getHealth();
      case "sessions_list": {
        const sp = new URLSearchParams();
        if (args.q) sp.set("q", String(args.q));
        if (args.sort) sp.set("sort", String(args.sort));
        if (args.workspace) sp.set("workspace", String(args.workspace));
        const res = await fetch(`${ctx.daemonUrl}/api/sessions?${sp.toString()}`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`Daemon HTTP ${res.status}`);
        return await res.json();
      }
      case "session_get": {
        const sid = String(args.session_id || "");
        const [detailRes, replay] = await Promise.all([
          fetch(`${ctx.daemonUrl}/api/sessions/${encodeURIComponent(sid)}`, {
            signal: AbortSignal.timeout(10_000),
          }),
          ctx.inspectReplay(sid).catch(() => null),
        ]);
        if (!detailRes.ok) throw new Error(`Session ${sid} HTTP ${detailRes.status}`);
        const detail = (await detailRes.json()) as Record<string, unknown>;
        return { ...detail, replay };
      }
      case "song_create": {
        const res = await fetch(`http://127.0.0.1:${ctx.port}/api/sessions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            caption: String(args.caption || ""),
            lyrics: String(args.lyrics ?? ""),
            bpm: args.bpm ?? null,
            keyscale: args.keyscale ?? null,
            timesignature: args.timesignature ?? null,
            duration: args.duration ?? null,
            seed: args.seed ?? -1,
            sampler: args.sampler ?? "ab3",
            steps: args.steps ?? 32,
            redo: args.redo ?? 16,
            streaming: args.streaming ?? true,
            cfg_scale: 1.0,
          }),
          signal: AbortSignal.timeout(15_000),
        });
        const data = (await res.json()) as Record<string, unknown>;
        if (!res.ok) throw new Error(String(data.error || `HTTP ${res.status}`));
        return data;
      }
      case "song_replay":
        return await ctx.runReplay(String(args.session_id || ""), args);
      case "queue_enqueue":
        return await ctx.enqueueQueue(args, Number(args.count ?? 1));
      case "queue_list":
        return { jobs: ctx.listQueue() };
      case "vault_list": {
        const res = await fetch(`${ctx.daemonUrl}/api/prompts`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`Prompts HTTP ${res.status}`);
        return await res.json();
      }
      case "vault_save": {
        const res = await fetch(`${ctx.daemonUrl}/api/prompts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "save",
            name: String(args.name || "MCP Prompt"),
            style: String(args.style || "Custom"),
            language: "en",
            caption: String(args.caption || ""),
            lyrics: String(args.lyrics ?? ""),
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`Prompt save HTTP ${res.status}`);
        return await res.json();
      }
      case "sound_analysis":
        return await ctx.analyzeSound(String(args.session_id || ""), Boolean(args.force));
      case "sound_compare":
        return await ctx.compareSound(
          Array.isArray(args.session_ids) ? args.session_ids.map(String) : []
        );
      case "stems_split":
        return await ctx.splitStems(
          String(args.session_id || ""),
          (args.model as "htdemucs" | "htdemucs_6s") || "htdemucs"
        );
      case "daw_pack_export":
        return await ctx.exportDawPack(String(args.session_id || ""), {
          title: args.title,
          splitIfMissing: args.split_if_missing,
        });
      case "vibe_pack_export":
        return await ctx.exportVibePack(String(args.session_id || ""), {
          packName: args.pack_name,
          title: args.title,
        });
      case "matchering_master":
        return await ctx.runMatchering(String(args.session_id || ""), {
          referenceSessionId: args.reference_session_id,
          referencePath: args.reference_path,
        });
      case "video_export":
        return await ctx.exportVideo(String(args.session_id || ""), {
          aspect: args.aspect,
          visualizer: args.visualizer,
          burnKaraoke: args.burn_karaoke,
        });
      default:
        throw new Error(`Unknown MCP tool: ${name}`);
    }
  }

  // Streamable HTTP / JSON-RPC 2.0 endpoint
  router.post("/", async (req, res) => {
    const msg = req.body as {
      jsonrpc?: string;
      id?: string | number | null;
      method?: string;
      params?: Record<string, unknown>;
    };
    const id = msg?.id ?? null;
    const method = msg?.method || "";

    try {
      if (method === "initialize") {
        record("initialize", true, "MCP client initialized");
        return res.json({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: "ace-flash-studio", version: "1.1.0" },
          },
        });
      }
      if (method === "notifications/initialized" || method === "ping") {
        return res.json({ jsonrpc: "2.0", id, result: {} });
      }
      if (method === "tools/list") {
        return res.json({
          jsonrpc: "2.0",
          id,
          result: { tools: MCP_TOOLS },
        });
      }
      if (method === "resources/list") {
        return res.json({
          jsonrpc: "2.0",
          id,
          result: {
            resources: [
              {
                uri: "studio://skill",
                name: "ACE Flash Studio MCP Guide",
                mimeType: "text/markdown",
              },
            ],
          },
        });
      }
      if (method === "resources/read") {
        const uri = String(msg.params?.uri || "");
        if (uri !== "studio://skill") {
          return res.status(404).json({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown resource ${uri}` },
          });
        }
        return res.json({
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri: "studio://skill",
                mimeType: "text/markdown",
                text: [
                  "# ACE Flash Studio MCP",
                  `Endpoint: http://127.0.0.1:${ctx.port}/mcp`,
                  "Start with `studio_status`, browse with `sessions_list` / `vault_list`, create with `song_create` or `queue_enqueue`, re-render exact tokens with `song_replay`, inspect QA via `sound_analysis` / `sound_compare`, and export via `daw_pack_export`, `vibe_pack_export`, `matchering_master`, or `video_export`.",
                ].join("\n\n"),
              },
            ],
          },
        });
      }
      if (method === "tools/call") {
        const toolName = String(msg.params?.name || "");
        const toolArgs = (msg.params?.arguments as Record<string, unknown>) || {};
        try {
          const out = await callTool(toolName, toolArgs);
          record("tools/call", true, `${toolName} ok`, toolName);
          return res.json({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
            },
          });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          record("tools/call", false, `${toolName} error: ${errMsg}`, toolName);
          return res.json({
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: errMsg }],
            },
          });
        }
      }

      return res.status(400).json({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    } catch (err) {
      return res.status(500).json({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      });
    }
  });

  // Discovery endpoint for human inspection
  router.get("/", (_req, res) => {
    res.json({
      name: "ace-flash-studio",
      protocol: "mcp-http-jsonrpc",
      endpoint: `http://127.0.0.1:${ctx.port}/mcp`,
      toolsCount: MCP_TOOLS.length,
      tools: MCP_TOOLS.map((t) => t.name),
    });
  });

  return { router, getActivity: () => [...activity] };
}
