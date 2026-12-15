"""Local CPU Demucs stem separation helper for ACE Flash Studio.

Decodes input audio via ffmpeg to a 44.1 kHz stereo float WAV, runs Demucs
on CPU (keeping RX 9070 XT VRAM free for acemusic), and writes 24-bit PCM
WAV stems via soundfile so Windows never hits torchaudio/torchcodec issues.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def emit_progress(stage: str, pct: int, message: str) -> None:
    payload = {"stage": stage, "pct": pct, "message": message}
    print(f"PROGRESS:{json.dumps(payload)}", flush=True)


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


def main() -> int:
    parser = argparse.ArgumentParser(description="Split an audio track into WAV stems using Demucs (CPU)")
    parser.add_argument("input_audio", type=Path, help="Path to source audio file")
    parser.add_argument("output_dir", type=Path, help="Directory to write stem WAV files")
    parser.add_argument(
        "--model",
        choices=("htdemucs", "htdemucs_6s"),
        default="htdemucs",
        help="Demucs model variant (4-stem htdemucs or 6-stem htdemucs_6s)",
    )
    args = parser.parse_args()

    if not args.input_audio.exists():
        raise FileNotFoundError(f"Input audio not found: {args.input_audio}")

    args.output_dir.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    emit_progress("init", 5, f"Loading Demucs ({args.model})...")
    import numpy as np
    import soundfile as sf
    import torch
    from demucs.apply import apply_model
    from demucs.pretrained import get_model

    torch.set_num_threads(max(1, min(8, (os.cpu_count() or 4))))
    model = get_model(args.model)
    model.cpu()
    model.eval()

    target_sr = int(getattr(model, "samplerate", 44100))
    target_ch = int(getattr(model, "audio_channels", 2))
    source_names = list(getattr(model, "sources", ["drums", "bass", "other", "vocals"]))

    ffmpeg_exe = find_ffmpeg()
    emit_progress("decode", 15, f"Decoding audio to {target_sr} Hz stereo WAV...")

    with tempfile.TemporaryDirectory(prefix="ace-stems-") as tmp_dir:
        decoded_wav = Path(tmp_dir) / "decoded.wav"
        cmd = [
            ffmpeg_exe,
            "-y",
            "-v",
            "error",
            "-i",
            str(args.input_audio),
            "-ar",
            str(target_sr),
            "-ac",
            str(target_ch),
            "-c:a",
            "pcm_f32le",
            str(decoded_wav),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            raise RuntimeError(f"ffmpeg decode failed: {proc.stderr.strip()}")

        audio_np, sr = sf.read(str(decoded_wav), dtype="float32", always_2d=True)
        if audio_np.size == 0:
            raise RuntimeError("Decoded audio is empty")

    # audio_np shape: [frames, channels] -> [channels, frames]
    wav = torch.from_numpy(audio_np.T.copy())
    ref = wav.mean(0)
    ref_mean = ref.mean()
    ref_std = ref.std()
    if float(ref_std) > 1e-8:
        wav_norm = (wav - ref_mean) / ref_std
    else:
        wav_norm = wav

    emit_progress("separate", 35, f"Separating {len(source_names)} stems on CPU ({args.model})...")
    with torch.no_grad():
        sources = apply_model(
            model,
            wav_norm[None],
            device="cpu",
            shifts=1,
            split=True,
            overlap=0.25,
            progress=False,
        )[0]

    if float(ref_std) > 1e-8:
        sources = sources * ref_std + ref_mean

    # Peak-prevent soft scale only if combined stems clipped slightly above 0.999
    emit_progress("write", 85, "Writing 24-bit WAV stems...")
    stem_records = []
    duration_sec = round(float(audio_np.shape[0]) / float(sr), 3)

    for idx, name in enumerate(source_names):
        stem_tensor = sources[idx].cpu().numpy()  # [channels, frames]
        stem_data = np.clip(stem_tensor.T, -0.9999, 0.9999)
        filename = f"{name}.wav"
        out_path = args.output_dir / filename
        sf.write(str(out_path), stem_data, target_sr, subtype="PCM_24")
        stem_records.append(
            {
                "name": name,
                "file": filename,
                "bytes": out_path.stat().st_size,
                "sampleRate": target_sr,
                "durationSec": duration_sec,
            }
        )

    meta = {
        "model": args.model,
        "sampleRate": target_sr,
        "durationSec": duration_sec,
        "elapsedSec": round(time.time() - t0, 2),
        "stems": stem_records,
    }
    (args.output_dir / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    emit_progress("done", 100, f"Split {len(stem_records)} stems in {meta['elapsedSec']}s")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr, flush=True)
        raise SystemExit(1)
