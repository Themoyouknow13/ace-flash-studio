import React, { useEffect, useState } from "react";
import { Download, Play, Power, Sparkles, Square } from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { useDaemonStore } from "../stores/useDaemonStore.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";
import type { AceStepStatus } from "../stores/types.ts";

export const AceStepPanel: React.FC = () => {
  const sessions = useSessionStore((s) => s.sessions);
  const activeId = useSessionStore((s) => s.activeId);
  const refreshLibrary = useSessionStore((s) => s.refreshLibrary);
  const selectTakeB = useSessionStore((s) => s.selectTakeB);
  const taskLogs = useDaemonStore((s) => s.taskLogs);

  const [status, setStatus] = useState<AceStepStatus | null>(null);
  const [taskType, setTaskType] = useState<"repaint" | "cover" | "extract" | "text2music">("repaint");
  const [srcSessionId, setSrcSessionId] = useState(activeId || "");
  const [prompt, setPrompt] = useState("Warm soulful Rhodes chords with crisp live pocket drums");
  const [lyrics, setLyrics] = useState("");
  const [repaintStart, setRepaintStart] = useState(15);
  const [repaintEnd, setRepaintEnd] = useState(30);
  const [repaintMode, setRepaintMode] = useState<"conservative" | "balanced" | "aggressive">("balanced");
  const [coverStrength, setCoverStrength] = useState(0.8);
  const [trackName, setTrackName] = useState("vocals");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshStatus = async () => {
    try {
      setStatus(await aceClient.getAceStepStatus());
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void refreshStatus();
  }, []);

  useEffect(() => {
    if (activeId && !srcSessionId) setSrcSessionId(activeId);
  }, [activeId, srcSessionId]);

  const handleInstall = async () => {
    setError(null);
    try {
      await aceClient.installAceStep();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePower = async () => {
    setError(null);
    setBusy(true);
    try {
      const next = status?.running ? await aceClient.stopAceStep() : await aceClient.startAceStep();
      setStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRun = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await aceClient.runAceStepTask({
        taskType,
        prompt,
        lyrics,
        srcSessionId: taskType !== "text2music" ? srcSessionId : undefined,
        repaintingStart: taskType === "repaint" ? repaintStart : undefined,
        repaintingEnd: taskType === "repaint" ? repaintEnd : undefined,
        repaintMode: taskType === "repaint" ? repaintMode : undefined,
        audioCoverStrength: taskType === "cover" ? coverStrength : undefined,
        trackName: taskType === "extract" ? trackName : undefined,
      });
      setMessage(`Completed ${res.taskType}: imported "${res.title}" onto Deck B!`);
      await refreshLibrary();
      await selectTakeB(res.importedSessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="hardware-panel rounded-lg p-3 space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#A78BFA]" />
            <span className="font-display text-sm font-bold text-white">
              ACE-STEP 1.5 ENGINE · REPAINT, AUDIO COVER & EXTRACT
            </span>
          </div>
          <p className="text-[11px] text-[#7D889B] mt-0.5">
            Inpaint a specific time range (`repaint`), remix directly from audio (`cover`), or extract isolated instruments (`extract`) on ROCm.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!status?.installed ? (
            <button
              onClick={() => void handleInstall()}
              disabled={taskLogs?.running}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#F59E0B] hover:brightness-110 disabled:opacity-40 text-[#0A0C10] text-xs font-bold"
            >
              <Download className="w-3.5 h-3.5" />
              {taskLogs?.running && taskLogs.task === "acestep-1.5"
                ? "Installing ACE-Step 1.5..."
                : "Install ACE-Step 1.5 (ROCm)"}
            </button>
          ) : (
            <button
              onClick={() => void handlePower()}
              disabled={busy}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-bold border ${
                status.running
                  ? "bg-[#2EE6A6]/20 border-[#2EE6A6] text-[#2EE6A6]"
                  : "bg-[#151B26] border-[#2C374A] text-white hover:border-[#2EE6A6]"
              }`}
            >
              {status.running ? <Square className="w-3.5 h-3.5" /> : <Power className="w-3.5 h-3.5" />}
              {status.running ? "ACE-Step 1.5 Online (Stop)" : "Start ACE-Step 1.5 Server"}
            </button>
          )}
        </div>
      </div>

      {taskLogs && taskLogs.task === "acestep-1.5" && (
        <div className="recessed-screen rounded p-2 max-h-32 overflow-y-auto font-mono-num text-[10px] text-[#B7C2D4]">
          {taskLogs.lines.map((ln, i) => (
            <div key={i}>{ln}</div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-12 gap-3 text-xs">
        <div className="col-span-4 space-y-2">
          <div className="flex bg-[#0B0E14] rounded border border-[#232B3A] p-0.5 font-mono-num text-[10px]">
            {(["repaint", "cover", "extract", "text2music"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTaskType(t)}
                className={`flex-1 py-1 rounded uppercase ${
                  taskType === t ? "bg-[#A78BFA]/25 text-[#A78BFA] font-bold" : "text-[#7D889B]"
                }`}
              >
                {t === "text2music" ? "generate" : t}
              </button>
            ))}
          </div>

          {taskType !== "text2music" && (
            <label className="flex flex-col gap-1">
              <span className="hardware-label text-[9px]">SOURCE SESSION TRACK</span>
              <select
                value={srcSessionId}
                onChange={(e) => setSrcSessionId(e.target.value)}
                className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1.5 text-white outline-none"
              >
                <option value="">Choose session...</option>
                {sessions.slice(0, 50).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title || s.caption.slice(0, 32)} ({Math.round(s.seconds)}s)
                  </option>
                ))}
              </select>
            </label>
          )}

          {taskType === "repaint" && (
            <div className="grid grid-cols-3 gap-1.5 font-mono-num text-[10px]">
              <label className="flex flex-col gap-0.5">
                <span className="text-[#7D889B]">START (S)</span>
                <input
                  type="number"
                  min={0}
                  value={repaintStart}
                  onChange={(e) => setRepaintStart(Number(e.target.value) || 0)}
                  className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-white"
                />
              </label>
              <label className="flex flex-col gap-0.5">
                <span className="text-[#7D889B]">END (S)</span>
                <input
                  type="number"
                  min={1}
                  value={repaintEnd}
                  onChange={(e) => setRepaintEnd(Number(e.target.value) || 1)}
                  className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-white"
                />
              </label>
              <label className="flex flex-col gap-0.5">
                <span className="text-[#7D889B]">MODE</span>
                <select
                  value={repaintMode}
                  onChange={(e) => setRepaintMode(e.target.value as typeof repaintMode)}
                  className="bg-[#0B0E14] border border-[#242C3A] rounded px-1 py-1 text-white"
                >
                  <option value="conservative">Conservative</option>
                  <option value="balanced">Balanced</option>
                  <option value="aggressive">Aggressive</option>
                </select>
              </label>
            </div>
          )}

          {taskType === "cover" && (
            <label className="flex flex-col gap-1 font-mono-num text-[10px]">
              <span className="text-[#7D889B]">AUDIO COVER STRENGTH ({coverStrength.toFixed(2)})</span>
              <input
                type="range"
                min={0.1}
                max={1.0}
                step={0.05}
                value={coverStrength}
                onChange={(e) => setCoverStrength(Number(e.target.value))}
                className="accent-[#A78BFA]"
              />
            </label>
          )}

          {taskType === "extract" && (
            <label className="flex flex-col gap-1 font-mono-num text-[10px]">
              <span className="text-[#7D889B]">TARGET TRACK / STEM</span>
              <select
                value={trackName}
                onChange={(e) => setTrackName(e.target.value)}
                className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-white"
              >
                {["vocals", "backing_vocals", "drums", "bass", "guitar", "piano", "synth", "strings", "brass"].map(
                  (tr) => (
                    <option key={tr} value={tr}>
                      {tr}
                    </option>
                  )
                )}
              </select>
            </label>
          )}
        </div>

        <div className="col-span-8 flex flex-col gap-2">
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Describe desired style / replacement region..."
            className="w-full recessed-screen rounded p-2 text-xs text-white outline-none resize-none"
          />
          <textarea
            rows={3}
            value={lyrics}
            onChange={(e) => setLyrics(e.target.value)}
            placeholder="Optional section-tagged lyrics for ACE-Step 1.5..."
            className="w-full recessed-screen rounded p-2 font-mono-num text-xs text-white outline-none resize-none"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono-num text-[10px] text-[#7D889B]">
              Endpoint: {status?.url || "http://127.0.0.1:23766"} ·{" "}
              {status?.running ? "Connected" : status?.installed ? "Stopped (starts automatically)" : "Not installed"}
            </span>
            <button
              onClick={() => void handleRun()}
              disabled={busy || (taskType !== "text2music" && !srcSessionId)}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded bg-gradient-to-r from-[#A78BFA] to-[#2EE6A6] disabled:opacity-40 text-[#0A0C10] font-bold text-xs"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              {busy ? `Running ${taskType}...` : `Run ACE-Step ${taskType.toUpperCase()}`}
            </button>
          </div>
          {error && <div className="text-[11px] text-[#F45D48] font-mono-num">{error}</div>}
          {message && <div className="text-[11px] text-[#2EE6A6] font-mono-num">{message}</div>}
        </div>
      </div>
    </div>
  );
};
