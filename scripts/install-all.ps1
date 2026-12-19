<#
.SYNOPSIS
  One-command Windows installer for ACE Flash Studio.
  Installs JS dependencies, builds the desktop UI, sets up acemusic.exe + GPU PyTorch
  (auto-detects NVIDIA CUDA or AMD ROCm), downloads ACE-Music-V1-Flash weights,
  installs selected studio add-ons, and compiles ACE Flash Studio.exe + shortcuts.
#>
[CmdletBinding()]
param(
    [ValidateSet("auto", "cuda", "rocm")]
    [string]$Backend = "auto",
    [ValidateSet("cu126", "cu124")]
    [string]$CudaTag = "cu126",
    [switch]$IncludeInt8,
    [switch]$WithAllAddons,
    [bool]$WithStudioTools = $true,
    [switch]$WithStems,
    [switch]$WithSheetSage2,
    [switch]$WithMidiTools,
    [switch]$WithVocalRescue,
    [switch]$WithAceStep,
    [switch]$SkipLauncher
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

Write-Host "==================================================" -ForegroundColor Cyan
Write-Host "  ACE Flash Studio - Full Windows Bootstrapper" -ForegroundColor Cyan
Write-Host "==================================================" -ForegroundColor Cyan

# 1. Check required CLI prerequisites
foreach ($tool in @("node", "npm", "git")) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "Required tool '$tool' was not found on PATH. Install it first and re-run scripts\install-all.ps1."
    }
}

$BinDir = Join-Path $env:USERPROFILE ".local\bin"
$UvCmd = Get-Command uv -ErrorAction SilentlyContinue
$UvCandidate = Join-Path $BinDir "uv.exe"
if (-not $UvCmd -and -not (Test-Path $UvCandidate)) {
    Write-Host "`n[Missing Prerequisite] 'uv' Python package manager is not installed." -ForegroundColor Yellow
    Write-Host "Install it with:" -ForegroundColor White
    Write-Host '  powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"' -ForegroundColor Green
    Write-Host "Then restart your terminal and re-run: powershell -ExecutionPolicy Bypass -File scripts\install-all.ps1`n" -ForegroundColor White
    exit 1
}

$FfmpegFound = [bool](Get-Command ffmpeg -ErrorAction SilentlyContinue)
if (-not $FfmpegFound -and $env:LOCALAPPDATA) {
    $wingetPkgs = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages"
    if (Test-Path $wingetPkgs) {
        $FfmpegFound = [bool](Get-ChildItem -Path $wingetPkgs -Recurse -Filter "ffmpeg.exe" -ErrorAction SilentlyContinue | Select-Object -First 1)
    }
}
if (-not $FfmpegFound) {
    Write-Host "[Notice] ffmpeg was not found. Audio trim, release exports, and karaoke video need ffmpeg." -ForegroundColor Yellow
    Write-Host "         Install anytime via: winget install Gyan.FFmpeg" -ForegroundColor Yellow
}

# Resolve GPU backend upfront so all GPU runtimes stay consistent
if ($Backend -eq "auto") {
    $nvSmi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
    if ($nvSmi) {
        try {
            $nvOut = & $nvSmi.Source --query-gpu=name --format=csv,noheader 2>$null
            if ($LASTEXITCODE -eq 0 -and $nvOut) { $Backend = "cuda" }
        } catch {}
    }
    if ($Backend -eq "auto") {
        $gpus = Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name
        if ($gpus -match "NVIDIA|GeForce|RTX") { $Backend = "cuda" }
        elseif ($gpus -match "AMD|Radeon") { $Backend = "rocm" }
        else { $Backend = "cuda" }
    }
}
Write-Host "[GPU] Target backend: $Backend" -ForegroundColor Green

if ($WithAllAddons) {
    $WithStudioTools = $true
    $WithStems = $true
    $WithSheetSage2 = $true
    $WithMidiTools = $true
    $WithVocalRescue = $true
}

# 2. Install Node dependencies & build React studio bundle
Write-Host "`n[Step 1/5] Installing npm dependencies..." -ForegroundColor Cyan
& npm install
if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE" }

Write-Host "`n[Step 2/5] Building ACE Flash Studio production UI..." -ForegroundColor Cyan
& npm run build
if ($LASTEXITCODE -ne 0) { throw "npm run build failed with exit code $LASTEXITCODE" }

# 3. Install acemusic.exe + GPU PyTorch environment
Write-Host "`n[Step 3/5] Setting up ACE Music v1 Flash engine ($Backend)..." -ForegroundColor Cyan
$engineArgs = @("-ExecutionPolicy", "Bypass", "-File", (Join-Path $PSScriptRoot "setup-engine.ps1"), "-Backend", $Backend, "-CudaTag", $CudaTag)
& powershell @engineArgs
if ($LASTEXITCODE -ne 0) { throw "setup-engine.ps1 failed with exit code $LASTEXITCODE" }

# 4. Download model weights
Write-Host "`n[Step 4/5] Downloading ACE Music v1 Flash model weights..." -ForegroundColor Cyan
$dlArgs = @("-ExecutionPolicy", "Bypass", "-File", (Join-Path $PSScriptRoot "download-models.ps1"))
if ($IncludeInt8) { $dlArgs += "-IncludeInt8" }
& powershell @dlArgs
if ($LASTEXITCODE -ne 0) { throw "download-models.ps1 failed with exit code $LASTEXITCODE" }

# 5. Install selected optional studio add-ons
Write-Host "`n[Step 5/5] Installing Studio Add-Ons & Desktop Launcher..." -ForegroundColor Cyan
if ($WithStudioTools) {
    Write-Host " -> Installing Studio Tools (Sound Analysis, Matchering, Karaoke Video, Release Tagging)..." -ForegroundColor Cyan
    & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "setup-studio-tools.ps1")
    if ($LASTEXITCODE -ne 0) { throw "setup-studio-tools.ps1 failed" }
}
if ($WithStems) {
    Write-Host " -> Installing Demucs Stem Splitter..." -ForegroundColor Cyan
    & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "setup-stems.ps1")
    if ($LASTEXITCODE -ne 0) { throw "setup-stems.ps1 failed" }
}
if ($WithSheetSage2) {
    Write-Host " -> Installing SheetSage2 Cover & Timed-Score Transcription..." -ForegroundColor Cyan
    & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "setup-sheetsage2.ps1")
    if ($LASTEXITCODE -ne 0) { throw "setup-sheetsage2.ps1 failed" }
}
if ($WithMidiTools) {
    Write-Host " -> Installing Basic Pitch ONNX Stem-to-MIDI..." -ForegroundColor Cyan
    & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "setup-midi-tools.ps1")
    if ($LASTEXITCODE -ne 0) { throw "setup-midi-tools.ps1 failed" }
}
if ($WithVocalRescue) {
    Write-Host " -> Installing 4-Tier Vocal Rescue + Seed-VC ($Backend)..." -ForegroundColor Cyan
    & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "setup-vocal-rescue.ps1") -Backend $Backend -CudaTag $CudaTag
    if ($LASTEXITCODE -ne 0) { throw "setup-vocal-rescue.ps1 failed" }
}
if ($WithAceStep) {
    Write-Host " -> Installing ACE-Step 1.5 Sidecar ($Backend)..." -ForegroundColor Cyan
    & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "setup-acestep.ps1") -Backend $Backend -CudaTag $CudaTag
    if ($LASTEXITCODE -ne 0) { throw "setup-acestep.ps1 failed" }
}

if (-not $SkipLauncher) {
    Write-Host " -> Compiling ACE Flash Studio.exe & installing shortcuts..." -ForegroundColor Cyan
    & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "build-launcher.ps1")
    if ($LASTEXITCODE -ne 0) { throw "build-launcher.ps1 failed" }
}

Write-Host "`n==================================================" -ForegroundColor Green
Write-Host "  ACE Flash Studio is ready!" -ForegroundColor Green
Write-Host "==================================================" -ForegroundColor Green
if (-not $SkipLauncher) {
    Write-Host "  Launch App   : Double-click 'ACE Flash Studio' on your Desktop or run .\ACE Flash Studio.exe"
}
Write-Host "  CLI Launch   : powershell -ExecutionPolicy Bypass -File scripts\start-studio.ps1"
Write-Host "  Studio URL   : http://127.0.0.1:4180"
Write-Host "  HTTP MCP URL : http://127.0.0.1:4180/mcp"
