import React, { useEffect, useState } from "react";
import { CheckCircle2, Disc3, Download, Music, Scissors, Sparkles, Upload } from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { parseAbcHeaders, scaleAbcTempo, stripAbcChords, transposeAbc } from "../music/abcModel.ts";
import { useComposerStore, type QualityPreset } from "../stores/useComposerStore.ts";
import { useDaemonStore } from "../stores/useDaemonStore.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";
import type { TimedTranscriptionEvents } from "../stores/types.ts";
import { AceStepPanel } from "./AceStepPanel.tsx";
import type { StudioTab } from "./TopBar.tsx";

interface CoverRemixWorkspaceProps {
  onSelectTab: (tab: StudioTab) => void;
}

export const CoverRemixWorkspace: React.FC<CoverRemixWorkspaceProps> = ({ onSelectTab }) => {
  const sheetsageStatus = useDaemonStore((s) => s.sheetsageStatus);
  const taskLogs = useDaemonStore((s) => s.taskLogs);
  const refreshSheetSage = useDaemonStore((s) => s.refreshSheetSage);
  const triggerInstallSheetSage = useDaemonStore((s) => s.triggerInstallSheetSage);

  const sessions = useSessionStore((s) => s.sessions);
  const savedPrompts = useSessionStore((s) => s.savedPrompts);
  const refreshLibrary = useSessionStore((s) => s.refreshLibrary);
  const selectTakeB = useSessionStore((s) => s.selectTakeB);
  const generateSong = useSessionStore((s) => s.generateSong);

  const defaultQuality = useComposerStore((s) => s.qualityPreset);

  const [sourceId, setSourceId] = useState<string>("");
  const [sourceDuration, setSourceDuration] = useState<number>(0);
  const [transcribedAbc, setTranscribedAbc] = useState<string>("");
  const [coverCaption, setCoverCaption] = useState<string>(
    "Acoustic folk trio, fingerpicked steel-string guitar, warm upright bass, intimate female vocal"
  );
  const [coverLyrics, setCoverLyrics] = useState<string>("");
  const [selectedVaultId, setSelectedVaultId] = useState<string>("");
  const [loadVaultLyrics, setLoadVaultLyrics] = useState<boolean>(false);
  const [melodyOnly, setMelodyOnly] = useState<boolean>(false);
  const [startSec, setStartSec] = useState<string>("");
  const [endSec, setEndSec] = useState<string>("");
  const [baseBpm, setBaseBpm] = useState<number>(0);
  const [targetBpm, setTargetBpm] = useState<string>("");
  const [semitones, setSemitones] = useState<number>(0);
  const [coverQuality, setCoverQuality] = useState<QualityPreset>(
    defaultQuality === "custom" ? "janek32" : defaultQuality
  );
  const [uploading, setUploading] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [timedEvents, setTimedEvents] = useState<TimedTranscriptionEvents | null>(null);
  const [coverEngine, setCoverEngine] = useState<"flash" | "acestep15">("flash");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void refreshSheetSage();
  }, [refreshSheetSage]);

  const handleUploadFile = async (file: File) => {
    setError(null);
    setUploading(true);
    try {
      const res = await aceClient.uploadAudio(file, "default");
      await refreshLibrary();
      setSourceId(res.id);
      const detail = await aceClient.getSession(res.id).catch(() => null);
      if (detail?.song?.caption) setCoverCaption(detail.song.caption);
      if (detail?.song?.lyrics) setCoverLyrics(detail.song.lyrics);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const handleTranscribe = async () => {
    if (!sourceId) return;
    setError(null);
    setTranscribing(true);
    try {
      const res = await aceClient.transcribeCoverAdvanced({
        sessionId: sourceId,
        melodyOnly,
        startSec: startSec.trim() ? Number(startSec) : null,
        endSec: endSec.trim() ? Number(endSec) : null,
      });
      setTranscribedAbc(res.abc);
      setTimedEvents(res.timedEvents ?? null);
      setSourceDuration(res.seconds);
      const hdr = parseAbcHeaders(res.abc);
      setBaseBpm(hdr.bpm);
      setTargetBpm(String(Math.round(hdr.bpm)));
      setSemitones(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTranscribing(false);
    }
  };

  const applyTempoBpm = (nextBpm: number) => {
    if (!transcribedAbc.trim() || !Number.isFinite(nextBpm) || nextBpm < 30) return;
    const clamped = Math.max(30, Math.min(260, Math.round(nextBpm)));
    setTargetBpm(String(clamped));
    setTranscribedAbc((prev) => scaleAbcTempo(prev, clamped));
  };

  const handleTranspose = (delta: number) => {
    if (!transcribedAbc.trim()) return;
    setTranscribedAbc((prev) => transposeAbc(prev, delta));
    setSemitones((s) => s + delta);
  };

  const handleGenerateCover = async () => {
    if (!transcribedAbc.trim() || !coverCaption.trim()) return;
    setError(null);
    const chosenSteps = coverQuality === "draft15" ? 15 : coverQuality === "ultra50" ? 50 : 32;
    const chosenSampler = coverQuality === "ultra50" ? "euler50" : "ab3";
    const parsedTargetBpm = Number(targetBpm);
    const scaledDuration =
      sourceDuration > 0 && baseBpm > 0 && parsedTargetBpm > 0
        ? Math.round(sourceDuration * (baseBpm / parsedTargetBpm) * 10) / 10
        : sourceDuration > 0
          ? sourceDuration
          : undefined;
    try {
      if (sourceId) {
        await selectTakeB(sourceId);
      }
      onSelectTab("studio");
      await generateSong({
        caption: coverCaption.trim(),
        lyrics: coverLyrics.trim(),
        score: transcribedAbc.trim(),
        duration: scaledDuration,
        bpm: parsedTargetBpm > 0 ? parsedTargetBpm : undefined,
        sampler: chosenSampler,
        steps: chosenSteps,
        cfg_scale: 1.0,
        redo: 16,
        abc: true,
        music: true,
        streaming: true,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex-1 flex flex-col gap-3 p-3 overflow-y-auto">
      <div className="hardware-panel rounded-lg p-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <Disc3 className="w-5 h-5 text-[#F45D48]" />
          <div>
            <div className="font-display text-sm font-bold text-white">
              COVER & REMIX STUDIO (SHEETSAGE2 AUDIO-TO-SCORE)
            </div>
            <div className="text-xs text-[#7D889B]">
              Upload any MP3/WAV/FLAC or pick a library take → transcribe melody & chords → re-style & A/B compare.
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex bg-[#0B0E14] rounded border border-[#232B3A] p-0.5 font-mono-num text-[10px]">
            <button
              onClick={() => setCoverEngine("flash")}
              className={`px-2.5 py-1 rounded ${
                coverEngine === "flash" ? "bg-[#1D2534] text-[#2EE6A6]" : "text-[#7D889B]"
              }`}
            >
              ACE Flash (SheetSage2)
            </button>
            <button
              onClick={() => setCoverEngine("acestep15")}
              className={`px-2.5 py-1 rounded ${
                coverEngine === "acestep15" ? "bg-[#1D2534] text-[#A78BFA]" : "text-[#7D889B]"
              }`}
            >
              ACE-Step 1.5 (Repaint/Extract)
            </button>
          </div>
          {sheetsageStatus?.ready ? (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#2EE6A6]/15 border border-[#2EE6A6]/40 text-[#2EE6A6] text-xs font-mono-num">
              <CheckCircle2 className="w-4 h-4" />
              SheetSage2 Ready
            </div>
          ) : (
            <button
              onClick={() => void triggerInstallSheetSage()}
              disabled={taskLogs?.running}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#F59E0B] hover:bg-[#d98c09] disabled:opacity-50 text-[#0A0C10] text-xs font-bold"
            >
              <Download className="w-3.5 h-3.5" />
              {taskLogs?.running ? "Installing SheetSage2..." : "Install SheetSage2 + MERT-v2 (~2.7 GB)"}
            </button>
          )}
        </div>
      </div>

      {taskLogs && taskLogs.task === "sheetsage2" && (
        <div className="recessed-screen rounded-md p-2.5 max-h-36 overflow-y-auto font-mono-num text-[11px] text-[#B7C2D4]">
          {taskLogs.lines.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      )}

      {error && (
        <div className="px-3 py-2 rounded bg-[#F45D48]/15 border border-[#F45D48]/50 text-xs text-[#F45D48]">
          {error}
        </div>
      )}

      {coverEngine === "acestep15" ? (
        <AceStepPanel />
      ) : (
      <div className="grid grid-cols-12 gap-3 flex-1 min-h-0">
        <div className="col-span-5 hardware-panel rounded-lg p-3 flex flex-col gap-3">
          <span className="hardware-label text-[#2EE6A6]">1. SOURCE AUDIO TRACK</span>

          <label
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const file = e.dataTransfer.files?.[0];
              if (file) void handleUploadFile(file);
            }}
            className="border-2 border-dashed border-[#2A3446] hover:border-[#2EE6A6]/60 rounded-lg p-5 text-center cursor-pointer bg-[#0B0E14] transition"
          >
            <Upload className="w-7 h-7 text-[#2EE6A6] mx-auto mb-1.5" />
            <div className="text-xs font-medium text-white">
              {uploading ? "Uploading audio..." : "Drop MP3 / WAV / FLAC here or click to browse"}
            </div>
            <div className="text-[10px] text-[#6E788A] mt-1">Up to 300 MB · Reads embedded tags</div>
            <input
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleUploadFile(file);
              }}
            />
          </label>

          <div>
            <span className="hardware-label text-[9px]">OR PICK FROM LIBRARY TAKES</span>
            <select
              value={sourceId}
              onChange={(e) => {
                const id = e.target.value;
                setSourceId(id);
                const found = sessions.find((s) => s.id === id);
                if (found) setSourceDuration(found.seconds);
              }}
              className="w-full mt-1 bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1.5 text-xs text-white outline-none"
            >
              <option value="">Select a song...</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title || s.caption.slice(0, 40)} ({Math.round(s.seconds)}s)
                </option>
              ))}
            </select>
          </div>

          {/* Clip Trim + Melody-Only Reharmonization Options */}
          <div className="grid grid-cols-12 gap-1.5 items-center bg-[#0D1119] border border-[#222A38] rounded p-2">
            <div className="col-span-6 flex items-center gap-1 font-mono-num text-[10px]">
              <Scissors className="w-3 h-3 text-[#F59E0B] shrink-0" />
              <input
                type="number"
                min={0}
                value={startSec}
                onChange={(e) => setStartSec(e.target.value)}
                placeholder="Start s"
                className="w-16 bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-0.5 text-white outline-none"
                title="Optional clip start time (seconds)"
              />
              <span className="text-[#566175]">–</span>
              <input
                type="number"
                min={1}
                value={endSec}
                onChange={(e) => setEndSec(e.target.value)}
                placeholder="End s"
                className="w-16 bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-0.5 text-white outline-none"
                title="Optional clip end time (seconds)"
              />
            </div>
            <label className="col-span-6 flex items-center justify-end gap-1.5 cursor-pointer text-[10px] text-[#CBD5E1]">
              <input
                type="checkbox"
                checked={melodyOnly}
                onChange={(e) => setMelodyOnly(e.target.checked)}
                className="accent-[#A78BFA]"
              />
              <span title="Omit original chords so ACE Flash can freely reharmonize the melody">
                Melody-Only (Reharmonize)
              </span>
            </label>
          </div>

          <button
            onClick={() => void handleTranscribe()}
            disabled={!sourceId || transcribing}
            className="flex items-center justify-center gap-2 py-2 rounded bg-[#A78BFA]/20 hover:bg-[#A78BFA]/35 border border-[#A78BFA] disabled:opacity-40 text-[#A78BFA] text-xs font-bold"
          >
            <Music className="w-4 h-4" />
            {transcribing ? "Transcribing Melody & Chords..." : "Transcribe Score (ABC)"}
          </button>

          {/* Tempo Flip + Key Transpose Transform Bar */}
          {transcribedAbc.trim() && (
            <div className="flex items-center justify-between gap-1 flex-wrap bg-[#0D1119] border border-[#222A38] rounded p-1.5 font-mono-num text-[10px]">
              <div className="flex items-center gap-1">
                {[0.5, 0.75, 1.0, 1.25].map((f) => (
                  <button
                    key={f}
                    onClick={() => baseBpm > 0 && applyTempoBpm(baseBpm * f)}
                    className="px-1.5 py-0.5 rounded bg-[#161D2B] hover:bg-[#2EE6A6]/20 text-[#2EE6A6] border border-[#252E3E]"
                    title={`Scale tempo to ${f}x`}
                  >
                    {f}×
                  </button>
                ))}
                <input
                  type="number"
                  value={targetBpm}
                  onChange={(e) => setTargetBpm(e.target.value)}
                  onBlur={() => targetBpm && applyTempoBpm(Number(targetBpm))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && targetBpm) applyTempoBpm(Number(targetBpm));
                  }}
                  className="w-12 bg-[#0B0E14] border border-[#242C3A] rounded px-1 py-0.5 text-white text-center"
                  title="Target BPM (press Enter to apply)"
                />
                <span className="text-[#6E788A]">BPM</span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => handleTranspose(-1)}
                  className="px-1.5 py-0.5 rounded bg-[#161D2B] hover:bg-[#232D42] text-white border border-[#252E3E]"
                >
                  -1 st
                </button>
                <span className="text-[#F59E0B] px-1">
                  {semitones > 0 ? `+${semitones}` : semitones} st
                </span>
                <button
                  onClick={() => handleTranspose(1)}
                  className="px-1.5 py-0.5 rounded bg-[#161D2B] hover:bg-[#232D42] text-white border border-[#252E3E]"
                >
                  +1 st
                </button>
                <button
                  onClick={() => setTranscribedAbc((prev) => stripAbcChords(prev))}
                  className="px-1.5 py-0.5 rounded bg-[#A78BFA]/15 hover:bg-[#A78BFA]/30 text-[#A78BFA] border border-[#A78BFA]/40"
                  title="Strip chord symbols from score body"
                >
                  No Chords
                </button>
              </div>
            </div>
          )}

          <div className="flex-1 flex flex-col min-h-[140px]">
            <div className="flex items-center justify-between mb-1">
              <span className="hardware-label text-[9px]">TRANSCRIBED ABC SCORE</span>
              {timedEvents && (
                <span className="font-mono-num text-[9px] text-[#2EE6A6]">
                  Timed: {timedEvents.notes.length} notes · {timedEvents.chords.length} chords · {timedEvents.beats.length} beats
                </span>
              )}
            </div>
            <textarea
              value={transcribedAbc}
              onChange={(e) => setTranscribedAbc(e.target.value)}
              placeholder="Transcribed ABC melody + chord chart will appear here..."
              className="flex-1 recessed-screen rounded p-2 font-mono-num text-[11px] text-[#E6EDF3] outline-none resize-none"
            />
          </div>
        </div>

        <div className="col-span-7 hardware-panel rounded-lg p-3 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="hardware-label text-[#F59E0B]">2. RE-STYLE & GENERATE COVER</span>
            <div className="flex items-center gap-2">
              <select
                value={selectedVaultId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedVaultId(id);
                  const sp = savedPrompts.find((p) => p.id === id);
                  if (sp) {
                    setCoverCaption(sp.caption);
                    if (loadVaultLyrics && sp.lyrics) setCoverLyrics(sp.lyrics);
                  }
                }}
                className="bg-[#0B0E14] border border-[#A78BFA]/40 rounded px-2 py-1 text-[11px] text-[#E6EDF3] outline-none max-w-[260px]"
              >
                <option value="">Load Style from VAULT ({savedPrompts.length})...</option>
                {savedPrompts.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.name}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-1 text-[10px] text-[#8A96AA] cursor-pointer">
                <input
                  type="checkbox"
                  checked={loadVaultLyrics}
                  onChange={(e) => setLoadVaultLyrics(e.target.checked)}
                  className="accent-[#2EE6A6]"
                />
                <span>+ Lyrics</span>
              </label>
            </div>
          </div>

          <div>
            <span className="hardware-label text-[9px]">NEW STYLE DESCRIPTION</span>
            <textarea
              value={coverCaption}
              onChange={(e) => setCoverCaption(e.target.value)}
              rows={4}
              className="w-full mt-1 recessed-screen rounded p-2.5 text-xs text-white outline-none focus:border-[#F59E0B] resize-none"
            />
          </div>

          <div className="flex-1 flex flex-col min-h-[140px]">
            <span className="hardware-label text-[9px]">COVER LYRICS (OPTIONAL OVERRIDE)</span>
            <textarea
              value={coverLyrics}
              onChange={(e) => setCoverLyrics(e.target.value)}
              placeholder="Leave empty to keep original's vibe or write new section-tagged lyrics..."
              className="flex-1 mt-1 recessed-screen rounded p-2.5 font-mono-num text-xs text-white outline-none focus:border-[#2EE6A6] resize-none"
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#1F2735] flex-wrap">
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[#8A96AA]">
                Original loads onto <strong className="text-[#F45D48]">Deck B</strong>.
              </span>
              <div className="flex bg-[#0B0E14] border border-[#232B3A] rounded p-0.5">
                {(
                  [
                    { id: "draft15", label: "Draft 15" },
                    { id: "janek32", label: "Janek 32" },
                    { id: "ultra50", label: "Ultra 50" },
                  ] as Array<{ id: QualityPreset; label: string }>
                ).map((q) => (
                  <button
                    key={q.id}
                    onClick={() => setCoverQuality(q.id)}
                    className={`px-2 py-0.5 rounded font-mono-num text-[10px] ${
                      coverQuality === q.id
                        ? "bg-[#F59E0B]/20 text-[#F59E0B] border border-[#F59E0B]/40"
                        : "text-[#7D889B] hover:text-white"
                    }`}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </div>
            <button
              onClick={() => void handleGenerateCover()}
              disabled={!transcribedAbc.trim() || !coverCaption.trim()}
              className="flex items-center gap-2 px-4 py-2 rounded bg-gradient-to-r from-[#F45D48] to-[#F59E0B] disabled:opacity-40 text-white text-xs font-display font-bold"
            >
              <Sparkles className="w-4 h-4" /> Generate Cover & A/B Compare
            </button>
          </div>
        </div>
      </div>
      )}
    </div>
  );
};
