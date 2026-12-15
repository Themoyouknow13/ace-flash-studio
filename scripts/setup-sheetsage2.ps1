<#
.SYNOPSIS
  Installs SheetSage2 + MERT-v2-FullSong in an isolated Python 3.11 venv for
  audio-to-ABC score transcription in Cover & Remix mode.
#>
[CmdletBinding()]
param(
    [string]$TargetDir = (Join-Path $env:USERPROFILE ".local\share\acemusic\sheetsage2"),
    [string]$DaemonUrl = "http://127.0.0.1:23765"
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$RocmPy = Join-Path $RepoRoot "engine\.venv-rocm\Scripts\python.exe"
$BinDir = Join-Path $env:USERPROFILE ".local\bin"
$UvCmd = Get-Command uv -ErrorAction SilentlyContinue
$UvPath = if ($UvCmd) { $UvCmd.Source } else { Join-Path $BinDir "uv.exe" }

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

$SsDir = Join-Path $TargetDir "SheetSage2"
$MertDir = Join-Path $TargetDir "MERT-v2-FullSong"
$VenvDir = Join-Path $TargetDir ".venv"

if (-not (Test-Path $RocmPy)) {
    throw "ROCm Python helper not found at $RocmPy; run setup-engine.ps1 first."
}

Write-Host "[1/4] Downloading m-a-p/SheetSage2 -> $SsDir..." -ForegroundColor Cyan
$dlScript1 = @"
import os
os.environ.setdefault("HF_HUB_ENABLE_HF_TRANSFER", "1")
from huggingface_hub import snapshot_download
snapshot_download("m-a-p/SheetSage2", local_dir=r'''$SsDir''')
"@
$dlScript1 | & $RocmPy -
if ($LASTEXITCODE -ne 0) { throw "Failed to download m-a-p/SheetSage2" }

Write-Host "[2/4] Downloading m-a-p/MERT-v2-FullSong -> $MertDir..." -ForegroundColor Cyan
$dlScript2 = @"
import os
os.environ.setdefault("HF_HUB_ENABLE_HF_TRANSFER", "1")
from huggingface_hub import snapshot_download
snapshot_download("m-a-p/MERT-v2-FullSong", local_dir=r'''$MertDir''')
"@
$dlScript2 | & $RocmPy -
if ($LASTEXITCODE -ne 0) { throw "Failed to download m-a-p/MERT-v2-FullSong" }

Write-Host "[3/4] Creating isolated Python 3.11 venv at $VenvDir..." -ForegroundColor Cyan
if (-not (Test-Path (Join-Path $VenvDir "Scripts\python.exe"))) {
    & $UvPath venv $VenvDir --python 3.11
    if ($LASTEXITCODE -ne 0) { throw "Failed creating Python 3.11 venv for SheetSage2" }
}
$SsPy = Join-Path $VenvDir "Scripts\python.exe"

# Install CPU PyTorch 2.8.0 so SheetSage2 never competes for RX 9070 XT VRAM while ACE models stay loaded
& $UvPath pip install --python $SsPy "torch==2.8.0" "torchaudio==2.8.0" --index-url "https://download.pytorch.org/whl/cpu"
if ($LASTEXITCODE -ne 0) { throw "Failed installing torch 2.8.0 for SheetSage2" }

$ReqFile = Join-Path $SsDir "requirements.txt"
if (Test-Path $ReqFile) {
    & $UvPath pip install --python $SsPy -r $ReqFile
    if ($LASTEXITCODE -ne 0) { throw "Failed installing SheetSage2 requirements.txt" }
}

Write-Host "[4/4] Verifying SheetSage2..." -ForegroundColor Cyan
& $SsPy (Join-Path $SsDir "infer.py") --help | Out-Null
if ($LASTEXITCODE -ne 0) { throw "SheetSage2 infer.py --help failed" }

# Register with running daemon if online
try {
    $body = @{ folder = $TargetDir } | ConvertTo-Json -Compress
    Invoke-RestMethod -Uri "$DaemonUrl/api/cover/setup" -Method Post -ContentType "application/json" -Body $body -TimeoutSec 10 | Out-Null
    Write-Host "Registered SheetSage2 with running acemusic daemon!" -ForegroundColor Green
} catch {
    Write-Host "SheetSage2 installed cleanly. Start the daemon or click Check in Cover Studio to activate." -ForegroundColor Yellow
}
