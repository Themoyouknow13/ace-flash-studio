"""Zero-shot F0-conditioned singing voice conversion worker built over Plachta/Seed-VC.

Uses soundfile + SciPy/torchaudio tensor ops only (never torchaudio disk I/O),
pins HF caches inside the vocal-rescue models folder, bypasses dac/audiotools and
unused matplotlib imports safely, and stages VRAM across Whisper -> RMVPE/CAMPPlus
-> DiT/BigVGAN v2 so RX 9070 XT stays within headroom alongside acemusic.exe.
"""

from __future__ import annotations

import gc
import os
import sys
import types
from pathlib import Path
from typing import Callable

import numpy as np
import torch


def _patch_torch_load() -> None:
    _orig_load = torch.load

    def _compat_load(*args, **kwargs):
        if "weights_only" not in kwargs:
            kwargs["weights_only"] = False
        return _orig_load(*args, **kwargs)

    torch.load = _compat_load


def _ensure_compat_shims() -> None:
    """Pre-registers lightweight dac namespace shells & optional matplotlib stubs.

    Seed-VC only needs `dac.nn.quantize.VectorQuantize`, whereas `dac/__init__.py`
    imports `audiotools` (which pins incompatible older protobuf versions).
    Pre-registering `dac` and `dac.nn` package shells skips `dac/__init__.py` cleanly.
    """
    site_dac = Path(sys.prefix) / "Lib" / "site-packages" / "dac"
    if site_dac.exists():
        for mod_name, mod_path in [("dac", site_dac), ("dac.nn", site_dac / "nn")]:
            if mod_name not in sys.modules:
                pkg = types.ModuleType(mod_name)
                pkg.__path__ = [str(mod_path)]
                pkg.__package__ = mod_name
                sys.modules[mod_name] = pkg

    try:
        import matplotlib  # noqa: F401
    except ImportError:
        for mod_name in ("matplotlib", "matplotlib.pylab"):
            if mod_name not in sys.modules:
                stub = types.ModuleType(mod_name)
                stub.use = lambda *args, **kwargs: None  # type: ignore[attr-defined]
                sys.modules[mod_name] = stub


def _crossfade(chunk1: np.ndarray, chunk2: np.ndarray, overlap: int) -> np.ndarray:
    fade_out = np.cos(np.linspace(0, np.pi / 2, overlap, dtype=np.float32)) ** 2
    fade_in = np.cos(np.linspace(np.pi / 2, 0, overlap, dtype=np.float32)) ** 2
    if len(chunk2) < overlap:
        n = len(chunk2)
        chunk2[:n] = chunk2[:n] * fade_in[:n] + chunk1[-n:] * fade_out[:n]
    else:
        chunk2[:overlap] = chunk2[:overlap] * fade_in + chunk1[-overlap:] * fade_out
    return chunk2


def _clear_mem(dev: torch.device) -> None:
    gc.collect()
    if dev.type == "cuda":
        torch.cuda.empty_cache()


@torch.inference_mode()
def run_seedvc_singing(
    source_wav_44k_mono: np.ndarray,
    ref_wav_44k_mono: np.ndarray,
    seedvc_dir: Path,
    hf_cache_dir: Path,
    device: str = "cuda",
    diffusion_steps: int = 35,
    semi_tone_shift: int = 0,
    auto_f0_adjust: bool = False,
    inference_cfg_rate: float = 0.7,
    on_progress: Callable[[int, int, str], None] | None = None,
) -> np.ndarray:
    """Converts clean mono 44.1 kHz singing vocals to match target reference voice timbre."""
    _patch_torch_load()
    _ensure_compat_shims()

    os.environ["HF_HOME"] = str(hf_cache_dir)
    os.environ["HF_HUB_CACHE"] = str(hf_cache_dir)

    seedvc_str = str(seedvc_dir)
    if seedvc_str not in sys.path:
        sys.path.insert(0, seedvc_str)

    import torchaudio
    import yaml
    from huggingface_hub import hf_hub_download
    from modules.audio import mel_spectrogram
    from modules.bigvgan import bigvgan
    from modules.campplus.DTDNN import CAMPPlus
    from modules.commons import build_model, load_checkpoint, recursive_munch
    from modules.rmvpe import RMVPE
    from transformers import AutoFeatureExtractor, WhisperModel

    dev = torch.device(device)
    use_fp16 = dev.type == "cuda"

    model = None
    bigvgan_model = None
    whisper_model = None
    whisper_feature_extractor = None
    f0_extractor = None
    campplus_model = None

    try:
        cache_str = str(hf_cache_dir)
        dit_checkpoint_path = hf_hub_download(
            "Plachta/Seed-VC",
            "DiT_seed_v2_uvit_whisper_base_f0_44k_bigvgan_pruned_ft_ema_v2.pth",
            cache_dir=cache_str,
        )
        dit_config_path = hf_hub_download(
            "Plachta/Seed-VC",
            "config_dit_mel_seed_uvit_whisper_base_f0_44k.yml",
            cache_dir=cache_str,
        )
        rmvpe_path = hf_hub_download("lj1995/VoiceConversionWebUI", "rmvpe.pt", cache_dir=cache_str)
        campplus_ckpt_path = hf_hub_download("funasr/campplus", "campplus_cn_common.bin", cache_dir=cache_str)

        config = yaml.safe_load(Path(dit_config_path).read_text(encoding="utf-8"))
        model_params = recursive_munch(config["model_params"])
        model_params.dit_type = "DiT"

        sr = 44100
        hop_length = 512
        mel_fn_args = {
            "n_fft": config["preprocess_params"]["spect_params"]["n_fft"],
            "win_size": config["preprocess_params"]["spect_params"]["win_length"],
            "hop_size": config["preprocess_params"]["spect_params"]["hop_length"],
            "num_mels": config["preprocess_params"]["spect_params"]["n_mels"],
            "sampling_rate": sr,
            "fmin": config["preprocess_params"]["spect_params"].get("fmin", 0),
            "fmax": None if config["preprocess_params"]["spect_params"].get("fmax", "None") == "None" else 8000,
            "center": False,
        }

        max_context_window = sr // hop_length * 30
        overlap_frame_len = 16
        overlap_wave_len = overlap_frame_len * hop_length

        src_np = np.asarray(source_wav_44k_mono, dtype=np.float32)
        ref_np = np.asarray(ref_wav_44k_mono, dtype=np.float32)[: sr * 20]

        source_audio = torch.from_numpy(src_np).unsqueeze(0).to(dev)
        ref_audio = torch.from_numpy(ref_np).unsqueeze(0).to(dev)
        converted_waves_16k = torchaudio.functional.resample(source_audio, sr, 16000)
        ori_waves_16k = torchaudio.functional.resample(ref_audio, sr, 16000)

        # Stage A: Whisper singing semantic tokens (unload afterward to keep VRAM low)
        if on_progress:
            on_progress(1, 5, "Stage A: Extracting Whisper singing content tokens...")
        whisper_name = model_params.speech_tokenizer.name
        whisper_dtype = torch.float16 if use_fp16 else torch.float32
        whisper_model = WhisperModel.from_pretrained(
            whisper_name,
            cache_dir=cache_str,
            dtype=whisper_dtype,
        ).to(dev)
        del whisper_model.decoder
        whisper_feature_extractor = AutoFeatureExtractor.from_pretrained(whisper_name, cache_dir=cache_str)

        def semantic_fn(waves_16k: torch.Tensor) -> torch.Tensor:
            ori_inputs = whisper_feature_extractor(
                [waves_16k.squeeze(0).cpu().numpy()],
                sampling_rate=16000,
                return_tensors="pt",
                return_attention_mask=True,
            )
            ori_input_features = whisper_model._mask_input_features(
                ori_inputs.input_features,
                attention_mask=ori_inputs.attention_mask,
            ).to(dev)
            ori_outputs = whisper_model.encoder(
                ori_input_features.to(whisper_model.encoder.dtype),
                head_mask=None,
                output_attentions=False,
                output_hidden_states=False,
                return_dict=True,
            )
            s_ori = ori_outputs.last_hidden_state.to(torch.float32)
            return s_ori[:, : waves_16k.size(-1) // 320 + 1]

        if converted_waves_16k.size(-1) <= 16000 * 30:
            S_alt = semantic_fn(converted_waves_16k)
        else:
            overlapping_time = 5
            S_alt_list = []
            buffer = None
            traversed_time = 0
            while traversed_time < converted_waves_16k.size(-1):
                if buffer is None:
                    chunk = converted_waves_16k[:, traversed_time : traversed_time + 16000 * 30]
                else:
                    chunk = torch.cat(
                        [
                            buffer,
                            converted_waves_16k[
                                :, traversed_time : traversed_time + 16000 * (30 - overlapping_time)
                            ],
                        ],
                        dim=-1,
                    )
                S_part = semantic_fn(chunk)
                S_alt_list.append(S_part if traversed_time == 0 else S_part[:, 50 * overlapping_time :])
                buffer = chunk[:, -16000 * overlapping_time :]
                traversed_time += 30 * 16000 if traversed_time == 0 else chunk.size(-1) - 16000 * overlapping_time
            S_alt = torch.cat(S_alt_list, dim=1)

        S_ori = semantic_fn(ori_waves_16k)
        del whisper_model, whisper_feature_extractor
        whisper_model = None
        whisper_feature_extractor = None
        _clear_mem(dev)

        # Stage B: RMVPE pitch contour + CAMPPlus vocal timbre embedding
        if on_progress:
            on_progress(2, 5, "Stage B: Extracting RMVPE pitch contour & CAMPPlus vocal timbre...")
        f0_extractor = RMVPE(rmvpe_path, is_half=False, device=dev)
        f0_fn = f0_extractor.infer_from_audio

        campplus_model = CAMPPlus(feat_dim=80, embedding_size=192)
        campplus_model.load_state_dict(torch.load(campplus_ckpt_path, map_location="cpu"))
        campplus_model.eval().to(dev)

        feat2 = torchaudio.compliance.kaldi.fbank(
            ori_waves_16k, num_mel_bins=80, dither=0, sample_frequency=16000
        )
        feat2 = feat2 - feat2.mean(dim=0, keepdim=True)
        style2 = campplus_model(feat2.unsqueeze(0))

        F0_ori = torch.from_numpy(f0_fn(ori_waves_16k[0], thred=0.03)).to(dev)[None]
        F0_alt = torch.from_numpy(f0_fn(converted_waves_16k[0], thred=0.03)).to(dev)[None]

        voiced_ori = F0_ori[F0_ori > 1]
        voiced_alt = F0_alt[F0_alt > 1]
        log_f0_alt = torch.log(F0_alt + 1e-5)
        shifted_log_f0_alt = log_f0_alt.clone()
        if auto_f0_adjust and voiced_ori.numel() > 0 and voiced_alt.numel() > 0:
            med_ori = torch.median(torch.log(voiced_ori + 1e-5))
            med_alt = torch.median(torch.log(voiced_alt + 1e-5))
            shifted_log_f0_alt[F0_alt > 1] = log_f0_alt[F0_alt > 1] - med_alt + med_ori
        shifted_f0_alt = torch.exp(shifted_log_f0_alt)
        if semi_tone_shift != 0:
            shifted_f0_alt[F0_alt > 1] = shifted_f0_alt[F0_alt > 1] * (2.0 ** (semi_tone_shift / 12.0))

        del f0_extractor, campplus_model
        f0_extractor = None
        campplus_model = None
        _clear_mem(dev)

        # Stage C1: Seed-VC Singing DiT flow-matching -> mel chunks on CPU
        if on_progress:
            on_progress(3, 5, "Stage C1: Running Seed-VC Singing DiT flow matching...")

        mel = mel_spectrogram(source_audio.float(), **mel_fn_args)
        mel2 = mel_spectrogram(ref_audio.float(), **mel_fn_args)
        target_lengths = torch.LongTensor([mel.size(2)]).to(mel.device)
        target2_lengths = torch.LongTensor([mel2.size(2)]).to(mel2.device)

        model = build_model(model_params, stage="DiT")
        model, _, _, _ = load_checkpoint(
            model,
            None,
            dit_checkpoint_path,
            load_only_params=True,
            ignore_modules=[],
            is_distributed=False,
        )
        for key in model:
            model[key].eval().to(dev)
        model.cfm.estimator.setup_caches(max_batch_size=1, max_seq_length=8192)

        cond, _, _, _, _ = model.length_regulator(S_alt, ylens=target_lengths, n_quantizers=3, f0=shifted_f0_alt)
        prompt_condition, _, _, _, _ = model.length_regulator(
            S_ori, ylens=target2_lengths, n_quantizers=3, f0=F0_ori
        )

        max_source_window = max(64, max_context_window - mel2.size(2))
        processed_frames = 0
        mel_chunks: list[tuple[torch.Tensor, bool]] = []
        total_est_chunks = max(1, int(np.ceil(cond.size(1) / max(1, max_source_window - overlap_frame_len))))
        chunk_idx = 0

        while processed_frames < cond.size(1):
            chunk_idx += 1
            if on_progress:
                on_progress(
                    3 if chunk_idx <= max(1, total_est_chunks // 2) else 4,
                    5,
                    f"Stage C1: Seed-VC flow diffusion chunk {chunk_idx}/{total_est_chunks}...",
                )
            chunk_cond = cond[:, processed_frames : processed_frames + max_source_window]
            is_last = processed_frames + max_source_window >= cond.size(1)
            cat_condition = torch.cat([prompt_condition, chunk_cond], dim=1)

            if use_fp16:
                with torch.autocast(device_type="cuda", dtype=torch.float16):
                    vc_target = model.cfm.inference(
                        cat_condition,
                        torch.LongTensor([cat_condition.size(1)]).to(mel2.device),
                        mel2,
                        style2,
                        None,
                        diffusion_steps,
                        inference_cfg_rate=inference_cfg_rate,
                    )
                    vc_target = vc_target[:, :, mel2.size(-1) :]
            else:
                vc_target = model.cfm.inference(
                    cat_condition,
                    torch.LongTensor([cat_condition.size(1)]).to(mel2.device),
                    mel2,
                    style2,
                    None,
                    diffusion_steps,
                    inference_cfg_rate=inference_cfg_rate,
                )
                vc_target = vc_target[:, :, mel2.size(-1) :]

            mel_chunks.append((vc_target.float().detach().cpu(), is_last))
            if is_last:
                break
            processed_frames += vc_target.size(2) - overlap_frame_len

        del (
            model,
            cond,
            prompt_condition,
            mel,
            mel2,
            S_alt,
            S_ori,
            style2,
            F0_ori,
            F0_alt,
            shifted_f0_alt,
            source_audio,
            ref_audio,
            converted_waves_16k,
            ori_waves_16k,
        )
        model = None
        _clear_mem(dev)

        # Stage C2: BigVGAN v2 44kHz neural vocoder (DiT unloaded cleanly first)
        if on_progress:
            on_progress(5, 5, "Stage C2: Synthesizing 44.1 kHz studio vocals via BigVGAN v2...")

        bv_cfg = hf_hub_download(model_params.vocoder.name, "config.json", cache_dir=cache_str)
        bv_ckpt = hf_hub_download(model_params.vocoder.name, "bigvgan_generator.pt", cache_dir=cache_str)
        bv_h = bigvgan.load_hparams_from_json(bv_cfg)
        bigvgan_model = bigvgan.BigVGAN(bv_h, use_cuda_kernel=False)
        bv_state = torch.load(bv_ckpt, map_location="cpu")
        bigvgan_model.load_state_dict(bv_state["generator"])
        bigvgan_model.remove_weight_norm()
        bigvgan_model = bigvgan_model.eval().to(dev)

        generated_chunks: list[np.ndarray] = []
        previous_chunk = None
        for idx, (m_cpu, is_last) in enumerate(mel_chunks):
            if on_progress:
                on_progress(5, 5, f"Stage C2: BigVGAN v2 vocoding chunk {idx + 1}/{len(mel_chunks)}...")
            vc_wave = bigvgan_model(m_cpu.to(dev)).squeeze()
            vc_wave_np = vc_wave.detach().cpu().numpy().astype(np.float32)

            if idx == 0:
                if is_last:
                    generated_chunks.append(vc_wave_np)
                    break
                generated_chunks.append(vc_wave_np[:-overlap_wave_len])
                previous_chunk = vc_wave_np[-overlap_wave_len:]
            elif is_last:
                generated_chunks.append(_crossfade(previous_chunk, vc_wave_np.copy(), overlap_wave_len))
                break
            else:
                generated_chunks.append(
                    _crossfade(previous_chunk, vc_wave_np[:-overlap_wave_len].copy(), overlap_wave_len)
                )
                previous_chunk = vc_wave_np[-overlap_wave_len:]
    finally:
        model = None
        bigvgan_model = None
        whisper_model = None
        whisper_feature_extractor = None
        f0_extractor = None
        campplus_model = None
        _clear_mem(dev)

    out_mono = np.concatenate(generated_chunks).astype(np.float32) if generated_chunks else np.zeros_like(src_np)
    if len(out_mono) < len(src_np):
        out_mono = np.pad(out_mono, (0, len(src_np) - len(out_mono)))
    else:
        out_mono = out_mono[: len(src_np)]
    return np.nan_to_num(out_mono, nan=0.0, posinf=0.9999, neginf=-0.9999)
