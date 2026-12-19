import React, { useState } from "react";
import { ChevronDown, ChevronRight, Cpu, RefreshCw, Zap } from "lucide-react";
import { useComposerStore } from "../stores/useComposerStore.ts";
import { formatShortGpuName, useDaemonStore } from "../stores/useDaemonStore.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";
import type { SamplingConfig } from "../stores/types.ts";
import { RotaryKnob } from "./controls/RotaryKnob.tsx";

export const HardwarePatchbay: React.FC = () => {
  const bridgeOnline = useDaemonStore((s) => s.bridgeOnline);
  const gpu = useDaemonStore((s) => s.gpu);
  const info = useDaemonStore((s) => s.info);
  const prefs = useDaemonStore((s) => s.prefs);
  const setPrefs = useDaemonStore((s) => s.setPrefs);
  const restartEngine = useDaemonStore((s) => s.restartEngine);
  const loopDepth = useDaemonStore((s) => s.loopDepth);
  const setLoopDepth = useDaemonStore((s) => s.setLoopDepth);
  const health = useDaemonStore((s) => s.health);
  const taskLogs = useDaemonStore((s) => s.taskLogs);
  const triggerDownloadInt8 = useDaemonStore((s) => s.triggerDownloadInt8);

  const sampler = useComposerStore((s) => s.sampler);
  const steps = useComposerStore((s) => s.steps);
  const redo = useComposerStore((s) => s.redo);
  const sampling = useComposerStore((s) => s.sampling);
  const setField = useComposerStore((s) => s.setField);
  const updateSampling = useComposerStore((s) => s.updateSampling);

  const pipeline = useSessionStore((s) => s.pipeline);
  const generating = useSessionStore((s) => s.generating);

  const [showSampling, setShowSampling] = useState(false);
  const [applyingRestart, setApplyingRestart] = useState(false);
  const hasMsvc = Boolean(health?.installed.hasMsvc);

  const vramUsedGb = gpu ? gpu.vramUsedBytes / 1024 ** 3 : 0;
  const vramTotalGb = gpu && gpu.vramTotalBytes ? gpu.vramTotalBytes / 1024 ** 3 : 16;
  const vramPct = Math.min(100, Math.round((vramUsedGb / Math.max(1, vramTotalGb)) * 100));
  const ramUsedGb = gpu ? gpu.ramUsedBytes / 1024 ** 3 : 0;
  const ramTotalGb = gpu ? gpu.ramTotalBytes / 1024 ** 3 : 32;

  const isLmDecoding =
    generating && (pipeline.lmStage === "plan" || pipeline.lmStage === "abc" || pipeline.lmStage === "music");
  const isAudioDecoding = generating && Boolean(pipeline.activeDitWindow);

  const handleRestartWithPrefs = async (patch: Partial<typeof prefs>) => {
    setPrefs(patch);
    setApplyingRestart(true);
    try {
      await restartEngine({ ...prefs, ...patch });
    } catch {
      // useDaemonStore records engineError cleanly
    } finally {
      setApplyingRestart(false);
    }
  };

  return (
    <aside className="w-[310px] shrink-0 hardware-panel border-l border-[#222A38] flex flex-col overflow-y-auto p-2.5 gap-2.5">
      {/* 1. Local GPU Patchbay */}
      <div className="recessed-screen rounded-md p-2.5 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5 text-[#2EE6A6]" />
            <span className="hardware-label text-white">
              {gpu?.backend === "cuda"
                ? "CUDA GPU PATCHBAY"
                : gpu?.backend === "rocm"
                  ? "ROCm GPU PATCHBAY"
                  : "GPU PATCHBAY"}
            </span>
          </div>
          <span
            className={`font-mono-num text-[9px] px-1.5 py-0.5 rounded font-bold ${
              !bridgeOnline
                ? "bg-[#F45D48]/20 text-[#F45D48]"
                : info?.readiness === "ready"
                  ? "bg-[#2EE6A6]/20 text-[#2EE6A6]"
                  : "bg-[#F59E0B]/20 text-[#F59E0B]"
            }`}
          >
            {!bridgeOnline ? "BRIDGE OFF" : info?.readiness === "ready" ? "ONLINE" : (info?.readiness || "OFFLINE").toUpperCase()}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1.5 font-mono-num text-[10px]">
          <div className="bg-[#121722] rounded px-2 py-1 border border-[#1E2636]">
            <div className="text-[9px] text-[#6E788A]">GPU</div>
            <div className="text-[#E6EDF3] truncate">{formatShortGpuName(gpu?.gpuName)}</div>
          </div>
          <div className="bg-[#121722] rounded px-2 py-1 border border-[#1E2636]">
            <div className="text-[9px] text-[#6E788A]">BACKEND</div>
            <div className="text-[#2EE6A6] truncate">
              {gpu?.backend === "cuda"
                ? "CUDA · nanovllm"
                : gpu?.backend === "rocm"
                  ? "ROCm · nanovllm"
                  : "GPU · nanovllm"}
            </div>
          </div>
        </div>

        {/* VRAM Gauge */}
        <div>
          <div className="flex justify-between font-mono-num text-[10px] mb-1">
            <span className="text-[#8A96AA]">VRAM USAGE</span>
            <span className="text-[#F59E0B]">
              {gpu ? `${vramUsedGb.toFixed(2)} / ${vramTotalGb.toFixed(1)} GB (${vramPct}%)` : "-- / -- GB"}
            </span>
          </div>
          <div className="h-2 rounded bg-[#141A24] overflow-hidden border border-[#222A38]">
            <div
              className="h-full transition-all duration-500"
              style={{
                width: `${gpu ? vramPct : 0}%`,
                background:
                  vramPct > 88
                    ? "linear-gradient(90deg, #F59E0B, #F45D48)"
                    : "linear-gradient(90deg, #2EE6A6, #F59E0B)",
              }}
            />
          </div>
        </div>

        {/* GPU Util / Temp / Power / RAM */}
        <div className="grid grid-cols-4 gap-1 font-mono-num text-[9px] text-center">
          <div className="bg-[#121722] rounded py-1 border border-[#1E2636]">
            <div className="text-[#6E788A]">GPU</div>
            <div className="text-white font-bold">{gpu ? `${gpu.gpuUtilPct.toFixed(0)}%` : "--"}</div>
          </div>
          <div className="bg-[#121722] rounded py-1 border border-[#1E2636]">
            <div className="text-[#6E788A]">TEMP</div>
            <div className="text-[#F59E0B] font-bold">
              {gpu?.tempC !== null && gpu?.tempC !== undefined ? `${gpu.tempC.toFixed(0)}°C` : "--"}
            </div>
          </div>
          <div className="bg-[#121722] rounded py-1 border border-[#1E2636]">
            <div className="text-[#6E788A]">PWR</div>
            <div className="text-[#F45D48] font-bold">
              {gpu?.powerW !== null && gpu?.powerW !== undefined ? `${gpu.powerW.toFixed(0)}W` : "--"}
            </div>
          </div>
          <div className="bg-[#121722] rounded py-1 border border-[#1E2636]">
            <div className="text-[#6E788A]">RAM</div>
            <div className="text-[#CBD5E1] font-bold">
              {gpu ? `${ramUsedGb.toFixed(0)}/${ramTotalGb.toFixed(0)}G` : "--"}
            </div>
          </div>
        </div>

        {/* Hardware Worker Switches */}
        <div className="flex items-center justify-between gap-1 pt-1 border-t border-[#1C2331] text-[10px] font-mono-num">
          <label
            className={`flex items-center gap-1 ${!bridgeOnline || applyingRestart ? "opacity-50 cursor-not-allowed" : "cursor-pointer"} text-[#9AA6BA]`}
            title="Swap DiT & Decoder in host RAM to save ~4 GB VRAM"
          >
            <input
              type="checkbox"
              checked={prefs.lowVram}
              disabled={!bridgeOnline || applyingRestart}
              onChange={(e) => void handleRestartWithPrefs({ lowVram: e.target.checked })}
              className="accent-[#F59E0B]"
            />
            <span>LOW-VRAM</span>
          </label>
          <label
            className={`flex items-center gap-1 ${!bridgeOnline || applyingRestart ? "opacity-50 cursor-not-allowed" : "cursor-pointer"} text-[#9AA6BA]`}
            title="FP16 audio decoder (~3x faster, halves decoder VRAM)"
          >
            <input
              type="checkbox"
              checked={prefs.decoderHalf}
              disabled={!bridgeOnline || applyingRestart}
              onChange={(e) => void handleRestartWithPrefs({ decoderHalf: e.target.checked })}
              className="accent-[#2EE6A6]"
            />
            <span>FP16 DEC</span>
          </label>
          <label
            className={`flex items-center gap-1 ${!bridgeOnline || applyingRestart || !hasMsvc ? "opacity-50 cursor-not-allowed" : "cursor-pointer"} text-[#9AA6BA]`}
            title={
              hasMsvc
                ? "TorchInductor compile (~20% faster windows after warmup)"
                : "Requires MSVC (cl.exe) on Windows — disabled to prevent engine stalls"
            }
          >
            <input
              type="checkbox"
              checked={hasMsvc ? prefs.compile : false}
              disabled={!bridgeOnline || applyingRestart || !hasMsvc}
              onChange={(e) => void handleRestartWithPrefs({ compile: e.target.checked })}
              className="accent-[#A78BFA]"
            />
            <span>COMPILE</span>
          </label>
          {applyingRestart && <RefreshCw className="w-3 h-3 text-[#F59E0B] animate-spin" />}
        </div>
      </div>

      {/* 2. Looped Transformer Schematic (x1 / x2 / x3) */}
      <div className="recessed-screen rounded-md p-2.5 space-y-2">
        <div className="flex items-center justify-between">
          <span className="hardware-label text-white">LOOPED TRANSFORMER</span>
          <div className="flex bg-[#121722] rounded p-0.5 border border-[#222B3A]">
            {([1, 2, 3] as const).map((d) => (
              <button
                key={d}
                onClick={() => void setLoopDepth(d)}
                className={`px-2 py-0.5 rounded font-mono-num text-[10px] font-bold transition ${
                  loopDepth === d
                    ? "bg-[#F45D48] text-white"
                    : "text-[#7D889B] hover:text-white"
                }`}
              >
                ×{d}
              </button>
            ))}
          </div>
        </div>

        {/* Visual Prelude -> Recurrent Core (xN) -> Coda */}
        <div className="flex items-center justify-between gap-1 text-[9px] font-mono-num">
          <div
            className={`flex-1 py-1.5 px-1.5 rounded border text-center ${
              isLmDecoding
                ? "border-[#F59E0B]/70 bg-[#F59E0B]/15 text-white"
                : "border-[#232B3A] bg-[#121722] text-[#9AA6BA]"
            }`}
          >
            <div>8 PRELUDE</div>
          </div>
          <span className="text-[#566175]">→</span>
          <div
            className={`flex-[1.5] py-1.5 px-1.5 rounded border text-center relative ${
              isLmDecoding
                ? "border-[#F45D48] bg-[#F45D48]/20 text-white animate-pulse"
                : "border-[#F45D48]/40 bg-[#1A1318] text-[#F45D48]"
            }`}
          >
            <div className="font-bold">8 CORE ×{loopDepth}</div>
          </div>
          <span className="text-[#566175]">→</span>
          <div
            className={`flex-1 py-1.5 px-1.5 rounded border text-center ${
              isLmDecoding
                ? "border-[#2EE6A6]/70 bg-[#2EE6A6]/15 text-white"
                : "border-[#232B3A] bg-[#121722] text-[#9AA6BA]"
            }`}
          >
            <div>8 CODA</div>
          </div>
        </div>

        <div className="flex justify-between font-mono-num text-[9px] text-[#6E788A]">
          <span>QWEN3.5 2B</span>
          <span className="text-[#F59E0B]">{16 + 8 * loopDepth} EFFECTIVE LAYERS</span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap font-mono-num text-[8px] pt-0.5">
          {health?.installed.hasInt8 && (
            <span className="px-1.5 py-0.5 rounded bg-[#A78BFA]/15 text-[#A78BFA] border border-[#A78BFA]/30">
              INT8 READY
            </span>
          )}
          {health?.installed.stemsReady && (
            <span className="px-1.5 py-0.5 rounded bg-[#2EE6A6]/15 text-[#2EE6A6] border border-[#2EE6A6]/30">
              STEMS READY
            </span>
          )}
          {health?.installed.sheetsageReady && (
            <span className="px-1.5 py-0.5 rounded bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/30">
              COVER READY
            </span>
          )}
        </div>
      </div>

      {/* 3. Precision · Sampler · Quality Controls */}
      <div className="recessed-screen rounded-md p-2.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="hardware-label text-white">PRECISION · SAMPLER</span>
          <span className="font-mono-num text-[9px] text-[#A78BFA]">
            {steps === 32 && sampler === "ab3" ? "JANEK STUDIO" : sampler.toUpperCase()}
          </span>
        </div>

        {/* LM Bits & DiT Sampler */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="hardware-label text-[8px]">LM CHECKPOINT</span>
              {!health?.installed.hasInt8 && (
                <button
                  onClick={() => void triggerDownloadInt8()}
                  disabled={taskLogs?.running}
                  className="text-[8px] font-mono-num px-1 rounded bg-[#F59E0B]/20 text-[#F59E0B] hover:bg-[#F59E0B]/35 disabled:opacity-40"
                >
                  {taskLogs?.running && taskLogs.task === "download-int8" ? "..." : "Get INT8"}
                </button>
              )}
            </div>
            <div className="flex bg-[#121722] rounded p-0.5 border border-[#222B3A]">
              {(
                [
                  { b: 4 as const, l: "INT4", ok: true },
                  { b: 8 as const, l: "INT8", ok: Boolean(health?.installed.hasInt8) },
                ]
              ).map((opt) => (
                <button
                  key={opt.b}
                  disabled={!opt.ok || !bridgeOnline || applyingRestart}
                  onClick={() => void handleRestartWithPrefs({ bits: opt.b })}
                  className={`flex-1 py-0.5 rounded font-mono-num text-[9px] font-bold ${
                    prefs.bits === opt.b
                      ? "bg-[#A78BFA] text-[#0A0C10]"
                      : opt.ok
                        ? "text-[#9AA6BA] hover:text-white"
                        : "text-[#465063] cursor-not-allowed"
                  }`}
                  title={opt.ok ? `Switch LM to ${opt.l}` : "Download lm-int8 first"}
                >
                  {opt.l}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="hardware-label text-[8px] mb-1">DIT SOLVER</div>
            <div className="flex bg-[#121722] rounded p-0.5 border border-[#222B3A]">
              {(["ab3", "euler16", "euler50"] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    setField("sampler", s);
                    if (s === "euler50") setField("steps", 50);
                    else if (s === "euler16") setField("steps", 16);
                    setField("qualityPreset", "custom");
                  }}
                  className={`flex-1 py-0.5 rounded font-mono-num text-[9px] font-bold uppercase ${
                    sampler === s ? "bg-[#A78BFA] text-[#0A0C10]" : "text-[#9AA6BA] hover:text-white"
                  }`}
                >
                  {s === "ab3" ? "AB3" : s === "euler16" ? "E16" : "E50"}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Rotary Knobs: STEPS / CFG / SEAM REDO */}
        <div className="flex items-center justify-around pt-1">
          <RotaryKnob
            label="STEPS"
            value={steps}
            min={1}
            max={100}
            step={1}
            defaultValue={32}
            accent="coral"
            midiTarget="steps"
            size={44}
            onChange={(v) => {
              setField("steps", v);
              setField("qualityPreset", v === 32 && sampler === "ab3" ? "janek32" : v === 15 && sampler === "ab3" ? "draft15" : "custom");
            }}
          />
          <div
            className="flex flex-col items-center gap-1 select-none"
            title="ACE Music v1 Flash DiT uses guidance-free flow matching (CFG locked at 1.0)"
          >
            <span className="hardware-label text-[8px]">CFG SCALE</span>
            <div className="w-11 h-11 rounded-full bg-[#121722] border border-[#2A3346] flex flex-col items-center justify-center">
              <span className="font-mono-num text-[11px] font-bold text-[#A78BFA]">1.0</span>
              <span className="font-mono-num text-[7px] text-[#6E788A] tracking-wider">FIXED</span>
            </div>
          </div>
          <div className="flex flex-col items-center gap-1">
            <span className="hardware-label text-[8px]">SEAM REDO</span>
            <div className="flex flex-col gap-0.5 bg-[#121722] p-0.5 rounded border border-[#222B3A]">
              {([12, 16, 32] as const).map((r) => (
                <button
                  key={r}
                  onClick={() => setField("redo", r)}
                  className={`px-2 py-0.5 rounded font-mono-num text-[9px] ${
                    redo === r ? "bg-[#2EE6A6] text-[#0A0C10] font-bold" : "text-[#7D889B]"
                  }`}
                >
                  {r}f
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Collapsible Per-Stage LM Sampling */}
        <div className="border-t border-[#1D2432] pt-1.5 space-y-1.5">
          {health?.installed.hasInt8 && (
            <button
              onClick={() => {
                useDaemonStore.setState({ loopDepth: 3 });
                void handleRestartWithPrefs({
                  bits: 8,
                  loopDepth: 3,
                  lowVram: true,
                  decoderHalf: true,
                });
              }}
              disabled={!bridgeOnline || applyingRestart}
              className={`w-full py-1 px-2 rounded font-mono-num text-[9px] border text-left flex items-center justify-between transition disabled:opacity-40 ${
                prefs.bits === 8 && loopDepth === 3 && prefs.decoderHalf && prefs.lowVram
                  ? "bg-[#2EE6A6]/15 border-[#2EE6A6]/50 text-[#2EE6A6]"
                  : "bg-[#121722] hover:bg-[#1B2334] border-[#263147] text-[#CBD5E1]"
              }`}
              title="Restarts acemusic engine with optimal 16GB GPU Vocal Clarity settings: INT8 LM + Loop x3 (40 layers) + LOW-VRAM + FP16 Decoder"
            >
              <span>
                {prefs.bits === 8 && loopDepth === 3 && prefs.decoderHalf && prefs.lowVram
                  ? "✓ OPTIMAL 16GB VOCAL ENGINE ACTIVE"
                  : "SET OPTIMAL 16GB VOCAL ENGINE"}
              </span>
              <span className="text-[8px] opacity-80">INT8 · ×3 · FP16</span>
            </button>
          )}
          <button
            onClick={() => setShowSampling((v) => !v)}
            className="w-full flex items-center justify-between text-[10px] font-mono-num text-[#8A96AA] hover:text-white"
          >
            <span>STAGE SAMPLING (PLAN · ABC · MUSIC)</span>
            {showSampling ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          </button>

          {showSampling && (
            <div className="mt-2 space-y-2">
              {(["plan", "abc", "music"] as Array<keyof SamplingConfig>).map((st) => (
                <div key={st} className="bg-[#121722] rounded p-1.5 border border-[#1E2636] space-y-1">
                  <div className="font-mono-num text-[9px] uppercase text-[#F59E0B] font-bold">{st}</div>
                  <div className="grid grid-cols-3 gap-1 font-mono-num text-[9px]">
                    <label className="flex flex-col">
                      <span className="text-[#6E788A]">TEMP</span>
                      <input
                        type="number"
                        step={0.05}
                        min={0.05}
                        max={2}
                        value={sampling[st].temperature}
                        onChange={(e) => updateSampling(st, "temperature", Number(e.target.value))}
                        className="bg-[#0B0E14] border border-[#242C3A] rounded px-1 py-0.5 text-white"
                      />
                    </label>
                    <label className="flex flex-col">
                      <span className="text-[#6E788A]">TOP-K</span>
                      <input
                        type="number"
                        step={5}
                        min={1}
                        max={1000}
                        value={sampling[st].top_k}
                        onChange={(e) => updateSampling(st, "top_k", Number(e.target.value))}
                        className="bg-[#0B0E14] border border-[#242C3A] rounded px-1 py-0.5 text-white"
                      />
                    </label>
                    <label className="flex flex-col">
                      <span className="text-[#6E788A]">PENALTY</span>
                      <input
                        type="number"
                        step={0.01}
                        min={1}
                        max={2}
                        value={sampling[st].penalty}
                        onChange={(e) => updateSampling(st, "penalty", Number(e.target.value))}
                        className="bg-[#0B0E14] border border-[#242C3A] rounded px-1 py-0.5 text-white"
                      />
                    </label>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 4. Live Engine Telemetry */}
      <div className="recessed-screen rounded-md p-2.5 space-y-1.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1">
            <Zap className={`w-3.5 h-3.5 ${isAudioDecoding || isLmDecoding ? "text-[#F59E0B]" : "text-[#647084]"}`} />
            <span className="hardware-label text-white">LIVE TELEMETRY</span>
          </div>
          {pipeline.ttfaSec !== null && (
            <span className="font-mono-num text-[9px] text-[#2EE6A6]">
              TTFA {pipeline.ttfaSec.toFixed(1)}s
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5 font-mono-num text-[10px]">
          <div className="bg-[#121722] rounded p-1.5 border border-[#1E2636]">
            <div className="text-[9px] text-[#6E788A]">LM TOK/S</div>
            <div className="text-sm font-bold text-[#F59E0B]">
              {pipeline.lmTokPerSec > 0 ? pipeline.lmTokPerSec.toFixed(1) : "--"}
            </div>
          </div>
          <div className="bg-[#121722] rounded p-1.5 border border-[#1E2636]">
            <div className="text-[9px] text-[#6E788A]">MUSIC TOK/S</div>
            <div className="text-sm font-bold text-[#F45D48]">
              {pipeline.musicTokPerSec > 0 ? pipeline.musicTokPerSec.toFixed(1) : "--"}
            </div>
          </div>
          <div className="bg-[#121722] rounded p-1.5 border border-[#1E2636]">
            <div className="text-[9px] text-[#6E788A]">LAST DIT WIN</div>
            <div className="text-xs font-bold text-[#CBD5E1]">
              {pipeline.ditLastSec > 0 ? `${pipeline.ditLastSec.toFixed(2)}s` : "--"}
            </div>
          </div>
          <div className="bg-[#121722] rounded p-1.5 border border-[#1E2636]">
            <div className="text-[9px] text-[#6E788A]">DECODER</div>
            <div className="text-xs font-bold text-[#2EE6A6]">
              {pipeline.decoderLastSec > 0 ? `${pipeline.decoderLastSec.toFixed(2)}s` : "--"}
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
};
