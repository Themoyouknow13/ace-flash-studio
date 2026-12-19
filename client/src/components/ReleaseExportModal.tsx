import React, { useEffect, useState } from "react";
import { Film, FolderOpen, Music, Sparkles, X } from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";
import type { ReleaseExportResult, VideoExportResult } from "../stores/types.ts";

interface ReleaseExportModalProps {
  open: boolean;
  initialTab?: "audio" | "video";
  onClose: () => void;
}

export const ReleaseExportModal: React.FC<ReleaseExportModalProps> = ({
  open,
  initialTab = "audio",
  onClose,
}) => {
  const activeId = useSessionStore((s) => s.activeId);
  const activeDetail = useSessionStore((s) => s.activeDetail);

  const [tab, setTab] = useState<"audio" | "video">(initialTab);
  const [format, setFormat] = useState<"flac24" | "flac16" | "wav32" | "wav24" | "wav16" | "mp3">("flac24");
  const [sampleRate, setSampleRate] = useState(48000);
  const [targetLufs, setTargetLufs] = useState<string>("-14");
  const [mp3Kbps, setMp3Kbps] = useState(320);
  const [artist, setArtist] = useState("ACE Flash Studio");
  const [album, setAlbum] = useState("ACE Flash Studio Sessions");

  const [aspect, setAspect] = useState<"16:9" | "9:16" | "1:1">("16:9");
  const [visualizer, setVisualizer] = useState<"waveform" | "spectrum" | "ring" | "sleeve">("waveform");
  const [burnKaraoke, setBurnKaraoke] = useState(true);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audioRes, setAudioRes] = useState<ReleaseExportResult | null>(null);
  const [videoRes, setVideoRes] = useState<VideoExportResult | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setError(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    setAudioRes(null);
    setVideoRes(null);
    setError(null);
  }, [activeId]);

  if (!open) return null;

  const title = activeDetail?.song.title || (activeId ? `Track_${activeId.slice(0, 8)}` : "Track");

  const handleExportAudio = async () => {
    if (!activeId) return;
    setBusy(true);
    setError(null);
    setAudioRes(null);
    try {
      const res = await aceClient.exportReleaseAudio(activeId, {
        format,
        sampleRate,
        targetLufs: targetLufs === "native" ? null : Number(targetLufs),
        mp3Kbps,
        title,
        artist,
        album,
      });
      setAudioRes(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExportVideo = async () => {
    if (!activeId) return;
    setBusy(true);
    setError(null);
    setVideoRes(null);
    try {
      const res = await aceClient.exportKaraokeVideo(activeId, {
        aspect,
        visualizer,
        burnKaraoke,
        title,
      });
      setVideoRes(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-[560px] max-w-[96vw] hardware-panel rounded-lg p-4 space-y-3 border border-[#2C374A]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#2EE6A6]" />
            <span className="font-display text-sm font-bold text-white">
              RELEASE PACKAGE & MUSIC VIDEO EXPORTER
            </span>
          </div>
          <button onClick={onClose} className="text-[#7D889B] hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex bg-[#0B0E14] rounded border border-[#232B3A] p-0.5 text-xs font-mono-num">
          <button
            onClick={() => setTab("audio")}
            className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded ${
              tab === "audio" ? "bg-[#1D2534] text-[#2EE6A6]" : "text-[#7D889B]"
            }`}
          >
            <Music className="w-3.5 h-3.5" /> Tagged Audio + Loudness Report
          </button>
          <button
            onClick={() => setTab("video")}
            className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded ${
              tab === "video" ? "bg-[#1D2534] text-[#A78BFA]" : "text-[#7D889B]"
            }`}
          >
            <Film className="w-3.5 h-3.5" /> MP4 Visualizer + Word Karaoke
          </button>
        </div>

        {tab === "audio" ? (
          <div className="space-y-2.5 text-xs">
            <div className="grid grid-cols-3 gap-2 font-mono-num">
              <label className="flex flex-col gap-1">
                <span className="text-[9px] text-[#7D889B]">FORMAT</span>
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value as typeof format)}
                  className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-white"
                >
                  <option value="flac24">24-bit FLAC (Tagged)</option>
                  <option value="flac16">16-bit FLAC (Tagged)</option>
                  <option value="wav32">32-bit Float WAV</option>
                  <option value="wav24">24-bit WAV</option>
                  <option value="wav16">16-bit WAV</option>
                  <option value="mp3">MP3 Stereo (ID3)</option>
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[9px] text-[#7D889B]">LOUDNESS TARGET</span>
                <select
                  value={targetLufs}
                  onChange={(e) => setTargetLufs(e.target.value)}
                  className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-[#F59E0B]"
                >
                  <option value="native">Native (Untouched)</option>
                  <option value="-14">-14 LUFS (Streaming)</option>
                  <option value="-16">-16 LUFS (Apple / Podcast)</option>
                  <option value="-23">-23 LUFS (Broadcast)</option>
                  <option value="-9">-9 LUFS (Club Master)</option>
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[9px] text-[#7D889B]">SAMPLE RATE</span>
                <select
                  value={sampleRate}
                  onChange={(e) => setSampleRate(Number(e.target.value))}
                  className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-white"
                >
                  <option value={44100}>44.1 kHz</option>
                  <option value={48000}>48 kHz</option>
                  <option value={96000}>96 kHz</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2 font-mono-num">
              <label className="flex flex-col gap-1">
                <span className="text-[9px] text-[#7D889B]">ARTIST TAG</span>
                <input
                  value={artist}
                  onChange={(e) => setArtist(e.target.value)}
                  className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-white"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[9px] text-[#7D889B]">ALBUM TAG</span>
                <input
                  value={album}
                  onChange={(e) => setAlbum(e.target.value)}
                  className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-white"
                />
              </label>
            </div>

            {format === "mp3" && (
              <label className="flex items-center gap-2 font-mono-num text-[11px] text-[#CBD5E1]">
                <span>MP3 Bitrate:</span>
                {[128, 192, 256, 320].map((k) => (
                  <button
                    key={k}
                    onClick={() => setMp3Kbps(k)}
                    className={`px-2 py-0.5 rounded border ${
                      mp3Kbps === k
                        ? "bg-[#2EE6A6]/20 border-[#2EE6A6] text-[#2EE6A6]"
                        : "bg-[#0B0E14] border-[#242C3A]"
                    }`}
                  >
                    {k} kbps
                  </button>
                ))}
              </label>
            )}

            <button
              onClick={() => void handleExportAudio()}
              disabled={!activeId || busy}
              className="w-full py-2 rounded bg-[#2EE6A6] hover:bg-[#25cf95] disabled:opacity-40 text-[#0A0C10] font-bold"
            >
              {busy ? "Exporting & Embedding Cover + Tags..." : "Export Tagged Release Audio"}
            </button>

            {audioRes && (
              <div className="recessed-screen rounded p-2.5 space-y-1 font-mono-num text-[10px]">
                <div className="flex items-center justify-between text-[#2EE6A6] font-bold">
                  <span>Saved {audioRes.fileName}</span>
                  <button
                    onClick={() => void aceClient.openFolder(audioRes.folderPath)}
                    className="underline flex items-center gap-1"
                  >
                    <FolderOpen className="w-3 h-3" /> Open Folder
                  </button>
                </div>
                <div className="text-[#CBD5E1]">
                  Before: {audioRes.before.integratedLufs} LUFS ({audioRes.before.truePeakDbTp} dBTP) → After:{" "}
                  <strong className="text-white">
                    {audioRes.after.integratedLufs} LUFS ({audioRes.after.truePeakDbTp} dBTP)
                  </strong>
                </div>
                <div className="text-[#8A96AA]">
                  Tags + Artwork embedded: {audioRes.tagged ? "Yes (Vorbis/ID3 + Cover PNG)" : "WAV Container"} · SHA {audioRes.sha256}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2.5 text-xs">
            <div className="grid grid-cols-2 gap-2 font-mono-num">
              <label className="flex flex-col gap-1">
                <span className="text-[9px] text-[#7D889B]">ASPECT RATIO</span>
                <select
                  value={aspect}
                  onChange={(e) => setAspect(e.target.value as typeof aspect)}
                  className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-white"
                >
                  <option value="16:9">16:9 Landscape (1920×1080)</option>
                  <option value="9:16">9:16 Shorts / Reels (1080×1920)</option>
                  <option value="1:1">1:1 Square (1080×1080)</option>
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[9px] text-[#7D889B]">VISUALIZER STYLE</span>
                <select
                  value={visualizer}
                  onChange={(e) => setVisualizer(e.target.value as typeof visualizer)}
                  className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-[#A78BFA]"
                >
                  <option value="waveform">Glowing Waveform</option>
                  <option value="spectrum">Log Frequency Spectrum Bars</option>
                  <option value="ring">Polar Vectorscope Ring</option>
                  <option value="sleeve">Minimal Sleeve Level Bar</option>
                </select>
              </label>
            </div>

            <label className="flex items-center gap-2 cursor-pointer text-[#CBD5E1] font-mono-num text-[11px]">
              <input
                type="checkbox"
                checked={burnKaraoke}
                onChange={(e) => setBurnKaraoke(e.target.checked)}
                className="accent-[#A78BFA]"
              />
              <span>
                Align & Burn Word-Level Karaoke Lyrics (Faster-Whisper + Enhanced .LRC sidecar)
              </span>
            </label>

            <button
              onClick={() => void handleExportVideo()}
              disabled={!activeId || busy}
              className="w-full py-2 rounded bg-gradient-to-r from-[#A78BFA] to-[#2EE6A6] disabled:opacity-40 text-[#0A0C10] font-bold"
            >
              {busy ? "Aligning Karaoke & Encoding MP4..." : "Render MP4 Music Video"}
            </button>

            {videoRes && (
              <div className="recessed-screen rounded p-2.5 space-y-1 font-mono-num text-[10px]">
                <div className="flex items-center justify-between text-[#2EE6A6] font-bold">
                  <span>Rendered {videoRes.fileName}</span>
                  <button
                    onClick={() => void aceClient.openFolder(videoRes.folderPath)}
                    className="underline flex items-center gap-1"
                  >
                    <FolderOpen className="w-3 h-3" /> Open Folder
                  </button>
                </div>
                <div className="text-[#CBD5E1]">
                  {videoRes.resolution} · {videoRes.durationSec}s · {(videoRes.sizeBytes / (1024 * 1024)).toFixed(2)} MB
                  {videoRes.wordCount > 0 ? ` · ${videoRes.wordCount} karaoke words aligned` : ""}
                  {videoRes.lrcFileName ? ` · + ${videoRes.lrcFileName}` : ""}
                </div>
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="px-2.5 py-1.5 rounded bg-[#F45D48]/15 border border-[#F45D48]/40 text-[11px] text-[#F45D48] font-mono-num">
            {error}
          </div>
        )}
      </div>
    </div>
  );
};
