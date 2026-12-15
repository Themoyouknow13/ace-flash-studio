"""ACE Flash Studio 4-Tier Vocal Rescue & Zero-Shot Singing Re-Synthesis Pipeline.

Modes:
  --mode rescue :
    1) BS-RoFormer vocal separation -> phase-exact instrumental residual (mix - vocal)
    2) MelBand-RoFormer neural vocal de-reverb (strips synthetic metallic reverb halo)
    3) Apollo band-split GAN vocal restoration (repairs vocoder/STFT shimmer)
    4) Studio DSP polish (high-band M/S center focus, dynamic STFT resonance smoother,
       gentle de-esser, warmth compensation, deterministic true-stereo velvet plate reverb)
       + clean 48 kHz 24-bit mix re-blend

  --mode seedvc :
    Ensures dry rescued vocal + untouched instrumental exist, selects cleanest 10s
    reference phrase (or user target reference wav), runs F0-conditioned Seed-VC +
    BigVGAN v2, envelope-matches & blends back over instrumental at 48 kHz 24-bit.
"""

from __future__ import annotations

import argparse
import gc
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

os.environ.setdefault("TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL", "1")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

import numpy as np
import soundfile as sf
import torch
from scipy.ndimage import median_filter
from scipy.signal import butter, fftconvolve, resample_poly, sosfiltfilt

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))


def patch_torch_load() -> None:
    orig = torch.load

    def compat(*args, **kwargs):
        if "weights_only" not in kwargs:
            kwargs["weights_only"] = False
        return orig(*args, **kwargs)

    torch.load = compat


patch_torch_load()


def emit_progress(stage: str, pct: int, message: str) -> None:
    print(f"PROGRESS:{json.dumps({'stage': stage, 'pct': int(pct), 'message': message})}", flush=True)


def find_ffmpeg() -> str:
    found = shutil.which("ffmpeg")
    if found:
        return found
    local_app = os.environ.get("LOCALAPPDATA", "")
    if local_app:
        winget_root = Path(local_app) / "Microsoft" / "WinGet" / "Packages"
        if winget_root.exists():
            for match in winget_root.rglob("ffmpeg.exe"):
                return str(match)
    raise RuntimeError("ffmpeg.exe was not found on PATH")


def decode_to_44k_stereo(input_path: Path) -> np.ndarray:
    ffmpeg_exe = find_ffmpeg()
    with tempfile.TemporaryDirectory(prefix="ace-vr-dec-") as tmp:
        wav_path = Path(tmp) / "src_44k.wav"
        cmd = [
            ffmpeg_exe,
            "-y",
            "-v",
            "error",
            "-i",
            str(input_path),
            "-ar",
            "44100",
            "-ac",
            "2",
            "-c:a",
            "pcm_f32le",
            str(wav_path),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            raise RuntimeError(f"ffmpeg decode failed: {proc.stderr.strip()}")
        data, _ = sf.read(str(wav_path), dtype="float32", always_2d=True)
        return data


def read_wav_matched(path: Path, target_len: int | None = None, target_sr: int = 44100) -> np.ndarray:
    data, sr = sf.read(str(path), dtype="float32", always_2d=True)
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    elif data.shape[1] > 2:
        data = data[:, :2]
    if sr != target_sr:
        # Clean rational resample (works for 44100 <-> 48000 exact ratio 147:160)
        from math import gcd

        g = gcd(sr, target_sr)
        data = resample_poly(data, target_sr // g, sr // g, axis=0).astype(np.float32)
    if target_len is not None:
        if len(data) < target_len:
            data = np.pad(data, ((0, target_len - len(data)), (0, 0)))
        elif len(data) > target_len:
            data = data[:target_len]
    return data


def resolve_device(requested: str) -> str:
    if requested == "cpu":
        return "cpu"
    if requested == "cuda":
        if not torch.cuda.is_available():
            raise RuntimeError("GPU requested (--device cuda) but ROCm CUDA device is unavailable")
        return "cuda"
    return "cuda" if torch.cuda.is_available() else "cpu"


def run_separator_model(
    input_wav: Path,
    model_filename: str,
    model_file_dir: Path,
    out_dir: Path,
    device: str,
    tag: str,
) -> list[Path]:
    from audio_separator.separator import Separator

    use_cpu = device == "cpu"
    old_cuda_visible = os.environ.get("CUDA_VISIBLE_DEVICES")
    if use_cpu:
        os.environ["CUDA_VISIBLE_DEVICES"] = ""

    sep = None
    try:
        sep = Separator(
            model_file_dir=str(model_file_dir),
            output_dir=str(out_dir),
            output_format="WAV",
            use_autocast=(not use_cpu),
            sample_rate=44100,
        )
        sep.load_model(model_filename=model_filename)
        files = sep.separate(str(input_wav), custom_output_names=None)
        resolved = []
        for f in files:
            p = Path(f)
            if not p.is_absolute():
                p = out_dir / p
            resolved.append(p)
        return resolved
    finally:
        if sep is not None:
            del sep
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        if use_cpu:
            if old_cuda_visible is None:
                os.environ.pop("CUDA_VISIBLE_DEVICES", None)
            else:
                os.environ["CUDA_VISIBLE_DEVICES"] = old_cuda_visible


def pick_primary_and_residual_files(files: list[Path], primary_tags: tuple[str, ...]) -> tuple[Path, Path | None]:
    """Selects primary and residual outputs using audio-separator's parenthesized stem tag."""
    primary_set = {t.strip().lower() for t in primary_tags}
    primary = None
    secondary = None
    for p in files:
        tags = [t.strip() for t in re.findall(r"\(([^)]+)\)", p.name.lower())]
        if any(t in primary_set for t in tags):
            if primary is None:
                primary = p
        else:
            if secondary is None:
                secondary = p
    if primary is None:
        raise RuntimeError(
            f"Could not identify target stem ({sorted(primary_set)}) from separator outputs: {[p.name for p in files]}"
        )
    return primary, secondary


def measure_vocal_clarity(audio_44k: np.ndarray, sr: int = 44100) -> dict:
    """Computes objective metallic artifact telemetry on active vocal windows."""
    if audio_44k.ndim == 1:
        x = np.stack([audio_44k, audio_44k], axis=1)
    else:
        x = audio_44k
    L, R = x[:, 0], x[:, 1]
    win = int(sr * 0.4)
    active_l, active_r = [], []
    for i in range(0, max(0, len(L) - win), win):
        seg_l, seg_r = L[i : i + win], R[i : i + win]
        rms = float(np.sqrt(0.5 * (np.mean(seg_l**2) + np.mean(seg_r**2))))
        if rms > 0.02:
            active_l.append(seg_l)
            active_r.append(seg_r)
    if not active_l:
        return {"activeSec": 0.0, "flatness15to8k": 0.0, "sideMid2to8kDb": -30.0}

    aL = np.concatenate(active_l)
    aR = np.concatenate(active_r)
    nfft = 4096
    hop = 1024
    hann = np.hanning(nfft).astype(np.float32)
    freqs = np.fft.rfftfreq(nfft, 1.0 / sr)
    nframes = min(450, max(1, (len(aL) - nfft) // hop))
    specL = np.zeros((nframes, len(freqs)), dtype=np.complex64)
    specR = np.zeros((nframes, len(freqs)), dtype=np.complex64)
    for k in range(nframes):
        s = k * hop
        if s + nfft > len(aL):
            break
        specL[k] = np.fft.rfft(aL[s : s + nfft] * hann)
        specR[k] = np.fft.rfft(aR[s : s + nfft] * hann)

    specM = 0.5 * (specL + specR)
    specS = 0.5 * (specL - specR)
    mask_flat = (freqs >= 1500) & (freqs <= 8000)
    sub = np.abs(specM[:, mask_flat]) + 1e-8
    gmean = np.exp(np.mean(np.log(sub), axis=1))
    amean = np.mean(sub, axis=1)
    flatness = float(np.mean(gmean / (amean + 1e-8)))

    mask_sm = (freqs >= 2000) & (freqs <= 8000)
    eM = float(np.mean(np.abs(specM[:, mask_sm]) ** 2))
    eS = float(np.mean(np.abs(specS[:, mask_sm]) ** 2))
    sm_db = float(10.0 * np.log10((eS + 1e-12) / (eM + 1e-12)))

    return {
        "activeSec": round(float(len(aL) / sr), 2),
        "flatness15to8k": round(flatness, 4),
        "sideMid2to8kDb": round(sm_db, 2),
    }


def build_velvet_plate_ir(sr: int = 44100, rt60: float = 1.15, predelay_ms: float = 22.0) -> np.ndarray:
    """Builds a deterministic, zero-metallic-comb true-stereo velvet-noise studio plate IR."""
    rng = np.random.default_rng(4242)
    ir_len = int(sr * (rt60 * 1.15))
    predelay = int(sr * (predelay_ms / 1000.0))
    ir = np.zeros((ir_len + predelay, 2), dtype=np.float32)

    grid = max(8, int(sr / 1800))  # ~24 samples -> smooth uncorrelated reflections
    decay_k = -6.907755 / max(0.2, rt60)
    for ch in range(2):
        idx = predelay
        while idx < predelay + ir_len - grid:
            t_sec = (idx - predelay) / float(sr)
            env = np.exp(decay_k * t_sec) * min(1.0, t_sec / 0.018)
            pos = idx + int(rng.integers(0, grid))
            sign = 1.0 if rng.random() >= 0.5 else -1.0
            ir[pos, ch] += sign * env
            idx += grid

    # Abbey-Road style plate damping: HPF 260 Hz (no mud), LPF 6200 Hz (silky air, no ring)
    sos_hp = butter(2, 260.0 / (0.5 * sr), btype="highpass", output="sos")
    sos_lp = butter(2, 6200.0 / (0.5 * sr), btype="lowpass", output="sos")
    for ch in range(2):
        col = sosfiltfilt(sos_hp, ir[:, ch])
        col = sosfiltfilt(sos_lp, col)
        ir[:, ch] = col.astype(np.float32)

    rms = float(np.sqrt(np.mean(ir**2)))
    if rms > 1e-8:
        ir *= 0.045 / rms
    return ir


def polish_vocal_stem(
    vocals_44k: np.ndarray,
    *,
    sr: int = 44100,
    de_metallic: float = 0.6,
    center_focus: float = 0.75,
    warmth_boost: bool = True,
) -> np.ndarray:
    """Applies high-band M/S center focus + dynamic STFT resonance smoothing + warm body."""
    x = np.asarray(vocals_44k, dtype=np.float32).copy()
    if x.ndim == 1:
        x = np.stack([x, x], axis=1)

    n_samples = x.shape[0]
    nfft = 2048
    hop = 512
    win = np.hanning(nfft).astype(np.float32)
    freqs = np.fft.rfftfreq(nfft, 1.0 / sr)

    # Pad cleanly for COLA reconstruction
    pad_len = nfft
    xp = np.pad(x, ((pad_len, pad_len), (0, 0)), mode="constant")
    num_frames = (len(xp) - nfft) // hop + 1
    out_p = np.zeros_like(xp)
    norm_p = np.zeros((len(xp), 1), dtype=np.float32)

    cf = max(0.0, min(1.0, center_focus))
    dm = max(0.0, min(1.0, de_metallic))

    # M/S high-band side attenuation curve above 1800 Hz (smooth transition up to -14 dB)
    side_scale = np.ones_like(freqs, dtype=np.float32)
    if cf > 0.01:
        ramp = np.clip((freqs - 1400.0) / 1400.0, 0.0, 1.0)
        atten = 10.0 ** ((-14.0 * cf) / 20.0)
        side_scale = 1.0 - (1.0 - atten) * ramp

    # Subtle body warmth (+0.8 dB centered ~210 Hz) + air balance
    eq_curve = np.ones_like(freqs, dtype=np.float32)
    if warmth_boost:
        warm_bell = np.exp(-0.5 * ((np.log2(np.maximum(freqs, 20.0) / 210.0)) / 0.75) ** 2)
        eq_curve *= 10.0 ** ((0.9 * warm_bell) / 20.0)

    res_mask = (freqs >= 2400.0) & (freqs <= 7800.0)
    shimmer_mask = (freqs >= 1500.0) & (freqs <= 8500.0)
    ema_mag: np.ndarray | None = None

    for k in range(num_frames):
        s = k * hop
        frame_l = xp[s : s + nfft, 0] * win
        frame_r = xp[s : s + nfft, 1] * win
        SL = np.fft.rfft(frame_l)
        SR = np.fft.rfft(frame_r)

        # 1. Center-focus high band above 1.4 kHz (eliminates L/R VAE phase shimmer)
        M = 0.5 * (SL + SR)
        S = 0.5 * (SL - SR) * side_scale

        # 2. Time-persistent comb-ring suppression + inter-harmonic valley shimmer cleaner
        mag_m = np.abs(M) + 1e-7
        gain = eq_curve.copy()
        if dm > 0.01:
            ema_mag = mag_m.copy() if ema_mag is None else (0.92 * ema_mag + 0.08 * mag_m)
            ema_med = median_filter(ema_mag, size=15, mode="nearest")
            ring_excess = np.maximum(0.0, ema_mag / (ema_med + 1e-7) - 1.8)
            ring_duck = np.clip(1.0 / (1.0 + (0.45 * dm) * ring_excess), 0.55, 1.0)
            gain[res_mask] *= ring_duck[res_mask]

            local_med = median_filter(mag_m, size=13, mode="nearest")
            rel = mag_m / (local_med + 1e-7)
            valley = np.clip((1.25 - rel) / 1.0, 0.0, 1.0)
            gain[shimmer_mask] *= 1.0 - (0.52 * dm) * valley[shimmer_mask]

        M_out = M * gain
        S_out = S * gain
        SL_out = M_out + S_out
        SR_out = M_out - S_out

        out_l = np.fft.irfft(SL_out, n=nfft).astype(np.float32) * win
        out_r = np.fft.irfft(SR_out, n=nfft).astype(np.float32) * win
        out_p[s : s + nfft, 0] += out_l
        out_p[s : s + nfft, 1] += out_r
        norm_p[s : s + nfft, 0] += win * win

    reconstructed = out_p / np.maximum(norm_p, 1e-6)
    return reconstructed[pad_len : pad_len + n_samples]


def apply_studio_reverb(vocals_44k: np.ndarray, reverb_wet: float, sr: int = 44100) -> np.ndarray:
    wet = max(0.0, min(0.45, float(reverb_wet)))
    if wet <= 0.002:
        return vocals_44k
    ir = build_velvet_plate_ir(sr=sr)
    n = vocals_44k.shape[0]
    rev_l = fftconvolve(vocals_44k[:, 0], ir[:, 0], mode="full")[:n]
    rev_r = fftconvolve(vocals_44k[:, 1], ir[:, 1], mode="full")[:n]
    rev = np.stack([rev_l, rev_r], axis=1).astype(np.float32)
    return (vocals_44k * (1.0 - 0.12 * wet) + rev * wet).astype(np.float32)


def soft_limit_peak(audio: np.ndarray, ceiling_db: float = -0.8) -> np.ndarray:
    ceil = 10.0 ** (ceiling_db / 20.0)
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak <= ceil:
        return audio
    knee = ceil * 0.85
    room = ceil - knee
    mag = np.abs(audio)
    above = mag > knee
    out = audio.copy()
    if room > 1e-6:
        out[above] = np.sign(audio[above]) * (ceil - room * np.exp(-(mag[above] - knee) / room))
    return np.clip(out, -0.9999, 0.9999)


def reblend_to_48k(
    vocals_44k: np.ndarray,
    instrumental_44k: np.ndarray,
    orig_mix_44k: np.ndarray,
    vocal_gain_db: float,
    out_48k_path: Path,
) -> None:
    gain_lin = 10.0 ** (float(vocal_gain_db) / 20.0)
    mix_44 = instrumental_44k + vocals_44k * gain_lin

    # Match overall RMS smoothly to original mix so A/B stays consistent
    rms_orig = float(np.sqrt(np.mean(orig_mix_44k**2)))
    rms_new = float(np.sqrt(np.mean(mix_44**2)))
    if rms_orig > 1e-5 and rms_new > 1e-5:
        ratio = np.clip(rms_orig / rms_new, 0.7, 1.45)
        mix_44 *= float(ratio)

    # Resample 44100 -> 48000 (exact 160 / 147 ratio)
    mix_48 = resample_poly(mix_44, 160, 147, axis=0).astype(np.float32)
    mix_48 = soft_limit_peak(mix_48, -0.8)
    sf.write(str(out_48k_path), mix_48, 48000, subtype="PCM_24")


def select_cleanest_self_reference(vocals_44k: np.ndarray, sr: int = 44100, ref_sec: float = 10.0) -> np.ndarray:
    """Scans dry vocal track for the cleanest, highest-voiced-clarity contiguous 10s segment."""
    mono = 0.5 * (vocals_44k[:, 0] + vocals_44k[:, 1])
    win_len = int(sr * ref_sec)
    if len(mono) <= win_len:
        return mono
    hop = sr  # 1s step
    best_score = -1e9
    best_start = 0
    for s in range(0, len(mono) - win_len + 1, hop):
        seg = vocals_44k[s : s + win_len]
        seg_m = mono[s : s + win_len]
        rms = float(np.sqrt(np.mean(seg_m**2)))
        if rms < 0.025:
            continue
        metrics = measure_vocal_clarity(seg, sr=sr)
        if metrics["activeSec"] < ref_sec * 0.45:
            continue
        # Lower 1.5-8k spectral flatness = more harmonic / less noisy or metallic;
        # higher active density & stronger RMS = clear sustained singing
        score = metrics["activeSec"] / ref_sec + min(0.3, rms) * 2.0 - metrics["flatness15to8k"] * 1.4
        if score > best_score:
            best_score = score
            best_start = s
    return mono[best_start : best_start + win_len]


def match_chunk_envelope(source_mono: np.ndarray, target_mono: np.ndarray, sr: int = 44100) -> np.ndarray:
    """Transfers macro phrase amplitude envelope (0.2s window) from original singing to Seed-VC output."""
    win = max(1, int(sr * 0.15))
    src = np.asarray(source_mono, dtype=np.float32)
    dst = np.asarray(target_mono, dtype=np.float32)
    kernel = np.ones(win, dtype=np.float32) / float(win)
    env_src = np.sqrt(np.convolve(src**2, kernel, mode="same") + 1e-8)
    env_dst = np.sqrt(np.convolve(dst**2, kernel, mode="same") + 1e-8)

    # Silence gating follows source vocal so Seed-VC never hallucinates breath during rests
    gate = np.clip((env_src - 0.008) / 0.015, 0.0, 1.0)
    scale = np.clip(env_src / np.maximum(env_dst, 0.015), 0.25, 2.5) * gate
    # Smooth gain curve gently
    scale_smooth = np.convolve(scale, np.ones(int(sr * 0.04), dtype=np.float32) / int(sr * 0.04), mode="same")
    return (dst * scale_smooth).astype(np.float32)


def ensure_base_stems(
    input_audio: Path,
    output_dir: Path,
    sep_models_dir: Path,
    device: str,
    force_reseparate: bool,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Returns (orig_mix_44k, vocals_raw_44k, instrumental_44k) at 44.1 kHz stereo."""
    orig_path = output_dir / "_source_44k.wav"
    voc_raw_path = output_dir / "vocals_raw.wav"
    inst_path = output_dir / "instrumental.wav"

    if not force_reseparate and orig_path.exists() and voc_raw_path.exists() and inst_path.exists():
        orig = read_wav_matched(orig_path)
        voc = read_wav_matched(voc_raw_path, len(orig))
        inst = read_wav_matched(inst_path, len(orig))
        return orig, voc, inst

    emit_progress("decode", 5, "Decoding master audio to 44.1 kHz stereo float...")
    orig = decode_to_44k_stereo(input_audio)
    sf.write(str(orig_path), orig, 44100, subtype="FLOAT")
    n_len = len(orig)

    emit_progress("extract", 15, f"Stage 1/4: Isolating vocals with BS-RoFormer ({device.upper()})...")
    with tempfile.TemporaryDirectory(prefix="ace-bsr-") as tmp_sep:
        out_files = run_separator_model(
            orig_path,
            "model_bs_roformer_ep_317_sdr_12.9755.ckpt",
            sep_models_dir,
            Path(tmp_sep),
            device,
            "bs-roformer",
        )
        voc_file, _ = pick_primary_and_residual_files(out_files, ("vocals", "vocal"))
        voc_raw = read_wav_matched(voc_file, n_len, 44100)

    # Exact phase-coherent instrumental residual so untouched drums/synths/guitars keep 100% fidelity
    inst = (orig - voc_raw).astype(np.float32)
    sf.write(str(voc_raw_path), np.clip(voc_raw, -0.9999, 0.9999), 44100, subtype="PCM_24")
    sf.write(str(inst_path), np.clip(inst, -0.9999, 0.9999), 44100, subtype="PCM_24")
    return orig, voc_raw, inst


def load_meta(output_dir: Path) -> dict:
    meta_path = output_dir / "meta.json"
    if meta_path.exists():
        try:
            return json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}


def save_meta(output_dir: Path, meta: dict) -> None:
    (output_dir / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")


def run_rescue_pipeline(args: argparse.Namespace) -> int:
    t0 = time.time()
    output_dir: Path = args.output_dir
    output_dir.mkdir(parents=True, exist_ok=True)
    device = resolve_device(args.device)
    sep_dir = args.models_dir / "separator"
    apollo_dir = args.models_dir / "apollo"

    orig, voc_raw, inst = ensure_base_stems(
        args.input_audio, output_dir, sep_dir, device, args.force_reseparate
    )
    n_len = len(orig)

    # Stage 2: Neural MelBand-RoFormer De-Reverb on isolated vocal stem ONLY
    voc_dereverb_path = output_dir / "vocals_dereverb.wav"
    dereverb_map = {
        "gentle": "dereverb_mel_band_roformer_less_aggressive_anvuew_sdr_18.8050.ckpt",
        "studio": "dereverb_mel_band_roformer_anvuew_sdr_19.1729.ckpt",
        "aggressive": "dereverb-echo_mel_band_roformer_sdr_13.4843_v2.ckpt",
    }

    if args.dereverb == "off":
        voc_cur = voc_raw.copy()
    else:
        ckpt_name = dereverb_map[args.dereverb]
        emit_progress(
            "dereverb",
            42,
            f"Stage 2/4: Stripping metallic reverb tail ({args.dereverb} MelBand-RoFormer)...",
        )
        voc_raw_path = output_dir / "vocals_raw.wav"
        with tempfile.TemporaryDirectory(prefix="ace-derev-") as tmp_dr:
            files = run_separator_model(voc_raw_path, ckpt_name, sep_dir, Path(tmp_dr), device, "dereverb")
            dry_file, rev_file = pick_primary_and_residual_files(files, ("noreverb", "no reverb", "no_reverb", "dry"))
            voc_cur = read_wav_matched(dry_file, n_len, 44100)
            sf.write(str(voc_dereverb_path), np.clip(voc_cur, -0.9999, 0.9999), 44100, subtype="PCM_24")
            if rev_file and rev_file.exists():
                rev_tail = read_wav_matched(rev_file, n_len, 44100)
                sf.write(
                    str(output_dir / "vocal_reverb_tail.wav"),
                    np.clip(rev_tail, -0.9999, 0.9999),
                    44100,
                    subtype="PCM_24",
                )

    # Stage 3: Apollo Band-Split GAN Restoration
    voc_apollo_path = output_dir / "vocals_apollo.wav"
    if args.apollo == "on":
        emit_progress("apollo", 66, f"Stage 3/4: Restoring vocal harmonics with Apollo GAN ({device.upper()})...")
        from apollo_model import restore_audio_apollo

        ckpt = apollo_dir / "model_apollo_vocals_ep_54.ckpt"
        cfg = apollo_dir / "config_apollo_vocals_ep_54.yaml"
        if not ckpt.exists() or not cfg.exists():
            raise FileNotFoundError(f"Apollo checkpoint missing in {apollo_dir}")

        def ap_prog(done: int, total: int):
            emit_progress("apollo", 66 + int(18 * done / max(1, total)), f"Stage 3/4: Apollo chunk {done}/{total}...")

        voc_cur = restore_audio_apollo(voc_cur, ckpt, cfg, device=device, on_progress=ap_prog)
        sf.write(str(voc_apollo_path), np.clip(voc_cur, -0.9999, 0.9999), 44100, subtype="PCM_24")

    # Stage 4: Studio Polish & Re-Blend over Untouched Instrumental
    emit_progress("polish", 88, "Stage 4/4: De-metallizing resonances, focus & studio re-blend...")
    voc_dry_rescued = polish_vocal_stem(
        voc_cur,
        sr=44100,
        de_metallic=args.de_metallic,
        center_focus=args.center_focus,
        warmth_boost=True,
    )
    voc_rescued_path = output_dir / "vocals_rescued.wav"
    sf.write(str(voc_rescued_path), np.clip(voc_dry_rescued, -0.9999, 0.9999), 44100, subtype="PCM_24")

    voc_polished = apply_studio_reverb(voc_dry_rescued, args.reverb_wet, sr=44100)
    rescued_mix_path = output_dir / "rescued_mix.wav"
    reblend_to_48k(voc_polished, inst, orig, args.vocal_gain_db, rescued_mix_path)

    raw_metrics = measure_vocal_clarity(voc_raw, 44100)
    rescued_metrics = measure_vocal_clarity(voc_dry_rescued, 44100)

    meta = load_meta(output_dir)
    existing_metrics = meta.get("metrics") if isinstance(meta.get("metrics"), dict) else {}
    meta.update(
        {
            "deviceUsed": device,
            "elapsedSec": round(time.time() - t0, 2),
            "durationSec": round(float(n_len / 44100.0), 3),
            "rescueOptions": {
                "dereverb": args.dereverb,
                "apollo": args.apollo == "on",
                "deMetallic": args.de_metallic,
                "centerFocus": args.center_focus,
                "reverbWet": args.reverb_wet,
                "vocalGainDb": args.vocal_gain_db,
            },
            "metrics": {
                **existing_metrics,
                "raw": raw_metrics,
                "rescued": rescued_metrics,
            },
            "updatedAt": time.time(),
        }
    )
    save_meta(output_dir, meta)
    emit_progress("done", 100, f"Vocal Rescue complete in {meta['elapsedSec']}s ({device.upper()})")
    return 0


def run_seedvc_pipeline(args: argparse.Namespace) -> int:
    t0 = time.time()
    output_dir: Path = args.output_dir
    output_dir.mkdir(parents=True, exist_ok=True)
    device = resolve_device(args.device)
    sep_dir = args.models_dir / "separator"
    hf_dir = args.models_dir / "hf"

    orig, voc_raw, inst = ensure_base_stems(args.input_audio, output_dir, sep_dir, device, False)
    n_len = len(orig)

    # Prefer dry rescued vocal -> dereverbed vocal -> raw vocal
    voc_rescued_path = output_dir / "vocals_rescued.wav"
    voc_derev_path = output_dir / "vocals_dereverb.wav"
    if voc_rescued_path.exists():
        emit_progress("prep", 18, "Using cached dry rescued vocal stem as Seed-VC input...")
        src_vocal_44k = read_wav_matched(voc_rescued_path, n_len, 44100)
    elif voc_derev_path.exists():
        emit_progress("prep", 18, "Using cached de-reverbed vocal stem as Seed-VC input...")
        src_vocal_44k = read_wav_matched(voc_derev_path, n_len, 44100)
    else:
        emit_progress("dereverb", 20, "Running MelBand-RoFormer De-Reverb before Seed-VC...")
        with tempfile.TemporaryDirectory(prefix="ace-svcdrv-") as tmp_dr:
            files = run_separator_model(
                output_dir / "vocals_raw.wav",
                "dereverb_mel_band_roformer_anvuew_sdr_19.1729.ckpt",
                sep_dir,
                Path(tmp_dr),
                device,
                "dereverb",
            )
            dry_file, _ = pick_primary_and_residual_files(files, ("noreverb", "no reverb", "no_reverb", "dry"))
            src_vocal_44k = read_wav_matched(dry_file, n_len, 44100)
            sf.write(str(voc_derev_path), np.clip(src_vocal_44k, -0.9999, 0.9999), 44100, subtype="PCM_24")

    src_mono = 0.5 * (src_vocal_44k[:, 0] + src_vocal_44k[:, 1])

    if not args.ref_audio or args.ref_audio == "self":
        emit_progress("ref", 30, "Selecting cleanest 10s studio phrase as self-reference...")
        ref_mono = select_cleanest_self_reference(src_vocal_44k, sr=44100, ref_sec=10.0)
        sf.write(str(output_dir / "self_ref.wav"), np.clip(ref_mono, -0.9999, 0.9999), 44100, subtype="PCM_24")
        ref_label = "self"
    else:
        ref_path = Path(args.ref_audio)
        if not ref_path.exists():
            raise FileNotFoundError(f"Voice reference audio not found: {ref_path}")
        ref_44k = decode_to_44k_stereo(ref_path)
        ref_mono = 0.5 * (ref_44k[:, 0] + ref_44k[:, 1])
        ref_label = ref_path.name

    from seedvc_worker import run_seedvc_singing

    def svc_prog(step: int, total: int, msg: str):
        pct = 34 + int(56 * step / max(1, total))
        emit_progress("seedvc", pct, msg)

    vc_mono = run_seedvc_singing(
        src_mono,
        ref_mono,
        seedvc_dir=args.seedvc_dir,
        hf_cache_dir=hf_dir,
        device=device,
        diffusion_steps=args.diffusion_steps,
        semi_tone_shift=args.semi_tone_shift,
        auto_f0_adjust=args.auto_f0_adjust == "true",
        on_progress=svc_prog,
    )

    emit_progress("blend", 92, "Matching phrasing dynamics & blending Seed-VC vocal onto instrumental...")
    vc_env = match_chunk_envelope(src_mono, vc_mono, sr=44100)
    vc_stereo = np.stack([vc_env, vc_env], axis=1)
    sf.write(str(output_dir / "vocals_vc.wav"), np.clip(vc_stereo, -0.9999, 0.9999), 44100, subtype="PCM_24")

    vc_wet = apply_studio_reverb(vc_stereo, args.reverb_wet, sr=44100)
    vc_mix_path = output_dir / "vc_mix.wav"
    reblend_to_48k(vc_wet, inst, orig, args.vocal_gain_db, vc_mix_path)

    vc_metrics = measure_vocal_clarity(vc_stereo, 44100)
    meta = load_meta(output_dir)
    meta.update(
        {
            "seedVcDeviceUsed": device,
            "seedVcElapsedSec": round(time.time() - t0, 2),
            "seedVcOptions": {
                "refAudio": ref_label,
                "diffusionSteps": args.diffusion_steps,
                "semiToneShift": args.semi_tone_shift,
                "autoF0Adjust": args.auto_f0_adjust == "true",
                "reverbWet": args.reverb_wet,
                "vocalGainDb": args.vocal_gain_db,
            },
            "updatedAt": time.time(),
        }
    )
    meta.setdefault("metrics", {})["seedvc"] = vc_metrics
    save_meta(output_dir, meta)
    emit_progress("done", 100, f"Seed-VC complete in {meta['seedVcElapsedSec']}s ({device.upper()})")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="ACE Flash Studio 4-Tier Vocal Rescue & Seed-VC")
    parser.add_argument("input_audio", type=Path)
    parser.add_argument("output_dir", type=Path)
    parser.add_argument("--mode", choices=("rescue", "seedvc"), default="rescue")
    parser.add_argument("--models-dir", type=Path, required=True)
    parser.add_argument("--seedvc-dir", type=Path, default=None)
    parser.add_argument("--device", choices=("auto", "cuda", "cpu"), default="auto")

    # Rescue flags
    parser.add_argument("--dereverb", choices=("gentle", "studio", "aggressive", "off"), default="studio")
    parser.add_argument("--apollo", choices=("on", "off"), default="on")
    parser.add_argument("--de-metallic", type=float, default=0.6)
    parser.add_argument("--center-focus", type=float, default=0.75)
    parser.add_argument("--force-reseparate", action="store_true")

    # Shared blend flags
    parser.add_argument("--reverb-wet", type=float, default=0.06)
    parser.add_argument("--vocal-gain-db", type=float, default=0.0)

    # Seed-VC flags
    parser.add_argument("--ref-audio", type=str, default="self")
    parser.add_argument("--diffusion-steps", type=int, default=35)
    parser.add_argument("--semi-tone-shift", type=int, default=0)
    parser.add_argument("--auto-f0-adjust", choices=("true", "false"), default="false")

    args = parser.parse_args()
    if not args.input_audio.exists():
        raise FileNotFoundError(f"Input audio not found: {args.input_audio}")

    if args.mode == "seedvc":
        if args.seedvc_dir is None or not args.seedvc_dir.exists():
            raise FileNotFoundError(f"Seed-VC directory missing: {args.seedvc_dir}")
        return run_seedvc_pipeline(args)
    return run_rescue_pipeline(args)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr, flush=True)
        raise SystemExit(1)
