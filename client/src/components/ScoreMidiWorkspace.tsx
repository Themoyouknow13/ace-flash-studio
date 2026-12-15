import React, { useEffect, useMemo, useRef, useState } from "react";
import abcjs from "abcjs";
import {
  ArrowDown,
  ArrowUp,
  Circle,
  Download,
  GitBranch,
  Keyboard,
  Play,
  Sparkles,
  Square,
  Upload,
} from "lucide-react";
import { polySynth, ScorePlaybackScheduler, type SynthPatch } from "../audio/polySynth.ts";
import {
  extractAbcPrefixThroughBar,
  midiToNoteName,
  parseAbcScore,
  transposeAbc,
  updateNotePitchInAbc,
  type ParsedNote,
} from "../music/abcModel.ts";
import { downloadBlob, encodeMusicXml, encodeStandardMidi, exportAbcBlob } from "../music/scoreExporters.ts";
import { importMidiToAbc, importMusicXmlToAbc } from "../music/scoreImporters.ts";
import { useComposerStore } from "../stores/useComposerStore.ts";
import { useMidiStore } from "../stores/useMidiStore.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";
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
  const setEditedAbc = useSessionStore((s) => s.setEditedAbc);
  const forkRetake = useSessionStore((s) => s.forkRetake);

  const setReferenceScore = useComposerStore((s) => s.setReferenceScore);
  const generateSong = useSessionStore((s) => s.generateSong);
  const composerCaption = useComposerStore((s) => s.caption);
  const composerLyrics = useComposerStore((s) => s.lyrics);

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
  const [viewMode, setViewMode] = useState<"split" | "sheet" | "roll" | "raw">("split");
  const [scorePlaying, setScorePlaying] = useState(false);
  const [scoreCursorSec, setScoreCursorSec] = useState(0);
  const [selectedNote, setSelectedNote] = useState<ParsedNote | null>(null);
  const [selectedBar, setSelectedBar] = useState<number>(2);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const sheetRef = useRef<HTMLDivElement | null>(null);
  const rollRef = useRef<HTMLCanvasElement | null>(null);
  const schedulerRef = useRef<ScorePlaybackScheduler>(new ScorePlaybackScheduler());

  // Sync incoming generated ABC unless user already edited
  useEffect(() => {
    const incoming = editedAbc || pipelineAbc;
    if (incoming && incoming !== localAbc) {
      setLocalAbc(incoming);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pipelineAbc, editedAbc]);

  const parsed = useMemo(() => parseAbcScore(localAbc, true), [localAbc]);

  // Render abcjs sheet music SVG
  useEffect(() => {
    if (!sheetRef.current || !localAbc.trim()) return;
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

  // Render Piano Roll Canvas
  useEffect(() => {
    const canvas = rollRef.current;
    if (!canvas) return;
    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(200, Math.floor(rect.width * dpr));
      const h = Math.max(140, Math.floor(rect.height * dpr));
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
      const rowH = h / pitchSpan;
      const totalSec = Math.max(parsed?.totalSeconds || 8, 4);
      const pxPerSec = w / totalSec;

      // Pitch grid rows (black keys shaded)
      for (let m = minMidi; m <= maxMidi; m++) {
        const row = maxMidi - m;
        const y = row * rowH;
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
          ctx.fillStyle = "#566175";
          ctx.font = `${8 * dpr}px "JetBrains Mono", monospace`;
          ctx.fillText(midiToNoteName(m), 3 * dpr, y + rowH - 2 * dpr);
        }
      }

      // Bar lines & Chord Labels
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
          ctx.fillStyle = "#7D889B";
          ctx.font = `${9 * dpr}px "JetBrains Mono", monospace`;
          ctx.fillText(String(bar.index), bar.startSec * pxPerSec + 4 * dpr, 10 * dpr);
        }
      }

      if (parsed) {
        for (const ch of parsed.chords) {
          ctx.fillStyle = "#A78BFA";
          ctx.font = `600 ${10 * dpr}px "JetBrains Mono", monospace`;
          ctx.fillText(ch.text, ch.startSec * pxPerSec + 3 * dpr, 22 * dpr);
        }
        const voiceColors = ["#2EE6A6", "#F59E0B", "#A78BFA"];
        for (const n of parsed.notes) {
          if (n.midi < minMidi || n.midi > maxMidi) continue;
          const x = n.startSec * pxPerSec;
          const nw = Math.max(4 * dpr, n.durationSec * pxPerSec - 1 * dpr);
          const y = (maxMidi - n.midi) * rowH;
          const isSel = selectedNote?.id === n.id;
          ctx.fillStyle = isSel ? "#FFFFFF" : voiceColors[n.voice % voiceColors.length];
          ctx.fillRect(x, y + 1, nw, Math.max(3, rowH - 2));
        }
      }

      // Playback Cursor
      if (scorePlaying || scoreCursorSec > 0) {
        const cx = scoreCursorSec * pxPerSec;
        ctx.strokeStyle = "#F59E0B";
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath();
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, h);
        ctx.stroke();
      }
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [parsed, scorePlaying, scoreCursorSec, selectedNote, selectedBar, viewMode]);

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
    const sec = ((e.clientX - rect.left) / rect.width) * Math.max(parsed.totalSeconds, 4);
    const minMidi = 48;
    const maxMidi = 84;
    const pitchSpan = maxMidi - minMidi + 1;
    const clickedMidi = Math.round(maxMidi - ((e.clientY - rect.top) / rect.height) * pitchSpan);

    // Find clicked note
    const hit = parsed.notes.find(
      (n) =>
        sec >= n.startSec - 0.05 &&
        sec <= n.startSec + n.durationSec + 0.05 &&
        Math.abs(n.midi - clickedMidi) <= 1
    );
    if (hit) {
      setSelectedNote(hit);
      setSelectedBar(hit.barIndex);
      void polySynth.playToneForDuration(hit.midi, 0.25, 0.75);
      return;
    }

    // Update bar selection
    const barHit = parsed.voices[0]?.bars.find((b) => sec >= b.startSec && sec <= b.endSec);
    if (barHit) setSelectedBar(barHit.index);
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
    setSelectedNote({ ...selectedNote, midi: nextMidi, name: midiToNoteName(nextMidi) });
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
  const titleBase = (parsed?.headers.title || "ace-score").replace(/[^a-z0-9_-]+/gi, "_");
  const mpk = devices.find((d) => d.isMpkMini) || devices[0];

  return (
    <div
      className="flex-1 flex flex-col gap-2.5 p-2.5 overflow-hidden"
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
      {/* Top Action Bar */}
      <div className="hardware-panel rounded-lg p-2.5 flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2">
          <button
            onClick={handleTogglePlayScore}
            disabled={!parsed?.notes.length}
            className="flex items-center gap-1.5 px-3 py-1 rounded bg-[#A78BFA]/20 hover:bg-[#A78BFA]/35 border border-[#A78BFA]/60 text-[#A78BFA] text-xs font-semibold"
          >
            {scorePlaying ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {scorePlaying ? "Stop Score" : "Play Score Synth"}
          </button>

          <div className="flex bg-[#0B0E14] rounded border border-[#232B3A] p-0.5">
            {(["split", "sheet", "roll", "raw"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setViewMode(m)}
                className={`px-2 py-0.5 rounded font-mono-num text-[10px] uppercase ${
                  viewMode === m ? "bg-[#1D2534] text-white" : "text-[#7D889B]"
                }`}
              >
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
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {activeId && (
            <button
              onClick={() => void handleForkFromBar()}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#F45D48]/15 hover:bg-[#F45D48]/30 border border-[#F45D48]/50 text-[#F45D48] text-[11px] font-semibold"
              title="Use ABC up to selected bar to fork an audio retake"
            >
              <GitBranch className="w-3.5 h-3.5" /> Fork from Bar {selectedBar}
            </button>
          )}

          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#2EE6A6]/15 hover:bg-[#2EE6A6]/25 border border-[#2EE6A6]/40 text-[11px] text-[#2EE6A6] font-semibold"
            title="Import Standard MIDI (.mid), MusicXML, or ABC file (or drag & drop anywhere here)"
          >
            <Upload className="w-3 h-3" /> Import .MID/.XML
          </button>

          <button
            onClick={() => parsed && downloadBlob(new Blob([encodeStandardMidi(parsed).buffer as ArrayBuffer], { type: "audio/midi" }), `${titleBase}.mid`)}
            disabled={!parsed}
            className="flex items-center gap-1 px-2 py-1 rounded bg-[#151B26] hover:bg-[#1E2736] border border-[#252E3E] text-[11px] text-[#CBD5E1]"
          >
            <Download className="w-3 h-3 text-[#2EE6A6]" /> .MID
          </button>
          <button
            onClick={() => parsed && downloadBlob(new Blob([encodeMusicXml(parsed)], { type: "application/xml" }), `${titleBase}.musicxml`)}
            disabled={!parsed}
            className="flex items-center gap-1 px-2 py-1 rounded bg-[#151B26] hover:bg-[#1E2736] border border-[#252E3E] text-[11px] text-[#CBD5E1]"
          >
            <Download className="w-3 h-3 text-[#A78BFA]" /> MusicXML
          </button>
          <button
            onClick={() => downloadBlob(exportAbcBlob(localAbc), `${titleBase}.abc`)}
            className="flex items-center gap-1 px-2 py-1 rounded bg-[#151B26] hover:bg-[#1E2736] border border-[#252E3E] text-[11px] text-[#CBD5E1]"
          >
            <Download className="w-3 h-3 text-[#F59E0B]" /> .ABC
          </button>

          <button
            onClick={() => void handleRenderFromScore()}
            className="flex items-center gap-1.5 px-3 py-1 rounded bg-gradient-to-r from-[#A78BFA] to-[#2EE6A6] text-[#0A0C10] text-xs font-display font-bold"
          >
            <Sparkles className="w-3.5 h-3.5" /> Render Full Song from Score
          </button>
        </div>
      </div>

      {importError && (
        <div className="px-3 py-1.5 rounded bg-[#F45D48]/15 border border-[#F45D48]/40 text-xs text-[#F45D48] shrink-0">
          {importError}
        </div>
      )}

      {/* Main Score / Piano Roll / Raw ABC View */}
      <div className="flex-1 grid grid-cols-12 gap-2.5 min-h-0 overflow-hidden">
        {(viewMode === "split" || viewMode === "sheet") && (
          <div
            className={`${
              viewMode === "split" ? "col-span-6" : "col-span-12"
            } hardware-panel rounded-lg p-3 overflow-y-auto abc-sheet-dark`}
          >
            <div className="hardware-label text-[#A78BFA] mb-2">
              ENGRAVED SHEET MUSIC · {parsed?.headers.title || "ABC"} ({parsed?.totalBars || 0} BARS)
            </div>
            <div ref={sheetRef} className="min-h-[200px]" />
          </div>
        )}

        {(viewMode === "split" || viewMode === "roll") && (
          <div
            className={`${
              viewMode === "split" ? "col-span-6" : "col-span-12"
            } hardware-panel rounded-lg p-3 flex flex-col min-h-0`}
          >
            <div className="flex items-center justify-between mb-2">
              <span className="hardware-label text-[#2EE6A6]">
                INTERACTIVE PIANO ROLL (CLICK NOTE TO AUDIT / NUDGE)
              </span>
              <span className="font-mono-num text-[10px] text-[#7D889B]">
                Bar {selectedBar} selected · {parsed?.notes.length || 0} notes
              </span>
            </div>
            <div className="flex-1 recessed-screen rounded overflow-hidden min-h-[160px]">
              <canvas ref={rollRef} onClick={handleRollClick} className="w-full h-full cursor-pointer block" />
            </div>
          </div>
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
      <div className="hardware-panel rounded-lg p-2.5 flex flex-col gap-2 shrink-0">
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
                title={
                  outputs.length === 0
                    ? "No external MIDI Outputs detected. Install free loopMIDI to route playback live into Steinberg Cubase VSTs."
                    : "Select external MIDI Output port (e.g. loopMIDI -> Cubase)"
                }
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
              title="Toggle Akai MPK Mini MK3 Pads (Ch 10) between Studio Transport controls and MIDI Note triggers"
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
        <div className="flex h-14 gap-0.5 select-none">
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
