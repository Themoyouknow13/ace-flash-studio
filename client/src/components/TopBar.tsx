import React, { useEffect, useState } from "react";
import {
  Activity,
  Disc3,
  Gauge,
  HelpCircle,
  Keyboard,
  ListOrdered,
  Music2,
  Plug,
  Power,
  RefreshCw,
  Sliders,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { useComposerStore, type QualityPreset } from "../stores/useComposerStore.ts";
import { formatShortGpuName, useDaemonStore } from "../stores/useDaemonStore.ts";
import { useMidiStore } from "../stores/useMidiStore.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";

export type StudioTab = "studio" | "score" | "cover" | "benchmark";

interface TopBarProps {
  activeTab: StudioTab;
  onSelectTab: (tab: StudioTab) => void;
}

export const TopBar: React.FC<TopBarProps> = ({ activeTab, onSelectTab }) => {
  const bridgeOnline = useDaemonStore((s) => s.bridgeOnline);
  const engineError = useDaemonStore((s) => s.engineError);
  const info = useDaemonStore((s) => s.info);
  const logs = useDaemonStore((s) => s.logs);
  const mcpActivity = useDaemonStore((s) => s.mcpActivity);
  const startEngine = useDaemonStore((s) => s.startEngine);
  const restartEngine = useDaemonStore((s) => s.restartEngine);
  const gpu = useDaemonStore((s) => s.gpu);
  const queueJobs = useDaemonStore((s) => s.queueJobs);

  const workspaces = useSessionStore((s) => s.workspaces);
  const activeWorkspace = useSessionStore((s) => s.activeWorkspace);
  const setFilter = useSessionStore((s) => s.setFilter);

  const qualityPreset = useComposerStore((s) => s.qualityPreset);
  const applyQualityPreset = useComposerStore((s) => s.applyQualityPreset);

  const devices = useMidiStore((s) => s.devices);
  const learnTarget = useMidiStore((s) => s.learnTarget);
  const padTransportMode = useMidiStore((s) => s.padTransportMode);
  const lastPadAction = useMidiStore((s) => s.lastPadAction);
  const setLearnTarget = useMidiStore((s) => s.setLearnTarget);
  const togglePadTransportMode = useMidiStore((s) => s.togglePadTransportMode);

  const [showLogs, setShowLogs] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [showMcp, setShowMcp] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [busyEngine, setBusyEngine] = useState(false);
  const [padToast, setPadToast] = useState<string | null>(null);

  useEffect(() => {
    if (!lastPadAction) return;
    setPadToast(lastPadAction.label);
    const id = window.setTimeout(() => setPadToast(null), 2600);
    return () => clearTimeout(id);
  }, [lastPadAction]);

  const activeQueueCount = queueJobs.filter(
    (j) => j.status === "queued" || j.status === "running"
  ).length;

  const readiness = info?.readiness ?? "offline";
  const ledColor = !bridgeOnline
    ? "#F45D48"
    : readiness === "ready"
      ? "#2EE6A6"
      : readiness === "warming" || readiness === "cold"
        ? "#F59E0B"
        : "#F45D48";

  const mpk = devices.find((d) => d.isMpkMini) || devices[0];

  const handleEnginePower = async () => {
    setBusyEngine(true);
    try {
      if (readiness === "offline") await startEngine();
      else await restartEngine();
    } catch {
      // handled cleanly by useDaemonStore
    } finally {
      setBusyEngine(false);
    }
  };

  return (
    <>
      <header className="h-11 px-3 flex items-center justify-between border-b border-[#222A38] bg-[#0D1017] select-none shrink-0">
        {/* Left: Brand + Engine Readiness */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-2 shrink-0">
            <div className="w-6 h-6 rounded bg-gradient-to-br from-[#F45D48] via-[#F59E0B] to-[#2EE6A6] p-[1px] shrink-0">
              <div className="w-full h-full bg-[#0D1017] rounded-[3px] flex items-center justify-center">
                <Activity className="w-3.5 h-3.5 text-[#2EE6A6]" />
              </div>
            </div>
            <div className="font-display text-xs font-bold tracking-wider text-white flex items-center gap-1.5 whitespace-nowrap">
              ACE FLASH STUDIO
              <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#18202C] text-[#2EE6A6] border border-[#2EE6A6]/30 font-mono-num whitespace-nowrap">
                {formatShortGpuName(gpu?.gpuName)}
              </span>
            </div>
          </div>

          <div className="h-5 w-px bg-[#222A38] shrink-0" />

          {/* Readiness Pill */}
          <div
            className="flex items-center gap-1.5 px-2 py-1 rounded bg-[#141923] border border-[#242C3A]"
            title={engineError || undefined}
          >
            <span
              className="w-2 h-2 rounded-full"
              style={{
                backgroundColor: ledColor,
                boxShadow: `0 0 8px ${ledColor}`,
              }}
            />
            <span className="font-mono-num text-[11px] uppercase tracking-wider text-[#D3DCE8]">
              {!bridgeOnline ? "BRIDGE OFF" : readiness}
            </span>
            {bridgeOnline && info?.busy && (
              <span className="text-[10px] text-[#F59E0B] font-mono-num ml-1 animate-pulse">
                ● BUSY
              </span>
            )}
            <button
              onClick={handleEnginePower}
              disabled={busyEngine || !bridgeOnline}
              className="ml-1 p-1 rounded hover:bg-[#222B3B] text-[#9AA6BA] hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition"
              title={
                !bridgeOnline
                  ? "Studio Bridge (:4180) is stopped — relaunch ACE Flash Studio from your Desktop icon"
                  : readiness === "offline"
                    ? "Start acemusic GPU Engine"
                    : "Restart Engine"
              }
            >
              {readiness === "offline" ? (
                <Power className="w-3.5 h-3.5 text-[#2EE6A6]" />
              ) : (
                <RefreshCw className={`w-3 h-3 ${busyEngine ? "animate-spin" : ""}`} />
              )}
            </button>
            <button
              onClick={() => setShowLogs((v) => !v)}
              className="p-1 rounded hover:bg-[#222B3B] text-[#9AA6BA] hover:text-white transition"
              title="Toggle Engine Console Logs"
            >
              <Terminal className="w-3 h-3" />
            </button>
          </div>

          {/* Workspace Selector */}
          <select
            value={activeWorkspace}
            onChange={(e) => setFilter({ activeWorkspace: e.target.value, activePlaylist: "" })}
            className="bg-[#141923] border border-[#242C3A] rounded px-2 py-1 text-[11px] text-[#CBD5E1] outline-none focus:border-[#2EE6A6] whitespace-nowrap max-w-[130px]"
            title="Filter Library Workspace"
          >
            <option value="all">All Workspaces</option>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name || (w.id === "default" ? "Default Studio" : w.id)}
              </option>
            ))}
          </select>
        </div>

        {/* Center: 4 Mode Tabs */}
        <nav className="flex items-center gap-1 bg-[#141923] p-0.5 rounded-md border border-[#242C3A] shrink-0">
          {[
            { id: "studio", label: "STUDIO", icon: Sliders },
            { id: "score", label: "SCORE & MIDI", icon: Music2 },
            { id: "cover", label: "COVER & REMIX", icon: Disc3 },
            { id: "benchmark", label: "BENCHMARK", icon: Gauge },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => onSelectTab(tab.id as StudioTab)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-display font-semibold tracking-wider whitespace-nowrap transition ${
                  active
                    ? "bg-[#1F2736] text-white shadow-sm border border-[#323E54]"
                    : "text-[#7D889B] hover:text-[#D3DCE8]"
                }`}
              >
                <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? "text-[#2EE6A6]" : ""}`} />
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Right: Quality Presets + MPK Mini MIDI + Shortcuts */}
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Quick Step Quality Presets */}
          <div className="flex items-center bg-[#141923] rounded border border-[#242C3A] p-0.5 shrink-0">
            {(
              [
                { id: "draft15", label: "Draft 15", tip: "Fast 15-step AB3 draft" },
                { id: "janek32", label: "Janek 32", tip: "Janek Studio 32-step AB3 (recommended general)" },
                { id: "ultra50", label: "Ultra 50", tip: "50-step Euler50 streaming" },
                {
                  id: "clean_vocal",
                  label: "Clean Vocal",
                  tip: "Whole-Song (no seams) · Euler 50 · Tight music temp 0.85 · Dry Booth vocal guard",
                },
              ] as Array<{ id: QualityPreset; label: string; tip: string }>
            ).map((p) => (
              <button
                key={p.id}
                onClick={() => applyQualityPreset(p.id)}
                className={`px-2 py-0.5 rounded text-[10px] font-mono-num whitespace-nowrap transition ${
                  qualityPreset === p.id
                    ? p.id === "clean_vocal"
                      ? "bg-[#2EE6A6]/20 text-[#2EE6A6] border border-[#2EE6A6]/50 font-bold"
                      : "bg-[#F59E0B]/20 text-[#F59E0B] border border-[#F59E0B]/40"
                    : "text-[#7D889B] hover:text-white"
                }`}
                title={p.tip}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* MIDI Controller Pill */}
          <div className="flex items-center gap-1 bg-[#141923] rounded border border-[#242C3A] px-2 py-0.5 shrink-0">
            <Keyboard
              className={`w-3.5 h-3.5 shrink-0 ${mpk ? "text-[#A78BFA]" : "text-[#586274]"}`}
            />
            <span className="font-mono-num text-[10px] text-[#CBD5E1] whitespace-nowrap">
              {mpk ? (mpk.isMpkMini ? "MPK mini 3" : mpk.name.slice(0, 14)) : "MIDI"}
            </span>
            <button
              onClick={() => void togglePadTransportMode()}
              className={`px-1.5 py-0.5 rounded text-[9px] font-mono-num whitespace-nowrap ${
                padTransportMode
                  ? "bg-[#2EE6A6]/15 text-[#2EE6A6]"
                  : "bg-[#1C2331] text-[#7D889B]"
              }`}
              title="Toggle Akai MPK Mini pads (Ch 10) between Studio controls and MIDI notes"
            >
              PADS:{padTransportMode ? "CTL" : "NOTE"}
            </button>
            <button
              onClick={() => setLearnTarget(learnTarget ? null : "masterGainDb")}
              className={`px-1.5 py-0.5 rounded text-[9px] font-mono-num uppercase tracking-wider whitespace-nowrap transition ${
                learnTarget
                  ? "bg-[#A78BFA] text-[#0A0C10] font-bold animate-pulse"
                  : "bg-[#1C2331] text-[#A78BFA] hover:bg-[#A78BFA]/20"
              }`}
              title="Arm MIDI Learn: click any Studio knob then turn a knob on your Akai MPK Mini MK3"
            >
              {learnTarget ? "LEARNING" : "LEARN"}
            </button>
          </div>

          {padToast && (
            <span className="font-mono-num text-[10px] px-2 py-0.5 rounded bg-[#A78BFA]/25 border border-[#A78BFA] text-[#E6EDF3] whitespace-nowrap">
              {padToast}
            </span>
          )}

          {/* Render Queue Pill */}
          <button
            onClick={() => setShowQueue((v) => !v)}
            className={`flex items-center gap-1 px-2 py-1 rounded border font-mono-num text-[10px] whitespace-nowrap ${
              activeQueueCount > 0
                ? "bg-[#F59E0B]/20 border-[#F59E0B]/60 text-[#F59E0B]"
                : "bg-[#141923] border-[#242C3A] text-[#9AA6BA] hover:text-white"
            }`}
            title="Toggle Sequential Render Queue Drawer"
          >
            <ListOrdered className="w-3.5 h-3.5" />
            <span>QUEUE</span>
            {queueJobs.length > 0 && (
              <span className="px-1 rounded bg-[#0A0C10]/60 text-white">
                {activeQueueCount > 0 ? activeQueueCount : queueJobs.length}
              </span>
            )}
          </button>

          {gpu && (
            <div className="hidden xl:flex items-center gap-1.5 font-mono-num text-[10px] text-[#9AA6BA] bg-[#141923] border border-[#242C3A] rounded px-2 py-1">
              <span className="text-[#2EE6A6]">VRAM</span>
              <span>
                {(gpu.vramUsedBytes / 1024 ** 3).toFixed(1)}/
                {(gpu.vramTotalBytes / 1024 ** 3).toFixed(0)}G
              </span>
            </div>
          )}

          <button
            onClick={() => setShowMcp((v) => !v)}
            className={`flex items-center gap-1 px-2 py-1 rounded border font-mono-num text-[10px] whitespace-nowrap ${
              mcpActivity.length > 0
                ? "bg-[#A78BFA]/20 border-[#A78BFA]/60 text-[#A78BFA]"
                : "bg-[#141923] border-[#242C3A] text-[#9AA6BA] hover:text-white"
            }`}
            title="HTTP MCP Server & Agent Activity"
          >
            <Plug className="w-3 h-3" />
            <span>MCP</span>
          </button>

          <button
            onClick={() => setShowHelp(true)}
            className="p-1.5 rounded bg-[#141923] border border-[#242C3A] text-[#7D889B] hover:text-white"
            title="Keyboard Shortcuts"
          >
            <HelpCircle className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Engine Console Log Drawer */}
      {showLogs && (
        <div className="fixed top-12 left-3 z-50 w-[680px] max-w-[95vw] h-72 hardware-panel rounded-lg flex flex-col overflow-hidden">
          <div className="px-3 py-1.5 border-b border-[#242C3A] flex items-center justify-between bg-[#141923]">
            <span className="hardware-label text-[#2EE6A6]">acemusic.exe · GPU Engine Console</span>
            <button onClick={() => setShowLogs(false)} className="text-[#7D889B] hover:text-white">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-2.5 font-mono-num text-[11px] leading-relaxed bg-[#090B0F] text-[#B7C2D4]">
            {logs.length === 0 ? (
              <div className="text-[#647084]">No daemon logs captured yet.</div>
            ) : (
              logs.map((l, idx) => (
                <div
                  key={idx}
                  className={
                    l.stream === "stderr"
                      ? "text-[#F59E0B]"
                      : l.stream === "system"
                        ? "text-[#2EE6A6]"
                        : "text-[#C5D0E0]"
                  }
                >
                  {l.line}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Render Queue Drawer */}
      {showQueue && (
        <div className="fixed top-12 right-3 z-50 w-[480px] max-w-[95vw] max-h-96 hardware-panel rounded-lg flex flex-col overflow-hidden">
          <div className="px-3 py-1.5 border-b border-[#242C3A] flex items-center justify-between bg-[#141923]">
            <span className="hardware-label text-[#F59E0B]">
              SEQUENTIAL RENDER QUEUE ({queueJobs.length})
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => void aceClient.clearQueue()}
                className="text-[10px] font-mono-num text-[#8A96AA] hover:text-white"
              >
                Clear Done
              </button>
              <button onClick={() => setShowQueue(false)} className="text-[#7D889B] hover:text-white">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1.5 bg-[#090B0F]">
            {queueJobs.length === 0 ? (
              <div className="text-xs text-[#647084] p-3 text-center">
                Queue is empty. Use + Queue or Sweep ×4 in the Composer Deck to queue renders safely one at a time.
              </div>
            ) : (
              queueJobs.map((j) => (
                <div
                  key={j.id}
                  className="p-2 rounded bg-[#121620] border border-[#202838] flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`font-mono-num text-[9px] uppercase px-1 rounded ${
                          j.status === "complete"
                            ? "bg-[#2EE6A6]/15 text-[#2EE6A6]"
                            : j.status === "running"
                              ? "bg-[#F59E0B]/20 text-[#F59E0B] animate-pulse"
                              : j.status === "failed" || j.status === "cancelled"
                                ? "bg-[#F45D48]/20 text-[#F45D48]"
                                : "bg-[#1E2635] text-[#CBD5E1]"
                        }`}
                      >
                        {j.status}
                      </span>
                      <span className="font-medium text-white truncate">{j.title}</span>
                    </div>
                    <div className="text-[10px] text-[#7D889B] truncate mt-0.5">
                      {j.error ||
                        (j.durationSec
                          ? `${j.durationSec.toFixed(1)}s · ${j.exportedFiles?.length || 0} exported`
                          : `${j.steps || 32} steps · ${j.bpm ? `${j.bpm} BPM` : "Auto BPM"}`)}
                    </div>
                  </div>
                  <button
                    onClick={() => void aceClient.removeQueueJob(j.id)}
                    className="p-1 rounded text-[#7D889B] hover:text-[#F45D48]"
                    title={j.status === "running" ? "Stop & Cancel" : "Remove"}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* MCP Server Drawer */}
      {showMcp && (
        <div className="fixed top-12 right-3 z-50 w-[460px] max-w-[95vw] hardware-panel rounded-lg flex flex-col overflow-hidden">
          <div className="px-3 py-1.5 border-b border-[#242C3A] flex items-center justify-between bg-[#141923]">
            <span className="hardware-label text-[#A78BFA]">
              LOCAL HTTP MCP SERVER · 16 TOOLS
            </span>
            <button onClick={() => setShowMcp(false)} className="text-[#7D889B] hover:text-white">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-3 space-y-2.5 text-xs bg-[#090B0F]">
            <div className="recessed-screen rounded p-2 font-mono-num text-[10px] space-y-1">
              <div className="text-[#7D889B]">STREAMABLE HTTP / JSON-RPC ENDPOINT</div>
              <div className="text-[#2EE6A6] select-all">http://127.0.0.1:4180/mcp</div>
              <div className="text-[#8A96AA] pt-1 select-all">
                claude mcp add --transport http ace-flash-studio http://127.0.0.1:4180/mcp
              </div>
            </div>
            <div>
              <div className="hardware-label text-[8px] mb-1">RECENT AGENT ACTIVITY ({mcpActivity.length})</div>
              <div className="max-h-44 overflow-y-auto space-y-1 font-mono-num text-[10px]">
                {mcpActivity.length === 0 ? (
                  <div className="text-[#647084]">No MCP calls recorded yet this session.</div>
                ) : (
                  mcpActivity
                    .slice()
                    .reverse()
                    .map((a, i) => (
                      <div
                        key={i}
                        className="px-2 py-1 rounded bg-[#121620] border border-[#1E2534] flex items-center justify-between gap-2"
                      >
                        <span className={a.ok ? "text-[#2EE6A6]" : "text-[#F45D48]"}>
                          {a.tool || a.method}
                        </span>
                        <span className="text-[#9AA6BA] truncate">{a.summary}</span>
                      </div>
                    ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Shortcuts Help Modal */}
      {showHelp && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setShowHelp(false)}
        >
          <div
            className="hardware-panel rounded-lg w-full max-w-md p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <span className="font-display text-sm font-bold text-white">
                Studio Keyboard Shortcuts
              </span>
              <button onClick={() => setShowHelp(false)} className="text-[#7D889B] hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs">
              {[
                ["Space", "Play / Pause transport"],
                ["R", "Fork Retake from current playhead"],
                ["L", "Toggle A–B Loop"],
                ["A / B", "Switch Deck A / Deck B instant A/B audition"],
                ["M", "Toggle Mastering Rack FX Bypass"],
                ["Ctrl + Enter", "Generate Song"],
                ["1 – 4", "Switch Studio / Score & MIDI / Cover / Benchmark"],
                ["Z X C V B N M", "Play Synth Lower Octave (when Score tab active)"],
              ].map(([k, desc]) => (
                <div key={k} className="flex items-center justify-between border-b border-[#1E2532] pb-1.5">
                  <span className="text-[#9AA6BA]">{desc}</span>
                  <kbd className="font-mono-num px-2 py-0.5 rounded bg-[#181F2B] border border-[#2C3648] text-[#2EE6A6]">
                    {k}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
