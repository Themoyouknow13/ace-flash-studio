<#
.SYNOPSIS
  Installs the lightweight CPU Python 3.11 tools environment at
  %USERPROFILE%\.local\share\acemusic\tools\.venv for:
  - Offline sound analysis & MixLens-style diagnostics (numpy/scipy/soundfile)
  - Reference-track mastering (matchering)
  - Word-level karaoke timestamp alignment (faster-whisper)
  - Embedded FLAC/MP3 metadata + cover art tagging (mutagen + pillow)
#>
[CmdletBinding()]
param(
    [string]$TargetDir = (Join-Path $env:USERPROFILE ".local\share\acemusic\tools"),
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
    Write-Host "[1/2] Creating Python 3.11 tools venv at $VenvDir..." -ForegroundColor Cyan
    & $UvPath venv $VenvDir --python 3.11
    if ($LASTEXITCODE -ne 0) { throw "uv venv failed" }
}

$PyExe = Join-Path $VenvDir "Scripts\python.exe"
Write-Host "[2/2] Installing matchering, faster-whisper, mutagen, pillow, scipy, soundfile..." -ForegroundColor Cyan
& $UvPath pip install --python $PyExe `
    matchering `
    faster-whisper `
    mutagen `
    pillow `
    soundfile `
    numpy `
    scipy
if ($LASTEXITCODE -ne 0) { throw "Failed installing studio tools dependencies" }

Write-Host "Studio Tools runtime ready at $TargetDir" -ForegroundColor Green
