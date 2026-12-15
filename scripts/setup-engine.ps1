<#
.SYNOPSIS
  Installs prebuilt acemusic.exe v0.1.0, clones ACE-Music-V1-Flash, and prepares
  an isolated Windows ROCm Python 3.14 environment for AMD Radeon RX 9070 XT (gfx1201).
#>
[CmdletBinding()]
param(
    [ValidateSet("10.1.0", "10.2.0")]
    [string]$RocmVersion = "10.2.0",
    [switch]$ForceReinstallVenv
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EngineDir = Join-Path $RepoRoot "engine"
$AceRepoDir = Join-Path $EngineDir "ACE-Music-V1-Flash"
$VenvDir = Join-Path $EngineDir ".venv-rocm"
$BinDir = Join-Path $env:USERPROFILE ".local\bin"
$AceExe = Join-Path $BinDir "acemusic.exe"

New-Item -ItemType Directory -Force -Path $EngineDir | Out-Null
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

# Locate uv
$UvCmd = Get-Command uv -ErrorAction SilentlyContinue
if (-not $UvCmd) {
    $UvCandidate = Join-Path $BinDir "uv.exe"
    if (Test-Path $UvCandidate) { $UvPath = $UvCandidate }
    else { throw "uv not found on PATH or in $BinDir" }
} else {
    $UvPath = $UvCmd.Source
}
Write-Host "[1/6] Using uv: $UvPath" -ForegroundColor Cyan

# 1. Download & verify acemusic.exe v0.1.0
$Version = "v0.1.0"
$ZipName = "acemusic-windows-amd64.zip"
$BaseReleaseUrl = "https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/download/$Version"
$TmpDir = Join-Path $env:TEMP ("acemusic-install-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

try {
    $NeedBinary = $true
    if (Test-Path $AceExe) {
        $verOut = & $AceExe --version 2>$null
        if ($LASTEXITCODE -eq 0 -and $verOut -match "0\.1\.0") {
            Write-Host "[2/6] acemusic.exe 0.1.0 already installed at $AceExe" -ForegroundColor Green
            $NeedBinary = $false
        }
    }
    if ($NeedBinary) {
        Write-Host "[2/6] Downloading $ZipName ($Version)..." -ForegroundColor Cyan
        $ZipPath = Join-Path $TmpDir $ZipName
        $ShaPath = Join-Path $TmpDir "$ZipName.sha256"
        Invoke-WebRequest -UseBasicParsing -Uri "$BaseReleaseUrl/$ZipName" -OutFile $ZipPath
        Invoke-WebRequest -UseBasicParsing -Uri "$BaseReleaseUrl/$ZipName.sha256" -OutFile $ShaPath

        $ExpectedHash = ((Get-Content $ShaPath -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
        $ActualHash = (Get-FileHash -Path $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($ExpectedHash -ne $ActualHash) {
            throw "SHA-256 mismatch for $ZipName! Expected $ExpectedHash, got $ActualHash"
        }
        Write-Host "      SHA-256 verified: $ActualHash" -ForegroundColor Green

        $ExtractDir = Join-Path $TmpDir "extracted"
        Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force
        $FoundExe = Get-ChildItem -Path $ExtractDir -Recurse -Filter "acemusic.exe" | Select-Object -First 1
        if (-not $FoundExe) {
            throw "acemusic.exe not found inside $ZipName"
        }
        Copy-Item -Path $FoundExe.FullName -Destination $AceExe -Force
        Write-Host "      Installed $AceExe" -ForegroundColor Green
    }
} finally {
    Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}

# 2. Clone ACE-Music-V1-Flash repository
if (-not (Test-Path (Join-Path $AceRepoDir "pyproject.toml"))) {
    Write-Host "[3/6] Cloning ACE-Music/ACE-Music-V1-Flash ($Version)..." -ForegroundColor Cyan
    if (Test-Path $AceRepoDir) {
        Remove-Item -Path $AceRepoDir -Recurse -Force
    }
    git clone --depth 1 --branch $Version "https://github.com/ACE-Music/ACE-Music-V1-Flash.git" $AceRepoDir
    if ($LASTEXITCODE -ne 0) {
        Write-Host "      Tag $Version clone failed, falling back to main branch..." -ForegroundColor Yellow
        git clone --depth 1 "https://github.com/ACE-Music/ACE-Music-V1-Flash.git" $AceRepoDir
        if ($LASTEXITCODE -ne 0) { throw "Failed to clone ACE-Music-V1-Flash" }
    }
} else {
    Write-Host "[3/6] ACE-Music-V1-Flash already cloned at $AceRepoDir" -ForegroundColor Green
}

# 3. Create isolated Python 3.14 ROCm venv
if ($ForceReinstallVenv -and (Test-Path $VenvDir)) {
    Remove-Item -Path $VenvDir -Recurse -Force
}
if (-not (Test-Path (Join-Path $VenvDir "Scripts\python.exe"))) {
    Write-Host "[4/6] Creating Python 3.14 ROCm venv at $VenvDir..." -ForegroundColor Cyan
    & $UvPath venv $VenvDir --python 3.14
    if ($LASTEXITCODE -ne 0) { throw "uv venv creation failed" }
} else {
    Write-Host "[4/6] Using existing venv at $VenvDir" -ForegroundColor Green
}

$PyExe = Join-Path $VenvDir "Scripts\python.exe"

# 4. Install AMD ROCm Windows PyTorch stack (gfx1201)
function Install-RocmTorch {
    param([string]$Ver)
    $TorchSpec = if ($Ver -eq "10.1.0") {
        @("torch==2.14.0+rocm10.1.0", "torchvision==0.29.2+rocm10.1.0", "torchaudio==2.11.1+rocm10.1.0", "rocm-sdk-core==10.1.0", "rocm-sdk-device-gfx1201==10.1.0", "rocm-sdk-libraries==10.1.0")
    } else {
        @("torch[device-gfx1201]==2.15.0+rocm10.2.0", "torchvision[device-gfx1201]==0.29.2+rocm10.2.0", "torchaudio==2.11.1+rocm10.2.0")
    }
    Write-Host "[5/6] Installing AMD ROCm $Ver PyTorch stack for gfx1201..." -ForegroundColor Cyan
    & $UvPath pip install --python $PyExe `
        --index-url "https://stable.repo.amd.com/rocm/whl-next/" `
        --extra-index-url "https://pypi.org/simple" `
        --index-strategy unsafe-best-match `
        @TorchSpec
    return ($LASTEXITCODE -eq 0)
}

function Test-RocmTorch {
    $env:TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL = "1"
    $code = @"
import torch, torch.nn.functional as F
assert torch.cuda.is_available(), 'torch.cuda.is_available() is False'
assert getattr(torch.version, 'hip', None), 'torch.version.hip is missing'
props = torch.cuda.get_device_properties(0)
print('TORCH:', torch.__version__, 'HIP:', torch.version.hip, 'GPU:', torch.cuda.get_device_name(0), 'ARCH:', props.gcnArchName)
q = torch.randn(1, 4, 64, 64, device='cuda', dtype=torch.bfloat16)
o = F.scaled_dot_product_attention(q, q, q)
assert torch.isfinite(o).all(), 'SDPA returned non-finite values'
print('SDPA_OK')
"@
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $PyExe -c $code 2>&1 | ForEach-Object { Write-Host $_ }
        return ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $prev
    }
}

$TorchAlreadyOk = $false
if (-not $ForceReinstallVenv -and (Test-Path (Join-Path $VenvDir "Lib\site-packages\torch\__init__.py"))) {
    $TorchAlreadyOk = Test-RocmTorch
}

if (-not $TorchAlreadyOk) {
    $ok = Install-RocmTorch -Ver $RocmVersion
    if (-not $ok -or -not (Test-RocmTorch)) {
        $AltVer = if ($RocmVersion -eq "10.2.0") { "10.1.0" } else { "10.2.0" }
        Write-Host "      ROCm $RocmVersion verification failed; trying ROCm $AltVer..." -ForegroundColor Yellow
        $ok2 = Install-RocmTorch -Ver $AltVer
        if (-not $ok2 -or -not (Test-RocmTorch)) {
            throw "Both ROCm 10.2.0 and 10.1.0 PyTorch installations failed GPU/SDPA verification."
        }
    }
} else {
    Write-Host "[5/6] ROCm PyTorch already verified in $VenvDir" -ForegroundColor Green
}

# 5. Install non-torch Python dependencies WITHOUT touching ROCm torch
Write-Host "[6/6] Installing acemusic + Triton + non-torch dependencies..." -ForegroundColor Cyan
$BaseDeps = @(
    "triton-windows>=3.9.0.post30",
    "numpy>=2.3",
    "scipy>=1.18",
    "pyyaml>=6.0",
    "soundfile>=0.13",
    "tinytag>=2.3",
    "loguru>=0.7",
    "transformers>=5.20",
    "safetensors>=0.8",
    "py3langid>=0.3,<0.4",
    "compressed-tensors>=0.17",
    "huggingface-hub>=0.30",
    "hf-transfer>=0.1.9",
    "einops>=0.8",
    "datasets"
)
& $UvPath pip install --python $PyExe @BaseDeps
if ($LASTEXITCODE -ne 0) { throw "Failed installing base dependencies" }

# Install flash-linear-attention and fla-core with --no-deps so PyPI cannot overwrite ROCm torch
& $UvPath pip install --python $PyExe --no-deps "fla-core>=0.6" "flash-linear-attention>=0.6"
if ($LASTEXITCODE -ne 0) {
    Write-Host "      Warning: flash-linear-attention install skipped (DiT will use PyTorch GDN fallback)" -ForegroundColor Yellow
}

# Install acemusic in editable mode with --no-deps
& $UvPath pip install --python $PyExe --no-deps -e $AceRepoDir
if ($LASTEXITCODE -ne 0) { throw "Failed installing acemusic editable package" }

# Final integrity check: verify torch.version.hip was NOT overwritten and acemusic imports cleanly
$FinalCheck = @"
import torch, triton, transformers, compressed_tensors, acemusic
assert torch.cuda.is_available(), 'CUDA/HIP device missing after install'
assert getattr(torch.version, 'hip', None), 'ROCm torch was overwritten!'
print('READY:', torch.__version__, 'HIP:', torch.version.hip, 'TRITON:', triton.__version__, 'ACEMUSIC:', acemusic.__file__)
"@
& $PyExe -c $FinalCheck
if ($LASTEXITCODE -ne 0) { throw "Final ROCm + acemusic verification failed" }

Write-Host "`nSetup complete!" -ForegroundColor Green
Write-Host "  acemusic.exe : $AceExe"
Write-Host "  ROCm Python  : $PyExe"
