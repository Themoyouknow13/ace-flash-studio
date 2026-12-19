import React, { useEffect, useState } from "react";
import { Dices, RefreshCw, Sparkles } from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";
import type { ReplayDataSummary, ReplayRenderResult } from "../stores/types.ts";

export const ExactReplayPanel: React.FC = () => {
  const activeId = useSessionStore((s) => s.activeId);
  const activeDetail = useSessionStore((s) => s.activeDetail);
  const refreshLibrary = useSessionStore((s) => s.refreshLibrary);
  const selectTakeB = useSessionStore((s) => s.selectTakeB);

  const [info, setInfo] = useState<ReplayDataSummary | null>(null);
  const [sampler, setSampler] = useState<"ab3" | "euler16" | "euler50">("ab3");
  const [steps, setSteps] = useState(32);
  const [redo, setRedo] = useState<12 | 16 | 32>(16);
  const [seed, setSeed] = useState<number>(42);
  const [title, setTitle] = useState("");
  const [showTokens, setShowTokens] = useState(false);
  const [tokensCsv, setTokensCsv] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReplayRenderResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setResult(null);
    setError(null);
    setShowTokens(false);
    setTokensCsv("");
    if (!activeId) {
      setInfo(null);
      return;
    }
    void aceClient
      .getReplayData(activeId, false)
      .then((d) => {
        setInfo(d);
        if (d.options) {
          setSampler((d.options.sampler as "ab3" | "euler16" | "euler50") || "ab3");
          setSteps(d.options.steps || 32);
          setSeed(d.options.seed >= 0 ? d.options.seed : 42);
          setRedo(([12, 16, 32].includes(d.options.redo) ? d.options.redo : 16) as 12 | 16 | 32);
        }
        setTitle(activeDetail?.song.title ? `${activeDetail.song.title} (Replay)` : "");
      })
      .catch(() => setInfo(null));
  }, [activeId, activeDetail?.song.title]);

  const handleLoadCsv = async () => {
    if (!activeId) return;
    const next = !showTokens;
    setShowTokens(next);
    if (next && !tokensCsv) {
      const d = await aceClient.getReplayData(activeId, true);
      setTokensCsv(d.musicTokensCsv || "");
    }
  };

  const handleRunReplay = async () => {
    if (!activeId) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await aceClient.runExactReplay(activeId, {
        sampler,
        steps,
        seed,
        redo,
        title: title.trim() || undefined,
        musicTokensCsv: showTokens && tokensCsv.trim() ? tokensCsv.trim() : undefined,
      });
      setResult(res);
      await refreshLibrary();
      await selectTakeB(res.newSessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="recessed-screen rounded-md p-2.5 flex flex-col gap-2">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5 text-[#F59E0B]" />
          <span className="hardware-label text-[#F59E0B]">
            EXACT PLAN & MUSIC-CODE REPLAY (SKIP LM · RE-SYNTHESIZE AUDIO)
          </span>
        </div>
        {info?.hasReplayData && (
          <span className="font-mono-num text-[10px] text-[#2EE6A6]">
            {info.tokenCount.toLocaleString()} music tokens · ~{info.estimatedDurationSec}s saved
          </span>
        )}
      </div>

      {!activeId ? (
        <div className="text-[11px] text-[#7D889B]">Select a generated session first.</div>
      ) : !info?.hasReplayData ? (
        <div className="text-[11px] text-[#7D889B]">
          No saved LM token checkpoint found for this track (uploaded audio or incomplete take). Generate a track with ACE Flash to enable Exact Replay.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-12 gap-2 items-end font-mono-num text-[10px]">
            <label className="col-span-4 flex flex-col gap-0.5">
              <span className="text-[#7D889B]">NEW TAKE TITLE</span>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-white outline-none"
              />
            </label>
            <label className="col-span-2 flex flex-col gap-0.5">
              <span className="text-[#7D889B]">SOLVER</span>
              <select
                value={sampler}
                onChange={(e) => setSampler(e.target.value as "ab3" | "euler16" | "euler50")}
                className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-white outline-none"
              >
                <option value="ab3">AB3</option>
                <option value="euler16">Euler 16</option>
                <option value="euler50">Euler 50</option>
              </select>
            </label>
            <label className="col-span-2 flex flex-col gap-0.5">
              <span className="text-[#7D889B]">STEPS</span>
              <input
                type="number"
                min={1}
                max={100}
                value={steps}
                onChange={(e) => setSteps(Math.max(1, Math.min(100, Number(e.target.value) || 32)))}
                className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-white text-center outline-none"
              />
            </label>
            <label className="col-span-2 flex flex-col gap-0.5">
              <span className="text-[#7D889B]">DIT SEED</span>
              <div className="flex items-center gap-1 bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-1">
                <input
                  type="number"
                  value={seed}
                  onChange={(e) => setSeed(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full bg-transparent text-[#F59E0B] outline-none"
                />
                <button
                  onClick={() => setSeed(Math.floor(Math.random() * 1_000_000_000))}
                  className="text-[#7D889B] hover:text-white"
                  title="Randomize DiT seed"
                >
                  <Dices className="w-3 h-3" />
                </button>
              </div>
            </label>
            <div className="col-span-2 flex items-center gap-1.5">
              <button
                onClick={() => void handleLoadCsv()}
                className="px-2 py-1 rounded bg-[#151B26] border border-[#252E3E] text-[#CBD5E1] hover:text-white"
              >
                {showTokens ? "Hide Codes" : "Edit Codes"}
              </button>
              <button
                onClick={() => void handleRunReplay()}
                disabled={busy}
                className="flex-1 flex items-center justify-center gap-1 py-1 px-2 rounded bg-[#F59E0B] hover:brightness-110 disabled:opacity-40 text-[#0A0C10] font-bold"
              >
                <RefreshCw className={`w-3 h-3 ${busy ? "animate-spin" : ""}`} />
                {busy ? "Rendering..." : "Re-Render"}
              </button>
            </div>
          </div>

          {showTokens && (
            <textarea
              rows={3}
              value={tokensCsv}
              onChange={(e) => setTokensCsv(e.target.value)}
              placeholder="Comma-separated music_tokens..."
              className="w-full bg-[#090B10] border border-[#242C3A] rounded p-2 font-mono-num text-[10px] text-[#CBD5E1] outline-none resize-none"
            />
          )}

          {error && (
            <div className="text-[10px] text-[#F45D48] font-mono-num">{error}</div>
          )}
          {result && (
            <div className="text-[10px] text-[#2EE6A6] font-mono-num">
              Re-rendered {result.durationSec}s in {result.ditSeconds}s DiT ({result.sampler} · {result.steps} steps) and loaded onto Deck B for A/B comparison!
            </div>
          )}
        </>
      )}
    </div>
  );
};
