"""Extracts real-world BPM, beat timestamps, key, and EBU R128 loudness via Essentia (WSL2)."""

from __future__ import annotations

import argparse
import json
import math
import numpy as np
import essentia.standard as es


def analyze(input_path: str) -> dict:
    # Native sample rate for accurate EBU R128 loudness + metadata
    stereo, sr, channels, _md5, bitrate, codec = es.AudioLoader(filename=input_path)()
    duration_s = float(stereo.shape[0]) / float(sr) if sr > 0 else 0.0
    _, _, integrated_lufs, lra_lu = es.LoudnessEBUR128(sampleRate=sr)(stereo)

    peak_lin = float(np.max(np.abs(stereo))) if stereo.size else 0.0
    peak_dbfs = 20.0 * math.log10(max(peak_lin, 1e-12))

    # Mono 44.1 kHz for rhythm & key extraction
    audio = es.MonoLoader(filename=input_path, sampleRate=44100)()
    bpm, beats, beats_conf, _, beat_intervals = es.RhythmExtractor2013(method="multifeature")(audio)
    key_edma, scale_edma, str_edma = es.KeyExtractor(profileType="edma")(audio)
    key_krum, scale_krum, str_krum = es.KeyExtractor(profileType="krumhansl")(audio)

    med_bi_bpm = float(60.0 / np.median(beat_intervals)) if len(beat_intervals) > 0 else float(bpm)
    jitter_ms = float(np.std(beat_intervals) * 1000.0) if len(beat_intervals) > 0 else 0.0

    return {
        "ok": True,
        "codec": str(codec),
        "sampleRate": int(sr),
        "channels": int(channels),
        "bitrate": int(bitrate),
        "durationSec": round(duration_s, 3),
        "bpm": round(float(bpm), 2),
        "medianIntervalBpm": round(med_bi_bpm, 2),
        "beatJitterMs": round(jitter_ms, 1),
        "beatsConfidence": round(float(beats_conf), 3),
        "beats": [round(float(t), 4) for t in beats],
        "key": f"{key_edma} {scale_edma}",
        "keyStrength": round(float(str_edma), 3),
        "keyKrumhansl": f"{key_krum} {scale_krum}",
        "keyKrumhanslStrength": round(float(str_krum), 3),
        "integratedLufs": round(float(integrated_lufs), 2),
        "lraLu": round(float(lra_lu), 2),
        "samplePeakDbfs": round(peak_dbfs, 2),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="Audio file path reachable from WSL")
    args = parser.parse_args()
    print(json.dumps(analyze(args.input), ensure_ascii=False))


if __name__ == "__main__":
    main()
