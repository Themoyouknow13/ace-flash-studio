import { create } from "zustand";
import { aceClient, type CreateSessionInput } from "../api/aceClient.ts";
import { audioEngine, type DeckId } from "../audio/masteringChain.ts";
import { computeLevelMatchGain } from "../audio/offlineBounce.ts";
import { useAudioStore } from "./useAudioStore.ts";
import type {
  AceSessionDetail,
  AceSessionSummary,
  ExamplePrompt,
  PipelineTelemetry,
  Playlist,
  PromptMeta,
  SavedPrompt,
  SessionEvent,
  Workspace,
} from "./types.ts";

export const MAX_PCM_SLICE_FRAMES = 1_152_000; // 24s per request (< 32s daemon cap)

export interface ForkEdge {
  sourceId: string;
  cutSeconds?: number;
}

export interface LineageNode {
  session: AceSessionSummary;
  cutSeconds?: number;
  children: LineageNode[];
}

export function buildLineageTree(
  sessions: AceSessionSummary[],
  forkMap: Record<string, ForkEdge>
): LineageNode[] {
  const byId = new Map<string, LineageNode>();
  for (const s of sessions) {
    byId.set(s.id, { session: s, cutSeconds: forkMap[s.id]?.cutSeconds, children: [] });
  }
  const roots: LineageNode[] = [];
  for (const s of sessions) {
    const node = byId.get(s.id)!;
    const edge = forkMap[s.id];
    const parent = edge?.sourceId ? byId.get(edge.sourceId) : undefined;
    if (parent && parent !== node) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

export function computeSliceRanges(fromFrame: number, toFrame: number): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let cursor = Math.max(0, Math.floor(fromFrame));
  const target = Math.max(cursor, Math.floor(toFrame));
  while (cursor < target) {
    const end = Math.min(target, cursor + MAX_PCM_SLICE_FRAMES);
    ranges.push({ start: cursor, end });
    cursor = end;
  }
  return ranges;
}

function computePeaks(samples: Float32Array): number[] {
  const peaks: number[] = [];
  for (let i = 0; i < samples.length; i += 960) {
    let p = 0;
    const end = Math.min(i + 960, samples.length);
    for (let j = i; j < end; j++) {
      const a = Math.abs(samples[j]);
      if (a > p) p = a;
    }
    peaks.push(p);
  }
  return peaks;
}

function createEmptyPipeline(): PipelineTelemetry {
  return {
    abcText: "",
    abcFinal: false,
    abcBars: 0,
    lmStage: "idle",
    lmTokens: 0,
    lmTokPerSec: 0,
    musicTokens: 0,
    musicTokPerSec: 0,
    ditWindows: 0,
    activeDitWindow: null,
    decodedEndFrame: 0,
    ditLastSec: 0,
    decoderLastSec: 0,
    ttfaSec: null,
    elapsedSec: 0,
  };
}

interface SessionStore {
  sessions: AceSessionSummary[];
  workspaces: Workspace[];
  playlists: Playlist[];
  examples: ExamplePrompt[];
  savedPrompts: SavedPrompt[];
  activeWorkspace: string;
  activePlaylist: string;
  searchQuery: string;
  sortBy: "newest" | "oldest" | "liked";

  activeId: string | null;
  compareId: string | null;
  compareLabel: string | null;
  activeDetail: AceSessionDetail | null;
  pipeline: PipelineTelemetry;
  forkMap: Record<string, ForkEdge>;
  promptMeta: Record<string, PromptMeta>;
  hiddenTakeIds: string[];
  showHiddenTakes: boolean;
  lastError: string | null;
  generating: boolean;

  // Score override when user edits ABC in Score workspace
  editedAbc: string;
  setEditedAbc: (abc: string) => void;

  loadInitialData: () => Promise<void>;
  refreshLibrary: () => Promise<void>;
  refreshPrompts: () => Promise<void>;
  setFilter: (patch: {
    activeWorkspace?: string;
    activePlaylist?: string;
    searchQuery?: string;
    sortBy?: "newest" | "oldest" | "liked";
  }) => void;

  selectTakeA: (id: string, autoPlay?: boolean) => Promise<void>;
  selectTakeB: (id: string | null) => Promise<void>;
  loadAudioUrlToDeckB: (url: string, label: string) => Promise<void>;
  generateSong: (input: CreateSessionInput) => Promise<string[]>;
  forkRetake: (sourceId: string, opts: { seconds?: number; abc_prefix?: string; seed?: number }) => Promise<string>;
  pauseGeneration: () => Promise<void>;
  resumeGeneration: () => Promise<void>;
  stopGeneration: () => Promise<void>;
  rateSong: (id: string, rating: -1 | 0 | 1) => Promise<void>;
  renameSong: (id: string, title: string) => Promise<void>;
  savePrompt: (caption: string, lyrics: string, name?: string, meta?: PromptMeta, style?: string) => Promise<void>;
  updatePrompt: (
    id: string,
    patch: { name?: string; caption?: string; lyrics?: string; style?: string },
    meta?: PromptMeta
  ) => Promise<void>;
  deletePrompt: (id: string) => Promise<void>;
  hideTake: (id: string) => Promise<void>;
  unhideAllTakes: () => Promise<void>;
  hideFailedTakes: () => Promise<void>;
  setShowHiddenTakes: (show: boolean) => void;
  createWorkspace: (name: string) => Promise<void>;
  createPlaylist: (name: string) => Promise<void>;
  toggleSongInPlaylist: (playlistId: string, songId: string, add: boolean) => Promise<void>;
}

let pollHandle: number | null = null;
let lastSeq = 0;
let pcmFrontierA = 0;
let fetchingPcmA = false;
let pendingEndFrameA = 0;
let autoStartedPlayback = false;
let lmStageStartMap: Record<string, number> = {};
let activeRunGenerationToken = 0;
let deckARms = 0;
let deckBRms = 0;

function computeChunksRms(chunks: Array<{ samples: Float32Array }>): number {
  let sum = 0;
  let cnt = 0;
  for (const c of chunks) {
    const arr = c.samples;
    for (let i = 0; i < arr.length; i += 8) {
      const s = arr[i];
      sum += s * s;
      cnt++;
    }
  }
  return cnt > 0 ? Math.sqrt(sum / cnt) : 0;
}

async function drainDeckAPcm(sessionId: string, mix: "preview" | "track", token: number) {
  if (fetchingPcmA) return;
  fetchingPcmA = true;
  try {
    while (pcmFrontierA < pendingEndFrameA && token === activeRunGenerationToken) {
      const sliceEnd = Math.min(pendingEndFrameA, pcmFrontierA + MAX_PCM_SLICE_FRAMES);
      const samples = await aceClient.getPcmSlice(sessionId, pcmFrontierA, sliceEnd, mix);
      if (token !== activeRunGenerationToken) return;
      const newPeaks = computePeaks(samples);
      useAudioStore.setState((s) => ({ peaksA: [...s.peaksA, ...newPeaks] }));
      audioEngine.appendChunk("A", { start: pcmFrontierA, end: sliceEnd, samples });
      pcmFrontierA = sliceEnd;
      if (!autoStartedPlayback && mix === "preview" && pcmFrontierA >= 48000 * 8) {
        autoStartedPlayback = true;
        void audioEngine.setPlaying(true);
      }
    }
  } catch (err) {
    console.warn("PCM drain warning:", err);
  } finally {
    fetchingPcmA = false;
  }
}

async function drainAllEvents(
  sessionId: string,
  token?: number
): Promise<{ events: SessionEvent[]; status: string; lastSeq: number } | null> {
  const events: SessionEvent[] = [];
  const seenSeqs = new Set<number>();
  let status = "unknown";
  let since = 0;
  let lastSeq = 0;
  for (let pageIdx = 0; pageIdx < 256; pageIdx++) {
    const res = await aceClient.getEvents(sessionId, since);
    if (token !== undefined && token !== activeRunGenerationToken) return null;
    status = res.status;
    if (res.events.length === 0) break;
    for (const ev of res.events) {
      if (!seenSeqs.has(ev.seq)) {
        seenSeqs.add(ev.seq);
        events.push(ev);
      }
    }
    const tailSeq = res.events[res.events.length - 1].seq;
    lastSeq = Math.max(lastSeq, tailSeq);
    if (res.events.length < 256 || (pageIdx > 0 && tailSeq <= since)) {
      break;
    }
    since = tailSeq;
  }
  return { events, status, lastSeq };
}

async function loadFullRecordingToDeck(
  deck: DeckId,
  sessionId: string,
  token?: number,
  preloaded?: { totalFrames: number; status: string }
) {
  let totalFrames = preloaded?.totalFrames ?? 0;
  let status = preloaded?.status ?? "";
  if (!preloaded) {
    const eventsRes = await drainAllEvents(sessionId, token);
    if (!eventsRes) return;
    status = eventsRes.status;
    for (const ev of eventsRes.events) {
      if (ev.event === "audio" && typeof ev.end === "number") {
        totalFrames = Math.max(totalFrames, ev.end);
      }
    }
  }
  if (totalFrames <= 0) return;

  const ranges = computeSliceRanges(0, totalFrames);
  const chunks = [];
  const allPeaks: number[] = [];
  const mix = status === "complete" || status === "stopped" ? "track" : "preview";

  for (const r of ranges) {
    const samples = await aceClient.getPcmSlice(sessionId, r.start, r.end, mix);
    if (token !== undefined && token !== activeRunGenerationToken) return;
    allPeaks.push(...computePeaks(samples));
    chunks.push({ start: r.start, end: r.end, samples });
  }

  // Compute RMS BEFORE replaceRecording transfers sample ArrayBuffers to the AudioWorklet
  const rms = computeChunksRms(chunks);
  if (deck === "A") deckARms = rms;
  else deckBRms = rms;
  if (deckARms > 1e-5 && deckBRms > 1e-5) {
    const matchGain = Math.max(0.25, Math.min(4.0, Math.round((deckARms / deckBRms) * 1000) / 1000));
    useAudioStore.getState().setDeckBMatchGain(matchGain);
  } else {
    void computeLevelMatchGain;
  }

  audioEngine.replaceRecording(deck, chunks);
  if (status === "complete" || status === "stopped") {
    audioEngine.markEnded(deck);
  }
  if (deck === "A") {
    pcmFrontierA = totalFrames;
    pendingEndFrameA = totalFrames;
    useAudioStore.setState({ peaksA: allPeaks, frontierASec: totalFrames / 48000 });
  } else {
    useAudioStore.setState({ peaksB: allPeaks, frontierBSec: totalFrames / 48000 });
  }
}

function applyEventsToPipeline(
  events: SessionEvent[],
  current: PipelineTelemetry,
  forkMap: Record<string, ForkEdge>,
  sessionId: string
): { pipeline: PipelineTelemetry; forkMap: Record<string, ForkEdge>; audioEnd: number; terminalStatus: string | null; errMsg: string | null } {
  const next = { ...current };
  let nextForks = forkMap;
  let audioEnd = 0;
  let terminalStatus: string | null = null;
  let errMsg: string | null = null;

  for (const ev of events) {
    if (typeof ev.elapsed === "number") next.elapsedSec = ev.elapsed;

    if (ev.event === "metadata" && ev.metadata) {
      next.plan = ev.metadata;
    } else if (ev.event === "abc" || ev.event === "abc_final") {
      if (typeof ev.text === "string") {
        next.abcText = ev.text;
        next.abcBars = (ev.text.match(/\|/g) || []).length;
      }
      if (ev.event === "abc_final") next.abcFinal = true;
    } else if (ev.event === "lm_progress") {
      const stage = ev.stage ?? "plan";
      next.lmStage = stage;
      const tokens = ev.tokens ?? 0;
      const sec = ev.seconds ?? 0;
      if (stage === "music") {
        next.musicTokens = tokens;
        if (sec > 0.05) next.musicTokPerSec = Math.round((tokens / sec) * 10) / 10;
      } else {
        next.lmTokens = tokens;
        if (sec > 0.05) next.lmTokPerSec = Math.round((tokens / sec) * 10) / 10;
      }
      if (typeof ev.elapsed === "number" && lmStageStartMap[stage] === undefined) {
        lmStageStartMap[stage] = ev.elapsed;
      }
    } else if (ev.event === "stage_end") {
      if ((ev.stage === "plan" || ev.stage === "abc") && ev.tokens && ev.seconds && ev.seconds > 0) {
        next.lmTokens = ev.tokens;
        next.lmTokPerSec = Math.round((ev.tokens / ev.seconds) * 10) / 10;
      }
      if (ev.stage === "music") {
        next.lmStage = "done";
        if (ev.tokens && ev.seconds && ev.seconds > 0) {
          next.musicTokens = ev.tokens;
          next.musicTokPerSec = Math.round((ev.tokens / ev.seconds) * 10) / 10;
        }
      }
    } else if (ev.event === "dit") {
      next.ditWindows += 1;
      next.activeDitWindow = { startFrame: ev.start ?? 0, endFrame: ev.end ?? 0 };
      if (typeof ev.seconds === "number") next.ditLastSec = ev.seconds;
    } else if (ev.event === "decoder") {
      next.decodedEndFrame = Math.max(next.decodedEndFrame, ev.end ?? 0);
      if (typeof ev.seconds === "number") next.decoderLastSec = ev.seconds;
    } else if (ev.event === "first_pcm") {
      if (next.ttfaSec === null && typeof ev.elapsed === "number") {
        next.ttfaSec = Math.round(ev.elapsed * 10) / 10;
      }
    } else if (ev.event === "audio") {
      if (typeof ev.end === "number") audioEnd = Math.max(audioEnd, ev.end);
      if (next.ttfaSec === null && typeof ev.elapsed === "number") {
        next.ttfaSec = Math.round(ev.elapsed * 10) / 10;
      }
    } else if (ev.event === "fork" && ev.source) {
      const cutSec = ev.seconds ?? ev.cut_seconds;
      next.forkSource = ev.source;
      next.forkCutSec = cutSec;
      nextForks = {
        ...nextForks,
        [sessionId]: { sourceId: ev.source, cutSeconds: cutSec },
      };
    } else if (ev.event === "error") {
      errMsg = ev.message || "Generation failed";
    } else if (ev.event === "status" && ev.status) {
      if (["complete", "stopped", "failed", "paused"].includes(ev.status)) {
        terminalStatus = ev.status;
      }
    }
  }

  return { pipeline: next, forkMap: nextForks, audioEnd, terminalStatus, errMsg };
}

export const useSessionStore = create<SessionStore>((set, get) => ({
  sessions: [],
  workspaces: [{ id: "default", name: "Default" }],
  playlists: [],
  examples: [],
  savedPrompts: [],
  activeWorkspace: "all",
  activePlaylist: "",
  searchQuery: "",
  sortBy: "newest",

  activeId: null,
  compareId: null,
  compareLabel: null,
  activeDetail: null,
  pipeline: createEmptyPipeline(),
  forkMap: {},
  promptMeta: {},
  hiddenTakeIds: [],
  showHiddenTakes: false,
  lastError: null,
  generating: false,

  editedAbc: "",
  setEditedAbc: (editedAbc) => set({ editedAbc }),

  loadInitialData: async () => {
    try {
      const [lib, examples, prompts, studioState] = await Promise.all([
        aceClient.getLibrary().catch(() => ({ workspaces: [{ id: "default", name: "Default" }], playlists: [] })),
        aceClient.getExamples().catch(() => []),
        aceClient.getPrompts().catch(() => ({ prompts: [] })),
        aceClient.getStudioState().catch(() => null),
      ]);
      set({
        workspaces: lib.workspaces || [{ id: "default", name: "Default" }],
        playlists: lib.playlists || [],
        examples: Array.isArray(examples) ? examples : [],
        savedPrompts: prompts.prompts || [],
        promptMeta: studioState?.promptMeta ?? {},
        hiddenTakeIds: studioState?.hiddenTakeIds ?? [],
      });
      await get().refreshLibrary();
      // Hydrate fork lineage for existing takes (lightweight peek)
      const list = get().sessions.slice(0, 30);
      const forks: Record<string, ForkEdge> = { ...get().forkMap };
      await Promise.all(
        list.map(async (s) => {
          try {
            const ev = await aceClient.getEvents(s.id, 0);
            const f = ev.events.find((e) => e.event === "fork");
            if (f && f.source) {
              forks[s.id] = { sourceId: f.source, cutSeconds: f.seconds ?? f.cut_seconds };
            }
          } catch {
            // ignore
          }
        })
      );
      set({ forkMap: forks });
    } catch {
      // ignore if daemon still warming
    }
  },

  refreshLibrary: async () => {
    try {
      const { searchQuery, sortBy, activeWorkspace, activePlaylist } = get();
      const [res, lib] = await Promise.all([
        aceClient.listSessions({
          q: searchQuery || undefined,
          sort: sortBy,
          workspace: activeWorkspace,
          playlist: activePlaylist || undefined,
        }),
        aceClient.getLibrary().catch(() => null),
      ]);
      set((s) => ({
        sessions: res.sessions || [],
        workspaces: lib?.workspaces || s.workspaces,
        playlists: lib?.playlists || s.playlists,
      }));
    } catch {
      // daemon offline
    }
  },

  refreshPrompts: async () => {
    try {
      const res = await aceClient.getPrompts();
      set({ savedPrompts: res.prompts || [] });
    } catch {
      // ignore
    }
  },

  setFilter: (patch) => {
    set(patch);
    void get().refreshLibrary();
  },

  selectTakeA: async (id, autoPlay = false) => {
    if (pollHandle) {
      clearInterval(pollHandle);
      pollHandle = null;
    }
    activeRunGenerationToken++;
    const myToken = activeRunGenerationToken;

    lastSeq = 0;
    pcmFrontierA = 0;
    pendingEndFrameA = 0;
    fetchingPcmA = false;
    autoStartedPlayback = false;
    lmStageStartMap = {};

    audioEngine.resetDeck("A");
    useAudioStore.setState({ peaksA: [], positionSec: 0, frontierASec: 0 });

    set({
      activeId: id,
      pipeline: createEmptyPipeline(),
      lastError: null,
      editedAbc: "",
    });

    try {
      const detail = await aceClient.getSession(id);
      if (myToken !== activeRunGenerationToken) return;
      const isRunning = ["created", "queued", "running", "pausing"].includes(detail.status);
      set({ activeDetail: detail, generating: isRunning });

      // Drain all persisted events across 256-event pages
      const evRes = await drainAllEvents(id, myToken);
      if (!evRes) return;
      lastSeq = evRes.lastSeq;
      const applied = applyEventsToPipeline(
        evRes.events,
        createEmptyPipeline(),
        get().forkMap,
        id
      );
      set({
        pipeline: applied.pipeline,
        forkMap: applied.forkMap,
        editedAbc: applied.pipeline.abcText,
        lastError: applied.errMsg,
      });

      if (!isRunning) {
        if (applied.audioEnd > 0) {
          await loadFullRecordingToDeck("A", id, myToken, {
            totalFrames: applied.audioEnd,
            status: evRes.status,
          });
          if (autoPlay && myToken === activeRunGenerationToken) {
            await audioEngine.setPlaying(true);
          }
        }
        return;
      }

      // Live streaming poll loop
      if (applied.audioEnd > 0) {
        pendingEndFrameA = applied.audioEnd;
        void drainDeckAPcm(id, "preview", myToken);
      }

      pollHandle = window.setInterval(async () => {
        if (myToken !== activeRunGenerationToken) return;
        try {
          const page = await aceClient.getEvents(id, lastSeq);
          if (myToken !== activeRunGenerationToken) return;
          if (page.events.length > 0) {
            lastSeq = page.events[page.events.length - 1].seq;
            const res = applyEventsToPipeline(
              page.events,
              get().pipeline,
              get().forkMap,
              id
            );
            set((s) => ({
              pipeline: res.pipeline,
              forkMap: res.forkMap,
              editedAbc: res.pipeline.abcText || s.editedAbc,
              lastError: res.errMsg ?? s.lastError,
            }));
            if (res.audioEnd > pendingEndFrameA) {
              pendingEndFrameA = res.audioEnd;
              void drainDeckAPcm(id, "preview", myToken);
            }
          }

          if (["complete", "stopped", "failed", "paused"].includes(page.status)) {
            if (pollHandle) {
              clearInterval(pollHandle);
              pollHandle = null;
            }
            set({ generating: false });
            const latestDetail = await aceClient.getSession(id).catch(() => null);
            if (latestDetail && myToken === activeRunGenerationToken) {
              set({ activeDetail: latestDetail });
            }
            if (page.status === "complete" || page.status === "stopped") {
              // Atomic swap to loudness-normalized mix=track
              await loadFullRecordingToDeck("A", id, myToken);
            }
            await get().refreshLibrary();
          }
        } catch {
          // transient poll failure
        }
      }, 280);
    } catch (err) {
      set({
        lastError: err instanceof Error ? err.message : String(err),
        generating: false,
      });
    }
  },

  selectTakeB: async (id) => {
    audioEngine.resetDeck("B");
    if (!id) {
      deckBRms = 0;
      useAudioStore.setState({ peaksB: [], frontierBSec: 0, deckBMatchGain: 1.0 });
      audioEngine.setDeckBGain(1.0);
      useAudioStore.getState().setCrossfade(0);
      set({ compareId: null, compareLabel: null });
      return;
    }
    set({ compareId: id, compareLabel: null });
    await loadFullRecordingToDeck("B", id);
  },

  loadAudioUrlToDeckB: async (url, label) => {
    const ctx = await audioEngine.ensureInitialized();
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed loading Deck B audio (${res.status})`);
    const ab = await res.arrayBuffer();
    const decoded = await ctx.decodeAudioData(ab);

    let buffer48 = decoded;
    if (decoded.sampleRate !== 48000 || decoded.numberOfChannels < 2) {
      const targetFrames = Math.max(1, Math.round(decoded.duration * 48000));
      const offline = new OfflineAudioContext(2, targetFrames, 48000);
      const src = offline.createBufferSource();
      src.buffer = decoded;
      src.connect(offline.destination);
      src.start(0);
      buffer48 = await offline.startRendering();
    }

    const chL = buffer48.getChannelData(0);
    const chR = buffer48.numberOfChannels > 1 ? buffer48.getChannelData(1) : chL;
    const totalFrames = buffer48.length;
    const chunks: Array<{ start: number; end: number; samples: Float32Array }> = [];
    const allPeaks: number[] = [];

    let cursor = 0;
    while (cursor < totalFrames) {
      const end = Math.min(totalFrames, cursor + MAX_PCM_SLICE_FRAMES);
      const frames = end - cursor;
      const interleaved = new Float32Array(frames * 2);
      for (let i = 0; i < frames; i++) {
        interleaved[i * 2] = chL[cursor + i];
        interleaved[i * 2 + 1] = chR[cursor + i];
      }
      allPeaks.push(...computePeaks(interleaved));
      chunks.push({ start: cursor, end, samples: interleaved });
      cursor = end;
    }

    const rms = computeChunksRms(chunks);
    deckBRms = rms;
    if (deckARms > 1e-5 && deckBRms > 1e-5) {
      const matchGain = Math.max(
        0.25,
        Math.min(4.0, Math.round((deckARms / deckBRms) * 1000) / 1000)
      );
      useAudioStore.getState().setDeckBMatchGain(matchGain);
    }

    audioEngine.resetDeck("B");
    audioEngine.replaceRecording("B", chunks);
    audioEngine.markEnded("B");
    useAudioStore.setState({ peaksB: allPeaks, frontierBSec: totalFrames / 48000 });
    set({ compareId: "custom-deck-b", compareLabel: label });
    useAudioStore.getState().setCrossfade(1);
  },

  generateSong: async (input) => {
    set({ lastError: null });
    try {
      const reply = await aceClient.createSession(input);
      await get().refreshLibrary();
      await get().selectTakeA(reply.id, true);
      return reply.batch || [reply.id];
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const friendly = raw.includes("Failed to fetch")
        ? "Studio Bridge disconnected — relaunch ACE Flash Studio from the Desktop shortcut."
        : raw;
      set({ lastError: friendly });
      throw err;
    }
  },

  forkRetake: async (sourceId, opts) => {
    set({ lastError: null });
    const seed =
      opts.seed !== undefined && opts.seed >= 0
        ? opts.seed
        : Math.floor(Math.random() * 2_000_000_000);
    // Load parent onto Deck B automatically so user can A/B compare right away!
    if (get().compareId !== sourceId) {
      void get().selectTakeB(sourceId);
    }
    try {
      const forked = await aceClient.retakeSession(sourceId, { ...opts, seed });
      set((s) => ({
        forkMap: {
          ...s.forkMap,
          [forked.id]: { sourceId, cutSeconds: opts.seconds },
        },
      }));
      await get().refreshLibrary();
      await get().selectTakeA(forked.id, true);
      return forked.id;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ lastError: msg });
      throw err;
    }
  },

  pauseGeneration: async () => {
    const id = get().activeId;
    if (!id) return;
    await aceClient.pauseSession(id);
  },

  resumeGeneration: async () => {
    const id = get().activeId;
    if (!id) return;
    await aceClient.resumeSession(id);
    await get().selectTakeA(id, false);
  },

  stopGeneration: async () => {
    const id = get().activeId;
    if (!id) return;
    await aceClient.stopSession(id);
  },

  rateSong: async (id, rating) => {
    await aceClient.updateSongMeta(id, { rating });
    await get().refreshLibrary();
    if (get().activeId === id && get().activeDetail) {
      set((s) =>
        s.activeDetail
          ? { activeDetail: { ...s.activeDetail, song: { ...s.activeDetail.song, rating } } }
          : {}
      );
    }
  },

  renameSong: async (id, title) => {
    await aceClient.updateSongMeta(id, { title });
    await get().refreshLibrary();
    if (get().activeId === id && get().activeDetail) {
      set((s) =>
        s.activeDetail
          ? { activeDetail: { ...s.activeDetail, song: { ...s.activeDetail.song, title } } }
          : {}
      );
    }
  },

  savePrompt: async (caption, lyrics, name, meta, style) => {
    const cleanName = (name || caption.slice(0, 40)).trim();
    const reply = await aceClient.mutatePrompts({
      action: "save",
      name: cleanName,
      caption,
      lyrics,
      language: "en",
      style: style || meta?.category || "",
    });
    const res = await aceClient.getPrompts();
    const prompts = res.prompts || [];
    set({ savedPrompts: prompts });

    if (meta) {
      const savedId =
        reply.id ||
        prompts.find((p) => p.name === cleanName && p.caption === caption)?.id ||
        prompts[0]?.id;
      if (savedId) {
        const nextMeta = { ...get().promptMeta, [savedId]: meta };
        set({ promptMeta: nextMeta });
        await aceClient.saveStudioState({ promptMeta: nextMeta }).catch(() => {});
      }
    }
  },

  updatePrompt: async (id, patch, meta) => {
    await aceClient.mutatePrompts({
      action: "update",
      id,
      ...patch,
    });
    const res = await aceClient.getPrompts();
    set({ savedPrompts: res.prompts || [] });
    if (meta) {
      const nextMeta = { ...get().promptMeta, [id]: meta };
      set({ promptMeta: nextMeta });
      await aceClient.saveStudioState({ promptMeta: nextMeta }).catch(() => {});
    }
  },

  deletePrompt: async (id) => {
    await aceClient.mutatePrompts({ action: "delete", id });
    const res = await aceClient.getPrompts();
    const nextMeta = { ...get().promptMeta };
    delete nextMeta[id];
    set({ savedPrompts: res.prompts || [], promptMeta: nextMeta });
    await aceClient.saveStudioState({ promptMeta: nextMeta }).catch(() => {});
  },

  hideTake: async (id) => {
    const current = get().hiddenTakeIds;
    const next = current.includes(id)
      ? current.filter((x) => x !== id)
      : [...current, id];
    set({ hiddenTakeIds: next });
    await aceClient.saveStudioState({ hiddenTakeIds: next }).catch(() => {});
  },

  unhideAllTakes: async () => {
    set({ hiddenTakeIds: [] });
    await aceClient.saveStudioState({ hiddenTakeIds: [] }).catch(() => {});
  },

  hideFailedTakes: async () => {
    const failedIds = get()
      .sessions.filter((s) => s.status === "failed")
      .map((s) => s.id);
    const merged = Array.from(new Set([...get().hiddenTakeIds, ...failedIds]));
    set({ hiddenTakeIds: merged });
    await aceClient.saveStudioState({ hiddenTakeIds: merged }).catch(() => {});
  },

  setShowHiddenTakes: (showHiddenTakes) => set({ showHiddenTakes }),

  createWorkspace: async (name) => {
    const res = await aceClient.mutateLibrary({ action: "create_workspace", name });
    set({ workspaces: res.workspaces, playlists: res.playlists });
  },

  createPlaylist: async (name) => {
    const res = await aceClient.mutateLibrary({ action: "create_playlist", name });
    set({ workspaces: res.workspaces, playlists: res.playlists });
  },

  toggleSongInPlaylist: async (playlistId, songId, add) => {
    const res = await aceClient.mutateLibrary({
      action: add ? "add_song" : "remove_song",
      id: playlistId,
      song: songId,
    });
    set({ workspaces: res.workspaces, playlists: res.playlists });
  },
}));
