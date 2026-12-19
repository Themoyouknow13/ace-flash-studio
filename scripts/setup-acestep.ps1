<#
.SYNOPSIS
  Installs ACE-Step 1.5 (ACE-Music/ACE-Step-1.5) into an isolated Windows 11
  Python 3.11 environment (NVIDIA CUDA or AMD ROCm) at
  %USERPROFILE%\.local\share\acemusic\acestep-1.5 without touching ACE Music v1 Flash.
#>
[CmdletBinding()]
param(
    [string]$TargetDir = (Join-Path $env:USERPROFILE ".local\share\acemusic\acestep-1.5"),
    [ValidateSet("auto", "cuda", "rocm")]
    [string]$Backend = "auto",
    [ValidateSet("cu126", "cu124")]
    [string]$CudaTag = "cu126",
    [switch]$ForceReinstallVenv
)

$ErrorActionPreference = "Stop"

$BinDir = Join-Path $env:USERPROFILE ".local\bin"
$UvCmd = Get-Command uv -ErrorAction SilentlyContinue
$UvPath = if ($UvCmd) { $UvCmd.Source } else { Join-Path $BinDir "uv.exe" }
if (-not (Test-Path $UvPath)) {
    throw "uv.exe not found on PATH or at $UvPath"
}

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

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
$RepoDir = Join-Path $TargetDir "repo"
$VenvDir = Join-Path $TargetDir ".venv"

if (-not (Test-Path (Join-Path $RepoDir "pyproject.toml"))) {
    Write-Host "[1/4] Cloning ACE-Music/ACE-Step-1.5..." -ForegroundColor Cyan
    if (Test-Path $RepoDir) { Remove-Item -Path $RepoDir -Recurse -Force }
    git clone --depth 1 "https://github.com/ACE-Music/ACE-Step-1.5.git" $RepoDir
    if ($LASTEXITCODE -ne 0) { throw "Failed cloning ACE-Music/ACE-Step-1.5" }
} else {
    Write-Host "[1/4] ACE-Step-1.5 repo already present at $RepoDir" -ForegroundColor Green
}

if ($ForceReinstallVenv -and (Test-Path $VenvDir)) {
    Remove-Item -Path $VenvDir -Recurse -Force
}
if (-not (Test-Path (Join-Path $VenvDir "Scripts\python.exe"))) {
    Write-Host "[2/4] Creating Python 3.11 venv ($Backend) at $VenvDir..." -ForegroundColor Cyan
    & $UvPath venv $VenvDir --python 3.11
    if ($LASTEXITCODE -ne 0) { throw "Failed creating Python 3.11 venv for ACE-Step 1.5" }
}
$PyExe = Join-Path $VenvDir "Scripts\python.exe"

if ($Backend -eq "rocm") {
    Write-Host "[3/4] Installing AMD ROCm 10.2.0 PyTorch (gfx1201)..." -ForegroundColor Cyan
    $TorchSpec = @(
        "torch[device-gfx1201]==2.15.0+rocm10.2.0",
        "torchvision[device-gfx1201]==0.29.2+rocm10.2.0",
        "torchaudio==2.11.1+rocm10.2.0"
    )
    & $UvPath pip install --python $PyExe `
        --index-url "https://stable.repo.amd.com/rocm/whl-next/" `
        --extra-index-url "https://pypi.org/simple" `
        --index-strategy unsafe-best-match `
        @TorchSpec
    if ($LASTEXITCODE -ne 0) { throw "Failed installing ROCm PyTorch for ACE-Step 1.5" }
} else {
    Write-Host "[3/4] Installing NVIDIA CUDA ($CudaTag) PyTorch..." -ForegroundColor Cyan
    & $UvPath pip install --python $PyExe `
        "torch" "torchvision" "torchaudio" `
        --index-url "https://download.pytorch.org/whl/$CudaTag"
    if ($LASTEXITCODE -ne 0) { throw "Failed installing CUDA PyTorch for ACE-Step 1.5" }
}

Write-Host "[4/4] Installing ACE-Step 1.5 dependencies with GPU torch pinned..." -ForegroundColor Cyan
$PinScript = @'
import torch, torchvision, torchaudio
for mod, name in [(torch, 'torch'), (torchvision, 'torchvision'), (torchaudio, 'torchaudio')]:
    print(name + '==' + mod.__version__)
'@
$ConstraintFile = Join-Path $TargetDir "constraints.txt"
$PinScript | & $PyExe - | Set-Content -Path $ConstraintFile -Encoding ASCII

# Install core runtime deps without letting pyproject overwrite GPU torch
& $UvPath pip install --python $PyExe -c $ConstraintFile `
    "transformers>=4.51.0,<4.58.0" `
    "diffusers>=0.37.0" `
    "scipy>=1.10.1" `
    "soundfile>=0.13.1" `
    "loguru>=0.7.3" `
    "einops>=0.8.1" `
    "accelerate>=1.12.0" `
    "fastapi>=0.110.0" `
    "uvicorn[standard]>=0.27.0" `
    "python-multipart>=0.0.18" `
    "diskcache" `
    "numba>=0.63.1" `
    "vector-quantize-pytorch>=1.27.15" `
    "toml" `
    "pydantic>=2.0" `
    "httpx"
if ($LASTEXITCODE -ne 0) { throw "Failed installing ACE-Step 1.5 core deps" }

& $UvPath pip install --python $PyExe --no-deps -e $RepoDir
if ($LASTEXITCODE -ne 0) { throw "Failed editable install of ACE-Step 1.5" }

Write-Host "ACE-Step 1.5 installed ($Backend) at $TargetDir (weights download on first run)." -ForegroundColor Green
