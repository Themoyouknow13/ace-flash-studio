<#
.SYNOPSIS
  Installs Demucs (CPU PyTorch 2.8.0) + soundfile in an isolated Python 3.11
  venv at %USERPROFILE%\.local\share\acemusic\stems\.venv for local stem splitting.
#>
[CmdletBinding()]
param(
    [string]$TargetDir = (Join-Path $env:USERPROFILE ".local\share\acemusic\stems")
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

Write-Host "[1/4] Creating isolated Python 3.11 venv at $VenvDir..." -ForegroundColor Cyan
if (-not (Test-Path (Join-Path $VenvDir "Scripts\python.exe"))) {
    & $UvPath venv $VenvDir --python 3.11
    if ($LASTEXITCODE -ne 0) { throw "Failed creating Python 3.11 venv for Demucs stems" }
}
$StemsPy = Join-Path $VenvDir "Scripts\python.exe"

Write-Host "[2/4] Installing CPU PyTorch 2.8.0 + torchaudio..." -ForegroundColor Cyan
& $UvPath pip install --python $StemsPy "torch==2.8.0" "torchaudio==2.8.0" --index-url "https://download.pytorch.org/whl/cpu"
if ($LASTEXITCODE -ne 0) { throw "Failed installing torch 2.8.0 CPU for Demucs" }

Write-Host "[3/4] Installing demucs + soundfile (keeping CPU torch pinned)..." -ForegroundColor Cyan
$ConstraintFile = Join-Path $TargetDir "constraints.txt"
@"
torch==2.8.0
torchaudio==2.8.0
"@ | Set-Content -Path $ConstraintFile -Encoding ASCII

& $UvPath pip install --python $StemsPy -c $ConstraintFile "demucs" "soundfile" --extra-index-url "https://download.pytorch.org/whl/cpu"
if ($LASTEXITCODE -ne 0) { throw "Failed installing demucs + soundfile" }

Write-Host "[4/4] Verifying Demucs + pre-caching htdemucs weights..." -ForegroundColor Cyan
$VerifyScript = @"
import torch, soundfile
from demucs.pretrained import get_model
from demucs.apply import apply_model
m = get_model("htdemucs")
print("stems-ok", getattr(m, "sources", []), "sr=", getattr(m, "samplerate", 44100))
"@
$VerifyScript | & $StemsPy -
if ($LASTEXITCODE -ne 0) { throw "Demucs verification failed" }

Write-Host "Local Demucs stem splitter is ready at $TargetDir" -ForegroundColor Green
