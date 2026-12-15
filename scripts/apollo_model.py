"""Self-contained Apollo band-split restoration network (JusperLee/Apollo & MSST).

Matches exact parameter/module names of ``baicai1145/Apollo-vocal-msst``
(``model_apollo_vocals_ep_54.ckpt``) so weights load strictly without requiring
external Look2Hear packages.
"""

from __future__ import annotations

from pathlib import Path
from typing import Callable

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
import yaml


class RMSNorm(nn.Module):
    def __init__(self, dimension: int, groups: int = 1):
        super().__init__()
        self.weight = nn.Parameter(torch.ones(dimension))
        self.groups = groups
        self.eps = 1e-5

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        B, N, T = x.shape
        x_float = x.reshape(B, self.groups, -1, T).float()
        x_norm = x_float * torch.rsqrt(x_float.pow(2).mean(-2, keepdim=True) + self.eps)
        return x_norm.type_as(x).reshape(B, N, T) * self.weight.reshape(1, -1, 1)


class Roformer(nn.Module):
    """Transformer with Rotary Positional Embedding."""

    def __init__(
        self,
        input_size: int,
        hidden_size: int,
        num_head: int = 8,
        theta: int = 10000,
        window: int = 10000,
        input_drop: float = 0.0,
        attention_drop: float = 0.0,
        causal: bool = True,
    ):
        super().__init__()
        self.input_size = input_size
        self.hidden_size = hidden_size // num_head
        self.num_head = num_head
        self.theta = theta
        self.window = window
        cos_freq, sin_freq = self._calc_rotary_emb()
        self.register_buffer("cos_freq", cos_freq)
        self.register_buffer("sin_freq", sin_freq)

        self.attention_drop = attention_drop
        self.causal = causal
        self.eps = 1e-5

        self.input_norm = RMSNorm(self.input_size)
        self.input_drop = nn.Dropout(p=input_drop)
        self.weight = nn.Conv1d(self.input_size, self.hidden_size * self.num_head * 3, 1, bias=False)
        self.output = nn.Conv1d(self.hidden_size * self.num_head, self.input_size, 1, bias=False)

        self.MLP = nn.Sequential(
            RMSNorm(self.input_size),
            nn.Conv1d(self.input_size, self.input_size * 8, 1, bias=False),
            nn.SiLU(),
        )
        self.MLP_output = nn.Conv1d(self.input_size * 4, self.input_size, 1, bias=False)

    def _calc_rotary_emb(self):
        freq = 1.0 / (
            self.theta ** (torch.arange(0, self.hidden_size, 2)[: (self.hidden_size // 2)] / self.hidden_size)
        )
        freq = freq.reshape(1, -1)
        pos = torch.arange(0, self.window).reshape(-1, 1)
        cos_freq = torch.cos(pos * freq)
        sin_freq = torch.sin(pos * freq)
        cos_freq = torch.stack([cos_freq] * 2, -1).reshape(self.window, self.hidden_size)
        sin_freq = torch.stack([sin_freq] * 2, -1).reshape(self.window, self.hidden_size)
        return cos_freq, sin_freq

    def _add_rotary_sequence(self, feature: torch.Tensor) -> torch.Tensor:
        T, N = feature.shape[-2:]
        feature_reshape = feature.reshape(-1, T, N)
        cos_freq = self.cos_freq[:T]
        sin_freq = self.sin_freq[:T]
        pairs = feature_reshape.reshape(-1, T, N // 2, 2)
        feature_neg = torch.stack((-pairs[..., 1], pairs[..., 0]), dim=-1).reshape(-1, T, N)
        feature_rope = feature_reshape * cos_freq.unsqueeze(0) + feature_neg * sin_freq.unsqueeze(0)
        return feature_rope.reshape(feature.shape)

    def forward(self, x: torch.Tensor):
        B, _, T = x.shape
        weight = (
            self.weight(self.input_drop(self.input_norm(x)))
            .reshape(B, self.num_head, self.hidden_size * 3, T)
            .mT
        )
        Q, K, V = torch.split(weight, self.hidden_size, dim=-1)
        Q_rot = self._add_rotary_sequence(Q)
        K_rot = self._add_rotary_sequence(K)
        attn_out = F.scaled_dot_product_attention(
            Q_rot.contiguous(),
            K_rot.contiguous(),
            V.contiguous(),
            dropout_p=self.attention_drop,
            is_causal=self.causal,
        )
        attn_out = attn_out.mT.reshape(B, -1, T)
        out = self.output(attn_out) + x
        gate, z = self.MLP(out).chunk(2, dim=1)
        out = out + self.MLP_output(F.silu(gate) * z)
        return out, (K_rot, V)


class ConvActNorm1d(nn.Module):
    def __init__(self, in_channel: int, hidden_channel: int, kernel: int = 7, causal: bool = False):
        super().__init__()
        self.in_channel = in_channel
        self.kernel = kernel
        self.causal = causal
        pad = (kernel - 1) if causal else (kernel - 1) // 2
        self.conv = nn.Sequential(
            nn.Conv1d(in_channel, in_channel, kernel, padding=pad, groups=in_channel),
            RMSNorm(in_channel),
            nn.Conv1d(in_channel, hidden_channel, 1),
            nn.SiLU(),
            nn.Conv1d(hidden_channel, in_channel, 1),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out = self.conv(x)
        if self.causal:
            out = out[..., : -self.kernel + 1]
        return x + out


class ICB(nn.Module):
    def __init__(self, in_channel: int, kernel: int = 7, causal: bool = False):
        super().__init__()
        self.blocks = nn.Sequential(
            ConvActNorm1d(in_channel, in_channel * 4, kernel, causal=causal),
            ConvActNorm1d(in_channel, in_channel * 4, kernel, causal=causal),
            ConvActNorm1d(in_channel, in_channel * 4, kernel, causal=causal),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.blocks(x)


class BSNet(nn.Module):
    def __init__(self, feature_dim: int, kernel: int = 7):
        super().__init__()
        self.feature_dim = feature_dim
        self.band_net = Roformer(self.feature_dim, self.feature_dim, num_head=8, window=100, causal=False)
        self.seq_net = ICB(self.feature_dim, kernel=kernel)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        B, nband, _, T = x.shape
        band_input = x.permute(0, 3, 2, 1).reshape(B * T, -1, nband)
        band_output, _ = self.band_net(band_input)
        band_output = band_output.reshape(B, T, -1, nband).permute(0, 3, 2, 1)
        return self.seq_net(band_output.reshape(B * nband, -1, T)).reshape(B, nband, -1, T)


class Apollo(nn.Module):
    """Band-split frequency restoration model compatible with JusperLee/Apollo & MSST weights."""

    def __init__(self, sr: int = 44100, win: int = 20, feature_dim: int = 384, layer: int = 8):
        super().__init__()
        self.sample_rate = sr
        self.sr = sr
        self.win = int(sr * win // 1000)
        self.stride = self.win // 2
        self.enc_dim = self.win // 2 + 1
        self.feature_dim = feature_dim
        self.eps = torch.finfo(torch.float32).eps

        bandwidth = int(self.win / 160)
        self.band_width = [bandwidth] * 79
        self.band_width.append(self.enc_dim - int(np.sum(self.band_width)))
        self.nband = len(self.band_width)

        self.BN = nn.ModuleList(
            [
                nn.Sequential(
                    RMSNorm(self.band_width[i] * 2 + 1),
                    nn.Conv1d(self.band_width[i] * 2 + 1, self.feature_dim, 1),
                )
                for i in range(self.nband)
            ]
        )
        self.net = nn.Sequential(*[BSNet(self.feature_dim) for _ in range(layer)])
        self.output = nn.ModuleList(
            [
                nn.Sequential(
                    RMSNorm(self.feature_dim),
                    nn.Conv1d(self.feature_dim, self.band_width[i] * 4, 1),
                    nn.GLU(dim=1),
                )
                for i in range(self.nband)
            ]
        )

    def spec_band_split(self, x: torch.Tensor):
        B, nch, nsample = x.shape
        window = torch.hann_window(self.win, device=x.device, dtype=torch.float32)
        spec = torch.stft(
            x.reshape(B * nch, nsample).float(),
            n_fft=self.win,
            hop_length=self.stride,
            window=window,
            return_complex=True,
        )
        subband_spec_norm = []
        subband_power = []
        band_idx = 0
        for i in range(self.nband):
            bw = self.band_width[i]
            this_spec = spec[:, band_idx : band_idx + bw]
            pw = (this_spec.abs().pow(2).sum(1) + self.eps).sqrt().unsqueeze(1)
            subband_power.append(pw)
            subband_spec_norm.append(torch.complex(this_spec.real / pw, this_spec.imag / pw))
            band_idx += bw
        return subband_spec_norm, torch.cat(subband_power, 1)

    def feature_extractor(self, x: torch.Tensor) -> torch.Tensor:
        subband_spec_norm, subband_power = self.spec_band_split(x)
        subband_feature = []
        for i in range(self.nband):
            concat_spec = torch.cat(
                [
                    subband_spec_norm[i].real,
                    subband_spec_norm[i].imag,
                    torch.log(subband_power[:, i].unsqueeze(1)),
                ],
                1,
            )
            subband_feature.append(self.BN[i](concat_spec))
        return torch.stack(subband_feature, 1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        B, nch, nsample = x.shape
        subband_feature = self.feature_extractor(x)
        feature = self.net(subband_feature)

        est_spec = []
        for i in range(self.nband):
            this_ri = self.output[i](feature[:, i]).reshape(B * nch, 2, self.band_width[i], -1)
            est_spec.append(torch.complex(this_ri[:, 0].float(), this_ri[:, 1].float()))
        est_spec_cat = torch.cat(est_spec, 1).to(dtype=torch.complex64)
        window = torch.hann_window(self.win, device=x.device, dtype=torch.float32)
        output = torch.istft(
            est_spec_cat,
            n_fft=self.win,
            hop_length=self.stride,
            window=window,
            length=nsample,
        )
        return output.reshape(B, nch, -1)


def _extract_state_dict(raw: object) -> dict:
    if isinstance(raw, dict):
        if "state_dict" in raw and isinstance(raw["state_dict"], dict):
            state = raw["state_dict"]
        elif "model" in raw and isinstance(raw["model"], dict):
            state = raw["model"]
        else:
            state = raw
    else:
        raise ValueError("Unsupported Apollo checkpoint format")
    cleaned = {}
    for k, v in state.items():
        if k.startswith("module."):
            cleaned[k[len("module.") :]] = v
        else:
            cleaned[k] = v
    return cleaned


@torch.inference_mode()
def restore_audio_apollo(
    audio_44k: np.ndarray,
    ckpt_path: Path,
    cfg_path: Path,
    device: str = "cuda",
    on_progress: Callable[[int, int], None] | None = None,
) -> np.ndarray:
    """Runs chunked overlap-add Apollo vocal restoration on [frames, 2] 44.1 kHz float32 audio."""
    cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
    mcfg = cfg.get("model", {})
    acfg = cfg.get("audio", {})
    icfg = cfg.get("inference", {})

    sr = int(mcfg.get("sr", 44100))
    win = int(mcfg.get("win", 20))
    feature_dim = int(mcfg.get("feature_dim", 384))
    layer = int(mcfg.get("layer", 8))

    model = Apollo(sr=sr, win=win, feature_dim=feature_dim, layer=layer)
    ckpt = torch.load(str(ckpt_path), map_location="cpu", weights_only=False)
    state = _extract_state_dict(ckpt)
    model.load_state_dict(state, strict=True)
    dev = torch.device(device)
    model = model.to(dev).eval()

    # Use 5s per-channel FP16 chunks on GPU (~1.46s/chunk, <1 GiB VRAM, 62+ dB SNR)
    # and 6s FP32 chunks on CPU so RX 9070 XT stays fast inside shared headroom.
    chunk_size = min(int(acfg.get("chunk_size", 441000)), sr * 5) if dev.type == "cuda" else sr * 6
    overlap = sr
    step = max(sr, chunk_size - overlap)

    wav = np.asarray(audio_44k, dtype=np.float32)
    if wav.ndim == 1:
        wav = np.stack([wav, wav], axis=1)
    total_len = wav.shape[0]
    channels = wav.shape[1]

    # Complimentary fade window across exact overlap width
    fade_size = min(overlap, chunk_size // 2)
    win_arr = np.ones(chunk_size, dtype=np.float32)
    fade_in = np.linspace(0.0, 1.0, fade_size, dtype=np.float32)
    fade_out = np.linspace(1.0, 0.0, fade_size, dtype=np.float32)
    win_arr[:fade_size] = fade_in
    win_arr[-fade_size:] = fade_out

    starts = list(range(0, max(1, total_len - chunk_size + step), step))
    if not starts:
        starts = [0]

    acc = np.zeros((total_len, channels), dtype=np.float32)
    wsum = np.zeros((total_len, 1), dtype=np.float32)

    try:
        for idx, start in enumerate(starts):
            end = min(total_len, start + chunk_size)
            seg = wav[start:end]
            orig_len = seg.shape[0]

            w = win_arr[:orig_len].copy()
            if start == 0:
                w[: min(fade_size, orig_len)] = 1.0
            if end >= total_len:
                tail = min(fade_size, orig_len)
                w[-tail:] = 1.0

            if float(np.max(np.abs(seg))) < 1e-4:
                acc[start:end] += seg * w[:, None]
                wsum[start:end] += w[:, None]
                if on_progress:
                    on_progress(idx + 1, len(starts))
                continue

            if orig_len < chunk_size:
                pad_n = chunk_size - orig_len
                seg_padded = np.pad(seg, ((0, pad_n), (0, 0)), mode="constant")
            else:
                seg_padded = seg

            if dev.type == "cuda":
                ch_outs = []
                for ch in range(channels):
                    tensor_ch = torch.from_numpy(seg_padded[:, ch].copy()).view(1, 1, -1).to(dev)
                    with torch.autocast(device_type="cuda", dtype=torch.float16):
                        y_ch = model(tensor_ch)
                    ch_outs.append(y_ch[0, 0].float().detach().cpu().numpy()[:orig_len])
                out_t = np.stack(ch_outs, axis=1)
            else:
                tensor_in = torch.from_numpy(seg_padded.T.copy()).unsqueeze(0).to(dev)
                out_t = model(tensor_in)[0].float().detach().cpu().numpy().T[:orig_len]

            acc[start:end] += out_t * w[:, None]
            wsum[start:end] += w[:, None]
            if on_progress:
                on_progress(idx + 1, len(starts))
    finally:
        del model
        if dev.type == "cuda":
            torch.cuda.empty_cache()

    out = acc / np.maximum(wsum, 1e-6)
    return np.nan_to_num(out, nan=0.0, posinf=0.9999, neginf=-0.9999)
