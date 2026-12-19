"""Offline audio diagnostics (MixLens-inspired) for ACE Flash Studio.

Analyzes any stereo/mono WAV, FLAC, or MP3 locally via soundfile/ffmpeg + numpy/scipy
without touching the file or GPU VRAM. Outputs JSON with loudness, true-peak, dynamics,
6-band frequency balance, 6-band Side/Mid stereo width, Richness & Mastering indices,
clickable 'Places to check' timestamps, and a 60-bin time-series curve for multi-track
Compare Sound charts.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy import signal


BANDS = [
    ("Sub", 20.0, 80.0),
    ("Bass", 80.0, 250.0),
    ("Low-Mid", 250.0, 800.0),
    ("Mid", 800.0, 2500.0),
    ("High-Mid", 2500.0, 8000.0),
    ("Air", 8000.0, 20000.0),
]


def _db(x: float, floor_db: float = -90.0) -> float:
    if not math.isfinite(x) or x <= 0.0:
        return floor_db
    return max(floor_db, 20.0 * math.log10(x))


def _clamp01(v: float) -> float:
    return max(0.0, min(1.0, v))


def _load_audio_stereo_48k(input_path: Path, ffmpeg_exe: str) -> tuple[np.ndarray, int]:
    """Decode any audio file to float32 stereo 48 kHz (prefer soundfile if already 44.1/48k)."""
    ext = input_path.suffix.lower()
    if ext in (".wav", ".flac"):
        try:
            data, sr = sf.read(str(input_path), dtype="float32", always_2d=True)
            if sr in (44100, 48000) and data.shape[1] >= 1:
                if data.shape[1] == 1:
                    data = np.repeat(data, 2, axis=1)
                elif data.shape[1] > 2:
                    data = data[:, :2]
                return data, sr
        except Exception:
            pass

    with tempfile.TemporaryDirectory(prefix="ace-analyze-") as tmp:
        wav_tmp = Path(tmp) / "decoded.wav"
        cmd = [
            ffmpeg_exe,
            "-y",
            "-v",
            "error",
            "-i",
            str(input_path),
            "-ac",
            "2",
            "-ar",
            "48000",
            "-c:a",
            "pcm_f32le",
            str(wav_tmp),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0 or not wav_tmp.exists():
            raise RuntimeError(proc.stderr.strip() or f"ffmpeg decode failed ({proc.returncode})")
        data, sr = sf.read(str(wav_tmp), dtype="float32", always_2d=True)
        return data, sr


def _ffmpeg_ebur128(input_path: Path, ffmpeg_exe: str) -> dict[str, float] | None:
    """Measure ITU-R BS.1770-4 integrated LUFS, LRA, and True Peak via ffmpeg ebur128."""
    cmd = [
        ffmpeg_exe,
        "-nostats",
        "-i",
        str(input_path),
        "-filter_complex",
        "ebur128=peak=true",
        "-f",
        "null",
        os.devnull,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    text = proc.stderr or ""
    integrated = None
    lra = None
    true_peak = None
    for line in text.splitlines():
        s = line.strip()
        if s.startswith("I:") and "LUFS" in s:
            try:
                integrated = float(s.split()[1])
            except Exception:
                pass
        elif s.startswith("LRA:") and "LU" in s:
            try:
                lra = float(s.split()[1])
            except Exception:
                pass
        elif s.startswith("Peak:") and "dBFS" in s:
            try:
                true_peak = float(s.split()[1])
            except Exception:
                pass
    if integrated is None and true_peak is None:
        return None
    return {
        "integratedLufs": integrated if integrated is not None else -70.0,
        "lraLu": lra if lra is not None else 0.0,
        "truePeakDbTp": true_peak if true_peak is not None else -70.0,
    }


def analyze_audio(input_path: Path, ffmpeg_exe: str = "ffmpeg") -> dict:
    audio, sr = _load_audio_stereo_48k(input_path, ffmpeg_exe)
    n_samples = len(audio)
    if n_samples < max(1024, sr // 2):
        raise ValueError("Audio must be at least 0.5 seconds long to analyze")

    duration_sec = n_samples / float(sr)
    left = audio[:, 0].astype(np.float64, copy=False)
    right = audio[:, 1].astype(np.float64, copy=False)
    mono = 0.5 * (left + right)
    mid = mono
    side = 0.5 * (left - right)

    # Sample peak & true-peak fallback (4x oversample estimate)
    abs_audio = np.abs(audio)
    sample_peak = float(np.max(abs_audio))
    sample_peak_db = _db(sample_peak)

    # Consecutive flat/clipped peak clusters (>= 0.994 or -0.05 dBFS for >= 3 samples)
    clipped_mask = np.max(abs_audio, axis=1) >= 0.994
    flat_peak_events = 0
    flat_peak_first_sec: float | None = None
    run_len = 0
    for idx, flag in enumerate(clipped_mask):
        if flag:
            run_len += 1
            if run_len == 3:
                flat_peak_events += 1
                if flat_peak_first_sec is None:
                    flat_peak_first_sec = idx / float(sr)
        else:
            run_len = 0

    rms_total = float(np.sqrt(np.mean(np.square(audio)) + 1e-18))
    rms_db = _db(rms_total)
    crest_db = max(0.0, sample_peak_db - rms_db)

    # Global stereo correlation
    l_pow = float(np.sum(left * left))
    r_pow = float(np.sum(right * right))
    denom = math.sqrt(max(1e-18, l_pow * r_pow))
    correlation = float(np.sum(left * right) / denom)
    correlation = max(-1.0, min(1.0, correlation))

    # FFmpeg BS.1770-4 ebur128 (falls back cleanly if unavailable)
    ebur = _ffmpeg_ebur128(input_path, ffmpeg_exe)
    if ebur is not None:
        integrated_lufs = ebur["integratedLufs"]
        lra_lu = ebur["lraLu"]
        true_peak_db = ebur["truePeakDbTp"]
    else:
        # Approximate K-weighted RMS + 4x oversampled true peak
        up = signal.resample_poly(audio, 4, 1, axis=0)
        true_peak_db = _db(float(np.max(np.abs(up))))
        integrated_lufs = rms_db - 0.6
        lra_lu = max(0.0, crest_db * 0.5)

    # Windowed frame analysis (0.5s hop, 1.0s window) for Places to Check & Compare curve
    win_samples = sr
    hop_samples = max(1, sr // 2)
    win_hann = np.hanning(win_samples)
    freqs = np.fft.rfftfreq(win_samples, 1.0 / sr)
    band_masks = [(freqs >= lo) & (freqs < min(hi, sr * 0.49)) for _, lo, hi in BANDS]

    # Global 6-band energy & Side/Mid width
    n_fft_global = 65536
    g_freqs = np.fft.rfftfreq(n_fft_global, 1.0 / sr)
    g_win = np.hanning(n_fft_global)
    step_g = max(n_fft_global // 2, n_samples // 24)
    g_mid_acc = np.zeros(len(g_freqs), dtype=np.float64)
    g_side_acc = np.zeros(len(g_freqs), dtype=np.float64)
    g_count = 0
    for start in range(0, max(1, n_samples - n_fft_global + 1), max(1, step_g)):
        seg_m = mid[start : start + n_fft_global]
        seg_s = side[start : start + n_fft_global]
        if len(seg_m) < n_fft_global:
            seg_m = np.pad(seg_m, (0, n_fft_global - len(seg_m)))
            seg_s = np.pad(seg_s, (0, n_fft_global - len(seg_s)))
        gm = np.abs(np.fft.rfft(seg_m * g_win)) ** 2
        gs = np.abs(np.fft.rfft(seg_s * g_win)) ** 2
        g_mid_acc += gm
        g_side_acc += gs
        g_count += 1
    g_mid_acc /= max(1, g_count)
    g_side_acc /= max(1, g_count)
    g_total_acc = g_mid_acc + g_side_acc
    total_spec_energy = float(np.sum(g_total_acc[(g_freqs >= 20.0) & (g_freqs <= 20000.0)]) + 1e-18)

    spectral_bands = []
    for name, lo, hi in BANDS:
        m = (g_freqs >= lo) & (g_freqs < min(hi, sr * 0.49))
        e_tot = float(np.sum(g_total_acc[m]))
        e_mid = float(np.sum(g_mid_acc[m]))
        e_side = float(np.sum(g_side_acc[m]))
        energy_pct = 100.0 * e_tot / total_spec_energy
        rel_db = 10.0 * math.log10(max(1e-12, e_tot / total_spec_energy))
        side_mid_db = (
            10.0 * math.log10(max(1e-12, e_side) / max(1e-12, e_mid))
            if e_mid > 1e-15
            else None
        )
        spectral_bands.append(
            {
                "name": name,
                "lowHz": lo,
                "highHz": hi,
                "energyPct": round(energy_pct, 2),
                "relativeDb": round(rel_db, 2),
                "sideMidDb": round(side_mid_db, 2) if side_mid_db is not None else None,
            }
        )

    hf_mask = (g_freqs >= 10000.0) & (g_freqs <= 20000.0)
    hf_ratio_db = 10.0 * math.log10(max(1e-12, float(np.sum(g_total_acc[hf_mask])) / total_spec_energy))
    centroid_hz = float(
        np.sum(g_freqs * g_total_acc) / max(1e-18, float(np.sum(g_total_acc)))
    )

    # Frame-by-frame scan for Places to Check & time curve
    frame_times = []
    frame_rms_db = []
    frame_peak_db = []
    frame_bright = []
    frame_corr = []
    frame_width = []
    frame_band_vecs = []

    for start in range(0, max(1, n_samples - win_samples + 1), hop_samples):
        end = min(n_samples, start + win_samples)
        sl = left[start:end]
        sr_ch = right[start:end]
        sm = mono[start:end]
        ss = side[start:end]
        if len(sm) < win_samples:
            pad = win_samples - len(sm)
            sl = np.pad(sl, (0, pad))
            sr_ch = np.pad(sr_ch, (0, pad))
            sm = np.pad(sm, (0, pad))
            ss = np.pad(ss, (0, pad))

        t_center = (start + (end - start) * 0.5) / float(sr)
        rms_f = _db(math.sqrt(float(np.mean(sm * sm)) + 1e-18))
        pk_f = _db(max(float(np.max(np.abs(sl))), float(np.max(np.abs(sr_ch)))))
        den_f = math.sqrt(max(1e-18, float(np.sum(sl * sl) * np.sum(sr_ch * sr_ch))))
        corr_f = max(-1.0, min(1.0, float(np.sum(sl * sr_ch) / den_f)))

        spec = np.abs(np.fft.rfft(sm * win_hann)) ** 2
        spec_sum = float(np.sum(spec) + 1e-18)
        b_vec = np.array([float(np.sum(spec[bm])) / spec_sum for bm in band_masks], dtype=np.float64)
        bright_ratio = float(np.sum(spec[freqs >= 4000.0]) / spec_sum)
        side_e = float(np.sum(ss * ss))
        mid_e = float(np.sum(sm * sm))
        width_db = 10.0 * math.log10(max(1e-9, side_e) / max(1e-9, mid_e))

        frame_times.append(t_center)
        frame_rms_db.append(rms_f)
        frame_peak_db.append(pk_f)
        frame_bright.append(bright_ratio)
        frame_corr.append(corr_f)
        frame_width.append(width_db)
        frame_band_vecs.append(b_vec)

    if not frame_times:
        frame_times = [duration_sec * 0.5]
        frame_rms_db = [rms_db]
        frame_peak_db = [sample_peak_db]
        frame_bright = [0.1]
        frame_corr = [correlation]
        frame_width = [-6.0]
        frame_band_vecs = [np.ones(len(BANDS)) / len(BANDS)]

    # Timbre flux between consecutive frames
    flux_vals = [0.0]
    for i in range(1, len(frame_band_vecs)):
        diff = np.abs(frame_band_vecs[i] - frame_band_vecs[i - 1])
        flux_vals.append(float(np.sum(diff)))

    loud_idx = int(np.argmax(frame_rms_db))
    peak_idx = int(np.argmax(frame_peak_db))
    bright_idx = int(np.argmax(frame_bright))
    flux_idx = int(np.argmax(flux_vals))
    neg_corr_indices = [i for i, c in enumerate(frame_corr) if c < -0.05]

    places_to_check = [
        {
            "kind": "loudest",
            "label": "Loudest Section",
            "timeSec": round(frame_times[loud_idx], 2),
            "metric": f"{frame_rms_db[loud_idx]:.1f} dBFS RMS",
            "severity": "info",
        },
        {
            "kind": "peak",
            "label": "Highest Peak",
            "timeSec": round(frame_times[peak_idx], 2),
            "metric": f"{frame_peak_db[peak_idx]:.2f} dBFS",
            "severity": "warn" if frame_peak_db[peak_idx] > -0.2 else "info",
        },
        {
            "kind": "brightest",
            "label": "Brightest Passage",
            "timeSec": round(frame_times[bright_idx], 2),
            "metric": f"{frame_bright[bright_idx] * 100:.1f}% >4 kHz",
            "severity": "warn" if frame_bright[bright_idx] > 0.25 else "info",
        },
        {
            "kind": "timbre_shift",
            "label": "Largest Timbre Shift",
            "timeSec": round(frame_times[flux_idx], 2),
            "metric": f"{flux_vals[flux_idx]:.2f} spectral delta",
            "severity": "info",
        },
    ]
    if flat_peak_events > 0 and flat_peak_first_sec is not None:
        places_to_check.append(
            {
                "kind": "flat_peak",
                "label": "Clipped / Flat Peaks",
                "timeSec": round(flat_peak_first_sec, 2),
                "metric": f"{flat_peak_events} events >= -0.05 dBFS",
                "severity": "alert",
            }
        )
    if neg_corr_indices:
        worst_neg = min(neg_corr_indices, key=lambda idx: frame_corr[idx])
        places_to_check.append(
            {
                "kind": "phase_risk",
                "label": "Negative Stereo Correlation",
                "timeSec": round(frame_times[worst_neg], 2),
                "metric": f"r = {frame_corr[worst_neg]:.2f}",
                "severity": "alert",
            }
        )

    # Experimental 0-100 indices (Richness & Mastering safety)
    band_probs = np.array([b["energyPct"] / 100.0 for b in spectral_bands], dtype=np.float64)
    band_probs = np.clip(band_probs, 1e-6, 1.0)
    band_probs /= band_probs.sum()
    entropy_norm = float(-np.sum(band_probs * np.log(band_probs)) / math.log(len(BANDS)))
    flux_mean = float(np.mean(flux_vals))
    width_mean = float(np.mean(frame_width))
    richness_score = round(
        100.0
        * (
            0.35 * _clamp01(entropy_norm)
            + 0.25 * _clamp01(flux_mean / 0.28)
            + 0.20 * _clamp01((hf_ratio_db + 34.0) / 22.0)
            + 0.20 * _clamp01((width_mean + 22.0) / 18.0)
        ),
        1,
    )

    peak_safety = _clamp01(1.0 - max(0.0, true_peak_db + 0.5) / 2.5)
    clip_penalty = _clamp01(1.0 - min(1.0, flat_peak_events / 12.0))
    crest_health = _clamp01(1.0 - abs(crest_db - 10.0) / 9.0)
    phase_health = _clamp01((correlation + 0.2) / 0.85)
    mastering_score = round(
        100.0 * (0.30 * peak_safety + 0.25 * clip_penalty + 0.25 * crest_health + 0.20 * phase_health),
        1,
    )

    # Downsample time curve to 60 bins for Compare Sound charts
    bins = 60
    idx_bins = np.linspace(0, len(frame_times) - 1, bins).astype(int)
    timeline_curve = [
        {
            "tRatio": round(i / (bins - 1), 4),
            "timeSec": round(frame_times[b], 2),
            "rmsDb": round(frame_rms_db[b], 2),
            "brightPct": round(frame_bright[b] * 100.0, 2),
            "widthDb": round(frame_width[b], 2),
            "correlation": round(frame_corr[b], 3),
        }
        for i, b in enumerate(idx_bins)
    ]

    return {
        "schema": "ace-sound-analysis-v1",
        "durationSec": round(duration_sec, 2),
        "sampleRate": sr,
        "integratedLufs": round(integrated_lufs, 2),
        "lraLu": round(lra_lu, 2),
        "truePeakDbTp": round(true_peak_db, 2),
        "samplePeakDb": round(sample_peak_db, 2),
        "rmsDb": round(rms_db, 2),
        "crestDb": round(crest_db, 2),
        "correlation": round(correlation, 3),
        "centroidHz": round(centroid_hz, 1),
        "hfRatioDb": round(hf_ratio_db, 2),
        "flatPeakEvents": flat_peak_events,
        "richnessScore": richness_score,
        "masteringScore": mastering_score,
        "spectralBands": spectral_bands,
        "placesToCheck": places_to_check,
        "timelineCurve": timeline_curve,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=str, default="ffmpeg")
    args = parser.parse_args()
    report = analyze_audio(args.input, args.ffmpeg)
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
