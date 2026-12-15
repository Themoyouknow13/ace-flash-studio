import type {
  AceInfo,
  AceSessionDetail,
  AceSessionSummary,
  DaemonPrefs,
  ExamplePrompt,
  GpuSnapshot,
  Playlist,
  QueueJob,
  QueueJobSpec,
  SamplingConfig,
  SavedPrompt,
  SeedVcOptions,
  SessionEvent,
  StemInfo,
  StemModel,
  StudioState,
  VocalRescueOptions,
  VocalRescueState,
  VoiceRefInfo,
  Workspace,
} from "../stores/types.ts";

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }
  if (!res.ok) {
    const msg =
      typeof data === "object" && data && "error" in data
        ? String((data as { error: unknown }).error)
        : `HTTP ${res.status}`;
    const err = new Error(msg) as Error & { status?: number; payload?: unknown };
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data as T;
}

export interface CreateSessionInput {
  caption: string;
  lyrics?: string;
  duration?: number | null;
  max_duration?: number | null;
  seed?: number;
  abc?: boolean;
  music?: boolean;
  score?: string;
  bpm?: number | null;
  keyscale?: string | null;
  timesignature?: string | null;
  streaming?: boolean;
  batch?: number;
  concurrency?: number;
  workspace?: string;
  sampling?: Partial<SamplingConfig>;
  sampler?: string;
  steps?: number;
  cfg_scale?: number;
  redo?: number;
  score_batch?: number;
}

export interface BridgeHealth {
  bridge: "ok";
  wsClients?: number;
  shuttingDown?: boolean;
  daemon: {
    mode: "stopped" | "starting" | "managed" | "attached";
    reachable: boolean;
    pid: number | null;
    prefs: DaemonPrefs | null;
    paths: Record<string, string>;
  };
  installed: {
    aceExeExists: boolean;
    rocmPythonExists: boolean;
    modelsComplete: boolean;
    hasInt4: boolean;
    hasInt8: boolean;
    sheetsageReady: boolean;
    stemsReady: boolean;
    vocalRescueReady?: boolean;
    seedVcReady?: boolean;
    hasMsvc?: boolean;
  };
  stems?: {
    ready: boolean;
    stemsDir: string;
    activeSessionId: string | null;
  };
  vocalRescue?: {
    ready: boolean;
    seedVcReady: boolean;
    vocalRescueDir: string;
    activeJob: { sessionId: string; mode: string } | null;
  };
  queueCount?: number;
  gpu: GpuSnapshot | null;
}

export const aceClient = {
  // ---- Daemon State ----
  getInfo: () => reqJson<AceInfo>("/api/info"),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getStartup: () => reqJson<any>("/api/startup"),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getLaunch: () => reqJson<any>("/api/launch"),
  getSettings: () => reqJson<{ models: string; audio: string }>("/api/settings"),
  postSettings: (body: Record<string, unknown>) =>
    reqJson<{ restarting?: boolean }>("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  // ---- Sessions ----
  listSessions: (params?: {
    q?: string;
    sort?: "newest" | "oldest" | "liked";
    offset?: number;
    workspace?: string;
    playlist?: string;
  }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set("q", params.q);
    if (params?.sort) sp.set("sort", params.sort);
    if (params?.offset) sp.set("offset", String(params.offset));
    if (params?.workspace && params.workspace !== "all") sp.set("workspace", params.workspace);
    if (params?.playlist) sp.set("playlist", params.playlist);
    return reqJson<{ sessions: AceSessionSummary[]; more: boolean }>(
      `/api/sessions?${sp.toString()}`
    );
  },

  createSession: (body: CreateSessionInput) =>
    reqJson<{
      id: string;
      status: string;
      options: AceSessionDetail["options"];
      song: AceSessionDetail["song"];
      batch: string[];
    }>("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  getSession: (id: string) =>
    reqJson<AceSessionDetail>(`/api/sessions/${encodeURIComponent(id)}`),

  getEvents: (id: string, since = 0) =>
    reqJson<{ events: SessionEvent[]; status: string }>(
      `/api/sessions/${encodeURIComponent(id)}/events?since=${since}`
    ),

  getPcmSlice: async (
    id: string,
    start: number,
    end: number,
    mix: "preview" | "track" = "preview"
  ): Promise<Float32Array> => {
    const res = await fetch(
      `/api/sessions/${encodeURIComponent(id)}/pcm?start=${start}&end=${end}&mix=${mix}`
    );
    if (!res.ok) throw new Error(`PCM fetch failed (${res.status})`);
    const ab = await res.arrayBuffer();
    return new Float32Array(ab);
  },

  pauseSession: (id: string) =>
    reqJson<AceSessionDetail>(`/api/sessions/${encodeURIComponent(id)}/pause`, {
      method: "POST",
      body: "{}",
    }),

  resumeSession: (id: string) =>
    reqJson<AceSessionDetail>(`/api/sessions/${encodeURIComponent(id)}/resume`, {
      method: "POST",
      body: "{}",
    }),

  stopSession: (id: string) =>
    reqJson<AceSessionDetail>(`/api/sessions/${encodeURIComponent(id)}/stop`, {
      method: "POST",
      body: "{}",
    }),

  retakeSession: (
    id: string,
    body: { seconds?: number; abc_prefix?: string; seed?: number }
  ) =>
    reqJson<AceSessionDetail>(`/api/sessions/${encodeURIComponent(id)}/retake`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  getOrTranscribeScore: (id: string) =>
    reqJson<{ abc: string; source: "song" | "sheetsage2"; seconds: number }>(
      `/api/sessions/${encodeURIComponent(id)}/score`,
      { method: "POST", body: "{}" }
    ),

  updateSongMeta: (
    id: string,
    body: {
      title?: string;
      rating?: -1 | 0 | 1;
      workspace?: string;
      caption?: string;
      lyrics?: string;
    }
  ) =>
    reqJson<AceSessionDetail["song"]>(`/api/sessions/${encodeURIComponent(id)}/song`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  // ---- Cover / Library / Prompts ----
  getCoverStatus: () =>
    reqJson<{ ready: boolean; folder?: string; device?: string; error?: string }>("/api/cover"),

  setupCoverFolder: (folder: string) =>
    reqJson<{ ready: boolean; folder?: string; device?: string; error?: string }>(
      "/api/cover/setup",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folder }),
      }
    ),

  uploadAudio: async (file: File, workspace = "default"): Promise<{ id: string }> => {
    const res = await fetch("/api/library/upload", {
      method: "POST",
      headers: {
        "X-Filename": encodeURIComponent(file.name),
        "X-Workspace": encodeURIComponent(workspace),
      },
      body: file,
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(txt || `Upload failed (${res.status})`);
    }
    return (await res.json()) as { id: string };
  },

  getLibrary: () =>
    reqJson<{ workspaces: Workspace[]; playlists: Playlist[] }>("/api/library"),

  mutateLibrary: (body: { action: string; id?: string; name?: string; song?: string }) =>
    reqJson<{ workspaces: Workspace[]; playlists: Playlist[] }>("/api/library", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  getExamples: () => reqJson<ExamplePrompt[]>("/examples.json"),

  getPrompts: () => reqJson<{ prompts: SavedPrompt[] }>("/api/prompts"),

  mutatePrompts: (body: {
    action: "save" | "update" | "delete";
    id?: string;
    name?: string;
    caption?: string;
    lyrics?: string;
    language?: string;
    style?: string;
  }) =>
    reqJson<{ prompts?: SavedPrompt[] } & Partial<SavedPrompt>>("/api/prompts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  // ---- Benchmark Profiler ----
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getProfileOptions: () => reqJson<any>("/api/profile/options"),
  startProfile: (body: Record<string, unknown> = {}) =>
    reqJson<{ id: string }>("/api/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getProfile: (id?: string, compare?: string) => {
    const sp = new URLSearchParams();
    if (id) sp.set("id", id);
    if (compare) sp.set("compare", compare);
    const qs = sp.toString();
    return reqJson<any>(qs ? `/api/profile?${qs}` : "/api/profile");
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getProfileHistory: () => reqJson<any>("/api/profile/history"),
  stopProfile: (id: string) =>
    reqJson<unknown>("/api/profile/stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    }),

  // ---- Studio Bridge Control Plane ----
  getBridgeHealth: () => reqJson<BridgeHealth>("/studio-api/health"),
  startDaemon: (prefs?: Partial<DaemonPrefs>) =>
    reqJson<unknown>("/studio-api/daemon/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(prefs || {}),
    }),
  stopDaemon: () =>
    reqJson<unknown>("/studio-api/daemon/stop", { method: "POST", body: "{}" }),
  restartDaemon: (prefs?: Partial<DaemonPrefs>) =>
    reqJson<unknown>("/studio-api/daemon/restart", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(prefs || {}),
    }),
  getStudioState: () => reqJson<StudioState>("/studio-api/state"),
  saveStudioState: (patch: Partial<StudioState>) =>
    reqJson<StudioState>("/studio-api/state", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
  installSheetSage2: () =>
    reqJson<{ accepted: boolean }>("/studio-api/sheetsage2/install", { method: "POST" }),
  downloadInt8Model: () =>
    reqJson<{ accepted: boolean }>("/studio-api/models/download-int8", { method: "POST" }),

  // ---- Stems, Cover Transcription, DAW/Vibe Packs, Queue ----
  getStemsStatus: () =>
    reqJson<{ ready: boolean; stemsDir: string; activeSessionId: string | null }>(
      "/studio-api/stems/status"
    ),
  installStems: () =>
    reqJson<{ accepted: boolean }>("/studio-api/stems/install", { method: "POST" }),
  getSessionStems: (sessionId: string) =>
    reqJson<{ sessionId: string; models: Partial<Record<StemModel, StemInfo[]>> }>(
      `/studio-api/stems/${encodeURIComponent(sessionId)}`
    ),
  splitStems: (sessionId: string, model: StemModel = "htdemucs") =>
    reqJson<{ sessionId: string; model: StemModel; stems: StemInfo[] }>(
      `/studio-api/stems/${encodeURIComponent(sessionId)}/split`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model }),
      }
    ),

  transcribeCoverAdvanced: (body: {
    sessionId: string;
    melodyOnly?: boolean;
    startSec?: number | null;
    endSec?: number | null;
  }) =>
    reqJson<{
      abc: string;
      source: "song" | "sheetsage2";
      seconds: number;
      melodyOnly?: boolean;
      warnings?: string[];
    }>("/studio-api/cover/transcribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  exportDawPack: (
    sessionId: string,
    body: {
      title?: string;
      bpm?: number | string | null;
      keyscale?: string | null;
      timesignature?: string | number | null;
      caption?: string;
      lyrics?: string;
      abc?: string;
      midiBase64?: string;
      musicXml?: string;
      splitIfMissing?: boolean;
      stemModel?: StemModel;
    }
  ) =>
    reqJson<{ ok: boolean; folderPath: string; files: string[] }>(
      `/studio-api/daw-pack/${encodeURIComponent(sessionId)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),

  exportVibePack: (
    sessionId: string,
    body: {
      packName?: string;
      title?: string;
      abc?: string;
      bpm?: number | string | null;
      keyscale?: string | null;
      timesignature?: string | number | null;
      seed?: number | null;
      caption?: string;
      lyrics?: string;
    }
  ) =>
    reqJson<{ ok: boolean; folderPath: string; files: string[] }>(
      `/studio-api/vibe-pack/${encodeURIComponent(sessionId)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),

  openFolder: (folderPath: string) =>
    reqJson<{ ok: boolean }>("/studio-api/open-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folderPath }),
    }),

  listQueue: () => reqJson<{ jobs: QueueJob[] }>("/studio-api/queue"),
  enqueueQueue: (spec: QueueJobSpec, count = 1) =>
    reqJson<{ created: QueueJob[]; jobs: QueueJob[] }>("/studio-api/queue/enqueue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spec, count }),
    }),
  removeQueueJob: (jobId: string) =>
    reqJson<{ jobs: QueueJob[] }>(`/studio-api/queue/${encodeURIComponent(jobId)}`, {
      method: "DELETE",
    }),
  clearQueue: () =>
    reqJson<{ jobs: QueueJob[] }>("/studio-api/queue/clear", { method: "POST", body: "{}" }),

  // ---- 4-Tier Studio Vocal Rescue & Seed-VC ----
  installVocalRescue: () =>
    reqJson<{ accepted: boolean }>("/studio-api/vocal-rescue/install", { method: "POST" }),
  getSessionRescue: (sessionId: string) =>
    reqJson<VocalRescueState>(`/studio-api/vocal-rescue/${encodeURIComponent(sessionId)}`),
  runVocalRescue: (sessionId: string, body: VocalRescueOptions) =>
    reqJson<VocalRescueState>(
      `/studio-api/vocal-rescue/${encodeURIComponent(sessionId)}/run`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
  runSeedVc: (sessionId: string, body: SeedVcOptions) =>
    reqJson<VocalRescueState>(
      `/studio-api/vocal-rescue/${encodeURIComponent(sessionId)}/seedvc`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
  exportVocalRescue: (sessionId: string, body: { sourceFile?: string; title?: string }) =>
    reqJson<{ ok: boolean; folderPath: string; files: string[] }>(
      `/studio-api/vocal-rescue/${encodeURIComponent(sessionId)}/export`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
  listVoiceRefs: () => reqJson<{ refs: VoiceRefInfo[] }>("/studio-api/vocal-rescue/voice-refs"),
  uploadVoiceRef: async (file: File): Promise<VoiceRefInfo> => {
    const res = await fetch("/studio-api/vocal-rescue/voice-refs", {
      method: "POST",
      headers: {
        "X-Filename": encodeURIComponent(file.name),
      },
      body: file,
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(txt || `Voice ref upload failed (${res.status})`);
    }
    return (await res.json()) as VoiceRefInfo;
  },
  deleteVoiceRef: (fileName: string) =>
    reqJson<{ refs: VoiceRefInfo[] }>(
      `/studio-api/vocal-rescue/voice-refs/${encodeURIComponent(fileName)}`,
      { method: "DELETE" }
    ),

  encodeMasteredFlac: async (wavBlob: Blob, filename?: string): Promise<Blob> => {
    const headers: Record<string, string> = { "Content-Type": "audio/wav" };
    if (filename) headers["X-Filename"] = encodeURIComponent(filename);
    const res = await fetch("/studio-api/master/flac", {
      method: "POST",
      headers,
      body: wavBlob,
    });
    if (!res.ok) {
      const text = await res.text();
      let msg = `Mastered FLAC encoding failed (HTTP ${res.status})`;
      if (text) {
        try {
          const parsed = JSON.parse(text) as { error?: unknown };
          if (parsed.error) msg = String(parsed.error);
        } catch {
          msg = text;
        }
      }
      throw new Error(msg);
    }
    return await res.blob();
  },
};
