import React, { useEffect, useState } from "react";
import { Gauge, Play, Square } from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { formatShortGpuName, useDaemonStore } from "../stores/useDaemonStore.ts";

interface ProfileReport {
  id?: string;
  status?: string;
  progress?: { done?: number; total?: number };
  summary?: {
    mean_ttfa_seconds?: number;
    mean_rtf?: number;
    mean_music_tok_per_s?: number;
    mean_whole_song_seconds?: number;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  runs?: any[];
}

const REFERENCE_SYSTEMS = [
  { name: "NVIDIA RTX 5090 (32 GB, vLLM)", ttfa: 7.0, rtf: 0.15, tokPerS: 196, color: "#2EE6A6" },
  { name: "Apple M5 Max (48 GB, MLX 4-bit)", ttfa: 10.7, rtf: 0.252, tokPerS: 122, color: "#A78BFA" },
  { name: "RX 9070 XT (16 GB, Linux vLLM Ref)", ttfa: 29.1, rtf: 0.532, tokPerS: 62, color: "#F59E0B" },
];

export const BenchmarkWorkspace: React.FC = () => {
  const gpu = useDaemonStore((s) => s.gpu);
  const [latest, setLatest] = useState<ProfileReport | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [history, setHistory] = useState<any[]>([]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [options, setOptions] = useState<any>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [opts, cur, hist] = await Promise.all([
        aceClient.getProfileOptions().catch(() => null),
        aceClient.getProfile(undefined, "reference").catch(() => null),
        aceClient.getProfileHistory().catch(() => []),
      ]);
      setOptions(opts);
      setLatest(cur);
      setHistory(Array.isArray(hist) ? hist : hist?.reports || []);
      if (cur?.status === "running" && cur?.id) setRunningId(cur.id);
      else setRunningId(null);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (!runningId) return;
    const t = window.setInterval(async () => {
      try {
        const rep = await aceClient.getProfile(runningId, "reference");
        setLatest(rep);
        if (rep?.status !== "running") {
          setRunningId(null);
          void loadAll();
        }
      } catch {
        // ignore
      }
    }, 2000);
    return () => clearInterval(t);
  }, [runningId]);

  const handleStart = async () => {
    setError(null);
    try {
      const res = await aceClient.startProfile({});
      setRunningId(res.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStop = async () => {
    if (!runningId) return;
    await aceClient.stopProfile(runningId);
    setRunningId(null);
    void loadAll();
  };

  const localSummary = latest?.summary;

  return (
    <div className="flex-1 flex flex-col gap-3 p-3 overflow-y-auto">
      <div className="hardware-panel rounded-lg p-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <Gauge className="w-5 h-5 text-[#2EE6A6]" />
          <div>
            <div className="font-display text-sm font-bold text-white">
              {formatShortGpuName(gpu?.gpuName)} HARDWARE BENCHMARK PROFILER
            </div>
            <div className="text-xs text-[#7D889B]">
              Measure real TTFA, Real-Time Factor, and Music tok/s on your local GPU + nanovllm stack.
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {runningId ? (
            <button
              onClick={() => void handleStop()}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#F45D48] text-white text-xs font-bold"
            >
              <Square className="w-3.5 h-3.5" /> Stop Benchmark
            </button>
          ) : (
            <button
              onClick={() => void handleStart()}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded bg-[#2EE6A6] hover:bg-[#25cf95] text-[#0A0C10] text-xs font-bold"
            >
              <Play className="w-3.5 h-3.5 fill-current" /> Run 4-Song Benchmark
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="px-3 py-2 rounded bg-[#F45D48]/15 border border-[#F45D48]/50 text-xs text-[#F45D48]">
          {error}
        </div>
      )}

      <div className="grid grid-cols-12 gap-3">
        <div className="col-span-7 hardware-panel rounded-lg p-3 space-y-3">
          <span className="hardware-label text-white">SPEED COMPARISON (WITH SCORE PLANNING)</span>

          {[
            ...(localSummary
              ? [
                  {
                    name: `YOUR ${formatShortGpuName(gpu?.gpuName)} (Windows ${gpu?.backend === "cuda" ? "CUDA" : gpu?.backend === "rocm" ? "ROCm" : "GPU"} + nanovllm)`,
                    ttfa: localSummary.mean_ttfa_seconds || 0,
                    rtf: localSummary.mean_rtf || 0,
                    tokPerS: localSummary.mean_music_tok_per_s || 0,
                    color: "#F45D48",
                  },
                ]
              : []),
            ...REFERENCE_SYSTEMS,
          ].map((sys) => (
            <div key={sys.name} className="recessed-screen rounded p-2.5 space-y-1.5">
              <div className="flex justify-between items-center text-xs">
                <span className="font-semibold text-white">{sys.name}</span>
                <span className="font-mono-num text-[11px]" style={{ color: sys.color }}>
                  {sys.tokPerS.toFixed(1)} tok/s · RTF {sys.rtf.toFixed(3)} · TTFA {sys.ttfa.toFixed(1)}s
                </span>
              </div>
              <div className="h-2 bg-[#141A24] rounded overflow-hidden">
                <div
                  className="h-full rounded"
                  style={{
                    width: `${Math.min(100, (sys.tokPerS / 220) * 100)}%`,
                    backgroundColor: sys.color,
                  }}
                />
              </div>
            </div>
          ))}
        </div>

        <div className="col-span-5 hardware-panel rounded-lg p-3 space-y-2.5">
          <span className="hardware-label text-[#F59E0B]">DETECTED BACKEND OPTIONS & HISTORY</span>
          <div className="recessed-screen rounded p-2.5 font-mono-num text-[11px] text-[#CBD5E1] space-y-1">
            <div>Status: {latest?.status || "No run yet"}</div>
            {latest?.progress && (
              <div>
                Progress: {latest.progress.done ?? 0} / {latest.progress.total ?? 4}
              </div>
            )}
            <div>Saved Reports: {history.length}</div>
            {options?.devices && (
              <div className="text-[10px] text-[#7D889B] pt-1">
                Devices: {JSON.stringify(options.devices)}
              </div>
            )}
          </div>

          {latest?.runs && latest.runs.length > 0 && (
            <div className="space-y-1 max-h-56 overflow-y-auto">
              {latest.runs.map((r, i) => (
                <div
                  key={i}
                  className="recessed-screen rounded px-2.5 py-1.5 font-mono-num text-[10px] flex justify-between"
                >
                  <span className="text-white truncate max-w-[180px]">{r.prompt_id || `Song ${i + 1}`}</span>
                  <span className="text-[#2EE6A6]">
                    TTFA {r.ttfa_seconds?.toFixed?.(1) ?? "--"}s · RTF {r.rtf?.toFixed?.(2) ?? "--"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
