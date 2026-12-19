# ACE Flash Studio

**ACE Flash Studio** is a local-first AI music workstation and DAW built around [**ACE-Music/ACE-Music-V1-Flash**](https://github.com/ACE-Music/ACE-Music-V1-Flash) (`v0.1.0`), with full support for both **NVIDIA CUDA (RTX)** and **AMD ROCm** GPUs on Windows 10/11.

Upstream `ACE-Music-V1-Flash` provides the core music generation daemon (`acemusic.exe` / `Qwen3.5-2B` Looped LM + `DSpark` drafter + `2B DiT` + conv audio decoder) and stays unmodified inside `engine/ACE-Music-V1-Flash`. Everything in this repository (`client/`, `server/`, `scripts/`, `launcher/`) is the custom multi-workspace DAW, mastering, stem, MIDI, analysis, video, and agent-control layer built around it.

---

## Quick Start (2 Ways)

### Option A — Point Your AI Agent to This Repo
Paste this into **Antigravity**, **Claude Code**, **Cursor**, **Codex**, or your AI coding assistant:

> Clone `https://github.com/Themoyouknow13/ace-flash-studio`, read `AI_SETUP.md`, check my GPU (NVIDIA CUDA or AMD ROCm) and tools, and run the full installation and verification for me.

### Option B — One-Command Windows Setup

Prerequisites: [Node.js 20+](https://nodejs.org/), [Git](https://git-scm.com/), [`uv`](https://docs.astral.sh/uv/) (`powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`), and [`ffmpeg`](https://ffmpeg.org/) (`winget install Gyan.FFmpeg`).

```powershell
git clone https://github.com/Themoyouknow13/ace-flash-studio.git
cd ace-flash-studio

# Core Studio + Studio Tools (auto-detects NVIDIA CUDA or AMD ROCm):
powershell -ExecutionPolicy Bypass -File scripts\install-all.ps1

# Recommended for 16 GB+ VRAM GPUs (adds INT8 LM + Stems + SheetSage2 + Basic Pitch MIDI + Vocal Rescue):
powershell -ExecutionPolicy Bypass -File scripts\install-all.ps1 -IncludeInt8 -WithAllAddons
```

When finished, launch **ACE Flash Studio** from your Desktop shortcut, `.\ACE Flash Studio.exe`, or:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-studio.ps1
```

Studio runs at `http://127.0.0.1:4180` (with an HTTP MCP server at `http://127.0.0.1:4180/mcp`).

---

## What ACE Flash Studio Adds Over Upstream `ACE-Music-V1-Flash`

Upstream ships a single-page web UI on `:23765` for basic single-track prompting and downloading. **ACE Flash Studio** transforms it into a complete local production suite on `:4180`:

| Capability | Upstream `ACE-Music-V1-Flash` | **ACE Flash Studio** |
| --- | --- | --- |
| **Desktop App & Multi-GPU** | Vanilla web page on `:23765` | **React 19 + TypeScript + Tailwind + Zustand** DAW UI (`:4180`), **Express 5 + WebSocket** bridge (`server/index.ts`), native Windows tray & splash launcher (`ACE Flash Studio.exe`), auto-detected **NVIDIA CUDA** & **AMD ROCm** engines, plus live GPU/VRAM/temp/power telemetry (`gpu-telemetry-worker.py`) |
| **Deck A/B & Metering** | Single active player | **Deck A / Deck B crossfader** with automatic **level-matching** (`levelMatchAB`), A/B/Loop shortcuts (`A`, `B`, `L`), live streaming waveform, plus `AudioWorklet` **Oscilloscope**, **L/R Phase Vectorscope**, **64-band log FFT**, and **ITU-R BS.1770-4 LUFS** meters |
| **Live Mastering Rack & Bounce** | Raw daemon export | Real-time trim, 3-band EQ + `deHarshDb`, M/S width, compressor, `4x` tape saturation, brickwall limiter, bypass (`M`), saved presets, and offline `48 kHz` **24-bit WAV** & **lossless 24-bit FLAC** bounce (`offlineBounce.ts`, `/studio-api/master/flac`) |
| **Sound Analysis & Comparison** | Not included | **MixLens-style Sound Analyzer** (`SoundAnalysisPanel.tsx`, `sound_analysis.py`): Integrated LUFS, LRA, True Peak, Crest, Correlation, 6-band spectral + Side/Mid width, Richness/Mastering scores, clickable **Places to Check** timestamps, and multi-take timeline comparison (2–6 songs) |
| **Reference Mastering (Matchering)** | Not included | **Matchering Ref Master** (`MatcheringCard.tsx`, `matchering_master.py`): automatically match tonal balance, loudness, and dynamics to any library take or uploaded WAV/FLAC/MP3 reference and import the matched master to Deck B |
| **Exact Token Replay** | Not included | **Exact Plan & Music-Code Replay** (`ExactReplayPanel.tsx`, `replay_session.py`): inspect saved `compute-*.npz` checkpoints & music tokens and re-synthesize strictly through the DiT + Decoder (bypassing the LM) with new solver, steps, seed, or seam redo |
| **Composer, Lyric Brief & Gate** | Basic prompt form | Visual `[Section - Arrangement & Vocal Cue]` blocks, **Dry Booth Guard** & `Clean Vocal` preset, `Draft 15` / `Janek 32` / `Ultra 50` presets, per-stage `PLAN`/`ABC`/`MUSIC` overrides (`CFG = 1.0`), retake lineage tree, persistent sequential render queue (`queueManager.ts`), and **Lyric Brief Drawer** (reference deconstruction, syllable/meter validator, pre-render gate, optional Gemini Stage 3 writing) |
| **Score, Piano Roll, Songbook & MIDI** | Basic ABC viewer | Interactive **Sheet + Piano Roll** (`ScoreMidiWorkspace.tsx`), Web Audio **`PolySynth`**, pitch/transpose editing, **Songbook View** with guitar chord diagrams & capo/transpose (`SongbookView.tsx`), `.MID` / `MusicXML` / `.ABC` I/O, live **Web MIDI + MIDI Learn** (Akai MPK Mini MK3), **Spotify Basic Pitch ONNX** stem-to-MIDI, and optional **Essentia** variable-tempo beat-map MIDI |
| **Cover & Remix (`SheetSage2`)** | Whole-song SheetSage2 | Audio-to-ABC/MIDI transcription with **clip start/end trimming**, `--melody-only` mode, live BPM scaling & semitone transpose, and timed beat/chord/note event retention (`sheetsage2_studio_runner.py`) |
| **Demucs Stems & Multitrack Mixer** | Not included | Local CPU **Demucs** (`htdemucs` 4-stem / `htdemucs_6s` 6-stem) leaving GPU VRAM free for generation, with synchronized in-browser multitrack mixer (`stemMixer.ts`) |
| **4-Tier Vocal Rescue & Seed-VC** | Not included | Isolated GPU/CPU pipeline (`vocal-rescue.py`): **BS-RoFormer** separation -> **MelBand-RoFormer** de-reverb -> **Apollo** GAN restoration -> studio DSP polish + **Seed-VC + BigVGAN v2** singing voice conversion with custom voice-ref uploads |
| **ACE-Step 1.5 Sidecar** | Not included | Optional **ACE-Step 1.5** panel (`AceStepPanel.tsx`, `aceStepManager.ts`) for time-range **Repaint**, **Audio Cover**, and **Track Extract** |
| **Release Exports, Video & DAW Packs** | Single file download | **Release Package & Video Modal** (`ReleaseExportModal.tsx`): LUFS-normalized tagged FLAC/WAV/MP3 with embedded cover art, **16:9 / 9:16 / 1:1 MP4 visualizer videos** with **Faster-Whisper** word-level karaoke lyrics + `.LRC`, **Steinberg Cubase DAW Packs**, and **LoRA Vibe Packs** |
| **Built-In HTTP MCP Server** | Not included | Local Streamable HTTP / JSON-RPC MCP endpoint at `http://127.0.0.1:4180/mcp` exposing **16 tools** so AI agents can inspect sessions, queue renders, run Sound Analysis, export DAW/Vibe Packs, and trigger Matchering/Video exports |

---

## Repository Structure

```text
ace-flash-studio/
├── client/                  # React 19 + TypeScript + Vite DAW UI, AudioWorklet DSP, Web MIDI, Piano Roll, Songbook
├── server/                  # Express 5 + WebSocket bridge (:4180), MCP server, lyrics gate, managers & Vitest suites
├── scripts/                 # Installers (install-all, setup-engine, addons), telemetry, Basic Pitch, Matchering, Video
├── launcher/                # Native Windows C# WinForms tray & splash launcher (AceFlashStudioLauncher.cs)
├── assets/                  # App icon & multi-resolution PNG/ICO assets
├── AI_SETUP.md              # Machine-probe & automated setup playbook for AI coding agents
└── .env.example             # Optional environment variables template (Gemini API key, ports, WSL Essentia)
```

Runtime directories (`engine/`, `studio-data/`, `node_modules/`, `dist/`, `*.exe`, `.env`) are gitignored so the repository stays clean source code without huge venvs, model weights, or personal session data.

---

## Optional Add-Ons & Individual Scripts

If you ran `install-all.ps1` without `-WithAllAddons`, you can install any runtime later from the Studio UI or via PowerShell:

```powershell
# Studio Tools (Sound Analysis, Matchering, Karaoke Video, Release Tagging)
powershell -ExecutionPolicy Bypass -File scripts\setup-studio-tools.ps1

# Local CPU Demucs stem separation (4-stem / 6-stem)
powershell -ExecutionPolicy Bypass -File scripts\setup-stems.ps1

# SheetSage2 audio-to-ABC & timed-score cover transcription
powershell -ExecutionPolicy Bypass -File scripts\setup-sheetsage2.ps1

# Spotify Basic Pitch ONNX Stem-to-MIDI
powershell -ExecutionPolicy Bypass -File scripts\setup-midi-tools.ps1

# 4-Tier Vocal Rescue (BS-RoFormer + MelBand-RoFormer + Apollo) + Seed-VC
powershell -ExecutionPolicy Bypass -File scripts\setup-vocal-rescue.ps1

# Optional ACE-Step 1.5 sidecar (Repaint / Audio Cover / Extract)
powershell -ExecutionPolicy Bypass -File scripts\setup-acestep.ps1
```

### Optional Environment Configuration
Copy `.env.example` to `.env` if you want to enable Gemini-backed Stage 3 lyric writing & semantic auditing (`GEMINI_API_KEY`) or customize ports.

### Development & Verification
```powershell
npm run dev        # Vite HMR UI (:5173) + watching Node bridge (:4180)
npm run typecheck  # TypeScript checks for client & server
npm test           # Run Vitest unit & integration suites
npm run build      # Build production client bundle to dist/client
```

---

## Credits & Licenses

- Built around [**ACE-Music/ACE-Music-V1-Flash**](https://github.com/ACE-Music/ACE-Music-V1-Flash) (Apache 2.0 code / ACE Music v1 Flash Community Model License).
- Integrates upstream open-source tools and models: **Demucs**, **SheetSage2** (`m-a-p/SheetSage2` + `MERT-v2-FullSong`), **Spotify Basic Pitch**, **Matchering**, **Faster-Whisper**, **Seed-VC** (`Plachtaa/seed-vc`), **audio-separator** (`BS-RoFormer` / `MelBand-RoFormer`), **Apollo**, **ACE-Step 1.5**, and **abcjs**.
