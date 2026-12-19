"""Reference-track mastering using matchering 2.0.6 + pre/post LUFS diagnostics."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import tempfile
from pathlib import Path

import matchering as mg


def _ebur128(path: Path, ffmpeg_exe: str) -> dict[str, float]:
    cmd = [
        ffmpeg_exe,
        "-nostats",
        "-i",
        str(path),
        "-filter_complex",
        "ebur128=peak=true",
        "-f",
        "null",
        os.devnull,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    integrated = -70.0
    true_peak = -70.0
    for line in (proc.stderr or "").splitlines():
        s = line.strip()
        if s.startswith("I:") and "LUFS" in s:
            try:
                integrated = float(s.split()[1])
            except Exception:
                pass
        elif s.startswith("Peak:") and "dBFS" in s:
            try:
                true_peak = float(s.split()[1])
            except Exception:
                pass
    return {"integratedLufs": round(integrated, 2), "truePeakDbTp": round(true_peak, 2)}


def run_matchering(
    target_path: Path,
    reference_path: Path,
    out_wav: Path,
    out_flac: Path | None = None,
    ffmpeg_exe: str = "ffmpeg",
) -> dict:
    before = _ebur128(target_path, ffmpeg_exe)
    ref_stats = _ebur128(reference_path, ffmpeg_exe)
    out_wav.parent.mkdir(parents=True, exist_ok=True)

    # Ensure ffmpeg-decoded 48 kHz WAV inputs so matchering never chokes on MP3/odd formats
    with tempfile.TemporaryDirectory(prefix="ace-mg-") as tmp:
        tmp_dir = Path(tmp)
        t_wav = tmp_dir / "target.wav"
        r_wav = tmp_dir / "reference.wav"
        for src, dst in ((target_path, t_wav), (reference_path, r_wav)):
            proc = subprocess.run(
                [ffmpeg_exe, "-y", "-v", "error", "-i", str(src), "-ac", "2", "-ar", "44100", "-c:a", "pcm_f32le", str(dst)],
                capture_output=True,
                text=True,
            )
            if proc.returncode != 0:
                raise RuntimeError(proc.stderr.strip() or f"ffmpeg decode failed for {src.name}")

        mg.process(
            target=str(t_wav),
            reference=str(r_wav),
            results=[mg.pcm24(str(out_wav))],
        )

    if out_flac is not None:
        proc = subprocess.run(
            [
                ffmpeg_exe,
                "-y",
                "-v",
                "error",
                "-i",
                str(out_wav),
                "-c:a",
                "flac",
                "-sample_fmt",
                "s32",
                "-bits_per_raw_sample",
                "24",
                "-compression_level",
                "8",
                str(out_flac),
            ],
            capture_output=True,
            text=True,
        )
        if proc.returncode != 0:
            raise RuntimeError(proc.stderr.strip() or "ffmpeg flac conversion failed")

    after = _ebur128(out_wav, ffmpeg_exe)
    return {
        "ok": True,
        "outWav": str(out_wav),
        "outFlac": str(out_flac) if out_flac else None,
        "before": before,
        "reference": ref_stats,
        "after": after,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--out-wav", type=Path, required=True)
    parser.add_argument("--out-flac", type=Path, default=None)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    args = parser.parse_args()

    res = run_matchering(
        args.target,
        args.reference,
        args.out_wav,
        out_flac=args.out_flac,
        ffmpeg_exe=args.ffmpeg,
    )
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
