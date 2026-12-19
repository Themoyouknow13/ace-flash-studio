import React, { useEffect, useMemo, useRef, useState } from "react";
import abcjs from "abcjs";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Circle,
  Download,
  Eraser,
  GitBranch,
  Keyboard,
  MousePointer2,
  Pencil,
  Play,
  Sparkles,
  Square,
  Upload,
} from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { polySynth, ScorePlaybackScheduler, type SynthPatch } from "../audio/polySynth.ts";
import {
  deleteNoteInAbc,
  extractAbcPrefixThroughBar,
  insertNoteInAbc,
  midiToNoteName,
  parseAbcScore,
  transposeAbc,
  updateNoteDurationInAbc,
  updateNotePitchInAbc,
  type ParsedNote,
} from "../music/abcModel.ts";
import {
  downloadBlob,
  encodeMusicXml,
  encodeStandardMidi,
  encodeTimedEventsMidi,
  exportAbcBlob,
} from "../music/scoreExporters.ts";
import { importMidiToAbc, importMusicXmlToAbc } from "../music/scoreImporters.ts";
import { useAudioStore } from "../stores/useAudioStore.ts";
import { useComposerStore } from "../stores/useComposerStore.ts";
import { useMidiStore } from "../stores/useMidiStore.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";
import type { TimedTranscriptionEvents } from "../stores/types.ts";
import { SongbookView } from "./SongbookView.tsx";
import type { StudioTab } from "./TopBar.tsx";

const DEFAULT_SAMPLE_ABC = `X:1
T:Studio Sketch in C
M:4/4
L:1/8
Q:1/4=108
K:C
"Cmaj7"E2 G2 B2 c2 | "Am7"A2 E2 c2 B2 | "Fmaj7"A2 F2 C2 A2 | "G7"G2 B2 d4 |]`;

const QWERTY_MAP: Record<string, number> = {
  z: 48,
  s: 49,
  x: 50,
  d: 51,
  c: 52,
  v: 53,
  g: 54,
  b: 55,
  h: 56,
  n: 57,
  j: 58,
  m: 59,
  q: 60,
  "2": 61,
  w: 62,
  "3": 63,
  e: 64,
  r: 65,
  "5": 66,
  t: 67,
  "6": 68,
  y: 69,
  "7": 70,
  u: 71,
  i: 72,
};

interface ScoreMidiWorkspaceProps {
  onSelectTab: (tab: StudioTab) => void;
}

export const ScoreMidiWorkspace: React.FC<ScoreMidiWorkspaceProps> = ({ onSelectTab }) => {
  const editedAbc = useSessionStore((s) => s.editedAbc);
  const pipelineAbc = useSessionStore((s) => s.pipeline.abcText);
  const activeId = useSessionStore((s) => s.activeId);
  const activeDetail = useSessionStore((s) => s.activeDetail);
  const setEditedAbc = useSessionStore((s) => s.setEditedAbc);
  const forkRetake = useSessionStore((s) => s.forkRetake);

  const setReferenceScore = useComposerStore((s) => s.setReferenceScore);
  const generateSong = useSessionStore((s) => s.generateSong);
  const composerCaption = useComposerStore((s) => s.caption);
  const composerLyrics = useComposerStore((s) => s.lyrics);

  // Shared Audio <-> MIDI Timeline Sync
  const playbackState = useAudioStore((s) => s.playbackState);
  const positionSec = useAudioStore((s) => s.positionSec);
  const frontierASec = useAudioStore((s) => s.frontierASec);
  const peaksA = useAudioStore((s) => s.peaksA);
  const midiSyncMode = useAudioStore((s) => s.midiSyncMode);
  const midiSyncOffsetMs = useAudioStore((s) => s.midiSyncOffsetMs);
  const toggleAudioPlay = useAudioStore((s) => s.togglePlay);
  const seekAudio = useAudioStore((s) => s.seek);
  const setMidiSyncMode = useAudioStore((s) => s.setMidiSyncMode);
  const setMidiSyncOffsetMs = useAudioStore((s) => s.setMidiSyncOffsetMs);

  const devices = useMidiStore((s) => s.devices);
  const outputs = useMidiStore((s) => s.outputs);
  const selectedOutputId = useMidiStore((s) => s.selectedOutputId);
  const midiOutChannel = useMidiStore((s) => s.midiOutChannel);
  const muteLocalWhenMidiOut = useMidiStore((s) => s.muteLocalWhenMidiOut);
  const padTransportMode = useMidiStore((s) => s.padTransportMode);
  const activeNotes = useMidiStore((s) => s.activeNotes);
  const patch = useMidiStore((s) => s.patch);
  const recording = useMidiStore((s) => s.recording);
  const metronomeOn = useMidiStore((s) => s.metronomeOn);
  const sketchBpm = useMidiStore((s) => s.sketchBpm);
  const sketchTimeSig = useMidiStore((s) => s.sketchTimeSig);
  const quantizeDiv = useMidiStore((s) => s.quantizeDiv);
  const setPatch = useMidiStore((s) => s.setPatch);
  const setSelectedOutputId = useMidiStore((s) => s.setSelectedOutputId);
  const setMidiOutChannel = useMidiStore((s) => s.setMidiOutChannel);
  const setMuteLocalWhenMidiOut = useMidiStore((s) => s.setMuteLocalWhenMidiOut);
  const togglePadTransportMode = useMidiStore((s) => s.togglePadTransportMode);
  const triggerExternalNoteForDuration = useMidiStore((s) => s.triggerExternalNoteForDuration);
  const allExternalNotesOff = useMidiStore((s) => s.allExternalNotesOff);
  const pressNote = useMidiStore((s) => s.pressNote);
  const releaseNote = useMidiStore((s) => s.releaseNote);
  const startSketchRecording = useMidiStore((s) => s.startSketchRecording);
  const stopSketchRecording = useMidiStore((s) => s.stopSketchRecording);
  const setMidiField = useMidiStore((s) => s.setField);

  const [localAbc, setLocalAbc] = useState<string>(editedAbc || pipelineAbc || DEFAULT_SAMPLE_ABC);
  const [viewMode, setViewMode] = useState<"split" | "sheet" | "roll" | "songbook" | "raw">("split");
  const [rollTool, setRollTool] = useState<"select" | "draw" | "erase">("select");
  const [drawUnits, setDrawUnits] = useState<number>(1);
  const [scorePlaying, setScorePlaying] = useState(false);
  const [scoreCursorSec, setScoreCursorSec] = useState(0);
  const [selectedNote, setSelectedNote] = useState<ParsedNote | null>(null);
  const [selectedBar, setSelectedBar] = useState<number>(2);
  const [importError, setImportError] = useState<string | null>(null);
  const [timedEvents, setTimedEvents] = useState<TimedTranscriptionEvents | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const sheetRef = useRef<HTMLDivElement | null>(null);
  const rollRef = useRef<HTMLCanvasElement | null>(null);
  const rollWrapRef = useRef<HTMLDivElement | null>(null);
  const waveRef = useRef<HTMLCanvasElement | null>(null);
  const waveWrapRef = useRef<HTMLDivElement | null>(null);
  const velRef = useRef<HTMLCanvasElement | null>(null);
  const velWrapRef = useRef<HTMLDivElement | null>(null);
  const schedulerRef = useRef<ScorePlaybackScheduler>(new ScorePlaybackScheduler());
  const prevAudioCursorRef = useRef<number>(0);

  // Reset per-take interactive selection and score synth when switching sessions
  useEffect(() => {
    setSelectedNote(null);
    schedulerRef.current.stop();
    setScorePlaying(false);
    setScoreCursorSec(0);
  }, [activeId]);

  // Sync incoming generated ABC unless user already edited
  useEffect(() => {
    const incoming = editedAbc || pipelineAbc;
    if (incoming) {
      if (incoming !== localAbc) {
        setLocalAbc(incoming);
      }
      return;
    }
    if (activeId && activeDetail?.id === activeId) {
      if (localAbc !== "") {
        setLocalAbc("");
      }
    } else if (!activeId && !localAbc) {
      setLocalAbc(DEFAULT_SAMPLE_ABC);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, activeDetail?.id, pipelineAbc, editedAbc]);

  // Load cached timed SheetSage2 annotations if present
  useEffect(() => {
    if (!activeId) {
      setTimedEvents(null);
      return;
    }
    void aceClient
      .getTimedScore(activeId)
      .then((res) => setTimedEvents(res.timedEvents ?? null))
      .catch(() => setTimedEvents(null));
  }, [activeId]);

  const parsed = useMemo(() => parseAbcScore(localAbc, true), [localAbc]);

  const effectiveCursorSec = useMemo(() => {
    if (midiSyncMode === "midi") return scoreCursorSec;
    return Math.max(0, positionSec + midiSyncOffsetMs / 1000);
  }, [midiSyncMode, scoreCursorSec, positionSec, midiSyncOffsetMs]);

  const audioIsPlaying = playbackState === "playing" || playbackState === "buffering";

  // Trigger MIDI notes synchronized to Audio playback when midiSyncMode === "both"
  useEffect(() => {
    if (midiSyncMode !== "both" || !audioIsPlaying || !parsed?.notes.length) {
      prevAudioCursorRef.current = effectiveCursorSec;
      return;
    }
    const prev = prevAudioCursorRef.current;
    const cur = effectiveCursorSec;
    if (cur > prev && cur - prev < 0.25) {
      for (const n of parsed.notes) {
        if (n.startSec >= prev && n.startSec < cur) {
          if (selectedOutputId) {
            triggerExternalNoteForDuration(n.midi, 0.78, n.durationSec);
          }
          if (!selectedOutputId || !muteLocalWhenMidiOut) {
            void polySynth.playToneForDuration(n.midi, Math.max(0.08, n.durationSec), 0.72);
          }
        }
      }
    }
    prevAudioCursorRef.current = cur;
  }, [
    midiSyncMode,
    audioIsPlaying,
    effectiveCursorSec,
    parsed,
    selectedOutputId,
    muteLocalWhenMidiOut,
    triggerExternalNoteForDuration,
  ]);

  // Render abcjs sheet music SVG
  useEffect(() => {
    if (!sheetRef.current) return;
    if (!localAbc.trim()) {
      sheetRef.current.innerHTML = "";
      return;
    }
    try {
      abcjs.renderAbc(sheetRef.current, localAbc, {
        responsive: "resize",
        add_classes: true,
        staffwidth: 820,
      });
    } catch {
      // ignore partial abc syntax while user types
    }
  }, [localAbc, viewMode]);

  const totalRollSec = Math.max(
    parsed?.totalSeconds || 0,
    midiSyncMode !== "midi" ? frontierASec : 0,
    4
  );

  // Render Aligned Audio Waveform Strip
  useEffect(() => {
    const canvas = waveRef.current;
    const host = waveWrapRef.current || canvas?.parentElement;
    if (!canvas || !host) return;
    const draw = () => {
      const cw = host.clientWidth;
      const ch = host.clientHeight;
      if (cw <= 0 || ch <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.min(8192, Math.max(200, Math.round(cw * dpr)));
      const h = Math.min(512, Math.max(36, Math.round(ch * dpr)));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = "#080A0F";
      ctx.fillRect(0, 0, w, h);

      if (peaksA.length > 0 && frontierASec > 0) {
        const audioSpanRatio = Math.min(1, frontierASec / totalRollSec);
        const drawW = w * audioSpanRatio;
        ctx.fillStyle = "#2EE6A655";
        const midY = h / 2;
        for (let i = 0; i < peaksA.length; i++) {
          const x = (i / peaksA.length) * drawW;
          const barH = Math.max(2 * dpr, peaksA[i] * (h - 6 * dpr));
          ctx.fillRect(x, midY - barH / 2, Math.max(1, drawW / peaksA.length), barH);
        }
      } else {
        ctx.fillStyle = "#475569";
        ctx.font = `${9 * dpr}px "JetBrains Mono", monospace`;
        ctx.fillText("Load or render a track on Deck A to align audio waveform with Piano Roll", 8 * dpr, h / 2 + 3 * dpr);
      }

      const cx = (effectiveCursorSec / totalRollSec) * w;
      ctx.strokeStyle = "#F59E0B";
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, h);
      ctx.stroke();
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(host);
    return () => ro.disconnect();
  }, [peaksA, frontierASec, totalRollSec, effectiveCursorSec, viewMode]);

  // Render Piano Roll Canvas + Velocity/Duration Lane
  useEffect(() => {
    const canvas = rollRef.current;
    const host = rollWrapRef.current || canvas?.parentElement;
    if (!canvas || !host) return;
    const velHost = velWrapRef.current || velRef.current?.parentElement || null;
    const draw = () => {
      const cw = host.clientWidth;
      const ch = host.clientHeight;
      if (cw <= 0 || ch <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.min(8192, Math.max(200, Math.round(cw * dpr)));
      const h = Math.min(4096, Math.max(140, Math.round(ch * dpr)));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);

      ctx.fillStyle = "#090B10";
      ctx.fillRect(0, 0, w, h);

      const minMidi = 48;
      const maxMidi = 84;
      const pitchSpan = maxMidi - minMidi + 1;
      const topLaneH = 26 * dpr; // Bar ruler + Chord pill lane
      const gridH = h - topLaneH;
      const rowH = gridH / pitchSpan;
      const pxPerSec = w / totalRollSec;

      // Top lane background
      ctx.fillStyle = "#0D1119";
      ctx.fillRect(0, 0, w, topLaneH);

      // Pitch grid rows (black keys shaded)
      for (let m = minMidi; m <= maxMidi; m++) {
        const row = maxMidi - m;
        const y = topLaneH + row * rowH;
        const pc = m % 12;
        const isBlack = [1, 3, 6, 8, 10].includes(pc);
        ctx.fillStyle = isBlack ? "#0C0F16" : "#10141D";
        ctx.fillRect(0, y, w, rowH);
        if (pc === 0) {
          ctx.strokeStyle = "#1E2736";
          ctx.lineWidth = dpr;
          ctx.beginPath();
          ctx.moveTo(0, y + rowH);
          ctx.lineTo(w, y + rowH);
          ctx.stroke();
        }
      }

      // Bar lines & Bar Ruler
      const voice0 = parsed?.voices[0];
      if (voice0) {
        for (const bar of voice0.bars) {
          const bx = bar.endSec * pxPerSec;
          ctx.strokeStyle = bar.index === selectedBar ? "#F45D48" : "#222C3D";
          ctx.lineWidth = (bar.index === selectedBar ? 2 : 1) * dpr;
          ctx.beginPath();
          ctx.moveTo(bx, 0);
          ctx.lineTo(bx, h);
          ctx.stroke();
          ctx.fillStyle = "#8A96AA";
          ctx.font = `${9 * dpr}px "JetBrains Mono", monospace`;
          ctx.fillText(String(bar.index), bar.startSec * pxPerSec + 4 * dpr, 10 * dpr);
        }
      }

      // Chord Pills Lane
      const chordsToDraw =
        timedEvents?.chords?.length && midiSyncMode !== "midi"
          ? timedEvents.chords.map((c) => ({ text: c.label, startSec: c.startSec }))
          : parsed?.chords || [];
      for (const ch of chordsToDraw) {
        const cx = ch.startSec * pxPerSec + 2 * dpr;
        ctx.fillStyle = "#A78BFA28";
        ctx.fillRect(cx, 12 * dpr, Math.max(24 * dpr, ch.text.length * 7 * dpr), 12 * dpr);
        ctx.fillStyle = "#C4B5FD";
        ctx.font = `600 ${9 * dpr}px "JetBrains Mono", monospace`;
        ctx.fillText(ch.text, cx + 3 * dpr, 21 * dpr);
      }

      if (parsed) {
        const voiceColors = ["#2EE6A6", "#F59E0B", "#A78BFA"];
        for (const n of parsed.notes) {
          if (n.midi < minMidi || n.midi > maxMidi) continue;
          const x = n.startSec * pxPerSec;
          const nw = Math.max(4 * dpr, n.durationSec * pxPerSec - 1 * dpr);
          const y = topLaneH + (maxMidi - n.midi) * rowH;
          const isSel = selectedNote?.id === n.id;
          ctx.fillStyle = isSel ? "#FFFFFF" : voiceColors[n.voice % voiceColors.length];
          ctx.fillRect(x, y + 1, nw, Math.max(3, rowH - 2));
        }
      }

      // Unified Playback Cursor
      if (scorePlaying || audioIsPlaying || effectiveCursorSec > 0) {
        const cx = effectiveCursorSec * pxPerSec;
        ctx.strokeStyle = "#F59E0B";
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath();
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, h);
        ctx.stroke();
      }

      // Velocity / Duration bar lane
      const vCanvas = velRef.current;
      const vContainer = velHost || vCanvas?.parentElement;
      if (vCanvas && vContainer && vContainer.clientWidth > 0 && vContainer.clientHeight > 0) {
        const vw = Math.min(8192, Math.max(200, Math.round(vContainer.clientWidth * dpr)));
        const vh = Math.min(512, Math.max(26, Math.round(vContainer.clientHeight * dpr)));
        if (vCanvas.width !== vw || vCanvas.height !== vh) {
          vCanvas.width = vw;
          vCanvas.height = vh;
        }
        const vCtx = vCanvas.getContext("2d");
        if (vCtx) {
          vCtx.clearRect(0, 0, vw, vh);
          vCtx.fillStyle = "#080A0F";
          vCtx.fillRect(0, 0, vw, vh);
          if (parsed) {
            for (const n of parsed.notes) {
              const x = n.startSec * (vw / totalRollSec);
              const bh = Math.min(vh - 4 * dpr, Math.max(4 * dpr, n.durationSec * 22 * dpr));
              vCtx.fillStyle = selectedNote?.id === n.id ? "#FFFFFF" : "#38BDF8";
              vCtx.fillRect(x, vh - bh, Math.max(3 * dpr, 4 * dpr), bh);
            }
          }
        }
      }
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(host);
    if (velHost && velHost !== host) {
      ro.observe(velHost);
    }
    return () => ro.disconnect();
  }, [
    parsed,
    timedEvents,
    midiSyncMode,
    totalRollSec,
    scorePlaying,
    audioIsPlaying,
    effectiveCursorSec,
    selectedNote,
    selectedBar,
    viewMode,
  ]);

  // QWERTY Piano Performance Keyboard Handler
  useEffect(() => {
    const downKeys = new Set<string>();
    const onDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const midi = QWERTY_MAP[e.key.toLowerCase()];
      if (midi && !downKeys.has(e.key.toLowerCase())) {
        downKeys.add(e.key.toLowerCase());
        pressNote(midi, 0.82);
      }
    };
    const onUp = (e: KeyboardEvent) => {
      const midi = QWERTY_MAP[e.key.toLowerCase()];
      if (midi) {
        downKeys.delete(e.key.toLowerCase());
        releaseNote(midi);
      }
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      schedulerRef.current.stop();
    };
  }, [pressNote, releaseNote]);

  const handleAbcEdit = (next: string) => {
    setLocalAbc(next);
    setEditedAbc(next);
  };

  const handleTogglePlayScore = () => {
    if (midiSyncMode !== "midi" && frontierASec > 0) {
      void toggleAudioPlay();
      return;
    }
    if (scorePlaying) {
      schedulerRef.current.stop();
      setScorePlaying(false);
      return;
    }
    if (!parsed || !parsed.notes.length) return;
    setScorePlaying(true);
    const noteSink = selectedOutputId
      ? {
          noteOn: (midi: number, vel: number, dur: number) => {
            triggerExternalNoteForDuration(midi, vel, dur);
            if (!muteLocalWhenMidiOut) void polySynth.playToneForDuration(midi, dur, vel);
          },
          allNotesOff: () => allExternalNotesOff(),
        }
      : null;
    schedulerRef.current.start(
      parsed.notes,
      parsed.totalSeconds,
      0,
      (sec, playing) => {
        setScoreCursorSec(sec);
        setScorePlaying(playing);
      },
      noteSink
    );
  };

  const handleImportScoreFile = async (file: File) => {
    setImportError(null);
    try {
      const ext = file.name.split(".").pop()?.toLowerCase() || "";
      const baseTitle = file.name.replace(/\.[^.]+$/, "");
      if (ext === "mid" || ext === "midi") {
        const bytes = new Uint8Array(await file.arrayBuffer());
        handleAbcEdit(importMidiToAbc(bytes, baseTitle));
      } else if (ext === "musicxml" || ext === "xml") {
        const xmlText = await file.text();
        handleAbcEdit(importMusicXmlToAbc(xmlText, baseTitle));
      } else if (ext === "abc") {
        handleAbcEdit(await file.text());
      } else {
        throw new Error(`Unsupported file type ".${ext}". Drop a .mid, .musicxml, or .abc file.`);
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRollClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!parsed) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const sec = ((e.clientX - rect.left) / rect.width) * totalRollSec;
    const topLanePx = 26;
    const relY = e.clientY - rect.top;

    if (relY <= topLanePx && midiSyncMode !== "midi" && frontierASec > 0) {
      seekAudio(Math.min(frontierASec, Math.max(0, sec - midiSyncOffsetMs / 1000)));
      return;
    }

    const minMidi = 48;
    const maxMidi = 84;
    const pitchSpan = maxMidi - minMidi + 1;
    const gridPx = Math.max(1, rect.height - topLanePx);
    const clickedMidi = Math.max(
      minMidi,
      Math.min(maxMidi, maxMidi - Math.floor(((relY - topLanePx) / gridPx) * pitchSpan))
    );

    const barHit = parsed.voices[0]?.bars.find((b) => sec >= b.startSec && sec <= b.endSec);
    if (barHit) setSelectedBar(barHit.index);

    const hit = parsed.notes.find(
      (n) =>
        sec >= n.startSec - 0.06 &&
        sec <= n.startSec + n.durationSec + 0.06 &&
        Math.abs(n.midi - clickedMidi) <= 1
    );

    if (rollTool === "erase" && hit && hit.charEnd > hit.charStart) {
      handleAbcEdit(deleteNoteInAbc(localAbc, hit.charStart, hit.charEnd));
      setSelectedNote(null);
      return;
    }

    if (rollTool === "draw" && !hit) {
      handleAbcEdit(insertNoteInAbc(localAbc, clickedMidi, drawUnits, barHit?.index));
      void polySynth.playToneForDuration(clickedMidi, 0.25, 0.78);
      return;
    }

    if (hit) {
      setSelectedNote(hit);
      setSelectedBar(hit.barIndex);
      void polySynth.playToneForDuration(hit.midi, 0.25, 0.75);
    }
  };

  const handleNudgeSelectedNote = (delta: number) => {
    if (!selectedNote || selectedNote.charEnd <= selectedNote.charStart) return;
    const nextMidi = Math.max(36, Math.min(96, selectedNote.midi + delta));
    const nextAbc = updateNotePitchInAbc(
      localAbc,
      selectedNote.charStart,
      selectedNote.charEnd,
      nextMidi
    );
    handleAbcEdit(nextAbc);
    void polySynth.playToneForDuration(nextMidi, 0.22, 0.75);
    const reparsed = parseAbcScore(nextAbc, true);
    const updated =
      reparsed?.notes.find(
        (n) =>
          n.voice === selectedNote.voice &&
          n.charStart === selectedNote.charStart &&
          n.midi === nextMidi
      ) ||
      reparsed?.notes.find(
        (n) =>
          n.voice === selectedNote.voice &&
          Math.abs(n.startSec - selectedNote.startSec) < 0.01 &&
          n.midi === nextMidi
      ) ||
      null;
    setSelectedNote(updated);
  };

  const handleSetNoteDuration = (units: number) => {
    if (!selectedNote || selectedNote.charEnd <= selectedNote.charStart) return;
    handleAbcEdit(updateNoteDurationInAbc(localAbc, selectedNote.charStart, selectedNote.charEnd, units));
    setSelectedNote(null);
  };

  const handleRenderFromScore = async () => {
    setReferenceScore(localAbc, parsed?.headers.title || "Score Arrangement");
    onSelectTab("studio");
    await generateSong({
      caption: composerCaption,
      lyrics: composerLyrics,
      score: localAbc,
      abc: true,
      music: true,
      steps: 32,
      streaming: true,
    });
  };

  const handleForkFromBar = async () => {
    if (!activeId) return;
    const prefix = extractAbcPrefixThroughBar(localAbc, selectedBar);
    onSelectTab("studio");
    await forkRetake(activeId, { abc_prefix: prefix });
  };

  const pianoKeys = Array.from({ length: 25 }, (_, i) => 48 + i); // C3..C5
  const railKeys = Array.from({ length: 37 }, (_, i) => 84 - i); // C6..C3 top-to-bottom
  const titleBase = (parsed?.headers.title || "ace-score").replace(/[^a-z0-9_-]+/gi, "_");
  const mpk = devices.find((d) => d.isMpkMini) || devices[0];
  const anyPlaying = midiSyncMode === "midi" ? scorePlaying : audioIsPlaying;

  return (
    <div
      className="flex-1 flex flex-col gap-2 p-2.5 overflow-hidden"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const file = e.dataTransfer.files?.[0];
        if (file) void handleImportScoreFile(file);
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".mid,.midi,.musicxml,.xml,.abc"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleImportScoreFile(file);
          e.target.value = "";
        }}
      />

      {/* Top Action Bar + Audio<->MIDI Sync Strip */}
      <div className="hardware-panel rounded-lg p-2 flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={handleTogglePlayScore}
            disabled={!parsed?.notes.length && frontierASec <= 0}
            className="flex items-center gap-1.5 px-3 py-1 rounded bg-[#A78BFA]/20 hover:bg-[#A78BFA]/35 border border-[#A78BFA]/60 text-[#A78BFA] text-xs font-semibold"
          >
            {anyPlaying ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {anyPlaying ? "Stop" : midiSyncMode === "midi" ? "Play Synth" : "Play Synced"}
          </button>

          {/* Shared Audio <-> MIDI Sync Mode + Offset */}
          <div className="flex items-center gap-1 bg-[#0B0E14] border border-[#232B3A] rounded px-1.5 py-0.5 font-mono-num text-[9px]">
            {(
              [
                { id: "midi", label: "MIDI" },
                { id: "audio", label: "AUDIO" },
                { id: "both", label: "AUDIO+MIDI" },
              ] as const
            ).map((sm) => (
              <button
                key={sm.id}
                onClick={() => setMidiSyncMode(sm.id)}
                className={`px-1.5 py-0.5 rounded ${
                  midiSyncMode === sm.id ? "bg-[#2EE6A6]/20 text-[#2EE6A6] font-bold" : "text-[#7D889B]"
                }`}
              >
                {sm.label}
              </button>
            ))}
            <span className="text-[#475569] px-0.5">|</span>
            <button onClick={() => setMidiSyncOffsetMs(midiSyncOffsetMs - 20)} className="text-[#9AA6BA] hover:text-white px-1">
              -20ms
            </button>
            <span className="text-[#F59E0B] w-14 text-center">
              {midiSyncOffsetMs >= 0 ? `+${midiSyncOffsetMs}` : midiSyncOffsetMs}ms
            </span>
            <button onClick={() => setMidiSyncOffsetMs(midiSyncOffsetMs + 20)} className="text-[#9AA6BA] hover:text-white px-1">
              +20ms
            </button>
          </div>

          <div className="flex bg-[#0B0E14] rounded border border-[#232B3A] p-0.5">
            {(["split", "sheet", "roll", "songbook", "raw"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setViewMode(m)}
                className={`flex items-center gap-1 px-2 py-0.5 rounded font-mono-num text-[10px] uppercase ${
                  viewMode === m ? "bg-[#1D2534] text-white" : "text-[#7D889B]"
                }`}
              >
                {m === "songbook" && <BookOpen className="w-2.5 h-2.5 text-[#2EE6A6]" />}
                {m}
              </button>
            ))}
          </div>

          <button
            onClick={() => handleAbcEdit(transposeAbc(localAbc, -1))}
            className="px-2 py-1 rounded bg-[#151B26] border border-[#252E3E] font-mono-num text-[10px] text-[#CBD5E1] hover:text-white"
          >
            -1 st
          </button>
          <button
            onClick={() => handleAbcEdit(transposeAbc(localAbc, 1))}
            className="px-2 py-1 rounded bg-[#151B26] border border-[#252E3E] font-mono-num text-[10px] text-[#CBD5E1] hover:text-white"
          >
            +1 st
          </button>

          {selectedNote && (
            <div className="flex items-center gap-1 bg-[#161C28] border border-[#F59E0B]/50 rounded px-2 py-0.5 font-mono-num text-[10px]">
              <span className="text-[#F59E0B]">{selectedNote.name}</span>
              <button onClick={() => handleNudgeSelectedNote(1)} className="hover:text-white">
                <ArrowUp className="w-3 h-3" />
              </button>
              <button onClick={() => handleNudgeSelectedNote(-1)} className="hover:text-white">
                <ArrowDown className="w-3 h-3" />
              </button>
              <span className="text-[#475569]">|</span>
              {[
                { u: 0.5, l: "1/16" },
                { u: 1, l: "1/8" },
                { u: 2, l: "1/4" },
                { u: 4, l: "1/2" },
              ].map((d) => (
                <button
                  key={d.l}
                  onClick={() => handleSetNoteDuration(d.u)}
                  className="px-1 rounded bg-[#0D1119] hover:text-[#2EE6A6] text-[9px]"
                >
                  {d.l}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {activeId && (
            <button
              onClick={() => void handleForkFromBar()}
              className="flex items-center gap-1 px-2 py-1 rounded bg-[#F45D48]/15 hover:bg-[#F45D48]/30 border border-[#F45D48]/50 text-[#F45D48] text-[10px] font-semibold"
              title="Use ABC up to selected bar to fork an audio retake"
            >
              <GitBranch className="w-3 h-3" /> Fork Bar {selectedBar}
            </button>
          )}
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1 px-2 py-1 rounded bg-[#2EE6A6]/15 hover:bg-[#2EE6A6]/25 border border-[#2EE6A6]/40 text-[10px] text-[#2EE6A6] font-semibold"
          >
            <Upload className="w-3 h-3" /> Import
          </button>
          {timedEvents?.notes?.length ? (
            <>
              <button
                onClick={() =>
                  downloadBlob(
                    new Blob(
                      [
                        encodeTimedEventsMidi(timedEvents, {
                          title: titleBase,
                          fallbackBpm: parsed?.headers.bpm || sketchBpm || 120,
                          offsetMs: midiSyncOffsetMs,
                        }).buffer as ArrayBuffer,
                      ],
                      { type: "audio/midi" }
                    ),
                    `${titleBase}_timed.mid`
                  )
                }
                title="Export real-world SheetSage2 timestamps with dynamic tempo map and sync offset"
                className="flex items-center gap-1 px-2 py-1 rounded bg-[#2EE6A6]/15 hover:bg-[#2EE6A6]/25 border border-[#2EE6A6]/45 text-[10px] text-[#2EE6A6] font-semibold"
              >
                <Download className="w-3 h-3 text-[#2EE6A6]" /> Timed .MID
              </button>
              <button
                onClick={() =>
                  parsed &&
                  downloadBlob(
                    new Blob(
                      [
                        encodeStandardMidi(parsed, { offsetMs: midiSyncOffsetMs }).buffer as ArrayBuffer,
                      ],
                      { type: "audio/midi" }
                    ),
                    `${titleBase}_score.mid`
                  )
                }
                disabled={!parsed}
                title="Export rigid ABC score plan MIDI (fixed BPM)"
                className="flex items-center gap-1 px-2 py-1 rounded bg-[#151B26] border border-[#252E3E] text-[10px] text-[#94A3B8]"
              >
                <Download className="w-3 h-3 text-[#64748B]" /> Score .MID
              </button>
            </>
          ) : (
            <button
              onClick={() =>
                parsed &&
                downloadBlob(
                  new Blob(
                    [
                      encodeStandardMidi(parsed, { offsetMs: midiSyncOffsetMs }).buffer as ArrayBuffer,
                    ],
                    { type: "audio/midi" }
                  ),
                  `${titleBase}.mid`
                )
              }
              disabled={!parsed}
              title="Export ABC score MIDI (with current sync offset)"
              className="flex items-center gap-1 px-2 py-1 rounded bg-[#151B26] border border-[#252E3E] text-[10px] text-[#CBD5E1]"
            >
              <Download className="w-3 h-3 text-[#2EE6A6]" /> .MID
            </button>
          )}
          <button
            onClick={() =>
              parsed &&
              downloadBlob(new Blob([encodeMusicXml(parsed)], { type: "application/xml" }), `${titleBase}.musicxml`)
            }
            disabled={!parsed}
            className="flex items-center gap-1 px-2 py-1 rounded bg-[#151B26] border border-[#252E3E] text-[10px] text-[#CBD5E1]"
          >
            <Download className="w-3 h-3 text-[#A78BFA]" /> XML
          </button>
          <button
            onClick={() => downloadBlob(exportAbcBlob(localAbc), `${titleBase}.abc`)}
            className="flex items-center gap-1 px-2 py-1 rounded bg-[#151B26] border border-[#252E3E] text-[10px] text-[#CBD5E1]"
          >
            <Download className="w-3 h-3 text-[#F59E0B]" /> .ABC
          </button>
          <button
            onClick={() => void handleRenderFromScore()}
            className="flex items-center gap-1.5 px-3 py-1 rounded bg-gradient-to-r from-[#A78BFA] to-[#2EE6A6] text-[#0A0C10] text-xs font-display font-bold"
          >
            <Sparkles className="w-3.5 h-3.5" /> Render from Score
          </button>
        </div>
      </div>

      {importError && (
        <div className="px-3 py-1.5 rounded bg-[#F45D48]/15 border border-[#F45D48]/40 text-xs text-[#F45D48] shrink-0">
          {importError}
        </div>
      )}

      {/* Main Score / DAW Piano Roll / Songbook / Raw ABC */}
      <div className="flex-1 grid grid-cols-12 gap-2.5 min-h-0 overflow-hidden">
        {(viewMode === "split" || viewMode === "sheet") && (
          <div
            className={`${
              viewMode === "split" ? "col-span-5" : "col-span-12"
            } hardware-panel rounded-lg p-3 overflow-y-auto abc-sheet-dark`}
          >
            <div className="hardware-label text-[#A78BFA] mb-2">
              ENGRAVED SHEET MUSIC · {parsed?.headers.title || "ABC"} ({parsed?.totalBars || 0} BARS)
            </div>
            {!localAbc.trim() && (
              <div className="text-xs text-[#6E788A] font-mono-num py-4">
                No ABC score on this take — import .MID / .MusicXML / .ABC or record a MIDI sketch below.
              </div>
            )}
            <div ref={sheetRef} className={localAbc.trim() ? "min-h-[200px]" : "hidden"} />
          </div>
        )}

        {(viewMode === "split" || viewMode === "roll") && (
          <div
            className={`${
              viewMode === "split" ? "col-span-7" : "col-span-12"
            } hardware-panel rounded-lg p-2.5 flex flex-col min-h-0 gap-1.5`}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <span className="hardware-label text-[#2EE6A6]">DAW PIANO ROLL</span>
                <div className="flex bg-[#0B0E14] rounded border border-[#232B3A] p-0.5 text-[9px] font-mono-num">
                  {(
                    [
                      { id: "select", label: "Select", icon: MousePointer2 },
                      { id: "draw", label: "Draw", icon: Pencil },
                      { id: "erase", label: "Erase", icon: Eraser },
                    ] as const
                  ).map((tl) => {
                    const Icon = tl.icon;
                    return (
                      <button
                        key={tl.id}
                        onClick={() => setRollTool(tl.id)}
                        className={`flex items-center gap-1 px-1.5 py-0.5 rounded ${
                          rollTool === tl.id ? "bg-[#2EE6A6]/20 text-[#2EE6A6] font-bold" : "text-[#7D889B]"
                        }`}
                      >
                        <Icon className="w-2.5 h-2.5" /> {tl.label}
                      </button>
                    );
                  })}
                </div>
                {rollTool === "draw" && (
                  <select
                    value={drawUnits}
                    onChange={(e) => setDrawUnits(Number(e.target.value))}
                    className="bg-[#0B0E14] border border-[#232B3A] rounded px-1.5 py-0.5 text-[9px] font-mono-num text-[#F59E0B]"
                  >
                    <option value={0.5}>1/16 Note</option>
                    <option value={1}>1/8 Note</option>
                    <option value={2}>1/4 Note</option>
                    <option value={4}>1/2 Note</option>
                  </select>
                )}
              </div>

              <span className="font-mono-num text-[10px] text-[#7D889B]">
                Bar {selectedBar} · {parsed?.notes.length || 0} notes
                {timedEvents?.notes?.length ? ` · SheetSage2: ${timedEvents.notes.length} timed` : ""}
              </span>
            </div>

            {/* Aligned Master Waveform Strip */}
            <div
              ref={waveWrapRef}
              className="relative h-10 rounded overflow-hidden border border-[#1E2534] shrink-0"
            >
              <canvas
                ref={waveRef}
                onClick={(e) => {
                  if (midiSyncMode === "midi" || frontierASec <= 0) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const sec = ((e.clientX - rect.left) / rect.width) * totalRollSec;
                  seekAudio(Math.min(frontierASec, Math.max(0, sec - midiSyncOffsetMs / 1000)));
                }}
                className="absolute inset-0 w-full h-full cursor-pointer block"
              />
            </div>

            {/* Left Piano Keyboard Rail + Grid */}
            <div className="flex-1 flex min-h-[150px] recessed-screen rounded overflow-hidden">
              <div className="w-8 bg-[#0B0E14] border-r border-[#1F2735] flex flex-col shrink-0 select-none">
                <div className="h-[26px] border-b border-[#1F2735] text-[7px] font-mono-num text-[#647084] flex items-center justify-center">
                  KEY
                </div>
                <div className="flex-1 flex flex-col">
                  {railKeys.map((m) => {
                    const isBlack = [1, 3, 6, 8, 10].includes(m % 12);
                    return (
                      <button
                        key={m}
                        onPointerDown={() => pressNote(m, 0.8)}
                        onPointerUp={() => releaseNote(m)}
                        className={`flex-1 text-[7px] font-mono-num flex items-center justify-end pr-1 border-b border-[#141923] ${
                          isBlack
                            ? "bg-[#141923] text-[#647084] hover:bg-[#232B3B]"
                            : "bg-[#1C2332] text-[#CBD5E1] hover:bg-[#2E384D]"
                        }`}
                      >
                        {m % 12 === 0 ? midiToNoteName(m) : ""}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div ref={rollWrapRef} className="relative flex-1 min-w-0 h-full overflow-hidden">
                <canvas
                  ref={rollRef}
                  onClick={handleRollClick}
                  className="absolute inset-0 w-full h-full cursor-crosshair block"
                />
              </div>
            </div>

            {/* Velocity / Duration Lane */}
            <div
              ref={velWrapRef}
              className="relative h-7 rounded overflow-hidden border border-[#1E2534] shrink-0"
            >
              <canvas ref={velRef} className="absolute inset-0 w-full h-full block" />
            </div>
          </div>
        )}

        {viewMode === "songbook" && (
          <SongbookView
            title={parsed?.headers.title || activeDetail?.song.title || "Untitled Song"}
            lyrics={activeDetail?.song.lyrics ?? composerLyrics}
            parsed={parsed}
          />
        )}

        {viewMode === "raw" && (
          <div className="col-span-12 hardware-panel rounded-lg p-3 flex flex-col">
            <span className="hardware-label text-[#F59E0B] mb-2">ABC NOTATION SOURCE</span>
            <textarea
              value={localAbc}
              onChange={(e) => handleAbcEdit(e.target.value)}
              className="flex-1 recessed-screen rounded p-3 font-mono-num text-xs text-[#E6EDF3] outline-none resize-none"
            />
          </div>
        )}
      </div>

      {/* Bottom: Akai MPK Mini MK3 Sketch-to-ABC Recorder + 2-Octave Synth */}
      <div className="hardware-panel rounded-lg p-2 flex flex-col gap-1.5 shrink-0">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <Keyboard className="w-4 h-4 text-[#A78BFA]" />
            <span className="hardware-label text-white">
              MIDI SKETCH-TO-SONG {mpk ? `· ${mpk.name}` : "· QWERTY Z-M / Q-I READY"}
            </span>
            <select
              value={patch}
              onChange={(e) => setPatch(e.target.value as SynthPatch)}
              className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-0.5 text-[11px] text-[#2EE6A6] outline-none"
            >
              <option value="rhodes-ep">Rhodes EP</option>
              <option value="grand-piano">Grand Piano</option>
              <option value="analog-saw">Analog Saw</option>
              <option value="nylon-pluck">Nylon Pluck</option>
            </select>

            <div className="flex items-center gap-1 bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-0.5 text-[10px]">
              <span className="text-[#A78BFA] font-mono-num">OUT</span>
              <select
                value={selectedOutputId}
                onChange={(e) => setSelectedOutputId(e.target.value)}
                className="bg-transparent text-[#CBD5E1] outline-none max-w-[140px]"
              >
                <option value="">Internal Synth</option>
                {outputs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
              {selectedOutputId && (
                <>
                  <select
                    value={midiOutChannel}
                    onChange={(e) => setMidiOutChannel(Number(e.target.value))}
                    className="bg-[#141923] text-[#F59E0B] rounded px-1 outline-none font-mono-num"
                  >
                    {Array.from({ length: 16 }, (_, i) => (
                      <option key={i} value={i}>
                        Ch {i + 1}
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-1 text-[#8A96AA] cursor-pointer ml-1">
                    <input
                      type="checkbox"
                      checked={muteLocalWhenMidiOut}
                      onChange={(e) => setMuteLocalWhenMidiOut(e.target.checked)}
                      className="accent-[#2EE6A6]"
                    />
                    <span>Mute Synth</span>
                  </label>
                </>
              )}
            </div>

            <button
              onClick={() => void togglePadTransportMode()}
              className={`px-2 py-0.5 rounded font-mono-num text-[10px] border ${
                padTransportMode
                  ? "bg-[#A78BFA]/20 border-[#A78BFA]/50 text-[#A78BFA]"
                  : "bg-[#151B26] border-[#252E3E] text-[#7D889B]"
              }`}
            >
              PADS: {padTransportMode ? "STUDIO" : "NOTES"}
            </button>
          </div>

          <div className="flex items-center gap-2 font-mono-num text-[10px]">
            <label className="flex items-center gap-1">
              <span className="text-[#7D889B]">BPM</span>
              <input
                type="number"
                value={sketchBpm}
                onChange={(e) => setMidiField("sketchBpm", Number(e.target.value) || 110)}
                className="w-12 bg-[#0B0E14] border border-[#242C3A] rounded px-1 py-0.5 text-white text-center"
              />
            </label>
            <select
              value={sketchTimeSig}
              onChange={(e) => setMidiField("sketchTimeSig", e.target.value as "4/4" | "3/4" | "6/8")}
              className="bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-0.5 text-white"
            >
              <option value="4/4">4/4</option>
              <option value="3/4">3/4</option>
              <option value="6/8">6/8</option>
            </select>
            <select
              value={quantizeDiv}
              onChange={(e) => setMidiField("quantizeDiv", Number(e.target.value) as 8 | 16)}
              className="bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-0.5 text-white"
            >
              <option value={8}>Q 1/8</option>
              <option value={16}>Q 1/16</option>
            </select>
            <label className="flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={metronomeOn}
                onChange={(e) => setMidiField("metronomeOn", e.target.checked)}
                className="accent-[#F59E0B]"
              />
              <span>CLICK</span>
            </label>

            <button
              onClick={() => {
                if (recording) {
                  const newAbc = stopSketchRecording();
                  handleAbcEdit(newAbc);
                } else {
                  startSketchRecording();
                }
              }}
              className={`flex items-center gap-1.5 px-3 py-1 rounded font-bold text-xs ${
                recording
                  ? "bg-[#F45D48] text-white animate-pulse"
                  : "bg-[#F45D48]/20 hover:bg-[#F45D48]/35 border border-[#F45D48] text-[#F45D48]"
              }`}
            >
              <Circle className="w-3 h-3 fill-current" />
              {recording ? "STOP & QUANTIZE TO ABC" : "REC MIDI SKETCH"}
            </button>
          </div>
        </div>

        {/* Interactive 2-Octave Keyboard */}
        <div className="flex h-12 gap-0.5 select-none">
          {pianoKeys.map((midi) => {
            const pc = midi % 12;
            const isBlack = [1, 3, 6, 8, 10].includes(pc);
            const isDown = activeNotes.has(midi);
            return (
              <button
                key={midi}
                onPointerDown={() => pressNote(midi, 0.85)}
                onPointerUp={() => releaseNote(midi)}
                onPointerLeave={() => {
                  if (activeNotes.has(midi)) releaseNote(midi);
                }}
                className={`flex-1 rounded-b flex items-end justify-center pb-1 font-mono-num text-[9px] transition ${
                  isDown
                    ? "bg-[#A78BFA] text-[#0A0C10] font-bold shadow-[0_0_10px_#A78BFA]"
                    : isBlack
                      ? "bg-[#1A202C] hover:bg-[#252E3E] text-[#7D889B] border border-[#2B3548]"
                      : "bg-[#E2E8F0] hover:bg-white text-[#1E293B] border border-[#94A3B8]"
                }`}
              >
                {pc === 0 ? midiToNoteName(midi) : ""}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
