# AI Agent Setup Guide — ACE Flash Studio

This file is written so an AI coding assistant (Antigravity, Claude Code, Cursor, Codex, etc.) can inspect a Windows machine and install **ACE Flash Studio** (`https://github.com/Themoyouknow13/ace-flash-studio`) cleanly in one pass.

---

## 1. Probe the Machine First

Run this PowerShell snippet to detect GPU vendor, VRAM, and installed tools:

```powershell
# GPU & VRAM check
if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
  nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader
}
Get-CimInstance Win32_VideoController | Select-Object Name, @{N="VRAM_GB";E={[math]::Round($_.AdapterRAM/1GB, 1)}}

# Toolchain check
foreach ($cmd in @("node", "npm", "git", "uv", "ffmpeg")) {
  $found = Get-Command $cmd -ErrorAction SilentlyContinue
  Write-Output ("{0}: {1}" -f $cmd, $(if ($found) { $found.Source } else { "MISSING" }))
}
```

### Install Any Missing Prerequisites (Windows)
- **Node.js 20+**: `winget install OpenJS.NodeJS.LTS`
- **Git**: `winget install Git.Git`
- **`uv` (Python package & venv manager, required)**:
  ```powershell
  powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
  ```
- **FFmpeg (recommended for 24-bit FLAC bounce, trimming, Matchering, MP4 video)**:
  ```powershell
  winget install Gyan.FFmpeg
  ```

---

## 2. Choose Installer Flags

| Hardware / Goal | Recommended Command |
| --- | --- |
| **NVIDIA RTX (8–12 GB VRAM), fast core + mastering/analysis** | `powershell -ExecutionPolicy Bypass -File scripts\install-all.ps1 -Backend cuda` |
| **NVIDIA RTX (16 GB+ VRAM), full workstation with all add-ons** | `powershell -ExecutionPolicy Bypass -File scripts\install-all.ps1 -Backend cuda -IncludeInt8 -WithAllAddons` |
| **AMD Radeon RX 9070 XT / RDNA4 (`gfx1201`), full workstation** | `powershell -ExecutionPolicy Bypass -File scripts\install-all.ps1 -Backend rocm -IncludeInt8 -WithAllAddons` |
| **Auto-detect GPU + install core + all add-ons** | `powershell -ExecutionPolicy Bypass -File scripts\install-all.ps1 -WithAllAddons` |

### Flag Reference (`scripts\install-all.ps1`)
- `-Backend auto|cuda|rocm` — Auto-detects NVIDIA CUDA (`engine\.venv-cuda`) vs AMD ROCm (`engine\.venv-rocm`).
- `-CudaTag cu126|cu124` — PyTorch CUDA wheel tag (default `cu126`).
- `-IncludeInt8` — Also downloads the `lm-int8` LM checkpoint (~3+ GB extra, recommended for 16 GB+ VRAM GPUs for best vocal clarity).
- `-WithStudioTools` — Enabled by default (`$true`). Installs `%USERPROFILE%\.local\share\acemusic\tools\.venv` for **Sound Analysis**, **Matchering**, **Release Tagging/Cover Art**, and **Karaoke MP4 Videos** (`faster-whisper`).
- `-WithAllAddons` — Installs `StudioTools` + **Demucs Stems** (`setup-stems.ps1`) + **SheetSage2** (`setup-sheetsage2.ps1`) + **Basic Pitch ONNX MIDI** (`setup-midi-tools.ps1`) + **4-Tier Vocal Rescue & Seed-VC** (`setup-vocal-rescue.ps1`).
- `-WithAceStep` — Opt-in flag to also install the **ACE-Step 1.5** sidecar (`setup-acestep.ps1`) for audio repaint/cover/extract tasks.
- `-SkipLauncher` — Skip compiling `ACE Flash Studio.exe` and Desktop/Start Menu shortcuts.

> **VRAM note for 8–12 GB GPUs:** Leave `LOW-VRAM` and `FP16 DEC` checked in the Studio UI (`HardwarePatchbay`) and use `INT4` (`lm-int4`).

---

## 3. Optional Integrations

### Optional: Gemini Lyric Brief Stage 3 Writer & Semantic Audit
The built-in Lyric Brief Drawer works offline for reference templates, structure specs, and syllable/rhyme validation. To enable AI Stage 3 lyric writing and semantic auditing:
1. Copy `.env.example` to `.env` (never commit `.env`):
   ```powershell
   Copy-Item .env.example .env
   ```
2. Set `GEMINI_API_KEY=<user_api_key>` in `.env` (or set `$env:GEMINI_API_KEY` in the Windows environment).

### Optional: WSL2 Essentia Beat-Mapped Tempo Analysis
Spotify Basic Pitch (`scripts\setup-midi-tools.ps1`) and SheetSage2 (`scripts\setup-sheetsage2.ps1`) run **natively on Windows without WSL**.
If the user also wants variable-tempo Essentia beat-map extraction (`scripts/essentia_tempo_map.py`):
- Install `essentia` inside a WSL2 Ubuntu venv at `$HOME/.venvs/essentia/bin/python` (or set `ESSENTIA_WSL_DISTRO` / `ESSENTIA_WSL_PYTHON` in `.env`).
- If WSL2 Essentia is not installed, `MidiToolsManager` gracefully skips Essentia and still exports Basic Pitch MIDI cleanly.

---

## 4. Verify & Launch

Run these checks after `scripts\install-all.ps1` completes:

```powershell
# 1. Verify TypeScript + Unit Tests + Production Client Bundle
npm run typecheck
npm test
npm run build

# 2. Verify native launcher binary (if compiled)
.\ACE Flash Studio.exe --verify-only

# 3. Start Studio (or launch Desktop shortcut / ACE Flash Studio.exe)
powershell -ExecutionPolicy Bypass -File scripts\start-studio.ps1
```

Once running, verify both local endpoints:
- **Studio Bridge health:** `Invoke-RestMethod http://127.0.0.1:4180/studio-api/health`
- **ACE Music daemon info:** `Invoke-RestMethod http://127.0.0.1:4180/api/info` (wait for `readiness` = `"ready"`)

---

## 5. Connect an AI Agent to the Built-In HTTP MCP Server

While ACE Flash Studio is running, it exposes a 16-tool Streamable HTTP / JSON-RPC MCP server at:

- **URL:** `http://127.0.0.1:4180/mcp`
- **Claude Code CLI example:**
  ```powershell
  claude mcp add --transport http ace-flash-studio http://127.0.0.1:4180/mcp
  ```
- **Included tools:** `studio_status`, `sessions_list`, `session_get`, `song_create`, `song_replay`, `queue_enqueue`, `queue_list`, `vault_list`, `vault_save`, `sound_analysis`, `sound_compare`, `stems_split`, `daw_pack_export`, `vibe_pack_export`, `matchering_master`, `video_export`.
