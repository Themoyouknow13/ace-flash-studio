import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  Download,
  FolderOpen,
  GitBranch,
  Layers,
  Package,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Scissors,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { audioEngine, type AudioMeterSnapshot } from "../audio/masteringChain.ts";
import {
  bounceMasteredFromSession,
  buildMasteredFilename,
  type MasterBounceFormat,
} from "../audio/offlineBounce.ts";
import { stemMixer, type StemChannelState } from "../audio/stemMixer.ts";
import { parseAbcScore } from "../music/abcModel.ts";
import {
  downloadBlob,
  encodeMusicXml,
  encodeStandardMidi,
  encodeTimedEventsMidi,
} from "../music/scoreExporters.ts";
import { useAudioStore } from "../stores/useAudioStore.ts";
import { formatShortGpuName, useDaemonStore } from "../stores/useDaemonStore.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";
import type {
  DereverbMode,
  RescueDeviceMode,
  StemInfo,
  StemModel,
  VocalRescueState,
  VoiceRefInfo,
} from "../stores/types.ts";
import { ExactReplayPanel } from "./ExactReplayPanel.tsx";
import { MatcheringCard } from "./MatcheringCard.tsx";
import { SoundAnalysisPanel } from "./SoundAnalysisPanel.tsx";
import { RotaryKnob } from "./controls/RotaryKnob.tsx";

const ANALYZER_FREQS = new Float32Array(64).map(
  (_, i) => 25 * Math.pow(20000 / 25, i / 63)
);

export const ArrangementStage: React.FC = () => {
  const activeId = useSessionStore((s) => s.activeId);
  const compareId = useSessionStore((s) => s.compareId);
  const compareLabel = useSessionStore((s) => s.compareLabel);
  const sessions = useSessionStore((s) => s.sessions);
  const activeDetail = useSessionStore((s) => s.activeDetail);
  const pipeline = useSessionStore((s) => s.pipeline);
  const generating = useSessionStore((s) => s.generating);
  const forkRetake = useSessionStore((s) => s.forkRetake);
  const loadAudioUrlToDeckB = useSessionStore((s) => s.loadAudioUrlToDeckB);

  const positionSec = useAudioStore((s) => s.positionSec);
  const frontierASec = useAudioStore((s) => s.frontierASec);
  const frontierBSec = useAudioStore((s) => s.frontierBSec);
  const peaksA = useAudioStore((s) => s.peaksA);
  const peaksB = useAudioStore((s) => s.peaksB);
  const loopEnabled = useAudioStore((s) => s.loopEnabled);
  const loopStartSec = useAudioStore((s) => s.loopStartSec);
  const loopEndSec = useAudioStore((s) => s.loopEndSec);
  const abCrossfade = useAudioStore((s) => s.abCrossfade);
  const levelMatchAB = useAudioStore((s) => s.levelMatchAB);
  const deckBMatchGain = useAudioStore((s) => s.deckBMatchGain);
  const bounceTargetLufs = useAudioStore((s) => s.bounceTargetLufs);
  const analyzerMode = useAudioStore((s) => s.analyzerMode);
  const mastering = useAudioStore((s) => s.mastering);
  const presets = useAudioStore((s) => s.presets);
  const activePresetId = useAudioStore((s) => s.activePresetId);
  const bypassMastering = useAudioStore((s) => s.bypassMastering);
  const editedAbc = useSessionStore((s) => s.editedAbc);

  const health = useDaemonStore((s) => s.health);
  const gpu = useDaemonStore((s) => s.gpu);
  const stemProgress = useDaemonStore((s) => s.stemProgress);
  const vocalRescueProgress = useDaemonStore((s) => s.vocalRescueProgress);
  const taskLogs = useDaemonStore((s) => s.taskLogs);
  const triggerInstallStems = useDaemonStore((s) => s.triggerInstallStems);
  const triggerInstallVocalRescue = useDaemonStore((s) => s.triggerInstallVocalRescue);

  const seek = useAudioStore((s) => s.seek);
  const setLoop = useAudioStore((s) => s.setLoop);
  const setCrossfade = useAudioStore((s) => s.setCrossfade);
  const toggleDeckAB = useAudioStore((s) => s.toggleDeckAB);
  const setLevelMatchAB = useAudioStore((s) => s.setLevelMatchAB);
  const setBounceTargetLufs = useAudioStore((s) => s.setBounceTargetLufs);
  const setAnalyzerMode = useAudioStore((s) => s.setAnalyzerMode);
  const setBypass = useAudioStore((s) => s.setBypass);
  const updateMastering = useAudioStore((s) => s.updateMastering);
  const applyPreset = useAudioStore((s) => s.applyPreset);
  const saveCustomPreset = useAudioStore((s) => s.saveCustomPreset);

  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveWrapRef = useRef<HTMLDivElement | null>(null);
  const scopeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fftCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const vectorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const eqCurveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const peakHoldRef = useRef<Float32Array>(new Float32Array(64));

  const [cutMarker, setCutMarker] = useState<{ sec: number; bar: number } | null>(null);
  const [forking, setForking] = useState(false);
  const [bouncingState, setBouncingState] = useState<{
    format: MasterBounceFormat;
    pct: number;
  } | null>(null);
  const [bounceError, setBounceError] = useState<string | null>(null);
  const [stemModel, setStemModel] = useState<StemModel>("htdemucs");
  const [cachedStems, setCachedStems] = useState<Partial<Record<StemModel, StemInfo[]>>>({});
  const [stemChannels, setStemChannels] = useState<StemChannelState[]>([]);
  const [stemsLoading, setStemsLoading] = useState(false);
  const [stemsSplitting, setStemsSplitting] = useState(false);
  const [stemsPlaying, setStemsPlaying] = useState(false);
  const [stemsPosSec, setStemsPosSec] = useState(0);
  const [stemsDurSec, setStemsDurSec] = useState(0);
  const [stemError, setStemError] = useState<string | null>(null);
  const [dawPackState, setDawPackState] = useState<{
    busy: boolean;
    folderPath?: string;
    error?: string;
  }>({ busy: false });

  // Tier 3 & 4 Studio Vocal Rescue / Seed-VC state
  const voiceRefInputRef = useRef<HTMLInputElement | null>(null);
  const [rescueState, setRescueState] = useState<VocalRescueState | null>(null);
  const [voiceRefs, setVoiceRefs] = useState<VoiceRefInfo[]>([]);
  const [rescueBusy, setRescueBusy] = useState<"rescue" | "seedvc" | null>(null);
  const [rescueError, setRescueError] = useState<string | null>(null);
  const [rescueExportFolder, setRescueExportFolder] = useState<string | null>(null);
  const [dereverbMode, setDereverbMode] = useState<DereverbMode>("studio");
  const [apolloEnabled, setApolloEnabled] = useState(true);
  const [deMetallic, setDeMetallic] = useState(0.6);
  const [centerFocus, setCenterFocus] = useState(0.75);
  const [reverbWet, setReverbWet] = useState(0.06);
  const [vocalGainDb, setVocalGainDb] = useState(0);
  const [rescueDevice, setRescueDevice] = useState<RescueDeviceMode>("auto");
  const [seedVcRef, setSeedVcRef] = useState("self");
  const [seedVcSteps, setSeedVcSteps] = useState(35);
  const [seedVcPitch, setSeedVcPitch] = useState(0);
  const [seedVcAutoF0, setSeedVcAutoF0] = useState(false);
  const [seedVcReverbWet, setSeedVcReverbWet] = useState(0.08);
  const [telemetryHud, setTelemetryHud] = useState<{
    compGrDb: number;
    momentary: number;
    shortTerm: number;
    integrated: number;
    truePeakDb: number;
    correlation: number;
  }>({
    compGrDb: 0,
    momentary: -70,
    shortTerm: -70,
    integrated: -70,
    truePeakDb: -70,
    correlation: 1,
  });
  const prevHudRef = useRef({
    compGrDb: 0,
    momentary: -70,
    shortTerm: -70,
    integrated: -70,
    truePeakDb: -70,
    correlation: 1,
  });

  const bpm = pipeline.plan?.bpm || activeDetail?.options.bpm || 100;
  const beatsPerBar = Number(pipeline.plan?.timesignature || activeDetail?.options.timesignature || 4) || 4;
  const secPerBar = (60 / bpm) * beatsPerBar;
  const keyLabel = pipeline.plan?.keyscale || activeDetail?.options.keyscale || "Auto";

  const tokenSec = pipeline.musicTokens > 0 ? pipeline.musicTokens / 25 : 0;
  const totalSpanSec = Math.max(
    pipeline.plan?.duration || activeDetail?.options.duration || 0,
    frontierASec,
    frontierBSec,
    tokenSec,
    36
  );

  // Waveform / Timeline Canvas Render
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    const host = waveWrapRef.current || canvas?.parentElement;
    if (!canvas || !host) return;

    const draw = () => {
      const cw = host.clientWidth;
      const ch = host.clientHeight;
      if (cw <= 0 || ch <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.min(8192, Math.max(100, Math.round(cw * dpr)));
      const h = Math.min(1024, Math.max(80, Math.round(ch * dpr)));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.clearRect(0, 0, w, h);
      const rulerH = 20 * dpr;
      const bodyH = h - rulerH;

      // Background
      ctx.fillStyle = "#0B0E14";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#111621";
      ctx.fillRect(0, 0, w, rulerH);

      // Bar gridlines
      const barStep = totalSpanSec / secPerBar > 64 ? 4 : totalSpanSec / secPerBar > 28 ? 2 : 1;
      ctx.font = `${10 * dpr}px "JetBrains Mono", monospace`;
      for (let bar = 1; ; bar += barStep) {
        const t = (bar - 1) * secPerBar;
        if (t > totalSpanSec) break;
        const x = (t / totalSpanSec) * w;
        ctx.strokeStyle = (bar - 1) % 4 === 0 ? "#242E40" : "#151B27";
        ctx.lineWidth = dpr;
        ctx.beginPath();
        ctx.moveTo(x, rulerH);
        ctx.lineTo(x, h);
        ctx.stroke();

        ctx.fillStyle = "#6F7C91";
        ctx.fillText(String(bar), x + 4 * dpr, 13 * dpr);
      }

      // Loop Region Shade
      if (loopEnabled && loopEndSec > loopStartSec) {
        const lx0 = (loopStartSec / totalSpanSec) * w;
        const lx1 = (loopEndSec / totalSpanSec) * w;
        ctx.fillStyle = "rgba(167, 139, 250, 0.14)";
        ctx.fillRect(lx0, rulerH, lx1 - lx0, bodyH);
        ctx.strokeStyle = "#A78BFA";
        ctx.lineWidth = 1.5 * dpr;
        ctx.strokeRect(lx0, rulerH, lx1 - lx0, bodyH);
      }

      // Amber Hatched TOKENS Frontier (tokens ahead of committed PCM)
      if (tokenSec > frontierASec + 0.15) {
        const tx0 = (frontierASec / totalSpanSec) * w;
        const tx1 = Math.min(w, (tokenSec / totalSpanSec) * w);
        ctx.save();
        ctx.beginPath();
        ctx.rect(tx0, rulerH, tx1 - tx0, bodyH);
        ctx.clip();
        ctx.fillStyle = "rgba(245, 158, 11, 0.08)";
        ctx.fillRect(tx0, rulerH, tx1 - tx0, bodyH);
        ctx.strokeStyle = "rgba(245, 158, 11, 0.28)";
        ctx.lineWidth = dpr;
        for (let sx = tx0 - bodyH; sx < tx1 + bodyH; sx += 9 * dpr) {
          ctx.beginPath();
          ctx.moveTo(sx, h);
          ctx.lineTo(sx + bodyH, rulerH);
          ctx.stroke();
        }
        ctx.fillStyle = "#F59E0B";
        ctx.font = `600 ${10 * dpr}px "JetBrains Mono", monospace`;
        ctx.fillText("TOKENS", tx0 + 6 * dpr, h - 8 * dpr);
        ctx.restore();
      }

      // Active Coral Dashed DiT Window
      if (generating && pipeline.activeDitWindow) {
        const d0 = pipeline.activeDitWindow.startFrame / 25;
        const d1 = pipeline.activeDitWindow.endFrame / 25;
        const dx0 = (d0 / totalSpanSec) * w;
        const dx1 = Math.min(w, (d1 / totalSpanSec) * w);
        ctx.save();
        ctx.setLineDash([5 * dpr, 4 * dpr]);
        ctx.strokeStyle = "#F45D48";
        ctx.lineWidth = 1.6 * dpr;
        ctx.strokeRect(dx0, rulerH + 2 * dpr, Math.max(6 * dpr, dx1 - dx0), bodyH - 4 * dpr);
        ctx.fillStyle = "rgba(244, 93, 72, 0.10)";
        ctx.fillRect(dx0, rulerH + 2 * dpr, Math.max(6 * dpr, dx1 - dx0), bodyH - 4 * dpr);
        ctx.fillStyle = "#F45D48";
        ctx.font = `600 ${9 * dpr}px "JetBrains Mono", monospace`;
        ctx.fillText(`DIT WIN ${pipeline.ditWindows}`, dx0 + 5 * dpr, rulerH + 14 * dpr);
        ctx.restore();
      }

      // Ghost Deck B Waveform (when loaded)
      const midY = rulerH + bodyH / 2;
      if (peaksB.length > 0) {
        ctx.fillStyle = "rgba(244, 93, 72, 0.32)";
        const peakSec = 0.02;
        const pxPerPeak = (peakSec / totalSpanSec) * w;
        for (let i = 0; i < peaksB.length; i++) {
          const x = i * pxPerPeak;
          const amp = Math.max(1.5 * dpr, peaksB[i] * (bodyH * 0.44));
          ctx.fillRect(x, midY - amp, Math.max(1, pxPerPeak * 0.8), amp * 2);
        }
      }

      // Deck A Committed Waveform (Mint Teal)
      if (peaksA.length > 0) {
        const peakSec = 0.02;
        const pxPerPeak = (peakSec / totalSpanSec) * w;
        ctx.fillStyle = "#2EE6A6";
        for (let i = 0; i < peaksA.length; i++) {
          const x = i * pxPerPeak;
          const amp = Math.max(1.5 * dpr, peaksA[i] * (bodyH * 0.45));
          ctx.fillRect(x, midY - amp, Math.max(1.2 * dpr, pxPerPeak * 0.78), amp * 2);
        }
      }

      // Center zero line
      ctx.strokeStyle = "rgba(255,255,255,0.08)";
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(w, midY);
      ctx.stroke();

      // Fork Cut Marker
      if (cutMarker) {
        const cx = (cutMarker.sec / totalSpanSec) * w;
        ctx.strokeStyle = "#F45D48";
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath();
        ctx.moveTo(cx, rulerH);
        ctx.lineTo(cx, h);
        ctx.stroke();
      }

      // Playhead
      const px = (positionSec / totalSpanSec) * w;
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 1.8 * dpr;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.moveTo(px - 5 * dpr, 0);
      ctx.lineTo(px + 5 * dpr, 0);
      ctx.lineTo(px, 8 * dpr);
      ctx.closePath();
      ctx.fill();
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(host);
    return () => ro.disconnect();
  }, [
    peaksA,
    peaksB,
    positionSec,
    frontierASec,
    frontierBSec,
    tokenSec,
    totalSpanSec,
    secPerBar,
    generating,
    pipeline.activeDitWindow,
    pipeline.ditWindows,
    loopEnabled,
    loopStartSec,
    loopEndSec,
    cutMarker,
  ]);

  // Real-time 60fps Analyzers Loop (Scope, FFT, Vectorscope, LUFS)
  useEffect(() => {
    let raf = 0;
    let tickCount = 0;

    const renderAnalyzers = () => {
      const snap: AudioMeterSnapshot = audioEngine.getTelemetry();
      tickCount++;
      if (tickCount % 4 === 0) {
        const p = prevHudRef.current;
        if (
          Math.abs(snap.compReductionDb - p.compGrDb) >= 0.05 ||
          Math.abs(snap.lufs.momentary - p.momentary) >= 0.05 ||
          Math.abs(snap.lufs.shortTerm - p.shortTerm) >= 0.05 ||
          Math.abs(snap.lufs.integrated - p.integrated) >= 0.05 ||
          Math.abs(snap.lufs.truePeakDb - p.truePeakDb) >= 0.05 ||
          Math.abs(snap.lufs.correlation - p.correlation) >= 0.05
        ) {
          const nextHud = {
            compGrDb: snap.compReductionDb,
            ...snap.lufs,
          };
          prevHudRef.current = nextHud;
          setTelemetryHud(nextHud);
        }
      }

      // 1. Trigger-locked Oscilloscope
      const sc = scopeCanvasRef.current;
      const scHost = sc?.parentElement;
      if (sc && scHost && scHost.clientWidth > 0 && scHost.clientHeight > 0) {
        const dpr = window.devicePixelRatio || 1;
        const w = Math.min(4096, Math.max(60, Math.round(scHost.clientWidth * dpr)));
        const h = Math.min(2048, Math.max(40, Math.round(scHost.clientHeight * dpr)));
        if (sc.width !== w || sc.height !== h) {
          sc.width = w;
          sc.height = h;
        }
        const ctx = sc.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, w, h);
          ctx.strokeStyle = "rgba(255,255,255,0.06)";
          ctx.lineWidth = dpr;
          ctx.beginPath();
          ctx.moveTo(0, h / 2);
          ctx.lineTo(w, h / 2);
          ctx.stroke();

          // Rising zero-crossing trigger search
          let trig = 0;
          for (let i = 1; i < snap.scope.length / 2; i++) {
            if (snap.scope[i - 1] < 0 && snap.scope[i] >= 0) {
              trig = i;
              break;
            }
          }
          const span = Math.min(256, snap.scope.length - trig);
          ctx.strokeStyle = "#2EE6A6";
          ctx.lineWidth = 1.6 * dpr;
          ctx.beginPath();
          for (let i = 0; i < span; i++) {
            const x = (i / (span - 1)) * w;
            const y = h / 2 - snap.scope[trig + i] * (h * 0.44);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      }

      // 2. Segmented LED FFT (32 bands in dual, 64 in pro)
      const fc = fftCanvasRef.current;
      const fcHost = fc?.parentElement;
      if (fc && fcHost && fcHost.clientWidth > 0 && fcHost.clientHeight > 0) {
        const dpr = window.devicePixelRatio || 1;
        const w = Math.min(4096, Math.max(60, Math.round(fcHost.clientWidth * dpr)));
        const h = Math.min(2048, Math.max(40, Math.round(fcHost.clientHeight * dpr)));
        if (fc.width !== w || fc.height !== h) {
          fc.width = w;
          fc.height = h;
        }
        const ctx = fc.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, w, h);
          const numBands = analyzerMode === "pro" ? 64 : 32;
          const gap = 2 * dpr;
          const bw = (w - gap * (numBands - 1)) / numBands;
          const segs = 12;
          const segGap = 1.5 * dpr;
          const sh = (h - segGap * (segs - 1)) / segs;

          for (let b = 0; b < numBands; b++) {
            const val =
              analyzerMode === "pro"
                ? snap.fftBands[b]
                : 0.5 * (snap.fftBands[b * 2] + snap.fftBands[b * 2 + 1]);
            const hold = peakHoldRef.current;
            hold[b] = Math.max(val, hold[b] - 0.008);

            const lit = Math.round(val * segs);
            const peakSeg = Math.min(segs - 1, Math.floor(hold[b] * segs));
            const x = b * (bw + gap);

            for (let s = 0; s < segs; s++) {
              const y = h - (s + 1) * sh - s * segGap;
              if (s === peakSeg && hold[b] > 0.04) {
                ctx.fillStyle = "#F59E0B";
                ctx.fillRect(x, y, bw, sh);
              } else if (s < lit) {
                ctx.fillStyle = s >= segs - 2 ? "#F45D48" : "#2EE6A6";
                ctx.fillRect(x, y, bw, sh);
              } else {
                ctx.fillStyle = "#161C27";
                ctx.fillRect(x, y, bw, sh);
              }
            }
          }
        }
      }

      // 3. Lissajous Stereo Vectorscope (Pro Mode)
      const vc = vectorCanvasRef.current;
      const vcHost = vc?.parentElement;
      if (vc && vcHost && analyzerMode === "pro" && vcHost.clientWidth > 0 && vcHost.clientHeight > 0) {
        const dpr = window.devicePixelRatio || 1;
        const w = Math.min(4096, Math.max(40, Math.round(vcHost.clientWidth * dpr)));
        const h = Math.min(2048, Math.max(40, Math.round(vcHost.clientHeight * dpr)));
        if (vc.width !== w || vc.height !== h) {
          vc.width = w;
          vc.height = h;
        }
        const ctx = vc.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, w, h);
          const cx = w / 2;
          const cy = h / 2;
          const rad = Math.min(w, h) * 0.44;
          ctx.strokeStyle = "rgba(255,255,255,0.07)";
          ctx.lineWidth = dpr;
          ctx.beginPath();
          ctx.moveTo(cx - rad, cy - rad);
          ctx.lineTo(cx + rad, cy + rad);
          ctx.moveTo(cx + rad, cy - rad);
          ctx.lineTo(cx - rad, cy + rad);
          ctx.stroke();

          ctx.fillStyle = "rgba(46, 230, 166, 0.72)";
          for (let i = 0; i < snap.scopeL.length; i += 2) {
            const l = snap.scopeL[i];
            const r = snap.scopeR[i];
            const mid = (l + r) * 0.707;
            const side = (l - r) * 0.707;
            const px = cx - side * rad;
            const py = cy - mid * rad;
            ctx.fillRect(px, py, 1.8 * dpr, 1.8 * dpr);
          }
        }
      }

      raf = requestAnimationFrame(renderAnalyzers);
    };

    raf = requestAnimationFrame(renderAnalyzers);
    return () => cancelAnimationFrame(raf);
  }, [analyzerMode]);

  // Mastering EQ Frequency Curve Overlay
  useEffect(() => {
    const canvas = eqCurveCanvasRef.current;
    const host = canvas?.parentElement;
    if (!canvas || !host || analyzerMode !== "mastering") return;
    if (host.clientWidth <= 0 || host.clientHeight <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.min(4096, Math.max(80, Math.round(host.clientWidth * dpr)));
    const h = Math.min(1024, Math.max(50, Math.round(host.clientHeight * dpr)));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);
    // Grid
    ctx.strokeStyle = "rgba(255,255,255,0.07)";
    ctx.lineWidth = dpr;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    const dbCurve = audioEngine.getEqCurve(ANALYZER_FREQS);
    ctx.strokeStyle = "#2EE6A6";
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    for (let i = 0; i < ANALYZER_FREQS.length; i++) {
      const x = (i / (ANALYZER_FREQS.length - 1)) * w;
      const y = h / 2 - (dbCurve[i] / 14) * (h * 0.44);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }, [mastering, analyzerMode]);

  const handleWaveformClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const sec = frac * totalSpanSec;
    const snappedBar = Math.max(1, Math.round(sec / secPerBar) + 1);
    const snappedSec = (snappedBar - 1) * secPerBar;

    if (e.shiftKey) {
      setCutMarker({ sec: Math.max(0.5, snappedSec), bar: snappedBar });
      return;
    }
    seek(Math.min(sec, Math.max(frontierASec, frontierBSec)));
  };

  const handleWaveformContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const sec = frac * totalSpanSec;
    const snappedBar = Math.max(1, Math.round(sec / secPerBar) + 1);
    const snappedSec = Math.max(0.5, (snappedBar - 1) * secPerBar);
    setCutMarker({ sec: snappedSec, bar: snappedBar });
  };

  const handleForkRetake = async (sec: number) => {
    if (!activeId) return;
    setForking(true);
    try {
      await forkRetake(activeId, { seconds: sec });
      setCutMarker(null);
    } catch {
      // lastError is populated in useSessionStore
    } finally {
      setForking(false);
    }
  };

  const handleBounceMastered = async (format: MasterBounceFormat) => {
    if (!activeId) return;
    const totalFrames = Math.round(frontierASec * 48000);
    if (totalFrames <= 0) return;
    setBounceError(null);
    setBouncingState({ format, pct: 0.01 });
    try {
      const outName = buildMasteredFilename(
        activeDetail?.song.title,
        bounceTargetLufs,
        format,
        "ace-track"
      );
      const blob = await bounceMasteredFromSession(
        activeId,
        totalFrames,
        mastering,
        bypassMastering,
        format,
        (pct) => setBouncingState({ format, pct }),
        bounceTargetLufs,
        outName
      );
      downloadBlob(blob, outName);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBounceError(msg);
      window.setTimeout(() => setBounceError(null), 6000);
    } finally {
      setBouncingState(null);
    }
  };

  // Load cached stems whenever active take or stemModel changes while in STEMS tab
  useEffect(() => {
    stemMixer.setProgressCallback((pos, playing) => {
      setStemsPosSec(pos);
      setStemsPlaying(playing);
    });
    return () => stemMixer.stop();
  }, []);

  useEffect(() => {
    let cancelled = false;
    stemMixer.stop();
    setStemChannels([]);
    setStemsDurSec(0);
    setStemError(null);
    setDawPackState({ busy: false });
    if (!activeId) {
      setCachedStems({});
      return;
    }
    void aceClient
      .getSessionStems(activeId)
      .then((res) => {
        if (cancelled) return;
        setCachedStems(res.models || {});
        const list = res.models?.[stemModel];
        if (list?.length && analyzerMode === "stems") {
          setStemsLoading(true);
          void stemMixer
            .loadStems(list)
            .then((dur) => {
              if (!cancelled) {
                setStemChannels(stemMixer.getChannels());
                setStemsDurSec(dur);
              }
            })
            .catch((e) => {
              if (!cancelled) setStemError(e instanceof Error ? e.message : String(e));
            })
            .finally(() => {
              if (!cancelled) setStemsLoading(false);
            });
        }
      })
      .catch(() => {
        if (!cancelled) setCachedStems({});
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, stemModel, analyzerMode]);

  useEffect(() => {
    let cancelled = false;
    setRescueError(null);
    setRescueExportFolder(null);
    if (!activeId) {
      setRescueState(null);
      return;
    }
    void aceClient
      .getSessionRescue(activeId)
      .then((res) => {
        if (!cancelled) setRescueState(res);
      })
      .catch(() => {
        if (!cancelled) setRescueState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, analyzerMode]);

  useEffect(() => {
    if (analyzerMode !== "rescue") return;
    void aceClient
      .listVoiceRefs()
      .then((res) => setVoiceRefs(res.refs || []))
      .catch(() => {});
  }, [analyzerMode]);

  const handleRunVocalRescue = async () => {
    if (!activeId) return;
    setRescueError(null);
    setRescueBusy("rescue");
    try {
      const res = await aceClient.runVocalRescue(activeId, {
        dereverb: dereverbMode,
        apollo: apolloEnabled,
        deMetallic,
        centerFocus,
        reverbWet,
        vocalGainDb,
        device: rescueDevice,
      });
      setRescueState(res);
    } catch (err) {
      setRescueError(err instanceof Error ? err.message : String(err));
    } finally {
      setRescueBusy(null);
    }
  };

  const handleRunSeedVc = async () => {
    if (!activeId) return;
    setRescueError(null);
    setRescueBusy("seedvc");
    try {
      const res = await aceClient.runSeedVc(activeId, {
        refAudio: seedVcRef,
        diffusionSteps: seedVcSteps,
        semiToneShift: seedVcPitch,
        autoF0Adjust: seedVcAutoF0,
        reverbWet: seedVcReverbWet,
        vocalGainDb,
        device: rescueDevice,
      });
      setRescueState(res);
    } catch (err) {
      setRescueError(err instanceof Error ? err.message : String(err));
    } finally {
      setRescueBusy(null);
    }
  };

  const handleUploadVoiceRef = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setRescueError(null);
    try {
      const saved = await aceClient.uploadVoiceRef(file);
      const list = await aceClient.listVoiceRefs();
      setVoiceRefs(list.refs || []);
      setSeedVcRef(saved.file);
    } catch (err) {
      setRescueError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAuditionDeckB = async (fileName: string, label: string) => {
    const fileInfo = rescueState?.files.find((f) => f.file === fileName);
    if (!fileInfo) return;
    setRescueError(null);
    try {
      await loadAudioUrlToDeckB(fileInfo.url, label);
    } catch (err) {
      setRescueError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportRescue = async (sourceFile: string) => {
    if (!activeId) return;
    setRescueError(null);
    try {
      const res = await aceClient.exportVocalRescue(activeId, {
        sourceFile,
        title: activeDetail?.song.title || `Take_${activeId.slice(0, 8)}`,
      });
      setRescueExportFolder(res.folderPath);
    } catch (err) {
      setRescueError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSplitStems = async () => {
    if (!activeId) return;
    setStemError(null);
    setStemsSplitting(true);
    try {
      const res = await aceClient.splitStems(activeId, stemModel);
      setCachedStems((prev) => ({ ...prev, [res.model]: res.stems }));
      setStemsLoading(true);
      const dur = await stemMixer.loadStems(res.stems);
      setStemChannels(stemMixer.getChannels());
      setStemsDurSec(dur);
    } catch (err) {
      setStemError(err instanceof Error ? err.message : String(err));
    } finally {
      setStemsSplitting(false);
      setStemsLoading(false);
    }
  };

  const handleToggleStemPlay = async () => {
    if (stemsPlaying) {
      stemMixer.pause();
      return;
    }
    if (!stemChannels.length) {
      const list = cachedStems[stemModel];
      if (!list?.length) return;
      setStemsLoading(true);
      const dur = await stemMixer.loadStems(list);
      setStemChannels(stemMixer.getChannels());
      setStemsDurSec(dur);
      setStemsLoading(false);
    }
    await audioEngine.setPlaying(false);
    await stemMixer.play();
  };

  const handleExportDawPack = async () => {
    if (!activeId) return;
    setDawPackState({ busy: true });
    try {
      const abcSource = editedAbc || pipeline.abcText || "";
      const parsed = abcSource ? parseAbcScore(abcSource, true) : null;
      const offsetMs = useAudioStore.getState().midiSyncOffsetMs || 0;
      const timedRes = await aceClient.getTimedScore(activeId).catch(() => null);
      const toB64 = (bytes: Uint8Array) => {
        let bin = "";
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
      };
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
        keyscale: keyLabel === "Auto" ? null : keyLabel,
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
        splitIfMissing: false,
        stemModel,
      });
      setDawPackState({ busy: false, folderPath: res.folderPath });
    } catch (err) {
      setDawPackState({
        busy: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const deckASession = sessions.find((s) => s.id === activeId);
  const deckBSession = sessions.find((s) => s.id === compareId);

  const stageItems = [
    {
      label: "PLAN",
      sub: pipeline.plan ? `${bpm} BPM · ${keyLabel}` : "Waiting",
      active: pipeline.lmStage === "plan",
      done: Boolean(pipeline.plan),
      color: "#F59E0B",
    },
    {
      label: "ABC SCORE",
      sub: pipeline.abcBars ? `${pipeline.abcBars} bars` : "Optional",
      active: pipeline.lmStage === "abc",
      done: pipeline.abcFinal || pipeline.abcBars > 0,
      color: "#A78BFA",
    },
    {
      label: "25HZ TOKENS",
      sub: pipeline.musicTokens ? `${pipeline.musicTokens} tok` : "0 tok",
      active: pipeline.lmStage === "music",
      done: pipeline.lmStage === "done",
      color: "#F59E0B",
    },
    {
      label: "DIT",
      sub: pipeline.ditWindows ? `Win ${pipeline.ditWindows} · ${pipeline.ditLastSec.toFixed(1)}s` : "Idle",
      active: generating && Boolean(pipeline.activeDitWindow) && pipeline.decodedEndFrame < (pipeline.activeDitWindow?.endFrame ?? 0),
      done: pipeline.ditWindows > 0 && !generating,
      color: "#F45D48",
    },
    {
      label: "DECODER",
      sub: frontierASec > 0 ? `48kHz · ${frontierASec.toFixed(1)}s` : "Idle",
      active: generating && frontierASec > 0,
      done: frontierASec > 0 && !generating,
      color: "#2EE6A6",
    },
  ];

  return (
    <section className="hardware-panel rounded-lg p-3 flex flex-col gap-2.5 shrink-0">
      {/* Header Row: 5-Stage Pipeline + Mode Switch */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="hardware-label text-[#D3DCE8]">ARRANGEMENT STAGE</span>
          {generating && (
            <span className="font-mono-num text-[10px] px-1.5 py-0.5 rounded bg-[#F45D48]/20 text-[#F45D48] border border-[#F45D48]/40 animate-pulse">
              STREAMING LIVE · WIN {Math.max(1, pipeline.ditWindows)}
            </span>
          )}
        </div>

        {/* 5-Stage Pipeline Diagram */}
        <div className="flex items-center gap-1 overflow-x-auto">
          {stageItems.map((st, idx) => (
            <React.Fragment key={st.label}>
              <div
                className="px-2 py-0.5 rounded border text-[10px] font-mono-num flex items-center gap-1.5"
                style={{
                  borderColor: st.active ? st.color : st.done ? `${st.color}55` : "#222A38",
                  backgroundColor: st.active ? `${st.color}1C` : "#0E121A",
                }}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${st.active ? "animate-ping" : ""}`}
                  style={{ backgroundColor: st.active || st.done ? st.color : "#394457" }}
                />
                <span className="text-[#D3DCE8] font-semibold">{st.label}</span>
                <span className="text-[#7D889B]">{st.sub}</span>
              </div>
              {idx < stageItems.length - 1 && (
                <span className="text-[#475368] text-[10px]">→</span>
              )}
            </React.Fragment>
          ))}
        </div>

        {/* Analyzer / Mastering Switcher */}
        <div className="flex items-center flex-wrap bg-[#0B0E14] p-0.5 rounded border border-[#232B3A]">
          {(
            [
              { id: "dual", label: "DUAL" },
              { id: "pro", label: "PRO METERS" },
              { id: "mastering", label: "MASTERING RACK" },
              { id: "analysis", label: "ANALYSE / COMPARE" },
              { id: "replay", label: "EXACT REPLAY" },
              { id: "stems", label: "STEMS" },
              {
                id: "rescue",
                label: rescueState?.files?.some(
                  (f) => f.file === "rescued_mix.wav" || f.file === "vc_mix.wav"
                )
                  ? "RESCUE ●"
                  : "RESCUE",
              },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              onClick={() => setAnalyzerMode(m.id)}
              className={`px-2 py-0.5 rounded text-[10px] font-mono-num transition ${
                analyzerMode === m.id
                  ? "bg-[#1D2534] text-[#2EE6A6] border border-[#2EE6A6]/40"
                  : "text-[#7D889B] hover:text-white"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Telemetry Strip + Retake Cut Toolbar */}
      <div className="flex items-center justify-between text-[11px] font-mono-num text-[#8A96AA] px-1">
        <div className="flex items-center gap-3">
          <span>
            COMMITTED <strong className="text-[#2EE6A6]">{frontierASec.toFixed(2)}s</strong>
          </span>
          <span>
            TOKENS <strong className="text-[#F59E0B]">{pipeline.musicTokens}</strong>
          </span>
          <span>
            DIT WINDOWS <strong className="text-white">{pipeline.ditWindows}</strong>
          </span>
          {activeId && frontierASec > 2 && (
            <button
              onClick={() => {
                const target = Math.max(0.5, positionSec || frontierASec * 0.5);
                const bar = Math.max(1, Math.round(target / secPerBar) + 1);
                setCutMarker({ sec: target, bar });
              }}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#181E2A] hover:bg-[#F45D48]/20 border border-[#283244] hover:border-[#F45D48]/50 text-[#D3DCE8] text-[10px]"
              title="Drop a Retake Cut Marker (or Shift+Click / Right-Click waveform)"
            >
              <Scissors className="w-3 h-3 text-[#F45D48]" /> Mark Retake Cut
            </button>
          )}
          {frontierASec > 4 && (
            <button
              onClick={() =>
                setLoop(
                  !loopEnabled,
                  loopStartSec || Math.max(0, positionSec - secPerBar),
                  loopEndSec > loopStartSec ? loopEndSec : Math.min(frontierASec, (positionSec || 0) + secPerBar * 4)
                )
              }
              className={`flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] ${
                loopEnabled
                  ? "bg-[#A78BFA]/20 border-[#A78BFA]/60 text-[#A78BFA]"
                  : "bg-[#181E2A] border-[#283244] text-[#8A96AA] hover:text-white"
              }`}
            >
              <Repeat className="w-3 h-3" /> Loop {loopEnabled ? "ON" : "OFF"}
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span>{bpm} BPM</span>
          <span>·</span>
          <span>{keyLabel}</span>
          <span>·</span>
          <span>{beatsPerBar}/4</span>
          <span>·</span>
          <span className="text-white">{totalSpanSec.toFixed(1)}s</span>
        </div>
      </div>

      {/* Main Interactive Waveform Canvas */}
      <div
        ref={waveWrapRef}
        className="relative h-24 recessed-screen rounded-md overflow-hidden shrink-0"
      >
        <canvas
          ref={waveCanvasRef}
          onClick={handleWaveformClick}
          onContextMenu={handleWaveformContextMenu}
          className="absolute inset-0 w-full h-full cursor-crosshair block"
          title="Click to seek · Shift+Click or Right-Click any bar to Fork Retake"
        />

        {/* Floating Fork Retake Action Bar */}
        {cutMarker && activeId && (
          <div className="absolute bottom-2 left-3 z-10 flex items-center gap-2 bg-[#141923]/95 border border-[#F45D48]/70 rounded-md px-2.5 py-1 shadow-lg">
            <GitBranch className="w-3.5 h-3.5 text-[#F45D48]" />
            <span className="font-mono-num text-[11px] text-white">
              Cut @ Bar {cutMarker.bar} ({cutMarker.sec.toFixed(1)}s)
            </span>
            <button
              onClick={() => void handleForkRetake(cutMarker.sec)}
              disabled={forking}
              className="px-2 py-0.5 rounded bg-[#F45D48] hover:bg-[#e14f3b] text-white text-[10px] font-semibold"
            >
              {forking ? "Forking..." : "Fork Retake"}
            </button>
            <button
              onClick={() => setCutMarker(null)}
              className="text-[10px] text-[#7D889B] hover:text-white px-1"
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {/* Dual-Deck A/B Comparison Bar (visible whenever Deck B is loaded) */}
      {compareId && (
        <div className="flex items-center justify-between gap-3 px-2.5 py-1.5 rounded bg-[#141923] border border-[#283244] text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => setCrossfade(0)}
              className={`px-2 py-0.5 rounded font-mono-num text-[10px] font-bold ${
                abCrossfade < 0.5 ? "bg-[#2EE6A6] text-[#0A0C10]" : "bg-[#1D2432] text-[#9AA6BA]"
              }`}
            >
              DECK A
            </button>
            <span className="text-[11px] text-[#CBD5E1] truncate max-w-[180px]">
              {deckASession?.title || "Active Take"}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-1 max-w-md">
            <span className="font-mono-num text-[10px] text-[#2EE6A6]">A</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={abCrossfade}
              onChange={(e) => setCrossfade(Number(e.target.value))}
              className="flex-1 accent-[#F59E0B] cursor-pointer"
            />
            <span className="font-mono-num text-[10px] text-[#F45D48]">B</span>
            <button
              onClick={toggleDeckAB}
              className="px-2 py-0.5 rounded bg-[#1F2736] hover:bg-[#2A3548] font-mono-num text-[10px] text-white whitespace-nowrap"
              title="Shortcut: A / B"
            >
              A/B SWAP
            </button>
            <button
              onClick={() => setLevelMatchAB(!levelMatchAB)}
              className={`px-2 py-0.5 rounded font-mono-num text-[10px] border whitespace-nowrap ${
                levelMatchAB
                  ? "bg-[#2EE6A6]/15 border-[#2EE6A6]/50 text-[#2EE6A6]"
                  : "bg-[#181E2A] border-[#2B3648] text-[#7D889B] hover:text-white"
              }`}
              title="Auto-match Deck B loudness to Deck A during A/B comparisons"
            >
              MATCH{" "}
              {levelMatchAB
                ? `${20 * Math.log10(Math.max(0.1, deckBMatchGain)) >= 0 ? "+" : ""}${(
                    20 * Math.log10(Math.max(0.1, deckBMatchGain))
                  ).toFixed(1)}dB`
                : "OFF"}
            </button>
          </div>

          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[11px] text-[#CBD5E1] truncate max-w-[180px]">
              {compareLabel || deckBSession?.title || "Compare Take"}
            </span>
            <button
              onClick={() => setCrossfade(1)}
              className={`px-2 py-0.5 rounded font-mono-num text-[10px] font-bold ${
                abCrossfade >= 0.5 ? "bg-[#F45D48] text-white" : "bg-[#1D2432] text-[#9AA6BA]"
              }`}
            >
              DECK B
            </button>
          </div>
        </div>
      )}

      {/* Bottom Analyzer / Mastering Dock */}
      {analyzerMode === "dual" && (
        <div className="grid grid-cols-12 gap-2.5 h-[92px] min-h-0 overflow-hidden shrink-0">
          <div className="col-span-6 h-full min-h-0 overflow-hidden recessed-screen rounded-md p-1.5 flex flex-col">
            <div className="flex justify-between items-center mb-1 shrink-0">
              <span className="hardware-label text-[9px] text-[#2EE6A6]">SCOPE · 48 KHZ</span>
              <span className="font-mono-num text-[9px] text-[#647084]">
                {telemetryHud.integrated > -65 ? `${telemetryHud.integrated.toFixed(1)} LUFS` : "IDLE"}
              </span>
            </div>
            <div className="relative flex-1 min-h-0 min-w-0 w-full overflow-hidden">
              <canvas ref={scopeCanvasRef} className="absolute inset-0 w-full h-full block" />
            </div>
          </div>

          <div className="col-span-6 h-full min-h-0 overflow-hidden recessed-screen rounded-md p-1.5 flex flex-col">
            <div className="flex justify-between items-center mb-1 shrink-0">
              <span className="hardware-label text-[9px] text-[#F59E0B]">FFT · 32 BANDS</span>
              <span className="font-mono-num text-[9px] text-[#647084]">
                TP {telemetryHud.truePeakDb > -65 ? `${telemetryHud.truePeakDb.toFixed(1)} dB` : "--"}
              </span>
            </div>
            <div className="relative flex-1 min-h-0 min-w-0 w-full overflow-hidden">
              <canvas ref={fftCanvasRef} className="absolute inset-0 w-full h-full block" />
            </div>
          </div>
        </div>
      )}

      {analyzerMode === "pro" && (
        <div className="grid grid-cols-12 gap-2.5 h-[108px] min-h-0 overflow-hidden shrink-0">
          <div className="col-span-4 h-full min-h-0 overflow-hidden recessed-screen rounded-md p-1.5 flex flex-col">
            <span className="hardware-label text-[9px] text-[#2EE6A6] mb-1 shrink-0">OSCILLOSCOPE</span>
            <div className="relative flex-1 min-h-0 min-w-0 w-full overflow-hidden">
              <canvas ref={scopeCanvasRef} className="absolute inset-0 w-full h-full block" />
            </div>
          </div>
          <div className="col-span-4 h-full min-h-0 overflow-hidden recessed-screen rounded-md p-1.5 flex flex-col">
            <span className="hardware-label text-[9px] text-[#F59E0B] mb-1 shrink-0">FFT · 64 BANDS</span>
            <div className="relative flex-1 min-h-0 min-w-0 w-full overflow-hidden">
              <canvas ref={fftCanvasRef} className="absolute inset-0 w-full h-full block" />
            </div>
          </div>
          <div className="col-span-2 h-full min-h-0 overflow-hidden recessed-screen rounded-md p-1.5 flex flex-col">
            <span className="hardware-label text-[9px] text-[#A78BFA] mb-1 shrink-0">VECTORSCOPE</span>
            <div className="relative flex-1 min-h-0 min-w-0 w-full overflow-hidden">
              <canvas ref={vectorCanvasRef} className="absolute inset-0 w-full h-full block" />
            </div>
          </div>
          <div className="col-span-2 h-full min-h-0 overflow-hidden recessed-screen rounded-md p-2 flex flex-col justify-between font-mono-num text-[10px]">
            <div className="flex justify-between">
              <span className="text-[#7D889B]">INT</span>
              <span className="text-[#2EE6A6] font-bold">
                {telemetryHud.integrated > -65 ? `${telemetryHud.integrated.toFixed(1)}` : "--"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#7D889B]">SHORT</span>
              <span className="text-white">
                {telemetryHud.shortTerm > -65 ? `${telemetryHud.shortTerm.toFixed(1)}` : "--"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#7D889B]">TP dB</span>
              <span className={telemetryHud.truePeakDb > -1 ? "text-[#F45D48]" : "text-[#F59E0B]"}>
                {telemetryHud.truePeakDb > -65 ? telemetryHud.truePeakDb.toFixed(1) : "--"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#7D889B]">CORR</span>
              <span className={telemetryHud.correlation < 0 ? "text-[#F45D48]" : "text-[#2EE6A6]"}>
                {telemetryHud.correlation.toFixed(2)}
              </span>
            </div>
          </div>
        </div>
      )}

      {analyzerMode === "mastering" && (
        <div className="recessed-screen rounded-md p-2.5 flex flex-col gap-2">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <Sliders className="w-3.5 h-3.5 text-[#2EE6A6]" />
              <span className="hardware-label text-[#2EE6A6]">48 KHZ MASTERING BUS</span>
              <select
                value={activePresetId}
                onChange={(e) => applyPreset(e.target.value)}
                className="bg-[#141923] border border-[#252E3E] rounded px-2 py-0.5 text-[11px] text-white outline-none"
              >
                <option value="custom" disabled>
                  Custom Curve
                </option>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button
                onClick={() => {
                  const name = window.prompt("Save mastering preset as:");
                  if (name) void saveCustomPreset(name);
                }}
                className="px-2 py-0.5 rounded bg-[#18202D] hover:bg-[#232E40] text-[10px] text-[#CBD5E1]"
              >
                Save Preset
              </button>
              <button
                onClick={() => applyPreset("transparent")}
                className="p-1 rounded text-[#7D889B] hover:text-white"
                title="Reset Flat"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1.5 font-mono-num text-[10px] text-[#F59E0B] px-2 py-0.5 rounded bg-[#141923] border border-[#242C3A]">
                <Activity className="w-3 h-3" />
                <span>GR {telemetryHud.compGrDb.toFixed(1)} dB</span>
              </div>
              <button
                onClick={() => setBypass(!bypassMastering)}
                className={`px-2 py-0.5 rounded font-mono-num text-[10px] border ${
                  bypassMastering
                    ? "bg-[#F45D48]/20 border-[#F45D48] text-[#F45D48]"
                    : "bg-[#2EE6A6]/15 border-[#2EE6A6]/50 text-[#2EE6A6]"
                }`}
              >
                {bypassMastering ? "BYPASSED" : "FX ACTIVE"}
              </button>
              <button
                onClick={() => updateMastering({ limiterEnabled: !mastering.limiterEnabled })}
                className={`px-2 py-0.5 rounded font-mono-num text-[10px] border ${
                  mastering.limiterEnabled
                    ? "bg-[#A78BFA]/20 border-[#A78BFA]/60 text-[#A78BFA]"
                    : "bg-[#181E2A] border-[#2B3648] text-[#7D889B]"
                }`}
                title="True-peak brickwall safety limiter"
              >
                LIMITER {mastering.limiterEnabled ? "ON" : "OFF"}
              </button>
              <select
                value={bounceTargetLufs === null ? "native" : String(bounceTargetLufs)}
                onChange={(e) =>
                  setBounceTargetLufs(e.target.value === "native" ? null : Number(e.target.value))
                }
                className="bg-[#141923] border border-[#252E3E] rounded px-1.5 py-0.5 font-mono-num text-[10px] text-[#F59E0B] outline-none"
                title="Target loudness for mastered 24-bit WAV / FLAC bounce"
              >
                <option value="native">Native LUFS</option>
                <option value="-14">-14 LUFS (Stream)</option>
                <option value="-9">-9 LUFS (Club)</option>
              </select>
              <button
                onClick={() => void handleBounceMastered("wav")}
                disabled={!activeId || frontierASec <= 0 || bouncingState !== null}
                className="flex items-center gap-1 px-2.5 py-0.5 rounded bg-[#2EE6A6] hover:bg-[#25cf95] disabled:opacity-40 text-[#0A0C10] text-[10px] font-bold"
              >
                <Download className="w-3 h-3" />
                {bouncingState?.format === "wav"
                  ? `Bouncing WAV ${Math.round(bouncingState.pct * 100)}%`
                  : "Bounce 24-bit WAV"}
              </button>
              <button
                onClick={() => void handleBounceMastered("flac")}
                disabled={!activeId || frontierASec <= 0 || bouncingState !== null}
                className="flex items-center gap-1 px-2.5 py-0.5 rounded bg-[#141923] hover:bg-[#1E2635] border border-[#2EE6A6]/70 disabled:opacity-40 text-[#2EE6A6] text-[10px] font-bold"
              >
                <Download className="w-3 h-3" />
                {bouncingState?.format === "flac"
                  ? bouncingState.pct >= 0.89
                    ? "Encoding FLAC..."
                    : `Bouncing FLAC ${Math.round(bouncingState.pct * 100)}%`
                  : "Bounce 24-bit FLAC"}
              </button>
            </div>
          </div>

          {bounceError && (
            <div className="text-[10px] font-mono-num text-[#F45D48] bg-[#F45D48]/10 border border-[#F45D48]/40 rounded px-2 py-1">
              {bounceError}
            </div>
          )}

          <div className="grid grid-cols-12 gap-2 items-center">
            <div className="col-span-3 h-16 bg-[#080A0E] border border-[#1E2534] rounded p-1">
              <div className="relative w-full h-full overflow-hidden">
                <canvas ref={eqCurveCanvasRef} className="absolute inset-0 w-full h-full block" />
              </div>
            </div>
            <div className="col-span-9 flex items-center justify-around gap-1">
              <RotaryKnob
                label="TRIM"
                value={mastering.inputTrimDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                bipolar
                size={38}
                onChange={(v) => updateMastering({ inputTrimDb: v })}
              />
              <RotaryKnob
                label="EQ LOW"
                value={mastering.eqLowDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                bipolar
                accent="teal"
                midiTarget="eqLowDb"
                size={38}
                onChange={(v) => updateMastering({ eqLowDb: v })}
              />
              <RotaryKnob
                label="EQ MID"
                value={mastering.eqMidDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                bipolar
                accent="teal"
                midiTarget="eqMidDb"
                size={38}
                onChange={(v) => updateMastering({ eqMidDb: v })}
              />
              <RotaryKnob
                label="EQ HIGH"
                value={mastering.eqHighDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                bipolar
                accent="teal"
                midiTarget="eqHighDb"
                size={38}
                onChange={(v) => updateMastering({ eqHighDb: v })}
              />
              <RotaryKnob
                label="WIDTH"
                value={mastering.stereoWidth}
                min={0}
                max={2}
                step={0.05}
                defaultValue={1}
                accent="violet"
                midiTarget="stereoWidth"
                formatValue={(v) => `${Math.round(v * 100)}%`}
                size={38}
                onChange={(v) => updateMastering({ stereoWidth: v })}
              />
              <RotaryKnob
                label="COMP THR"
                value={mastering.compThresholdDb}
                min={-40}
                max={0}
                step={1}
                defaultValue={-14}
                unit="dB"
                accent="amber"
                midiTarget="compThresholdDb"
                size={38}
                onChange={(v) => updateMastering({ compThresholdDb: v })}
              />
              <RotaryKnob
                label="RATIO"
                value={mastering.compRatio}
                min={1}
                max={12}
                step={0.2}
                defaultValue={2.5}
                accent="amber"
                formatValue={(v) => `${v.toFixed(1)}:1`}
                size={38}
                onChange={(v) => updateMastering({ compRatio: v })}
              />
              <RotaryKnob
                label="DE-HARSH"
                value={mastering.deHarshDb ?? 0}
                min={-6}
                max={0}
                step={0.5}
                defaultValue={0}
                unit="dB"
                accent="teal"
                size={38}
                onChange={(v) => updateMastering({ deHarshDb: v })}
              />
              <RotaryKnob
                label="TAPE WARM"
                value={mastering.tapeWarmth}
                min={0}
                max={1}
                step={0.02}
                defaultValue={0.12}
                accent="coral"
                midiTarget="tapeWarmth"
                formatValue={(v) => `${Math.round(v * 100)}%`}
                size={38}
                onChange={(v) => updateMastering({ tapeWarmth: v })}
              />
              <RotaryKnob
                label="CEILING"
                value={mastering.limiterCeilingDb ?? -1.0}
                min={-3.0}
                max={-0.1}
                step={0.1}
                defaultValue={-1.0}
                unit="dB"
                accent="violet"
                size={38}
                onChange={(v) => updateMastering({ limiterCeilingDb: v })}
              />
            </div>
          </div>
          <MatcheringCard />
        </div>
      )}

      {analyzerMode === "analysis" && <SoundAnalysisPanel />}

      {analyzerMode === "replay" && <ExactReplayPanel />}

      {analyzerMode === "stems" && (
        <div className="recessed-screen rounded-md p-2.5 flex flex-col gap-2">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <Layers className="w-3.5 h-3.5 text-[#A78BFA]" />
              <span className="hardware-label text-[#A78BFA]">
                LOCAL DEMUCS STEM SPLITTER & CUBASE DAW BRIDGE
              </span>
              <select
                value={stemModel}
                onChange={(e) => setStemModel(e.target.value as StemModel)}
                className="bg-[#141923] border border-[#252E3E] rounded px-2 py-0.5 text-[11px] text-white outline-none"
              >
                <option value="htdemucs">4-Stem (Vocals · Drums · Bass · Other)</option>
                <option value="htdemucs_6s">6-Stem (+ Guitar · Piano)</option>
              </select>

              {health?.installed.stemsReady ? (
                <button
                  onClick={() => void handleSplitStems()}
                  disabled={!activeId || frontierASec <= 0 || stemsSplitting}
                  className="flex items-center gap-1 px-2.5 py-0.5 rounded bg-[#A78BFA]/20 hover:bg-[#A78BFA]/35 border border-[#A78BFA] disabled:opacity-40 text-[#A78BFA] text-[10px] font-bold"
                >
                  <Layers className="w-3 h-3" />
                  {stemsSplitting
                    ? stemProgress?.message || "Splitting Stems..."
                    : cachedStems[stemModel]?.length
                      ? "Stems Cached"
                      : "Split Stems (CPU)"}
                </button>
              ) : (
                <button
                  onClick={() => void triggerInstallStems()}
                  disabled={taskLogs?.running}
                  className="flex items-center gap-1 px-2.5 py-0.5 rounded bg-[#F59E0B] text-[#0A0C10] text-[10px] font-bold disabled:opacity-50"
                >
                  {taskLogs?.running && taskLogs.task === "stems"
                    ? "Installing Demucs..."
                    : "Install Local Demucs"}
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {stemChannels.length > 0 && (
                <div className="flex items-center gap-1.5 font-mono-num text-[10px]">
                  <button
                    onClick={() => void handleToggleStemPlay()}
                    className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#2EE6A6] text-[#0A0C10] font-bold"
                  >
                    {stemsPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    {stemsPlaying ? "Pause" : "Play Stems"}
                  </button>
                  <button
                    onClick={() => stemMixer.stop()}
                    className="p-1 rounded bg-[#18202D] text-[#CBD5E1] hover:text-white"
                    title="Stop Stems"
                  >
                    <Square className="w-3 h-3" />
                  </button>
                  <span className="text-[#8A96AA]">
                    {stemsPosSec.toFixed(1)}s / {stemsDurSec.toFixed(1)}s
                  </span>
                </div>
              )}

              <button
                onClick={() => void handleExportDawPack()}
                disabled={!activeId || frontierASec <= 0 || dawPackState.busy}
                className="flex items-center gap-1 px-2.5 py-0.5 rounded bg-[#2EE6A6]/20 hover:bg-[#2EE6A6]/35 border border-[#2EE6A6]/60 disabled:opacity-40 text-[#2EE6A6] text-[10px] font-bold"
                title="Bundles Full Mix FLAC/WAV, cached Stems WAV, Standard MIDI, MusicXML, ABC, and lyrics for Steinberg Cubase"
              >
                <Package className="w-3 h-3" />
                {dawPackState.busy ? "Packing..." : "Export Cubase DAW Pack"}
              </button>

              {dawPackState.folderPath && (
                <button
                  onClick={() => void aceClient.openFolder(dawPackState.folderPath!)}
                  className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#18202D] hover:bg-[#232D3F] border border-[#2EE6A6]/40 text-[#2EE6A6] text-[10px]"
                >
                  <FolderOpen className="w-3 h-3" /> Open Pack
                </button>
              )}
            </div>
          </div>

          {(stemError || dawPackState.error) && (
            <div className="text-[11px] text-[#F45D48] font-mono-num">
              {stemError || dawPackState.error}
            </div>
          )}

          {stemProgress && stemsSplitting && (
            <div className="w-full bg-[#131822] rounded h-1.5 overflow-hidden">
              <div
                className="h-full bg-[#A78BFA] transition-all duration-300"
                style={{ width: `${Math.max(5, stemProgress.pct)}%` }}
              />
            </div>
          )}

          {stemsLoading ? (
            <div className="text-xs text-[#8A96AA] py-2 font-mono-num">Decoding stem WAVs...</div>
          ) : stemChannels.length > 0 ? (
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2">
              {stemChannels.map((ch) => (
                <div
                  key={ch.name}
                  className="bg-[#121722] border border-[#222B3B] rounded p-2 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono-num text-[10px] uppercase font-bold text-white">
                      {ch.name}
                    </span>
                    <a
                      href={ch.url}
                      download={ch.file}
                      className="text-[#7D889B] hover:text-[#2EE6A6]"
                      title={`Download ${ch.file}`}
                    >
                      <Download className="w-3 h-3" />
                    </a>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.02}
                    value={ch.gain}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      stemMixer.setChannel(ch.name, { gain: val });
                      setStemChannels([...stemMixer.getChannels()]);
                    }}
                    className="w-full accent-[#A78BFA] cursor-pointer"
                  />
                  <div className="flex items-center justify-between gap-1 font-mono-num text-[9px]">
                    <button
                      onClick={() => {
                        stemMixer.setChannel(ch.name, { muted: !ch.muted });
                        setStemChannels([...stemMixer.getChannels()]);
                      }}
                      className={`flex-1 py-0.5 rounded font-bold ${
                        ch.muted ? "bg-[#F45D48] text-white" : "bg-[#1A2130] text-[#8A96AA]"
                      }`}
                    >
                      M
                    </button>
                    <button
                      onClick={() => {
                        stemMixer.setChannel(ch.name, { solo: !ch.solo });
                        setStemChannels([...stemMixer.getChannels()]);
                      }}
                      className={`flex-1 py-0.5 rounded font-bold ${
                        ch.solo ? "bg-[#F59E0B] text-[#0A0C10]" : "bg-[#1A2130] text-[#8A96AA]"
                      }`}
                    >
                      S
                    </button>
                    <span className="text-[#6E788A] w-8 text-right">
                      {Math.round(ch.gain * 100)}%
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-[11px] text-[#7D889B]">
              {activeId
                ? "Click Split Stems (CPU) to separate this take into individual 24-bit WAV stems, audition M/S channels here, or bundle a Cubase DAW Pack."
                : "Select or render a take first to split stems."}
            </div>
          )}
        </div>
      )}

      {analyzerMode === "rescue" && (
        <div className="recessed-screen rounded-md p-2.5 flex flex-col gap-2.5">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <Wand2 className="w-3.5 h-3.5 text-[#2EE6A6]" />
              <span className="hardware-label text-[#2EE6A6]">
                4-TIER STUDIO VOCAL RESCUE (ROFORMER · DE-REVERB · APOLLO · SEED-VC)
              </span>
              {rescueState?.elapsedSec && (
                <span className="font-mono-num text-[9px] px-1.5 py-0.5 rounded bg-[#141A24] border border-[#242C3A] text-[#9AA6BA]">
                  {rescueState.deviceUsed?.toUpperCase() || "DONE"} · {rescueState.elapsedSec}s
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <select
                value={rescueDevice}
                onChange={(e) => setRescueDevice(e.target.value as RescueDeviceMode)}
                className="bg-[#141923] border border-[#252E3E] rounded px-1.5 py-0.5 font-mono-num text-[10px] text-[#CBD5E1] outline-none"
                title="Compute device for neural restoration"
              >
                <option value="auto">Device: Auto (GPU if idle)</option>
                <option value="cuda">GPU · {formatShortGpuName(gpu?.gpuName)}</option>
                <option value="cpu">CPU Safe Mode</option>
              </select>

              {rescueExportFolder && (
                <button
                  onClick={() => void aceClient.openFolder(rescueExportFolder)}
                  className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#18202D] hover:bg-[#232D3F] border border-[#2EE6A6]/40 text-[#2EE6A6] text-[10px]"
                >
                  <FolderOpen className="w-3 h-3" /> Open Rescued
                </button>
              )}
            </div>
          </div>

          {!health?.installed.vocalRescueReady ? (
            <div className="flex items-center justify-between gap-3 p-2.5 rounded bg-[#111622] border border-[#242D3F]">
              <div className="text-[11px] text-[#CBD5E1]">
                Install the isolated GPU Vocal Rescue runtime (BS-RoFormer, MelBand De-Reverb, Apollo GAN, and Seed-VC BigVGAN v2) — keeps your running music generator untouched.
              </div>
              <button
                onClick={() => void triggerInstallVocalRescue()}
                disabled={taskLogs?.running}
                className="px-3 py-1 rounded bg-[#2EE6A6] hover:bg-[#25cf95] disabled:opacity-50 text-[#0A0C10] font-bold text-[10px] whitespace-nowrap"
              >
                {taskLogs?.running && taskLogs.task === "vocal-rescue"
                  ? "Installing Runtime..."
                  : "Install Vocal Rescue"}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5">
              {/* Tier 3: Neural De-Reverb + Apollo + Polish */}
              <div className="lg:col-span-7 bg-[#111622] border border-[#232B3B] rounded p-2.5 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-mono-num text-[10px] font-bold text-white">
                    TIER 3 · DE-REVERB & APOLLO RESTORE
                  </span>
                  <div className="flex items-center gap-2 font-mono-num text-[10px]">
                    <select
                      value={dereverbMode}
                      onChange={(e) => setDereverbMode(e.target.value as DereverbMode)}
                      className="bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-0.5 text-[#CBD5E1] outline-none"
                    >
                      <option value="studio">De-Reverb: Studio (19.2 SDR)</option>
                      <option value="gentle">De-Reverb: Gentle</option>
                      <option value="aggressive">De-Reverb: Aggressive</option>
                      <option value="off">De-Reverb: Off</option>
                    </select>
                    <label className="flex items-center gap-1 cursor-pointer text-[#CBD5E1]">
                      <input
                        type="checkbox"
                        checked={apolloEnabled}
                        onChange={(e) => setApolloEnabled(e.target.checked)}
                        className="accent-[#2EE6A6]"
                      />
                      <span>Apollo GAN</span>
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-2 font-mono-num text-[9px]">
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[#7D889B]">DE-METALLIC {Math.round(deMetallic * 100)}%</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={deMetallic}
                      onChange={(e) => setDeMetallic(Number(e.target.value))}
                      className="accent-[#2EE6A6]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[#7D889B]">CENTER FOCUS {Math.round(centerFocus * 100)}%</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={centerFocus}
                      onChange={(e) => setCenterFocus(Number(e.target.value))}
                      className="accent-[#2EE6A6]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[#7D889B]">PLATE REVERB {Math.round(reverbWet * 100)}%</span>
                    <input
                      type="range"
                      min={0}
                      max={0.35}
                      step={0.02}
                      value={reverbWet}
                      onChange={(e) => setReverbWet(Number(e.target.value))}
                      className="accent-[#A78BFA]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[#7D889B]">
                      VOCAL GAIN {vocalGainDb >= 0 ? "+" : ""}{vocalGainDb.toFixed(1)}dB
                    </span>
                    <input
                      type="range"
                      min={-6}
                      max={6}
                      step={0.5}
                      value={vocalGainDb}
                      onChange={(e) => setVocalGainDb(Number(e.target.value))}
                      className="accent-[#F59E0B]"
                    />
                  </label>
                </div>

                {rescueState?.metrics?.raw && rescueState?.metrics?.rescued && (
                  <div className="flex items-center justify-between px-2 py-1 rounded bg-[#0B0E14] border border-[#1E2534] font-mono-num text-[9px] text-[#9AA6BA]">
                    <span>
                      METALLIC FLATNESS:{" "}
                      <strong className="text-[#F59E0B]">
                        {rescueState.metrics.raw.flatness15to8k}
                      </strong>{" "}
                      →{" "}
                      <strong className="text-[#2EE6A6]">
                        {rescueState.metrics.rescued.flatness15to8k}
                      </strong>
                    </span>
                    <span>
                      SHIMMER S/M:{" "}
                      <strong className="text-[#CBD5E1]">
                        {rescueState.metrics.raw.sideMid2to8kDb}
                      </strong>{" "}
                      →{" "}
                      <strong className="text-[#2EE6A6]">
                        {rescueState.metrics.rescued.sideMid2to8kDb} dB
                      </strong>
                    </span>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      onClick={() => void handleRunVocalRescue()}
                      disabled={!activeId || frontierASec <= 0 || rescueBusy !== null}
                      className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#2EE6A6] hover:bg-[#25cf95] disabled:opacity-40 text-[#0A0C10] text-[10px] font-bold"
                    >
                      <Wand2 className="w-3 h-3" />
                      {rescueBusy === "rescue"
                        ? "Rescuing..."
                        : rescueState?.files.some((f) => f.file === "rescued_mix.wav")
                          ? "Re-Polish Rescue"
                          : "Run Vocal Rescue"}
                    </button>

                    {rescueState?.files.some((f) => f.file === "rescued_mix.wav") && (
                      <>
                        <button
                          onClick={() => void handleAuditionDeckB("rescued_mix.wav", "Studio Rescued Mix")}
                          className="px-2 py-1 rounded bg-[#F59E0B]/20 hover:bg-[#F59E0B]/35 border border-[#F59E0B]/60 text-[#F59E0B] text-[10px] font-bold"
                        >
                          A/B on Deck B
                        </button>
                        <button
                          onClick={() => void handleExportRescue("rescued_mix.wav")}
                          className="flex items-center gap-1 px-2 py-1 rounded bg-[#18202D] hover:bg-[#222D3F] border border-[#2C374A] text-[#CBD5E1] text-[10px]"
                        >
                          <Download className="w-3 h-3 text-[#2EE6A6]" /> Export FLAC/MP3
                        </button>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {rescueState?.files
                      .filter((f) =>
                        ["vocals_rescued.wav", "vocals_dereverb.wav", "instrumental.wav"].includes(f.file)
                      )
                      .map((f) => (
                        <a
                          key={f.file}
                          href={f.url}
                          download={f.file}
                          className="px-1.5 py-0.5 rounded bg-[#0B0E14] border border-[#222A38] hover:border-[#2EE6A6]/50 text-[9px] font-mono-num text-[#9AA6BA] hover:text-white"
                          title={`Download ${f.name}`}
                        >
                          {f.file.replace(".wav", "")}
                        </a>
                      ))}
                  </div>
                </div>
              </div>

              {/* Tier 4: Seed-VC Zero-Shot Singing Re-Synthesis */}
              <div className="lg:col-span-5 bg-[#111622] border border-[#232B3B] rounded p-2.5 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-num text-[10px] font-bold text-[#A78BFA]">
                    TIER 4 · SEED-VC SINGING SWAP
                  </span>
                  <span className="font-mono-num text-[9px] text-[#6E788A]">BigVGAN v2 44kHz</span>
                </div>

                <div className="flex items-center gap-1.5">
                  <select
                    value={seedVcRef}
                    onChange={(e) => setSeedVcRef(e.target.value)}
                    className="flex-1 min-w-0 bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-[10px] text-white outline-none"
                  >
                    <option value="self">Self-Clean 10s Ref (Same Singer · Zero Vocoder DNA)</option>
                    {voiceRefs.map((vr) => (
                      <option key={vr.file} value={vr.file}>
                        Ref Voice: {vr.name}
                      </option>
                    ))}
                  </select>
                  <input
                    ref={voiceRefInputRef}
                    type="file"
                    accept=".wav,.mp3,.flac,.m4a,.ogg"
                    onChange={(e) => void handleUploadVoiceRef(e)}
                    className="hidden"
                  />
                  <button
                    onClick={() => voiceRefInputRef.current?.click()}
                    className="flex items-center gap-1 px-2 py-1 rounded bg-[#18202D] hover:bg-[#222D3F] border border-[#2C374A] text-[10px] text-[#CBD5E1] whitespace-nowrap"
                    title="Upload clean studio vocal reference (.wav/.mp3/.flac)"
                  >
                    <Upload className="w-3 h-3 text-[#A78BFA]" /> Ref
                  </button>
                  {seedVcRef !== "self" && (
                    <button
                      onClick={() => {
                        const target = seedVcRef;
                        setSeedVcRef("self");
                        void aceClient
                          .deleteVoiceRef(target)
                          .then((r) => setVoiceRefs(r.refs || []))
                          .catch(() => {});
                      }}
                      className="p-1 text-[#7D889B] hover:text-[#F45D48]"
                      title="Delete selected reference voice"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2 font-mono-num text-[9px] items-center">
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[#7D889B]">STEPS {seedVcSteps}</span>
                    <input
                      type="range"
                      min={20}
                      max={50}
                      step={5}
                      value={seedVcSteps}
                      onChange={(e) => setSeedVcSteps(Number(e.target.value))}
                      className="accent-[#A78BFA]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[#7D889B]">
                      PITCH {seedVcPitch >= 0 ? "+" : ""}{seedVcPitch}st
                    </span>
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={1}
                      value={seedVcPitch}
                      onChange={(e) => setSeedVcPitch(Number(e.target.value))}
                      className="accent-[#F59E0B]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[#7D889B]">PLATE {Math.round(seedVcReverbWet * 100)}%</span>
                    <input
                      type="range"
                      min={0}
                      max={0.35}
                      step={0.02}
                      value={seedVcReverbWet}
                      onChange={(e) => setSeedVcReverbWet(Number(e.target.value))}
                      className="accent-[#A78BFA]"
                    />
                  </label>
                </div>

                <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      onClick={() => void handleRunSeedVc()}
                      disabled={
                        !activeId ||
                        frontierASec <= 0 ||
                        rescueBusy !== null ||
                        !health?.installed.seedVcReady
                      }
                      className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#A78BFA] hover:brightness-110 disabled:opacity-40 text-[#0A0C10] text-[10px] font-bold"
                    >
                      <Sparkles className="w-3 h-3" />
                      {rescueBusy === "seedvc" ? "Converting..." : "Re-Synthesize Vocals"}
                    </button>

                    {rescueState?.files.some((f) => f.file === "vc_mix.wav") && (
                      <>
                        <button
                          onClick={() => void handleAuditionDeckB("vc_mix.wav", "Seed-VC Clean Vocal")}
                          className="px-2 py-1 rounded bg-[#F59E0B]/20 hover:bg-[#F59E0B]/35 border border-[#F59E0B]/60 text-[#F59E0B] text-[10px] font-bold"
                        >
                          A/B Seed-VC
                        </button>
                        <button
                          onClick={() => void handleExportRescue("vc_mix.wav")}
                          className="flex items-center gap-1 px-2 py-1 rounded bg-[#18202D] hover:bg-[#222D3F] border border-[#2C374A] text-[#CBD5E1] text-[10px]"
                        >
                          <Download className="w-3 h-3 text-[#A78BFA]" /> Export
                        </button>
                      </>
                    )}
                  </div>

                  {seedVcRef !== "self" && (
                    <label className="flex items-center gap-1 font-mono-num text-[9px] text-[#9AA6BA] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={seedVcAutoF0}
                        onChange={(e) => setSeedVcAutoF0(e.target.checked)}
                        className="accent-[#A78BFA]"
                      />
                      Auto F0 Fit
                    </label>
                  )}
                </div>
              </div>
            </div>
          )}

          {vocalRescueProgress && (
            <div className="space-y-1">
              <div className="flex justify-between font-mono-num text-[10px] text-[#2EE6A6]">
                <span>{vocalRescueProgress.message}</span>
                <span>{vocalRescueProgress.pct}%</span>
              </div>
              <div className="w-full bg-[#131822] rounded h-1.5 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#2EE6A6] to-[#A78BFA] transition-all duration-300"
                  style={{ width: `${Math.max(4, vocalRescueProgress.pct)}%` }}
                />
              </div>
            </div>
          )}

          {rescueError && (
            <div className="text-[11px] text-[#F45D48] font-mono-num">{rescueError}</div>
          )}
        </div>
      )}
    </section>
  );
};
