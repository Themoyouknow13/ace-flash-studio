<#
.SYNOPSIS
  Downloads ACE-Music/ACE-Music-V1-Flash weights into the shared standard
  %USERPROFILE%\.local\share\acemusic\models directory with resumable hf-transfer.
#>
[CmdletBinding()]
param(
    [string]$ModelsDir = (Join-Path $env:USERPROFILE ".local\share\acemusic\models"),
    [switch]$IncludeInt8,
    [switch]$IncludeDrafter
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$PyExe = @(
    (Join-Path $RepoRoot "engine\.venv-cuda\Scripts\python.exe"),
    (Join-Path $RepoRoot "engine\.venv-rocm\Scripts\python.exe"),
    (Join-Path $RepoRoot "engine\.venv\Scripts\python.exe")
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $PyExe) {
    throw "Engine Python environment not found in engine\.venv-cuda or engine\.venv-rocm. Run scripts\setup-engine.ps1 first."
}

New-Item -ItemType Directory -Force -Path $ModelsDir | Out-Null

$Patterns = @(
    "config.json",
    "LICENSE",
    "LICENSE-APACHE-2.0.txt",
    "lm-int4/*",
    "lm-int4/**/*",
    "dit/*",
    "dit/**/*",
    "decoder/*",
    "decoder/**/*"
)
if ($IncludeInt8) {
    $Patterns += @("lm-int8/*", "lm-int8/**/*")
}
if ($IncludeDrafter) {
    $Patterns += @("drafter/*", "drafter/**/*")
}

$PatternsJson = ($Patterns | ConvertTo-Json -Compress)

$PyScript = @"
import json, os
os.environ.setdefault("HF_HUB_ENABLE_HF_TRANSFER", "1")
from huggingface_hub import snapshot_download

models_dir = r'''$ModelsDir'''
patterns = json.loads(r'''$PatternsJson''')
print(f"Downloading ACE-Music/ACE-Music-V1-Flash -> {models_dir}")
print("Patterns:", patterns)
path = snapshot_download(
    repo_id="ACE-Music/ACE-Music-V1-Flash",
    local_dir=models_dir,
    allow_patterns=patterns,
)
print("Snapshot complete:", path)
"@

$PyScript | & $PyExe -
if ($LASTEXITCODE -ne 0) {
    throw "Model download failed with exit code $LASTEXITCODE"
}

# Validate completeness matching acemusic's models::inspect rules
$RequiredConfigs = @(
    (Join-Path $ModelsDir "lm-int4\config.json"),
    (Join-Path $ModelsDir "dit\config.json"),
    (Join-Path $ModelsDir "decoder\config.json")
)
foreach ($cfg in $RequiredConfigs) {
    if (-not (Test-Path $cfg)) {
        throw "Missing expected model config: $cfg"
    }
}

Write-Host "`nAll required model checkpoints verified in $ModelsDir" -ForegroundColor Green
$AceExe = Join-Path $env:USERPROFILE ".local\bin\acemusic.exe"
if (Test-Path $AceExe) {
    & $AceExe hardware --json
}
