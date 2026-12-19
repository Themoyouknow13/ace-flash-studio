"""Spotify Basic Pitch (ONNX) audio/stem-to-MIDI converter for ACE Flash Studio.

Supports either a single WAV/FLAC/MP3 file (--input / --output) or batch-converting
a directory of Demucs stems (--stems-dir / --out-dir), writing Format 1 MIDI files
at 480 PPQ aligned to an optional real-world Essentia/SheetSage2 tempo map JSON.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import struct
import sys
from pathlib import Path
from typing import Any


# Per-stem frequency & threshold tuning (drums intentionally skipped: Basic Pitch is melodic/harmonic)
STEM_PRESETS: dict[str, dict[str, Any]] = {
    "bass": {
        "onset_threshold": 0.55,
        "frame_threshold": 0.35,
        "minimum_note_length": 70.0,
        "minimum_frequency": 32.7,   # C1
        "maximum_frequency": 329.6,  # E4
    },
    "vocals": {
        "onset_threshold": 0.52,
        "frame_threshold": 0.32,
        "minimum_note_length": 60.0,
        "minimum_frequency": 73.4,   # D2
        "maximum_frequency": 1046.5, # C6
    },
    "piano": {
        "onset_threshold": 0.50,
        "frame_threshold": 0.30,
        "minimum_note_length": 58.0,
        "minimum_frequency": 32.7,
        "maximum_frequency": 2093.0,
    },
    "guitar": {
        "onset_threshold": 0.50,
        "frame_threshold": 0.30,
        "minimum_note_length": 58.0,
        "minimum_frequency": 73.4,
        "maximum_frequency": 1396.9,
    },
    "other": {
        "onset_threshold": 0.50,
        "frame_threshold": 0.32,
        "minimum_note_length": 58.0,
        "minimum_frequency": 32.7,
        "maximum_frequency": 2093.0,
    },
    "fullmix": {
        "onset_threshold": 0.55,
        "frame_threshold": 0.35,
        "minimum_note_length": 65.0,
        "minimum_frequency": 32.7,
        "maximum_frequency": 2093.0,
    },
}


def _classify_stem(filename: str) -> str | None:
    stem = Path(filename).stem.lower()
    if "drum" in stem:
        return None
    if "bass" in stem:
        return "bass"
    if "vocal" in stem:
        return "vocals"
    if "piano" in stem or "keys" in stem:
        return "piano"
    if "guitar" in stem:
        return "guitar"
    if "instrumental" in stem or "fullmix" in stem or "full_mix" in stem:
        return "fullmix"
    if "other" in stem:
        return "other"
    return "other"


def _vlq(value: int) -> bytes:
    v = max(0, int(value))
    out = [v & 0x7F]
    v >>= 7
    while v > 0:
        out.insert(0, (v & 0x7F) | 0x80)
        v >>= 7
    return bytes(out)


def _meta_text(meta_type: int, text: str) -> bytes:
    b = text.encode("utf-8", errors="replace")
    return bytes([0xFF, meta_type & 0xFF]) + _vlq(len(b)) + b


def _set_tempo(us_per_quarter: int) -> bytes:
    u = max(200_000, min(1_500_000, int(round(us_per_quarter))))
    return bytes([0xFF, 0x51, 0x03, (u >> 16) & 0xFF, (u >> 8) & 0xFF, u & 0xFF])


def _time_sig(meter_num: int, meter_den: int) -> bytes:
    num = max(1, min(32, int(round(meter_num or 4))))
    den = max(1, int(round(meter_den or 4)))
    den_pow = max(0, min(8, int(round(math.log2(den)))))
    return bytes([0xFF, 0x58, 0x04, num & 0xFF, den_pow & 0xFF, 24, 8])


def _chunk(tag: bytes, payload: bytes) -> bytes:
    return tag + struct.pack(">I", len(payload)) + payload


def build_tempo_segments(
    beat_times_sec: list[float],
    ppq: int,
    fallback_bpm: float = 120.0,
    meter_den: int = 4,
) -> list[tuple[float, int, int]]:
    """Returns list of (start_sec, start_tick, us_per_quarter)."""
    safe_bpm = fallback_bpm if (math.isfinite(fallback_bpm) and fallback_bpm > 0) else 120.0
    fallback_us = max(200_000, min(1_500_000, int(round(60_000_000.0 / safe_bpm))))
    beat_q_frac = 4.0 / max(1, int(meter_den or 4))

    clean = sorted(t for t in beat_times_sec if math.isfinite(t) and t >= 0.0)
    dedup: list[float] = []
    for t in clean:
        if not dedup or (t - dedup[-1]) > 0.08:
            dedup.append(t)

    if len(dedup) < 2:
        return [(0.0, 0, fallback_us)]

    dts = [dedup[i] - dedup[i - 1] for i in range(1, len(dedup)) if 0.08 < (dedup[i] - dedup[i - 1]) < 4.0]
    if not dts:
        return [(0.0, 0, fallback_us)]
    sorted_dts = sorted(dts)
    median_dt = sorted_dts[len(sorted_dts) // 2]
    median_us = max(200_000, min(1_500_000, int(round((median_dt * 1_000_000.0) / beat_q_frac))))

    raw_pts: list[tuple[float, int]] = []
    if dedup[0] > 0.005:
        raw_pts.append((0.0, median_us))

    for i in range(len(dedup) - 1):
        dt = dedup[i + 1] - dedup[i]
        us = max(200_000, min(1_500_000, int(round((dt * 1_000_000.0) / beat_q_frac))))
        if not raw_pts or abs(us - raw_pts[-1][1]) >= 1500:
            raw_pts.append((dedup[i], us))

    if not raw_pts:
        return [(0.0, 0, median_us)]

    segs: list[tuple[float, int, int]] = []
    cur_tick = 0.0
    for idx, (s_sec, us) in enumerate(raw_pts):
        if idx == 0:
            segs.append((0.0, 0, us))
            continue
        prev_sec, _, prev_us = segs[-1]
        cur_tick += max(0.0, s_sec - prev_sec) * 1_000_000.0 * ppq / prev_us
        segs.append((s_sec, int(round(cur_tick)), us))
    return segs


def sec_to_tick(sec: float, segs: list[tuple[float, int, int]], ppq: int) -> int:
    t = max(0.0, float(sec))
    seg = segs[0]
    for cand in segs[1:]:
        if cand[0] <= t:
            seg = cand
        else:
            break
    s_sec, s_tick, us = seg
    return max(0, int(round(s_tick + max(0.0, t - s_sec) * 1_000_000.0 * ppq / us)))


def write_format1_midi(
    output_path: Path,
    track_name: str,
    note_events: list[tuple[float, float, int, int]],
    beat_times_sec: list[float],
    fallback_bpm: float = 120.0,
    meter_num: int = 4,
    meter_den: int = 4,
    offset_ms: float = 0.0,
    channel: int = 0,
    ppq: int = 480,
) -> int:
    """Writes a single-instrument Format 1 MIDI aligned to the supplied piecewise tempo map."""
    shift = float(offset_ms) / 1000.0
    shifted_beats = [t + shift for t in beat_times_sec if t + shift >= 0.0]
    segs = build_tempo_segments(shifted_beats, ppq, fallback_bpm, meter_den)

    # Track 0: tempo + time sig
    meta_evs: list[tuple[int, int, bytes]] = [
        (0, 0, _meta_text(0x03, f"{track_name} (Tempo)")),
        (0, 1, _time_sig(meter_num, meter_den)),
    ]
    for _, s_tick, us in segs:
        meta_evs.append((s_tick, 2, _set_tempo(us)))
    meta_evs.sort(key=lambda x: (x[0], x[1]))

    t0 = bytearray()
    prev = 0
    for tick, _, data in meta_evs:
        t0.extend(_vlq(max(0, tick - prev)))
        t0.extend(data)
        prev = tick
    t0.extend(b"\x00\xFF\x2F\x00")

    # Track 1: notes (skip channel 9 = GM drums)
    ch = channel if channel != 9 else 10
    evs: list[tuple[int, int, bytes]] = [(0, 0, _meta_text(0x03, track_name))]
    written = 0
    for start_s, end_s, pitch, vel in note_events:
        s = float(start_s) + shift
        e = float(end_s) + shift
        if e <= 0.0:
            continue
        st = sec_to_tick(max(0.0, s), segs, ppq)
        et = max(st + 15, sec_to_tick(max(0.0, e), segs, ppq))
        p = max(0, min(127, int(round(pitch))))
        v = max(1, min(127, int(round(vel))))
        evs.append((st, 2, bytes([0x90 | (ch & 0x0F), p, v])))
        evs.append((et, 1, bytes([0x80 | (ch & 0x0F), p, 0])))
        written += 1
    evs.sort(key=lambda x: (x[0], x[1]))

    t1 = bytearray()
    prev = 0
    for tick, _, data in evs:
        t1.extend(_vlq(max(0, tick - prev)))
        t1.extend(data)
        prev = tick
    t1.extend(b"\x00\xFF\x2F\x00")

    header = _chunk(b"MThd", struct.pack(">HHH", 1, 2, ppq))
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(header + _chunk(b"MTrk", bytes(t0)) + _chunk(b"MTrk", bytes(t1)))
    return written


def _transcribe_one(
    audio_path: Path,
    out_midi: Path,
    preset_key: str,
    model,
    beat_times_sec: list[float],
    fallback_bpm: float,
    meter_num: int,
    meter_den: int,
    offset_ms: float,
    channel: int,
) -> dict[str, Any]:
    from basic_pitch.inference import predict

    cfg = STEM_PRESETS.get(preset_key, STEM_PRESETS["other"])
    _, _, note_events_raw = predict(
        str(audio_path),
        model,
        onset_threshold=cfg["onset_threshold"],
        frame_threshold=cfg["frame_threshold"],
        minimum_note_length=cfg["minimum_note_length"],
        minimum_frequency=cfg["minimum_frequency"],
        maximum_frequency=cfg["maximum_frequency"],
        midi_tempo=fallback_bpm if fallback_bpm > 0 else 120.0,
    )
    # note_events_raw items: (start_time_s, end_time_s, pitch_midi, amplitude_0_1, pitch_bends)
    notes: list[tuple[float, float, int, int]] = []
    for ev in note_events_raw:
        start_s = float(ev[0])
        end_s = float(ev[1])
        pitch = int(ev[2])
        amp = float(ev[3])
        vel = max(18, min(127, int(round(amp * 115.0 + 12.0))))
        notes.append((start_s, end_s, pitch, vel))

    count = write_format1_midi(
        out_midi,
        track_name=out_midi.stem,
        note_events=notes,
        beat_times_sec=beat_times_sec,
        fallback_bpm=fallback_bpm,
        meter_num=meter_num,
        meter_den=meter_den,
        offset_ms=offset_ms,
        channel=channel,
    )
    return {
        "input": str(audio_path),
        "output": str(out_midi),
        "preset": preset_key,
        "notes": count,
    }


def _load_onnx_model():
    from basic_pitch import ICASSP_2022_MODEL_PATH
    from basic_pitch.inference import Model

    model_path = Path(str(ICASSP_2022_MODEL_PATH))
    # Prefer nmp.onnx if ICASSP_2022_MODEL_PATH points to a SavedModel directory
    if model_path.is_dir():
        onnx_candidate = model_path.parent / "nmp.onnx"
        if onnx_candidate.is_file():
            model_path = onnx_candidate
    elif model_path.suffix.lower() != ".onnx":
        onnx_candidate = model_path.with_suffix(".onnx")
        if onnx_candidate.is_file():
            model_path = onnx_candidate
    return Model(str(model_path)), str(model_path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, help="Single audio file to transcribe")
    parser.add_argument("--output", type=Path, help="Output .mid path for --input")
    parser.add_argument("--stems-dir", type=Path, help="Directory of Demucs stems to batch convert")
    parser.add_argument("--out-dir", type=Path, help="Output directory for stem .mid files")
    parser.add_argument("--tempo-json", type=Path, help="Optional JSON from essentia_tempo_map.py")
    parser.add_argument("--preset", type=str, default="", help="Override preset for --input")
    parser.add_argument("--fallback-bpm", type=float, default=120.0)
    parser.add_argument("--meter-num", type=int, default=4)
    parser.add_argument("--meter-den", type=int, default=4)
    parser.add_argument("--offset-ms", type=float, default=0.0)
    args = parser.parse_args()

    beat_times: list[float] = []
    fallback_bpm = float(args.fallback_bpm or 120.0)
    if args.tempo_json and args.tempo_json.is_file():
        tdata = json.loads(args.tempo_json.read_text(encoding="utf-8"))
        raw_beats = tdata.get("beats") or []
        beat_times = [float(b) for b in raw_beats if isinstance(b, (int, float))]
        if isinstance(tdata.get("bpm"), (int, float)) and tdata["bpm"] > 0:
            fallback_bpm = float(tdata["bpm"])

    # Silence harmless TF-absence logs on stdout
    os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
    model, model_path = _load_onnx_model()

    results: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []

    if args.input:
        out_path = args.output or args.input.with_suffix(".mid")
        preset = args.preset or (_classify_stem(args.input.name) or "fullmix")
        results.append(
            _transcribe_one(
                args.input,
                out_path,
                preset,
                model,
                beat_times,
                fallback_bpm,
                args.meter_num,
                args.meter_den,
                args.offset_ms,
                channel=0,
            )
        )
    elif args.stems_dir:
        out_dir = args.out_dir or (args.stems_dir.parent / "Midi")
        out_dir.mkdir(parents=True, exist_ok=True)
        audio_files = sorted(
            p for p in args.stems_dir.iterdir()
            if p.is_file() and p.suffix.lower() in (".wav", ".flac", ".mp3")
        )
        ch = 0
        for fp in audio_files:
            # Skip already-combined rescued_mix.wav to avoid duplicate work if stems exist
            if "rescued_mix" in fp.stem.lower():
                skipped.append({"file": fp.name, "reason": "combined mix (redundant with stems)"})
                continue
            preset = _classify_stem(fp.name)
            if preset is None:
                skipped.append({"file": fp.name, "reason": "drums (use Cubase Hitpoints -> Create MIDI Notes)"})
                continue
            clean_name = re.sub(r"[^a-zA-Z0-9._-]+", "_", fp.stem).strip("_")
            out_mid = out_dir / f"{clean_name}.mid"
            results.append(
                _transcribe_one(
                    fp,
                    out_mid,
                    preset,
                    model,
                    beat_times,
                    fallback_bpm,
                    args.meter_num,
                    args.meter_den,
                    args.offset_ms,
                    channel=ch,
                )
            )
            ch = (ch + 1) % 16
            if ch == 9:
                ch = 10
    else:
        parser.error("Provide either --input or --stems-dir")

    print(
        json.dumps(
            {
                "ok": True,
                "model": model_path,
                "bpm": round(fallback_bpm, 2),
                "beatsUsed": len(beat_times),
                "files": results,
                "skipped": skipped,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
