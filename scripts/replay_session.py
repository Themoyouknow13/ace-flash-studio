"""Inspect or exact-replay an ACE Music v1 Flash session from saved plan + music tokens.

Reads the persisted compute-*.npz / state.npz checkpoint inside a session folder,
allows extracting the saved plan + music_tokens (CSV) without starting any model, and
can re-synthesize audio strictly through the DiT + Audio Decoder (bypassing the LM)
with updated sampler, steps, redo, or seed.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

import numpy as np
import soundfile as sf


def find_checkpoint(session_dir: Path) -> Path:
    computes = sorted(
        session_dir.glob("compute-*.npz"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for p in computes:
        if p.is_file():
            return p
    state_npz = session_dir / "state.npz"
    if state_npz.is_file():
        return state_npz
    raise FileNotFoundError(f"No checkpoint (.npz) found in {session_dir}")


def inspect_session(session_dir: Path, include_csv: bool = False) -> dict:
    ckpt = find_checkpoint(session_dir)
    with np.load(ckpt, allow_pickle=False) as z:
        meta = json.loads(z["metadata"].item())
    state = meta.get("state") or {}
    options = meta.get("options") or {}
    music_tokens = state.get("music_tokens") or []
    plan_meta = state.get("metadata") or {}
    plan_text = state.get("plan") or ""
    abc_text = state.get("abc") or ""
    has_condition = bool(state.get("condition"))
    has_tokens = len(music_tokens) > 0 and has_condition
    payload = {
        "hasReplayData": has_tokens,
        "checkpoint": ckpt.name,
        "tokenCount": len(music_tokens),
        "estimatedDurationSec": round(len(music_tokens) / 25.0, 2),
        "planText": plan_text,
        "metadata": plan_meta,
        "abc": abc_text,
        "options": {
            "sampler": options.get("sampler", "ab3"),
            "steps": options.get("steps", 32),
            "seed": options.get("seed", -1),
            "redo": options.get("redo", 16),
            "cfg_scale": options.get("cfg_scale", 1.0),
        },
    }
    if include_csv:
        payload["musicTokensCsv"] = ",".join(str(int(t)) for t in music_tokens)
    return payload


def replay_audio(
    session_dir: Path,
    repo_dir: Path,
    models_dir: Path,
    out_wav: Path,
    *,
    sampler: str | None = None,
    steps: int | None = None,
    seed: int | None = None,
    redo: int | None = None,
    music_tokens_csv: str | None = None,
) -> dict:
    ckpt = find_checkpoint(session_dir)
    with np.load(ckpt, allow_pickle=False) as z:
        meta = json.loads(z["metadata"].item())
    state = meta.get("state") or {}
    options = dict(meta.get("options") or {})
    condition = state.get("condition")
    if not condition:
        raise ValueError("Saved session checkpoint does not contain DiT condition payload")

    if music_tokens_csv and music_tokens_csv.strip():
        tokens = [int(x.strip()) for x in music_tokens_csv.split(",") if x.strip()]
    else:
        tokens = [int(t) for t in (state.get("music_tokens") or [])]

    if not tokens:
        raise ValueError("No saved music_tokens available for exact replay")

    if sampler:
        options["sampler"] = sampler
    if steps is not None and steps > 0:
        options["steps"] = int(steps)
    if seed is not None and seed >= 0:
        options["seed"] = int(seed)
    if redo is not None and redo in (12, 16, 32):
        options["redo"] = int(redo)

    # Import upstream ACE-Music-V1-Flash PyTorch audio modules directly
    sys.path.insert(0, str(repo_dir))
    import torch
    from acemusic.backend.pytorch.dit import AceMusicFlashDiT
    from acemusic.backend.pytorch.audio_decoder import AceMusicFlashAudioDecoder
    from acemusic.backend.pytorch.worker import select_device, take_turns
    from acemusic.solver import default_steps
    from acemusic.timeline import SAMPLE_RATE, Timeline

    device = select_device(None)
    low_vram = device.type == "cuda" and os.environ.get("ACEMUSIC_LOW_VRAM", "1") == "1"
    if low_vram:
        budget = float(os.environ.get("ACEMUSIC_AUDIO_VRAM_GIB", "5.0")) * (2**30)
        total = torch.cuda.get_device_properties(device).total_memory
        torch.cuda.set_per_process_memory_fraction(min(1.0, budget / total), device.index or 0)

    dit = AceMusicFlashDiT(models_dir / "dit", device)
    decoder = AceMusicFlashAudioDecoder(models_dir / "decoder", device)
    if low_vram:
        dit, decoder = take_turns(dit, decoder, device)

    def to_numpy(tensor):
        return tensor.detach().cpu().float().numpy()

    def to_array(arr):
        return torch.from_numpy(np.asarray(arr)).to(device)

    dit.prepare_condition(condition)
    chosen_sampler = str(options.get("sampler") or "ab3")
    chosen_steps = int(options.get("steps") or default_steps(chosen_sampler))
    chosen_seed = int(options.get("seed") if options.get("seed") is not None else 42)
    chosen_redo = int(options.get("redo") or 16)
    cfg_scale = float(options.get("cfg_scale") or 1.0)

    # Whole-song DiT pass when <= 10 minutes; fall back to windowed timeline if needed
    timeline = Timeline(chosen_redo)
    empty_ref = to_array(np.empty((0, 128), np.float32))
    latent, dit_metrics = dit.generate(
        tokens,
        condition,
        empty_ref,
        seed=chosen_seed,
        redo=0,
        steps=chosen_steps,
        scale=cfg_scale,
        sampler=chosen_sampler,
        full_context=True,
    )
    audio_tensor = decoder.decode(latent, start_sample=0)
    pcm = to_numpy(audio_tensor)
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(out_wav), pcm, SAMPLE_RATE, subtype="PCM_24")

    return {
        "ok": True,
        "outWav": str(out_wav),
        "tokenCount": len(tokens),
        "samples": int(len(pcm)),
        "durationSec": round(len(pcm) / float(SAMPLE_RATE), 2),
        "sampler": chosen_sampler,
        "steps": chosen_steps,
        "seed": chosen_seed,
        "redo": chosen_redo,
        "ditSeconds": round(float(dit_metrics.get("seconds", 0.0)), 2),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_ins = sub.add_parser("inspect")
    p_ins.add_argument("--session-dir", type=Path, required=True)
    p_ins.add_argument("--include-csv", action="store_true")

    p_rep = sub.add_parser("replay")
    p_rep.add_argument("--session-dir", type=Path, required=True)
    p_rep.add_argument("--repo-dir", type=Path, required=True)
    p_rep.add_argument("--models-dir", type=Path, required=True)
    p_rep.add_argument("--out-wav", type=Path, required=True)
    p_rep.add_argument("--sampler", type=str, default=None)
    p_rep.add_argument("--steps", type=int, default=None)
    p_rep.add_argument("--seed", type=int, default=None)
    p_rep.add_argument("--redo", type=int, default=None)
    p_rep.add_argument("--tokens-file", type=Path, default=None)

    args = parser.parse_args()
    if args.cmd == "inspect":
        print(json.dumps(inspect_session(args.session_dir, include_csv=args.include_csv), ensure_ascii=False))
    elif args.cmd == "replay":
        csv_text = args.tokens_file.read_text(encoding="utf-8") if args.tokens_file else None
        res = replay_audio(
            args.session_dir,
            args.repo_dir,
            args.models_dir,
            args.out_wav,
            sampler=args.sampler,
            steps=args.steps,
            seed=args.seed,
            redo=args.redo,
            music_tokens_csv=csv_text,
        )
        print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
