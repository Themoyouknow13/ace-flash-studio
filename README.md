# ACE Flash Studio

**ACE Flash Studio** is a local-first hardware-DAW desktop wrapper and production suite built on top of [**ACE-Music/ACE-Music-V1-Flash**](https://github.com/ACE-Music/ACE-Music-V1-Flash) (`v0.1.0`).

Upstream `ACE-Music-V1-Flash` handles the core music generation runtime (`acemusic.exe` / `Qwen3.5-2B` Looped LM + `DSpark` drafter + `2B DiT` + conv audio decoder) and remains **unmodified** in `engine/ACE-Music-V1-Flash`. Everything in this repository (`client/`, `server/`, `scripts/`, `launcher/`) is the custom DAW layer built around it.

---

## What We Added Over Upstream `ACE-Music/ACE-Music-V1-Flash`

Upstream ships a single-page web UI on `:23765` (`src/web/index.html` + `app.js`) focused on single-track prompting, basic score viewing, library browsing, and single-file export. **ACE Flash Studio** turns that inference daemon into a multi-workspace local studio on `http://127.0.0.1:4180`:

| Capability | Upstream `ACE-Music-V1-Flash` (`v0.1.0`) | **ACE Flash Studio** (This Repo) |
| --- | --- | --- |
| **Desktop Wrapper & Architecture** | Vanilla JS web page served by `acemusic.exe` (`:23765`) | **React 19 + TypeScript + Tailwind + Zustand** UI (`:4180`), **Express 5 + WebSocket** control bridge (`server/index.ts`), plus native Windows tray launcher (`launcher/AceFlashStudioLauncher.cs` -> `ACE Flash Studio.exe`) |
| **Playback & Comparison** | Single active player | **Deck A / Deck B crossfader** with automatic **level-matching** (`levelMatchAB`), A/B keyboard shortcuts (`A`, `B`), loop region (`L`), and live streaming waveform cursor (`ArrangementStage.tsx`) |
| **Metering & Live DSP Mastering** | Single playbar glow | `AudioWorklet` telemetry driving a live **Oscilloscope**, **L/R Phase Vectorscope**, **64-band log FFT** (`25 Hz–20 kHz`), **ITU-R BS.1770-4 LUFS** (`Momentary`, `Short-Term`, `Integrated`, `True Peak`, correlation), plus a full **Mastering Rack** (trim, 3-band EQ + `deHarshDb`, M/S width, compressor, `4x`-oversampled tape saturation curve, brickwall limiter, bypass `M`, and saved presets) |
| **Mastered Bounce & Lossless 24-bit FLAC** | Single-file daemon exports | Offline `48 kHz` **24-bit WAV** & **lossless 24-bit FLAC** mastering bounce (`offlineBounce.ts`, `POST /studio-api/master/flac` via `ffmpeg` / `soundfile` `PCM_24` fallback) with ITU-R BS.1770-4 loudness normalization (`Native` / `-14 LUFS` / `-9 LUFS`) and TPDF dither |
| **4-Tier Vocal Rescue & Seed-VC** | Not included | Isolated Python 3.11 ROCm pipeline (`scripts/vocal-rescue.py`, `apollo_model.py`, `seedvc_worker.py`): **BS-RoFormer** separation + phase-exact instrumental residual -> **MelBand-RoFormer** neural de-reverb -> **Apollo** band-split GAN restoration -> studio DSP polish + **Seed-VC + BigVGAN v2** zero-shot F0-conditioned singing voice conversion with voice-ref uploads and clarity metrics |
| **Local Stem Splitting & Mixer** | Not included | CPU **Demucs** (`htdemucs` 4-stem / `htdemucs_6s` 6-stem) via `scripts/split-stems.py` + `server/stemManager.ts` (keeps GPU VRAM free for `acemusic.exe`) and synchronized client multitrack mixer (`stemMixer.ts`) |
| **DAW & Fine-Tuning Exporters** | Single audio/ABC downloads | **Steinberg Cubase DAW Packs** (`POST /studio-api/daw-pack/:sessionId`: mix FLAC + 24-bit WAV, separated/rescued stems, `.mid`, `.musicxml`, `.abc`, `lyrics.txt`, `README_CUBASE_IMPORT.txt`) and **LoRA Vibe Packs** (`POST /studio-api/vibe-pack/:sessionId`: `.flac` + `.lyrics.txt` + `.abc` + structured `.json` metadata) |
| **Score, Piano Roll & Live Hardware MIDI** | ABC notation viewer & piano roll view | Interactive **Sheet + Piano Roll** (`ScoreMidiWorkspace.tsx`), built-in **Web Audio `PolySynth`** scheduler, pitch editing & transpose, `.MID` / `MusicXML` / `.ABC` import & export, live Web MIDI recording quantized to ABC with chord detection (`midiController.ts`), and **MIDI Learn** hardware CC mapping (Akai MPK Mini MK3 `CC 70–77` style transport & mastering control) |
| **Cover & Remix Workflow** | Whole-song SheetSage2 cover | Added **clip start/end trimming** (`ffmpeg`), `--melody-only` extraction toggle, live ABC tempo scaling (`BPM`) & semitone transposition before generation, and Prompt Vault pairing (`CoverRemixWorkspace.tsx`) |
| **Composer Guardrails & Render Queue** | Single form & Prompt library | Visual `[Section - Arrangement & Vocal Cue]` lyric blocks (`useComposerStore.ts`), **Dry Booth Guard** & `Clean Vocal` sampling profile (`vocalPromptGuard.ts`), `Draft 15` / `Janek 32` / `Ultra 50` presets, per-stage `PLAN` / `ABC` / `MUSIC` sampling overrides (`CFG = 1.0`), retake lineage tree (`LeftBrowser.tsx`), and persistent sequential batch queue (`queueManager.ts`) |
| **AMD Windows ROCm Tuning & Patchbay** | Generic CLI flags / cross-platform | Dedicated Windows 11 **RX 9070 XT (`gfx1201`) ROCm** setup (`scripts/setup-engine.ps1` with `MIOPEN_FIND_MODE=FAST`, `ACEMUSIC_LOW_VRAM=1`, `ACEMUSIC_DECODER_HALF=1`, `TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL=1`), live 1 Hz Registry/PDH/ADL2 GPU telemetry (`gpu-telemetry-worker.py`), 1-click **INT8 · Loop ×3 (`40` layers)** Vocal Clarity toggle (`HardwarePatchbay.tsx`), and local **Benchmark Profiler** (`BenchmarkWorkspace.tsx`) |

---

## Repository Structure

```text
ace-flash-studio/
├── client/                  # React 19 + TypeScript + Vite DAW UI, AudioWorklet DSP, Web MIDI, ABC/MIDI tools
├── server/                  # Express 5 + WebSocket bridge (:4180 -> acemusic :23765), stem/vocal/FLAC/queue managers
├── scripts/                 # PowerShell installers, ROCm launcher, GPU telemetry, Demucs, Seed-VC, Apollo, icon builder
├── launcher/                # Native Windows C# WinForms tray & splash launcher (AceFlashStudioLauncher.cs)
└── assets/                  # App icon & multi-resolution PNG/ICO assets
```

Runtime directories (`engine/`, `studio-data/`, `node_modules/`, `dist/`, `ACE Flash Studio.exe`) are intentionally gitignored so the repository stays clean source code without huge venvs, model weights, or local logs/presets.

---

## Requirements & Setup (Windows 11 + AMD ROCm)

> [!NOTE]
> This exact build reflects the active Windows 11 + **AMD Radeon RX 9070 XT (`gfx1201`, 16 GB VRAM)** ROCm configuration (`scripts/setup-engine.ps1`, `scripts/gpu-telemetry-worker.py`).

### Prerequisites
- **OS & GPU:** Windows 11 x64 with an AMD RDNA 4 (`gfx1201`) GPU & current Adrenalin/ROCm driver
- **Tools:** [Node.js 22+](https://nodejs.org/), [Git](https://git-scm.com/), [`uv`](https://docs.astral.sh/uv/) (`%USERPROFILE%\.local\bin\uv.exe` or on `PATH`), and [`ffmpeg`](https://ffmpeg.org/) (recommended for trim, stem decoding, and fast 24-bit FLAC mastering; Python `soundfile` works as fallback for FLAC)

### 1. Install JavaScript dependencies & build the client
```powershell
npm install
npm run build
```

### 2. Install upstream `acemusic.exe` v0.1.0, `ACE-Music-V1-Flash`, & Windows ROCm venv
```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-engine.ps1
powershell -ExecutionPolicy Bypass -File scripts\download-models.ps1 -IncludeInt8
```
*(Models download into `%USERPROFILE%\.local\share\acemusic\models` and `acemusic.exe` installs to `%USERPROFILE%\.local\bin\acemusic.exe`.)*

### 3. Optional add-on runtimes (can also be triggered from inside the Studio UI)
```powershell
# Local CPU Demucs stem separation
powershell -ExecutionPolicy Bypass -File scripts\setup-stems.ps1

# SheetSage2 audio-to-ABC cover transcription
powershell -ExecutionPolicy Bypass -File scripts\setup-sheetsage2.ps1

# 4-Tier Vocal Rescue (BS-RoFormer + MelBand-RoFormer + Apollo) + Seed-VC
powershell -ExecutionPolicy Bypass -File scripts\setup-vocal-rescue.ps1
```

### 4. Launch ACE Flash Studio
```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-studio.ps1
```
Or build the standalone Windows desktop/tray launcher (`ACE Flash Studio.exe` + Desktop/Start Menu shortcuts):
```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-launcher.ps1
```

For development (Vite HMR UI + watching bridge):
```powershell
npm run dev
```

---

## Credits & Licenses

- Built around [**ACE-Music/ACE-Music-V1-Flash**](https://github.com/ACE-Music/ACE-Music-V1-Flash) (Apache 2.0 code / ACE Music v1 Flash Community Model License).
- Integrates upstream open-source models and libraries: **Demucs**, **SheetSage2** (`m-a-p/SheetSage2` + `MERT`), **Seed-VC** (`Plachtaa/seed-vc`), **audio-separator** (BS-RoFormer / MelBand-RoFormer), **Apollo** (`JusperLee/Apollo` / `baicai1145/Apollo-vocal-msst`), and **abcjs**.
