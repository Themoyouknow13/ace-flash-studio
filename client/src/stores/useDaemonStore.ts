import { create } from "zustand";
import { aceClient, type BridgeHealth } from "../api/aceClient.ts";
import { useSessionStore } from "./useSessionStore.ts";
import type { AceInfo, DaemonPrefs, GpuSnapshot, McpActivityEntry, QueueJob } from "./types.ts";

export interface DaemonLogEntry {
  ts: number;
  stream: "stdout" | "stderr" | "system";
  line: string;
}

interface DaemonStore {
  bridgeOnline: boolean;
  engineError: string | null;
  info: AceInfo | null;
  health: BridgeHealth | null;
  gpu: GpuSnapshot | null;
  logs: DaemonLogEntry[];
  taskLogs: { task: string; lines: string[]; running: boolean; exitCode?: number } | null;
  wsConnected: boolean;
  prefs: DaemonPrefs;
  sheetsageStatus: { ready: boolean; folder?: string; device?: string; error?: string } | null;
  queueJobs: QueueJob[];
  mcpActivity: McpActivityEntry[];
  stemProgress: { sessionId: string; model: string; stage: string; pct: number; message: string } | null;
  vocalRescueProgress: {
    sessionId: string;
    mode: string;
    stage: string;
    pct: number;
    message: string;
  } | null;
  loopDepth: 1 | 2 | 3;

  initWs: () => void;
  refreshInfo: () => Promise<void>;
  startEngine: (override?: Partial<DaemonPrefs>) => Promise<void>;
  stopEngine: () => Promise<void>;
  restartEngine: (override?: Partial<DaemonPrefs>) => Promise<void>;
  setLoopDepth: (depth: 1 | 2 | 3) => Promise<void>;
  setPrefs: (patch: Partial<DaemonPrefs>) => void;
  refreshSheetSage: () => Promise<void>;
  triggerInstallSheetSage: () => Promise<void>;
  triggerInstallStems: () => Promise<void>;
  triggerInstallVocalRescue: () => Promise<void>;
  triggerDownloadInt8: () => Promise<void>;
  refreshQueue: () => Promise<void>;
}

let wsInstance: WebSocket | null = null;
let pollTimer: number | null = null;

/** Strips vendor prefixes so long GPU model strings fit compact studio badges cleanly. */
export function formatShortGpuName(name?: string | null): string {
  if (!name || !name.trim()) return "LOCAL GPU";
  return (
    name
      .trim()
      .replace(/^(?:AMD\s+Radeon\s+|NVIDIA\s+GeForce\s+|NVIDIA\s+)/i, "")
      .trim() || "LOCAL GPU"
  );
}

function formatBridgeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("Failed to fetch")) {
    return "Studio Bridge is offline — relaunch ACE Flash Studio from the Desktop shortcut.";
  }
  return msg;
}

export const useDaemonStore = create<DaemonStore>((set, get) => ({
  bridgeOnline: true,
  engineError: null,
  info: null,
  health: null,
  gpu: null,
  logs: [],
  taskLogs: null,
  wsConnected: false,
  prefs: {
    bits: 4,
    loopDepth: 2,
    lowVram: true,
    staged: false,
    decoderHalf: true,
    compile: false,
  },
  sheetsageStatus: null,
  queueJobs: [],
  mcpActivity: [],
  stemProgress: null,
  vocalRescueProgress: null,
  loopDepth: 2,

  initWs: () => {
    if (wsInstance && wsInstance.readyState <= WebSocket.OPEN) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/studio-ws`);
    wsInstance = ws;

    ws.onopen = () => set({ wsConnected: true });
    ws.onclose = () => {
      set({ wsConnected: false });
      wsInstance = null;
      setTimeout(() => get().initWs(), 2500);
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "gpu") {
          set({ gpu: msg.data });
        } else if (msg.type === "daemon_logs_init") {
          set({ logs: msg.logs || [] });
        } else if (msg.type === "daemon_log") {
          set((s) => ({
            logs: [...s.logs.slice(-300), { ts: msg.ts, stream: msg.stream, line: msg.line }],
          }));
        } else if (msg.type === "queue_init" || msg.type === "queue_update") {
          set({ queueJobs: Array.isArray(msg.jobs) ? msg.jobs : [] });
        } else if (msg.type === "stem_progress") {
          set({
            stemProgress: {
              sessionId: msg.sessionId,
              model: msg.model,
              stage: msg.stage,
              pct: msg.pct,
              message: msg.message,
            },
          });
          if (msg.stage === "done") {
            window.setTimeout(() => {
              set((s) =>
                s.stemProgress?.sessionId === msg.sessionId ? { stemProgress: null } : {}
              );
            }, 2500);
          }
        } else if (msg.type === "vocal_rescue_progress") {
          set({
            vocalRescueProgress: {
              sessionId: msg.sessionId,
              mode: msg.mode,
              stage: msg.stage,
              pct: msg.pct,
              message: msg.message,
            },
          });
          if (msg.stage === "done") {
            window.setTimeout(() => {
              set((s) =>
                s.vocalRescueProgress?.sessionId === msg.sessionId
                  ? { vocalRescueProgress: null }
                  : {}
              );
            }, 2800);
          }
        } else if (msg.type === "library_changed") {
          const sess = useSessionStore.getState();
          void sess.refreshLibrary();
          void sess.refreshPrompts();
        } else if (msg.type === "mcp_activity" && msg.entry) {
          set((s) => ({ mcpActivity: [...s.mcpActivity.slice(-49), msg.entry as McpActivityEntry] }));
        } else if (msg.type === "task_log") {
          set((s) => {
            const prev = s.taskLogs && s.taskLogs.task === msg.task ? s.taskLogs.lines : [];
            return {
              taskLogs: {
                task: msg.task,
                lines: [...prev.slice(-150), msg.line],
                running: !msg.done,
                exitCode: msg.exitCode,
              },
            };
          });
          if (msg.done) {
            if (msg.task === "sheetsage2") void get().refreshSheetSage();
            void get().refreshInfo();
          }
        }
      } catch {
        // ignore malformed ws message
      }
    };

    if (!pollTimer) {
      void get().refreshInfo();
      pollTimer = window.setInterval(() => {
        void get().refreshInfo();
      }, 2000);
    }
  },

  refreshInfo: async () => {
    try {
      const health = await aceClient.getBridgeHealth();
      set((s) => ({
        bridgeOnline: true,
        engineError: null,
        health,
        gpu: s.gpu ?? health.gpu,
        prefs: health.daemon.prefs ?? s.prefs,
      }));
    } catch {
      set({
        bridgeOnline: false,
        health: null,
        gpu: null,
        info: {
          readiness: "offline",
          busy: false,
          current: null,
          running: [],
          queued: [],
          lm_backend: "nanovllm",
          flash_precision: "4-bit",
          audio_backend: "pytorch",
          audio_device: "cuda",
          can_initialize: false,
        },
      });
      return;
    }

    try {
      const info = await aceClient.getInfo();
      set((s) => ({
        info,
        loopDepth: info.loop_depth ?? s.loopDepth,
      }));
      if (info.readiness === "ready" && !get().sheetsageStatus) {
        void get().refreshSheetSage();
      }
    } catch {
      set({
        info: {
          readiness: "offline",
          busy: false,
          current: null,
          running: [],
          queued: [],
          lm_backend: "nanovllm",
          flash_precision: "4-bit",
          audio_backend: "pytorch",
          audio_device: "cuda",
          can_initialize: false,
        },
      });
    }
  },

  setPrefs: (patch) => set((s) => ({ prefs: { ...s.prefs, ...patch } })),

  startEngine: async (override) => {
    const next = { ...get().prefs, ...(override || {}) };
    set({ prefs: next, engineError: null });
    try {
      await aceClient.startDaemon(next);
      await get().refreshInfo();
    } catch (err) {
      set({ engineError: formatBridgeError(err) });
    }
  },

  stopEngine: async () => {
    set({ engineError: null });
    try {
      await aceClient.stopDaemon();
      await get().refreshInfo();
    } catch (err) {
      set({ engineError: formatBridgeError(err) });
    }
  },

  restartEngine: async (override) => {
    const next = { ...get().prefs, ...(override || {}) };
    set({ prefs: next, engineError: null });
    try {
      await aceClient.restartDaemon(next);
      await get().refreshInfo();
    } catch (err) {
      set({ engineError: formatBridgeError(err) });
    }
  },

  setLoopDepth: async (depth) => {
    set((s) => ({ loopDepth: depth, prefs: { ...s.prefs, loopDepth: depth } }));
    try {
      await aceClient.postSettings({ launch: { mode: "auto", loop_depth: depth } });
      await get().refreshInfo();
    } catch {
      // ignore if daemon offline
    }
  },

  refreshSheetSage: async () => {
    try {
      const st = await aceClient.getCoverStatus();
      set({ sheetsageStatus: st });
    } catch {
      // ignore
    }
  },

  triggerInstallSheetSage: async () => {
    set({
      taskLogs: {
        task: "sheetsage2",
        lines: ["Starting SheetSage2 + MERT-v2-FullSong installation..."],
        running: true,
      },
    });
    await aceClient.installSheetSage2();
  },

  triggerInstallStems: async () => {
    set({
      taskLogs: {
        task: "stems",
        lines: ["Installing local Demucs CPU stem splitter..."],
        running: true,
      },
    });
    await aceClient.installStems();
  },

  triggerInstallVocalRescue: async () => {
    set({
      taskLogs: {
        task: "vocal-rescue",
        lines: ["Installing 4-Tier Vocal Rescue (BS-RoFormer + MelBand De-Reverb + Apollo + Seed-VC)..."],
        running: true,
      },
    });
    await aceClient.installVocalRescue();
  },

  triggerDownloadInt8: async () => {
    set({
      taskLogs: {
        task: "download-int8",
        lines: ["Downloading ACE Music v1 Flash lm-int8 weights..."],
        running: true,
      },
    });
    await aceClient.downloadInt8Model();
  },

  refreshQueue: async () => {
    try {
      const res = await aceClient.listQueue();
      set({ queueJobs: res.jobs || [] });
    } catch {
      // ignore
    }
  },
}));
