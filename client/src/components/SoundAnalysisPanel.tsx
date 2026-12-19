import React, { useEffect, useRef, useState } from "react";
import { Activity, AlertTriangle, BarChart3, CheckCircle2, Play, RefreshCw } from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { useAudioStore } from "../stores/useAudioStore.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";
import type { SoundAnalysisReport } from "../stores/types.ts";

const COMPARE_COLORS = ["#2EE6A6", "#F59E0B", "#A78BFA", "#F45D48", "#38BDF8", "#EC4899"];

export const SoundAnalysisPanel: React.FC = () => {
  const activeId = useSessionStore((s) => s.activeId);
  const activeDetail = useSessionStore((s) => s.activeDetail);
  const sessions = useSessionStore((s) => s.sessions);
  const seek = useAudioStore((s) => s.seek);
  const playbackState = useAudioStore((s) => s.playbackState);
  const togglePlay = useAudioStore((s) => s.togglePlay);

  const [report, setReport] = useState<SoundAnalysisReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [compareOpen, setCompareOpen] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [compareMetric, setCompareMetric] = useState<"rmsDb" | "brightPct" | "widthDb">("rmsDb");
  const [compareReports, setCompareReports] = useState<SoundAnalysisReport[]>([]);
  const [compareBusy, setCompareBusy] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const compareCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const compareWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!activeId) {
      setReport(null);
      return;
    }
    setError(null);
    void aceClient
      .getSoundAnalysis(activeId)
      .then((res) => setReport(res.report))
      .catch(() => setReport(null));
  }, [activeId]);

  const handleAnalyze = async (force = false) => {
    if (!activeId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await aceClient.analyzeSound(activeId, force, activeDetail?.song.title);
      setReport(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleRunCompare = async () => {
    const ids = Array.from(new Set([activeId, ...compareIds].filter((x): x is string => Boolean(x))));
    if (!ids.length) return;
    setCompareBusy(true);
    setError(null);
    try {
      const res = await aceClient.compareSound(ids);
      setCompareReports(res.reports);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCompareBusy(false);
    }
  };

  useEffect(() => {
    const canvas = compareCanvasRef.current;
    const host = compareWrapRef.current || canvas?.parentElement;
    if (!canvas || !host || compareReports.length === 0) return;
    if (host.clientWidth <= 0 || host.clientHeight <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.min(4096, Math.max(240, Math.round(host.clientWidth * dpr)));
    const h = Math.min(1024, Math.max(120, Math.round(host.clientHeight * dpr)));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#080A0F";
    ctx.fillRect(0, 0, w, h);

    const visible = compareReports.filter((r) => !hiddenIds.has(r.sessionId));
    const allVals = visible.flatMap((r) => r.timelineCurve.map((pt) => pt[compareMetric]));
    const minVal = allVals.length ? Math.min(...allVals) : -30;
    const maxVal = allVals.length ? Math.max(...allVals) : 0;
    const span = Math.max(1, maxVal - minVal);

    // Grid lines
    ctx.strokeStyle = "#19202D";
    ctx.lineWidth = dpr;
    for (let g = 0; g <= 4; g++) {
      const gy = (g / 4) * (h - 20 * dpr) + 10 * dpr;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    compareReports.forEach((rep, rIdx) => {
      if (hiddenIds.has(rep.sessionId) || rep.timelineCurve.length === 0) return;
      ctx.strokeStyle = COMPARE_COLORS[rIdx % COMPARE_COLORS.length];
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      rep.timelineCurve.forEach((pt, i) => {
        const x = pt.tRatio * w;
        const norm = (pt[compareMetric] - minVal) / span;
        const y = h - 12 * dpr - norm * (h - 24 * dpr);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    });

    if (hoverIdx !== null) {
      const x = (hoverIdx / 59) * w;
      ctx.strokeStyle = "#E6EDF3";
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
  }, [compareReports, hiddenIds, compareMetric, hoverIdx]);

  const jumpTo = async (timeSec: number) => {
    seek(timeSec);
    if (playbackState !== "playing") {
      await togglePlay();
    }
  };

  return (
    <div className="recessed-screen rounded-md p-2.5 flex flex-col gap-2.5 max-h-[340px] overflow-y-auto">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <BarChart3 className="w-3.5 h-3.5 text-[#2EE6A6]" />
          <span className="hardware-label text-[#2EE6A6]">
            OFFLINE SOUND ANALYSIS · PLACES TO CHECK · COMPARE SOUND
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => void handleAnalyze(Boolean(report))}
            disabled={!activeId || loading}
            className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#2EE6A6]/20 hover:bg-[#2EE6A6]/35 border border-[#2EE6A6]/60 disabled:opacity-40 text-[#2EE6A6] text-[10px] font-bold"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
            {loading ? "Analysing..." : report ? "Re-Analyse Sound" : "Analyse Sound"}
          </button>
          <button
            onClick={() => setCompareOpen((v) => !v)}
            className={`px-2.5 py-1 rounded text-[10px] font-mono-num border ${
              compareOpen
                ? "bg-[#A78BFA]/20 border-[#A78BFA]/60 text-[#A78BFA]"
                : "bg-[#141923] border-[#252E3E] text-[#CBD5E1] hover:text-white"
            }`}
          >
            Compare Sound ({compareIds.length + (activeId ? 1 : 0)})
          </button>
        </div>
      </div>

      {error && (
        <div className="px-2 py-1 rounded bg-[#F45D48]/15 border border-[#F45D48]/40 text-[10px] text-[#F45D48] font-mono-num">
          {error}
        </div>
      )}

      {!report && !loading && !compareOpen && (
        <div className="text-[11px] text-[#7D889B] py-2">
          Click <strong>Analyse Sound</strong> to inspect LUFS, True Peak, 6-band frequency balance, Side/Mid stereo width, Richness & Mastering diagnostics, and clickable <strong>Places to check</strong> markers without touching your GPU.
        </div>
      )}

      {report && !compareOpen && (
        <div className="grid grid-cols-12 gap-2.5">
          {/* Metrics + Experimental Indices */}
          <div className="col-span-5 space-y-2">
            <div className="grid grid-cols-2 gap-1.5 font-mono-num">
              <div className="bg-[#121722] border border-[#222B3B] rounded p-2">
                <div className="text-[9px] text-[#7D889B]">RICHNESS INDEX</div>
                <div className="text-base font-bold text-[#A78BFA]">{report.richnessScore} / 100</div>
              </div>
              <div className="bg-[#121722] border border-[#222B3B] rounded p-2">
                <div className="text-[9px] text-[#7D889B]">MASTERING INDEX</div>
                <div className="text-base font-bold text-[#2EE6A6]">{report.masteringScore} / 100</div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5 font-mono-num text-[10px]">
              <div className="bg-[#121722] border border-[#1E2636] rounded p-1.5">
                <div className="text-[8px] text-[#6E788A]">INTEGRATED</div>
                <div className="text-white font-bold">{report.integratedLufs.toFixed(1)} LUFS</div>
              </div>
              <div className="bg-[#121722] border border-[#1E2636] rounded p-1.5">
                <div className="text-[8px] text-[#6E788A]">TRUE PEAK</div>
                <div className={report.truePeakDbTp > -0.2 ? "text-[#F45D48] font-bold" : "text-[#2EE6A6] font-bold"}>
                  {report.truePeakDbTp.toFixed(2)} dBTP
                </div>
              </div>
              <div className="bg-[#121722] border border-[#1E2636] rounded p-1.5">
                <div className="text-[8px] text-[#6E788A]">CREST / CORR</div>
                <div className="text-[#F59E0B] font-bold">
                  {report.crestDb.toFixed(1)}dB · r={report.correlation.toFixed(2)}
                </div>
              </div>
            </div>

            {/* Places to check */}
            <div className="space-y-1">
              <div className="hardware-label text-[8px] text-[#F59E0B]">PLACES TO CHECK (CLICK TO JUMP)</div>
              <div className="space-y-1 max-h-28 overflow-y-auto pr-1">
                {report.placesToCheck.map((p, idx) => (
                  <button
                    key={`${p.kind}-${idx}`}
                    onClick={() => void jumpTo(p.timeSec)}
                    className="w-full flex items-center justify-between px-2 py-1 rounded bg-[#121722] hover:bg-[#1B2333] border border-[#222B3B] text-left font-mono-num text-[10px]"
                  >
                    <span className="flex items-center gap-1.5">
                      {p.severity === "alert" ? (
                        <AlertTriangle className="w-3 h-3 text-[#F45D48]" />
                      ) : (
                        <CheckCircle2 className="w-3 h-3 text-[#2EE6A6]" />
                      )}
                      <span className="text-white">{p.label}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="text-[#8A96AA]">{p.metric}</span>
                      <span className="text-[#2EE6A6] flex items-center gap-0.5">
                        <Play className="w-2.5 h-2.5" /> {p.timeSec.toFixed(1)}s
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 6-Band Frequency Balance + Stereo Side/Mid */}
          <div className="col-span-7 bg-[#121722] border border-[#222B3B] rounded p-2.5 flex flex-col justify-between">
            <div className="flex items-center justify-between mb-1.5">
              <span className="hardware-label text-[9px] text-white">
                6-BAND SPECTRUM & STEREO SIDE/MID WIDTH
              </span>
              <span className="font-mono-num text-[9px] text-[#8A96AA]">
                Centroid {Math.round(report.centroidHz)} Hz · Flat Peaks {report.flatPeakEvents}
              </span>
            </div>
            <div className="space-y-1.5">
              {report.spectralBands.map((b) => (
                <div key={b.name} className="grid grid-cols-12 items-center gap-2 font-mono-num text-[10px]">
                  <span className="col-span-2 text-[#CBD5E1]">{b.name}</span>
                  <div className="col-span-6 h-2.5 bg-[#0A0D14] rounded overflow-hidden border border-[#1E2636]">
                    <div
                      className="h-full bg-gradient-to-r from-[#2EE6A6] to-[#A78BFA]"
                      style={{ width: `${Math.min(100, b.energyPct * 2.2)}%` }}
                    />
                  </div>
                  <span className="col-span-2 text-right text-[#2EE6A6]">{b.energyPct.toFixed(1)}%</span>
                  <span className="col-span-2 text-right text-[#F59E0B]">
                    {b.sideMidDb !== null ? `${b.sideMidDb.toFixed(1)}dB` : "—"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Multi-Track Compare Sound Overlay */}
      {compareOpen && (
        <div className="bg-[#121722] border border-[#A78BFA]/40 rounded p-2.5 space-y-2">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              <select
                value=""
                onChange={(e) => {
                  const id = e.target.value;
                  if (id && !compareIds.includes(id)) setCompareIds([...compareIds, id]);
                }}
                className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-[10px] text-white outline-none max-w-[220px]"
              >
                <option value="">+ Add track to compare...</option>
                {sessions
                  .filter((s) => s.id !== activeId)
                  .slice(0, 40)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title || s.caption.slice(0, 32)}
                    </option>
                  ))}
              </select>
              <button
                onClick={() => void handleRunCompare()}
                disabled={compareBusy}
                className="px-2.5 py-1 rounded bg-[#A78BFA] text-[#0A0C10] text-[10px] font-bold"
              >
                {compareBusy ? "Measuring..." : "Plot Overlay"}
              </button>
            </div>

            <div className="flex bg-[#0B0E14] rounded border border-[#232B3A] p-0.5 font-mono-num text-[9px]">
              {(
                [
                  { id: "rmsDb", label: "DYNAMICS (RMS)" },
                  { id: "brightPct", label: "BRIGHTNESS (>4k)" },
                  { id: "widthDb", label: "STEREO WIDTH" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  onClick={() => setCompareMetric(m.id)}
                  className={`px-2 py-0.5 rounded ${
                    compareMetric === m.id ? "bg-[#1D2534] text-[#2EE6A6]" : "text-[#7D889B]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {compareReports.length > 0 && (
            <>
              <div
                ref={compareWrapRef}
                className="relative h-32 w-full rounded overflow-hidden border border-[#222B3B]"
              >
                <canvas
                  ref={compareCanvasRef}
                  onMouseMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const idx = Math.max(0, Math.min(59, Math.round(((e.clientX - rect.left) / rect.width) * 59)));
                    setHoverIdx(idx);
                  }}
                  onMouseLeave={() => setHoverIdx(null)}
                  onClick={() => {
                    if (hoverIdx !== null && compareReports[0]?.timelineCurve[hoverIdx]) {
                      void jumpTo(compareReports[0].timelineCurve[hoverIdx].timeSec);
                    }
                  }}
                  className="absolute inset-0 w-full h-full cursor-crosshair block"
                />
              </div>
              <div className="flex flex-wrap gap-1.5 font-mono-num text-[9px]">
                {compareReports.map((rep, idx) => {
                  const hidden = hiddenIds.has(rep.sessionId);
                  const pt = hoverIdx !== null ? rep.timelineCurve[hoverIdx] : null;
                  return (
                    <button
                      key={rep.sessionId}
                      onClick={() => {
                        const next = new Set(hiddenIds);
                        if (hidden) next.delete(rep.sessionId);
                        else next.add(rep.sessionId);
                        setHiddenIds(next);
                      }}
                      className={`flex items-center gap-1.5 px-2 py-0.5 rounded border ${
                        hidden
                          ? "opacity-40 bg-[#0B0E14] border-[#222B3B]"
                          : "bg-[#0D1119] border-[#2E384B]"
                      }`}
                    >
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: COMPARE_COLORS[idx % COMPARE_COLORS.length] }}
                      />
                      <span className="text-white">{rep.title || rep.sessionId.slice(0, 8)}</span>
                      <span className="text-[#8A96AA]">
                        {pt
                          ? `${pt[compareMetric].toFixed(1)}`
                          : `${rep.integratedLufs.toFixed(1)} LUFS · R:${rep.richnessScore} M:${rep.masteringScore}`}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {!report && !compareOpen && (
        <div className="flex items-center gap-2 text-[10px] text-[#6E788A] font-mono-num">
          <Activity className="w-3 h-3" />
          <span>Richness & Mastering indices are diagnostic indicators, not quality judgments.</span>
        </div>
      )}
    </div>
  );
};
