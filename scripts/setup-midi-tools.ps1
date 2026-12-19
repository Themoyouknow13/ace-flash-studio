<#
.SYNOPSIS
  Installs the isolated lightweight CPU Python 3.11 MIDI transcription runtime
  at %USERPROFILE%\.local\share\acemusic\midi-tools\.venv using Spotify Basic Pitch
  (ONNX backend—no TensorFlow bloat, leaves engine\.venv-rocm and tools\.venv untouched).
#>
[CmdletBinding()]
param(
    [string]$TargetDir = (Join-Path $env:USERPROFILE ".local\share\acemusic\midi-tools"),
    [switch]$ForceReinstall
)

$ErrorActionPreference = "Stop"
$BinDir = Join-Path $env:USERPROFILE ".local\bin"
$UvCmd = Get-Command uv -ErrorAction SilentlyContinue
$UvPath = if ($UvCmd) { $UvCmd.Source } else { Join-Path $BinDir "uv.exe" }
if (-not (Test-Path $UvPath)) {
    throw "uv.exe not found on PATH or at $UvPath"
}

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
$VenvDir = Join-Path $TargetDir ".venv"
if ($ForceReinstall -and (Test-Path $VenvDir)) {
    Remove-Item -Path $VenvDir -Recurse -Force
}

if (-not (Test-Path (Join-Path $VenvDir "Scripts\python.exe"))) {
    Write-Host "[1/3] Creating isolated Python 3.11 MIDI tools venv at $VenvDir..." -ForegroundColor Cyan
    & $UvPath venv $VenvDir --python 3.11
    if ($LASTEXITCODE -ne 0) { throw "uv venv failed" }
}

$PyExe = Join-Path $VenvDir "Scripts\python.exe"
Write-Host "[2/3] Installing ONNX + audio transcription dependencies (no TensorFlow)..." -ForegroundColor Cyan
& $UvPath pip install --python $PyExe `
    "numpy>=1.24,<2" `
    "onnxruntime>=1.16,<2" `
    "librosa>=0.10" `
    "pretty-midi>=0.2.9" `
    "resampy>=0.2.2,<0.4.3" `
    "scipy>=1.10" `
    "scikit-learn>=1.3" `
    "mir-eval>=0.6" `
    "soundfile>=0.12" `
    "setuptools>=69,<82" `
    "typing-extensions"
if ($LASTEXITCODE -ne 0) { throw "Failed installing Basic Pitch ONNX dependencies" }

Write-Host "[3/3] Installing basic-pitch==0.4.0 (--no-deps)..." -ForegroundColor Cyan
& $UvPath pip install --python $PyExe --no-deps "basic-pitch==0.4.0"
if ($LASTEXITCODE -ne 0) { throw "Failed installing basic-pitch" }

# Sanity-check ONNX model resolution
& $PyExe -c "from basic_pitch import ICASSP_2022_MODEL_PATH; from basic_pitch.inference import Model, predict; print('Basic Pitch ONNX ready:', ICASSP_2022_MODEL_PATH)"
if ($LASTEXITCODE -ne 0) { throw "Basic Pitch ONNX verification failed" }

Write-Host "MIDI tools runtime ready at $TargetDir" -ForegroundColor Green
