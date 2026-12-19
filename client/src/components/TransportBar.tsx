import React, { useEffect, useState } from "react";
import {
  ChevronDown,
  Download,
  FolderOpen,
  Pause,
  Play,
  Repeat,
  SkipBack,
  Square,
  StopCircle,
} from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { audioEngine } from "../audio/masteringChain.ts";
import {
  bounceMasteredFromSession,
  buildMasteredFilename,
} from "../audio/offlineBounce.ts";
import { parseAbcScore } from "../music/abcModel.ts";
import {
  downloadBlob,
  encodeMusicXml,
  encodeStandardMidi,
  encodeTimedEventsMidi,
  exportAbcBlob,
} from "../music/scoreExporters.ts";
import { useAudioStore } from "../stores/useAudioStore.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";
import { LedMeter } from "./controls/LedMeter.tsx";
import { RotaryKnob } from "./controls/RotaryKnob.tsx";
import { ReleaseExportModal } from "./ReleaseExportModal.tsx";

function fmtTime(sec: number): string {
  if (!sec || !Number.isFinite(sec)) return "00:00.00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const cs = Math.floor((sec % 1) * 100);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

export const TransportBar: React.FC = () => {
  const playbackState = useAudioStore((s) => s.playbackState);
  const positionSec = useAudioStore((s) => s.positionSec);
  const frontierASec = useAudioStore((s) => s.frontierASec);
  const frontierBSec = useAudioStore((s) => s.frontierBSec);
  const loopEnabled = useAudioStore((s) => s.loopEnabled);
  const mastering = useAudioStore((s) => s.mastering);
  const bypassMastering = useAudioStore((s) => s.bypassMastering);
  const bounceTargetLufs = useAudioStore((s) => s.bounceTargetLufs);
  const abCrossfade = useAudioStore((s) => s.abCrossfade);

  const togglePlay = useAudioStore((s) => s.togglePlay);
  const stopPlayback = useAudioStore((s) => s.stopPlayback);
  const seek = useAudioStore((s) => s.seek);
  const setLoop = useAudioStore((s) => s.setLoop);
  const toggleDeckAB = useAudioStore((s) => s.toggleDeckAB);
  const setBypass = useAudioStore((s) => s.setBypass);
  const updateMastering = useAudioStore((s) => s.updateMastering);

  const activeId = useSessionStore((s) => s.activeId);
  const compareId = useSessionStore((s) => s.compareId);
  const activeDetail = useSessionStore((s) => s.activeDetail);
  const pipeline = useSessionStore((s) => s.pipeline);
  const editedAbc = useSessionStore((s) => s.editedAbc);
  const generating = useSessionStore((s) => s.generating);
  const pauseGeneration = useSessionStore((s) => s.pauseGeneration);
  const stopGeneration = useSessionStore((s) => s.stopGeneration);

  const [meters, setMeters] = useState({ peakL: 0, peakR: 0, lufs: -70 });
  const [exportOpen, setExportOpen] = useState(false);
  const [exportToast, setExportToast] = useState<{ label: string; folderPath?: string } | null>(
    null
  );
  const [masterBouncing, setMasterBouncing] = useState(false);
  const [releaseModal, setReleaseModal] = useState<"audio" | "video" | null>(null);

  useEffect(() => {
    let raf = 0;
    let prev = { peakL: 0, peakR: 0, lufs: -70 };
    const tick = () => {
      const snap = audioEngine.getTelemetry();
      if (
        Math.abs(snap.peakL - prev.peakL) > 0.002 ||
        Math.abs(snap.peakR - prev.peakR) > 0.002 ||
        Math.abs(snap.lufs.integrated - prev.lufs) > 0.05
      ) {
        prev = {
          peakL: snap.peakL,
          peakR: snap.peakR,
          lufs: snap.lufs.integrated,
        };
        setMeters(prev);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const bpm = pipeline.plan?.bpm || activeDetail?.options.bpm || 100;
  const beatsPerBar =
    Number(pipeline.plan?.timesignature || activeDetail?.options.timesignature || 4) || 4;
  const totalBeats = (positionSec * bpm) / 60;
  const bar = Math.floor(totalBeats / beatsPerBar) + 1;
  const beat = Math.floor(totalBeats % beatsPerBar) + 1;
  const sub = Math.floor((totalBeats % 1) * 4) + 1;

  const maxFrontier = Math.max(frontierASec, frontierBSec);
  const isPlaying = playbackState === "playing" || playbackState === "buffering";
  const titleBase = (activeDetail?.song.title || "ace-flash-track").replace(/[^a-z0-9_-]+/gi, "_");

  const handleExport = async (
    kind:
      | "flac"
      | "wav"
      | "mp3"
      | "mastered"
      | "mastered_flac"
      | "mid"
      | "xml"
      | "abc"
      | "daw"
      | "vibe"
      | "release_pkg"
      | "video_karaoke"
  ) => {
    setExportOpen(false);
    if (kind === "release_pkg") {
      setReleaseModal("audio");
      return;
    }
    if (kind === "video_karaoke") {
      setReleaseModal("video");
      return;
    }
    if (!activeId && kind !== "mid" && kind !== "xml" && kind !== "abc") return;

    if (kind === "flac" || kind === "wav" || kind === "mp3") {
      window.open(`/api/sessions/${encodeURIComponent(activeId!)}/${kind}`, "_blank");
      return;
    }
    if ((kind === "mastered" || kind === "mastered_flac") && activeId) {
      if (masterBouncing) return;
      const totalFrames = Math.round(frontierASec * 48000);
      if (totalFrames <= 0) return;
      const fmt = kind === "mastered_flac" ? "flac" : "wav";
      const outName = buildMasteredFilename(
        activeDetail?.song.title,
        bounceTargetLufs,
        fmt,
        "ace-flash-track"
      );
      setMasterBouncing(true);
      setExportToast({ label: `Bouncing 24-bit ${fmt.toUpperCase()} 1%...` });
      try {
        const blob = await bounceMasteredFromSession(
          activeId,
          totalFrames,
          mastering,
          bypassMastering,
          fmt,
          (pct) => {
            const label =
              fmt === "flac" && pct >= 0.89
                ? "Encoding Mastered 24-bit FLAC..."
                : `Bouncing 24-bit ${fmt.toUpperCase()} ${Math.round(pct * 100)}%...`;
            setExportToast({ label });
          },
          bounceTargetLufs,
          outName
        );
        downloadBlob(blob, outName);
        setExportToast({ label: `Exported ${outName}` });
        window.setTimeout(() => setExportToast(null), 4000);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setExportToast({ label: `Master ${fmt.toUpperCase()} failed: ${msg}` });
        window.setTimeout(() => setExportToast(null), 6000);
      } finally {
        setMasterBouncing(false);
      }
      return;
    }

    const abcSource = editedAbc || pipeline.abcText;
    const parsed = abcSource ? parseAbcScore(abcSource, true) : null;

    const offsetMs = useAudioStore.getState().midiSyncOffsetMs || 0;
    const toB64 = (bytes: Uint8Array) => {
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    };

    if (kind === "daw" && activeId) {
      const timedRes = await aceClient.getTimedScore(activeId).catch(() => null);
      let midiBase64 = "";
      let timedMidiBase64 = "";
      let musicXml = "";
      if (parsed) {
        midiBase64 = toB64(encodeStandardMidi(parsed, { offsetMs }));
        musicXml = encodeMusicXml(parsed);
      }
      if (timedRes?.timedEvents?.notes?.length) {
        timedMidiBase64 = toB64(
          encodeTimedEventsMidi(timedRes.timedEvents, {
            title: activeDetail?.song.title,
            fallbackBpm: Number(bpm) || parsed?.headers.bpm || 120,
            offsetMs,
          })
        );
      }
      const res = await aceClient.exportDawPack(activeId, {
        title: activeDetail?.song.title,
        bpm,
        keyscale: pipeline.plan?.keyscale || activeDetail?.options.keyscale,
        timesignature: beatsPerBar,
        caption: activeDetail?.song.caption || activeDetail?.options.caption,
        lyrics: activeDetail?.song.lyrics ?? activeDetail?.options.lyrics,
        abc: abcSource,
        midiBase64,
        timedMidiBase64,
        midiSyncOffsetMs: offsetMs,
        generateStemMidi: true,
        generateTempoMap: true,
        musicXml,
      });
      setExportToast({ label: `Cubase DAW Pack (${res.files.length} files)`, folderPath: res.folderPath });
      window.setTimeout(() => setExportToast(null), 6000);
      return;
    }

    if (kind === "vibe" && activeId) {
      const packName = window.prompt("Vibe Pack folder name:", "Curated_Vibe_Pack");
      if (!packName) return;
      const res = await aceClient.exportVibePack(activeId, {
        packName,
        title: activeDetail?.song.title,
        abc: abcSource,
        bpm,
        keyscale: pipeline.plan?.keyscale || activeDetail?.options.keyscale,
        timesignature: beatsPerBar,
        seed: activeDetail?.options.seed,
      });
      setExportToast({ label: `Vibe Pack (${res.files.length} files)`, folderPath: res.folderPath });
      window.setTimeout(() => setExportToast(null), 6000);
      return;
    }

    if (!abcSource) return;
    if (kind === "abc") {
      downloadBlob(exportAbcBlob(abcSource), `${titleBase}.abc`);
      return;
    }
    if (!parsed) return;
    if (kind === "mid") {
      if (activeId) {
        const timedRes = await aceClient.getTimedScore(activeId).catch(() => null);
        if (timedRes?.timedEvents?.notes?.length) {
          const bytes = encodeTimedEventsMidi(timedRes.timedEvents, {
            title: titleBase,
            fallbackBpm: Number(bpm) || parsed.headers.bpm || 120,
            offsetMs,
          });
          downloadBlob(
            new Blob([bytes.buffer as ArrayBuffer], { type: "audio/midi" }),
            `${titleBase}_timed.mid`
          );
          return;
        }
      }
      const bytes = encodeStandardMidi(parsed, { offsetMs });
      downloadBlob(
        new Blob([bytes.buffer as ArrayBuffer], { type: "audio/midi" }),
        `${titleBase}.mid`
      );
    } else if (kind === "xml") {
      const xml = encodeMusicXml(parsed);
      downloadBlob(
        new Blob([xml], { type: "application/vnd.recordare.musicxml+xml" }),
        `${titleBase}.musicxml`
      );
    }
  };

  return (
    <footer className="h-16 px-3 border-t border-[#222A38] bg-[#0D1017] flex items-center justify-between gap-3 select-none shrink-0 relative">
      {/* Left: Transport Controls */}
      <div className="flex items-center gap-1.5">
        <button
          onClick={() => seek(0)}
          className="p-2 rounded bg-[#141923] hover:bg-[#1E2534] border border-[#242C3A] text-[#CBD5E1]"
          title="Return to Zero (RTZ)"
        >
          <SkipBack className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => void togglePlay()}
          disabled={maxFrontier <= 0}
          className={`p-2 rounded border transition ${
            isPlaying
              ? "bg-[#F59E0B] border-[#F59E0B] text-[#0A0C10]"
              : "bg-[#2EE6A6]/20 hover:bg-[#2EE6A6]/30 border-[#2EE6A6]/60 text-[#2EE6A6]"
          } disabled:opacity-35`}
          title="Play / Pause (Space)"
        >
          {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
        </button>
        <button
          onClick={stopPlayback}
          disabled={maxFrontier <= 0}
          className="p-2 rounded bg-[#141923] hover:bg-[#1E2534] border border-[#242C3A] text-[#CBD5E1] disabled:opacity-35"
          title="Stop Playback"
        >
          <Square className="w-3.5 h-3.5 fill-current" />
        </button>
        <button
          onClick={() => setLoop(!loopEnabled)}
          className={`p-2 rounded border ${
            loopEnabled
              ? "bg-[#A78BFA]/20 border-[#A78BFA] text-[#A78BFA]"
              : "bg-[#141923] border-[#242C3A] text-[#7D889B] hover:text-white"
          }`}
          title="Loop (L)"
        >
          <Repeat className="w-3.5 h-3.5" />
        </button>

        {compareId && (
          <button
            onClick={toggleDeckAB}
            className={`ml-1 px-2.5 py-1.5 rounded font-mono-num text-[11px] font-bold border ${
              abCrossfade < 0.5
                ? "bg-[#2EE6A6]/15 border-[#2EE6A6]/50 text-[#2EE6A6]"
                : "bg-[#F45D48]/20 border-[#F45D48] text-[#F45D48]"
            }`}
            title="Toggle Deck A / Deck B (Shortcut: A / B)"
          >
            DECK {abCrossfade < 0.5 ? "A" : "B"}
          </button>
        )}
      </div>

      {/* Center: Timecode + Bar·Beat */}
      <div className="flex items-center gap-4 recessed-screen rounded px-3 py-1">
        <div>
          <div className="hardware-label text-[8px]">TIMECODE</div>
          <div className="font-mono-num text-sm font-bold text-white">
            {fmtTime(positionSec)} <span className="text-[#566175]">/ {fmtTime(maxFrontier)}</span>
          </div>
        </div>
        <div className="h-6 w-px bg-[#222A38]" />
        <div>
          <div className="hardware-label text-[8px]">BAR · BEAT</div>
          <div className="font-mono-num text-sm font-bold text-[#F59E0B]">
            {String(bar).padStart(3, "0")}.{beat}.{sub}{" "}
            <span className="text-[10px] text-[#7D889B] font-normal">
              ♩{Math.round(bpm)} · {beatsPerBar}/4
            </span>
          </div>
        </div>
      </div>

      {/* Right: LED Meters + Master Gain + Export + Live Gen Controls */}
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2 recessed-screen rounded px-2.5 py-1">
          <LedMeter peakL={meters.peakL} peakR={meters.peakR} segments={20} />
          <div className="font-mono-num text-[9px] text-right w-12">
            <div className="text-[#6E788A]">LUFS</div>
            <div className="text-[#2EE6A6] font-bold">
              {meters.lufs > -65 ? meters.lufs.toFixed(1) : "--"}
            </div>
          </div>
        </div>

        <button
          onClick={() => setBypass(!bypassMastering)}
          className={`px-2 py-1 rounded font-mono-num text-[10px] border ${
            bypassMastering
              ? "bg-[#F45D48]/20 border-[#F45D48] text-[#F45D48]"
              : "bg-[#141923] border-[#242C3A] text-[#2EE6A6]"
          }`}
          title="Toggle Mastering Rack Bypass (M)"
        >
          FX {bypassMastering ? "OFF" : "ON"}
        </button>

        <RotaryKnob
          label="MASTER"
          value={mastering.masterGainDb}
          min={-40}
          max={6}
          step={0.5}
          defaultValue={-1}
          unit="dB"
          accent="teal"
          midiTarget="masterGainDb"
          size={32}
          onChange={(v) => updateMastering({ masterGainDb: v })}
        />

        {/* Export Dropdown */}
        <div className="relative flex items-center gap-2">
          {exportToast && (
            <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-[#2EE6A6]/15 border border-[#2EE6A6]/40 text-[10px] text-[#2EE6A6] font-mono-num">
              <span>{exportToast.label}</span>
              {exportToast.folderPath && (
                <button
                  onClick={() => void aceClient.openFolder(exportToast.folderPath!)}
                  className="underline font-bold flex items-center gap-0.5"
                >
                  <FolderOpen className="w-3 h-3" /> Open
                </button>
              )}
            </div>
          )}
          <button
            onClick={() => setExportOpen((v) => !v)}
            disabled={!activeId && !editedAbc && !pipeline.abcText}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#18202D] hover:bg-[#222D3F] border border-[#2C374A] disabled:opacity-40 text-xs font-display font-semibold text-white"
          >
            <Download className="w-3.5 h-3.5 text-[#2EE6A6]" />
            EXPORT
            <ChevronDown className="w-3 h-3" />
          </button>

          {exportOpen && (
            <div className="absolute right-0 bottom-12 z-50 w-64 hardware-panel rounded-md p-1 shadow-2xl text-xs">
              {[
                { id: "daw" as const, label: "Cubase DAW Pack (Audio+MIDI+Stems)", badge: "DAW" },
                { id: "vibe" as const, label: "Save to Vibe Pack (LoRA Triplet)", badge: "LORA" },
                { id: "release_pkg" as const, label: "Tagged Release Audio + Report...", badge: "TAGS" },
                { id: "video_karaoke" as const, label: "MP4 Visualizer + Karaoke...", badge: "MP4" },
                { id: "mastered" as const, label: "Mastered 24-bit WAV", badge: "FX" },
                { id: "mastered_flac" as const, label: "Mastered 24-bit FLAC", badge: "FX" },
                { id: "flac" as const, label: "Lossless FLAC (-16 LUFS)", badge: "RAW" },
                { id: "wav" as const, label: "24-bit WAV (-16 LUFS)", badge: "RAW" },
                { id: "mp3" as const, label: "MP3 Stereo", badge: "RAW" },
                { id: "mid" as const, label: "Standard MIDI (.mid)", badge: "SCORE" },
                { id: "xml" as const, label: "MusicXML (.musicxml)", badge: "SCORE" },
                { id: "abc" as const, label: "ABC Notation (.abc)", badge: "SCORE" },
              ].map((item) => {
                const isMasterBusy =
                  masterBouncing && (item.id === "mastered" || item.id === "mastered_flac");
                return (
                  <button
                    key={item.id}
                    disabled={isMasterBusy}
                    onClick={() => void handleExport(item.id)}
                    className="w-full flex items-center justify-between px-2.5 py-1.5 rounded hover:bg-[#1E2635] disabled:opacity-45 text-left text-[#D3DCE8] hover:text-white"
                  >
                    <span>{item.label}</span>
                    <span className="font-mono-num text-[9px] text-[#2EE6A6]">{item.badge}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Live Cancel / Pause */}
        {generating && (
          <div className="flex items-center gap-1">
            <button
              onClick={() => void pauseGeneration()}
              className="px-2.5 py-1.5 rounded bg-[#F59E0B]/20 hover:bg-[#F59E0B]/35 border border-[#F59E0B] text-[#F59E0B] font-mono-num text-[10px] font-bold"
            >
              PAUSE GEN
            </button>
            <button
              onClick={() => void stopGeneration()}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#F45D48]/20 hover:bg-[#F45D48]/35 border border-[#F45D48] text-[#F45D48] font-mono-num text-[10px] font-bold"
            >
              <StopCircle className="w-3.5 h-3.5" /> STOP
            </button>
          </div>
        )}
      </div>

      <ReleaseExportModal
        open={releaseModal !== null}
        initialTab={releaseModal || "audio"}
        onClose={() => setReleaseModal(null)}
      />
    </footer>
  );
};
