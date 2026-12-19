"""Studio wrapper for SheetSage2 that retains real-world timed note/chord/beat events alongside ABC."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path


def device_name(torch):
    if torch.cuda.is_available():
        return "cuda"
    if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def audio_seconds(path: Path) -> float:
    try:
        import torchaudio

        info = torchaudio.info(str(path), backend="ffmpeg")
        return info.num_frames / info.sample_rate
    except Exception:
        probe = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
            capture_output=True,
            text=True,
        )
        return float(probe.stdout.strip())


def _parse_lab_rows(path: Path) -> list[list[str]]:
    if not path.is_file():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        s = line.strip()
        if not s:
            continue
        rows.append(s.split("\t"))
    return rows


def extract_timed_events(out_dir: Path) -> dict:
    notes = []
    for row in _parse_lab_rows(out_dir / "melody_full.lab"):
        if len(row) >= 4:
            try:
                notes.append(
                    {
                        "startSec": round(float(row[0]), 4),
                        "endSec": round(float(row[1]), 4),
                        "midi": int(float(row[2])),
                        "track": int(float(row[3])),
                    }
                )
            except Exception:
                pass

    chords = []
    for row in _parse_lab_rows(out_dir / "chord.lab"):
        if len(row) >= 3:
            try:
                chords.append(
                    {
                        "startSec": round(float(row[0]), 4),
                        "endSec": round(float(row[1]), 4),
                        "label": row[2],
                    }
                )
            except Exception:
                pass

    beats = []
    for row in _parse_lab_rows(out_dir / "beat.lab"):
        if len(row) >= 4:
            try:
                beats.append(
                    {
                        "timeSec": round(float(row[0]), 4),
                        "beat": int(float(row[1])),
                        "meterNum": int(float(row[2])),
                        "meterDen": int(float(row[3])),
                    }
                )
            except Exception:
                pass

    structures = []
    for row in _parse_lab_rows(out_dir / "structure.lab"):
        if len(row) >= 3:
            try:
                structures.append(
                    {
                        "startSec": round(float(row[0]), 4),
                        "endSec": round(float(row[1]), 4),
                        "label": row[2],
                    }
                )
            except Exception:
                pass

    return {"notes": notes, "chords": chords, "beats": beats, "structures": structures}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--audio", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--melody-only", action="store_true")
    parser.add_argument("--preset", choices=("default", "paper"), default="default")
    parser.add_argument("--result", type=Path, required=True)
    args = parser.parse_args()

    model_dir = args.root / "SheetSage2"
    encoder_dir = args.root / "MERT-v2-FullSong"

    import torch
    from transformers import AutoModel

    device = device_name(torch)
    started = time.perf_counter()
    extra = {"base_model_path": str(encoder_dir)} if (encoder_dir / "model.safetensors").is_file() else {}
    model = AutoModel.from_pretrained(str(model_dir), trust_remote_code=True, **extra).eval().to(device)
    loaded = time.perf_counter()
    output = model.transcribe(
        str(args.audio),
        output_dir=str(args.out),
        melody_only=args.melody_only,
        preset=args.preset,
    )
    timed = extract_timed_events(args.out)
    result = {
        "abc": output.get("abc") or "",
        "abc_error": output.get("abc_error"),
        "warnings": output.get("warnings") or [],
        "timedEvents": timed,
        "device": device,
        "seconds": audio_seconds(args.audio),
        "load_seconds": round(loaded - started, 1),
        "transcribe_seconds": round(time.perf_counter() - loaded, 1),
    }
    args.result.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
