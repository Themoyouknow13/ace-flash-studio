<#
.SYNOPSIS
  Installs the isolated Vocal Rescue (Tier 3: BS-RoFormer + MelBand-RoFormer De-Reverb
  + Apollo) and Zero-Shot Singing Voice Conversion (Tier 4: Seed-VC + BigVGAN v2)
  runtime in Python 3.11 + NVIDIA CUDA or AMD ROCm PyTorch at
  %USERPROFILE%\.local\share\acemusic\vocal-rescue\.venv without touching the
  running acemusic engine venv or Demucs CPU stems venv.
#>
[CmdletBinding()]
param(
    [string]$TargetDir = (Join-Path $env:USERPROFILE ".local\share\acemusic\vocal-rescue"),
    [ValidateSet("auto", "cuda", "rocm")]
    [string]$Backend = "auto",
    [ValidateSet("cu126", "cu124")]
    [string]$CudaTag = "cu126",
    [switch]$SkipSeedVC,
    [switch]$ForceReinstallVenv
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
$ModelsDir = Join-Path $TargetDir "models"
$SepDir = Join-Path $ModelsDir "separator"
$ApolloDir = Join-Path $ModelsDir "apollo"
$HfDir = Join-Path $ModelsDir "hf"
$VoiceRefsDir = Join-Path $TargetDir "voice-refs"
$CacheDir = Join-Path $TargetDir "cache"
$SeedVcDir = Join-Path $TargetDir "seed-vc"

foreach ($d in @($ModelsDir, $SepDir, $ApolloDir, $HfDir, $VoiceRefsDir, $CacheDir)) {
    New-Item -ItemType Directory -Force -Path $d | Out-Null
}

if ($ForceReinstallVenv -and (Test-Path $VenvDir)) {
    Remove-Item -Path $VenvDir -Recurse -Force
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

Write-Host "[1/6] Creating isolated Python 3.11 venv at $VenvDir ($Backend)..." -ForegroundColor Cyan
if (-not (Test-Path (Join-Path $VenvDir "Scripts\python.exe"))) {
    & $UvPath venv $VenvDir --python 3.11
    if ($LASTEXITCODE -ne 0) { throw "Failed creating Python 3.11 venv for Vocal Rescue" }
}
$PyExe = Join-Path $VenvDir "Scripts\python.exe"

Write-Host "[2/6] Verifying/installing GPU PyTorch ($Backend, cp311)..." -ForegroundColor Cyan
function Test-GpuTorch {
    if ($Backend -eq "rocm") { $env:TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL = "1" }
    $code = @"
import torch, torch.nn.functional as F
assert torch.cuda.is_available(), 'torch.cuda.is_available() is False'
q = torch.randn(1, 2, 32, 32, device='cuda', dtype=torch.float32)
o = F.scaled_dot_product_attention(q, q, q)
assert torch.isfinite(o).all(), 'SDPA non-finite'
print('GPU_TORCH_OK', torch.__version__, 'GPU:', torch.cuda.get_device_name(0))
"@
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $code | & $PyExe - 2>&1 | ForEach-Object { Write-Host "  $_" }
        return ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $prev
    }
}

$TorchOk = $false
if (Test-Path (Join-Path $VenvDir "Lib\site-packages\torch\__init__.py")) {
    $TorchOk = Test-GpuTorch
}
if (-not $TorchOk) {
    if ($Backend -eq "rocm") {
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
    } else {
        & $UvPath pip install --python $PyExe `
            "torch" "torchvision" "torchaudio" `
            --index-url "https://download.pytorch.org/whl/$CudaTag"
    }
    if ($LASTEXITCODE -ne 0 -or -not (Test-GpuTorch)) {
        throw "Failed installing/verifying $Backend PyTorch in $VenvDir"
    }
}

Write-Host "[3/6] Freezing PyTorch constraints and installing audio-separator + Seed-VC deps..." -ForegroundColor Cyan
$PinScript = @'
import torch, torchvision, torchaudio
for mod, name in [(torch, 'torch'), (torchvision, 'torchvision'), (torchaudio, 'torchaudio')]:
    print(name + '==' + mod.__version__)
'@
$PinLines = $PinScript | & $PyExe -
if ($LASTEXITCODE -ne 0) { throw "Failed inspecting installed torch versions" }
$ConstraintFile = Join-Path $TargetDir "constraints.txt"
$PinLines | Set-Content -Path $ConstraintFile -Encoding ASCII

$Deps = @(
    "audio-separator[cpu]",
    "huggingface-hub>=0.30",
    "hf-transfer>=0.1.9",
    "transformers>=4.46.3",
    "accelerate>=0.34",
    "safetensors>=0.4",
    "munch>=4.0.0",
    "hydra-core>=1.3.2",
    "omegaconf>=2.3",
    "einops>=0.8",
    "pyyaml>=6.0",
    "scipy>=1.13",
    "soundfile>=0.12",
    "librosa>=0.10",
    "rotary-embedding-torch>=0.6.1,<0.7.0",
    "numpy>=2"
)
if ($Backend -eq "rocm") {
    & $UvPath pip install --python $PyExe `
        -c $ConstraintFile `
        --extra-index-url "https://stable.repo.amd.com/rocm/whl-next/" `
        --index-strategy unsafe-best-match `
        @Deps
} else {
    & $UvPath pip install --python $PyExe `
        -c $ConstraintFile `
        --extra-index-url "https://download.pytorch.org/whl/$CudaTag" `
        --index-strategy unsafe-best-match `
        @Deps
}
if ($LASTEXITCODE -ne 0) { throw "Failed installing audio-separator + vocal restoration dependencies" }

# Install descript-audio-codec with --no-deps to avoid descript-audiotools' stale protobuf<3.20 pin
# (Seed-VC only uses dac.nn.quantize.VectorQuantize, which only depends on torch + einops + numpy)
& $UvPath pip install --python $PyExe --no-deps "descript-audio-codec>=1.0.0"
if ($LASTEXITCODE -ne 0) { throw "Failed installing descript-audio-codec" }

# Guarantee GPU torch was NOT replaced
if (-not (Test-GpuTorch)) {
    throw "GPU PyTorch was overwritten during package installation!"
}

Write-Host "[4/6] Cloning Seed-VC repository..." -ForegroundColor Cyan
if (-not $SkipSeedVC) {
    if (-not (Test-Path (Join-Path $SeedVcDir "inference.py"))) {
        if (Test-Path $SeedVcDir) {
            Remove-Item -Path $SeedVcDir -Recurse -Force
        }
        git clone --depth 1 "https://github.com/Plachtaa/seed-vc.git" $SeedVcDir
        if ($LASTEXITCODE -ne 0) { throw "Failed cloning Plachtaa/seed-vc" }
    } else {
        Write-Host "  Seed-VC already cloned at $SeedVcDir" -ForegroundColor Green
    }
}

Write-Host "[5/6] Downloading & caching RoFormer, Apollo, and Seed-VC models..." -ForegroundColor Cyan
$env:HF_HOME = $HfDir
$env:HF_HUB_CACHE = $HfDir
$env:HF_HUB_ENABLE_HF_TRANSFER = "1"

$DownloadPy = @"
import os, shutil
from pathlib import Path
from huggingface_hub import hf_hub_download, snapshot_download
from audio_separator.separator import Separator

sep_dir = Path(r"$SepDir")
apollo_dir = Path(r"$ApolloDir")
hf_dir = Path(r"$HfDir")
skip_seedvc = $(if ($SkipSeedVC) { "True" } else { "False" })

# Stage 1 & 2: BS-RoFormer + MelBand-RoFormer De-Reverb (download files without occupying GPU VRAM)
sep = Separator(model_file_dir=str(sep_dir), use_autocast=False)
target_models = [
    "model_bs_roformer_ep_317_sdr_12.9755.ckpt",
    "dereverb_mel_band_roformer_anvuew_sdr_19.1729.ckpt",
    "dereverb_mel_band_roformer_less_aggressive_anvuew_sdr_18.8050.ckpt",
    "dereverb-echo_mel_band_roformer_sdr_13.4843_v2.ckpt",
]
for fname in target_models:
    print(f"Downloading separator model: {fname}", flush=True)
    ret = sep.download_model_and_data(fname)
    print(f"  OK -> {fname} ({len(ret) if isinstance(ret, tuple) else 'ok'})", flush=True)

# Stage 3: Apollo Vocal Restoration (baicai1145/Apollo-vocal-msst)
for repo_file in ["model_apollo_vocals_ep_54.ckpt", "config_apollo_vocals_ep_54.yaml"]:
    dst = apollo_dir / repo_file
    if not dst.exists():
        print(f"Downloading Apollo: {repo_file}", flush=True)
        src = hf_hub_download(repo_id="baicai1145/Apollo-vocal-msst", filename=repo_file, cache_dir=str(hf_dir))
        shutil.copy2(src, dst)
    print(f"  OK -> {dst}", flush=True)

# Stage 4: Seed-VC Singing (f0_condition=True, 44kHz BigVGAN v2)
if not skip_seedvc:
    seedvc_files = [
        ("Plachta/Seed-VC", "DiT_seed_v2_uvit_whisper_base_f0_44k_bigvgan_pruned_ft_ema_v2.pth"),
        ("Plachta/Seed-VC", "config_dit_mel_seed_uvit_whisper_base_f0_44k.yml"),
        ("lj1995/VoiceConversionWebUI", "rmvpe.pt"),
        ("funasr/campplus", "campplus_cn_common.bin"),
    ]
    for repo, fname in seedvc_files:
        print(f"Downloading Seed-VC asset: {repo}/{fname}", flush=True)
        p = hf_hub_download(repo_id=repo, filename=fname, cache_dir=str(hf_dir))
        print(f"  OK -> {Path(p).name}", flush=True)

    for repo in ["nvidia/bigvgan_v2_44khz_128band_512x", "openai/whisper-small"]:
        print(f"Snapshotting HF repo: {repo}", flush=True)
        p = snapshot_download(
            repo_id=repo,
            cache_dir=str(hf_dir),
            ignore_patterns=["*.msgpack", "*.h5", "tf_*", "rust_*", "*.ot"],
        )
        print(f"  OK -> {p}", flush=True)

print("MODELS_DOWNLOAD_OK")
"@
$DownloadPy | & $PyExe -
if ($LASTEXITCODE -ne 0) { throw "Model downloads failed" }

Write-Host "[6/6] Running final integrity check..." -ForegroundColor Cyan
$VerifyPy = @"
import sys, types
from pathlib import Path
import torch
from audio_separator.separator import Separator
site_dac = Path(sys.prefix) / 'Lib' / 'site-packages' / 'dac'
for name, p in [('dac', site_dac), ('dac.nn', site_dac / 'nn')]:
    if name not in sys.modules:
        mod = types.ModuleType(name)
        mod.__path__ = [str(p)]
        mod.__package__ = name
        sys.modules[name] = mod
from dac.nn.quantize import VectorQuantize
assert torch.cuda.is_available()
print('VOCAL_RESCUE_OK', torch.__version__, 'GPU:', torch.cuda.get_device_name(0))
"@
$VerifyPy | & $PyExe -
if ($LASTEXITCODE -ne 0) { throw "Final Vocal Rescue verification failed" }

Write-Host "`nVocal Rescue + Seed-VC runtime is ready at $TargetDir" -ForegroundColor Green
