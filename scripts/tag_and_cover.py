"""Release encoder, deterministic cover art fallback, ID3/Vorbis metadata tagger, and loudness reporter."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf
from PIL import Image, ImageDraw
from mutagen.flac import FLAC, Picture
from mutagen.id3 import APIC, ID3, TALB, TBPM, COMM, TIT2, TKEY, TPE1, USLT
from mutagen.mp3 import MP3


def measure_loudness(path: Path, ffmpeg_exe: str) -> dict[str, float]:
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
    lra = 0.0
    true_peak = -70.0
    for line in (proc.stderr or "").splitlines():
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
    return {"integratedLufs": round(integrated, 2), "lraLu": round(lra, 2), "truePeakDbTp": round(true_peak, 2)}


def generate_cover_png(dest_png: Path, seed: int, audio_path: Path, repo_dir: Path | None = None) -> Path:
    """Use upstream ACE-Music-V1-Flash artwork generator when present, or a clean Pillow spectrogram sleeve."""
    if repo_dir and (repo_dir / "acemusic" / "artwork.py").is_file():
        try:
            sys.path.insert(0, str(repo_dir))
            from acemusic.artwork import cover_pixels, png  # type: ignore

            data, _ = sf.read(str(audio_path), dtype="float32", always_2d=True)
            if data.shape[1] == 1:
                data = np.repeat(data, 2, axis=1)
            dest_png.write_bytes(png(cover_pixels(seed, data[:, :2])))
            return dest_png
        except Exception:
            pass

    # Fallback deterministic artwork from seed
    rng = np.random.default_rng(abs(int(seed)) % (2**31) if seed >= 0 else 42)
    palettes = [
        ((10, 12, 18), (46, 230, 166), (245, 158, 11)),
        ((14, 10, 22), (167, 139, 250), (244, 93, 72)),
        ((12, 16, 20), (56, 189, 248), (244, 114, 182)),
    ]
    bg, c1, c2 = palettes[int(rng.integers(len(palettes)))]
    img = Image.new("RGB", (512, 512), bg)
    draw = ImageDraw.Draw(img, "RGBA")
    for i in range(18):
        y = 90 + i * 20
        amp = float(rng.uniform(8, 36))
        col = c1 if i % 2 == 0 else c2
        pts = [(x, y + int(np.sin(x * 0.03 + i) * amp)) for x in range(32, 480, 12)]
        draw.line(pts, fill=(*col, 175), width=3)
    draw.rectangle((16, 16, 495, 495), outline=(*c1, 140), width=2)
    img.save(dest_png, "PNG")
    return dest_png


def export_release_audio(
    input_path: Path,
    out_path: Path,
    fmt: str,
    *,
    ffmpeg_exe: str,
    sample_rate: int = 48000,
    target_lufs: float | None = None,
    true_peak_db: float = -1.0,
    mp3_kbps: int = 320,
    title: str = "ACE Flash Track",
    artist: str = "ACE Flash Studio",
    album: str = "ACE Flash Studio Sessions",
    lyrics: str = "",
    caption: str = "",
    bpm: str = "",
    keyscale: str = "",
    seed: int = 42,
    cover_png: Path | None = None,
    repo_dir: Path | None = None,
) -> dict:
    before = measure_loudness(input_path, ffmpeg_exe)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="ace-release-") as tmp:
        tmp_dir = Path(tmp)
        cover_file = cover_png if (cover_png and cover_png.is_file()) else tmp_dir / "cover.png"
        if not cover_file.is_file():
            generate_cover_png(cover_file, seed, input_path, repo_dir=repo_dir)

        af_filters: list[str] = []
        if target_lufs is not None:
            af_filters.append(f"loudnorm=I={target_lufs:.1f}:TP={true_peak_db:.1f}:LRA=11")

        cmd = [ffmpeg_exe, "-y", "-v", "error", "-i", str(input_path)]
        if af_filters:
            cmd.extend(["-af", ",".join(af_filters)])
        cmd.extend(["-ar", str(sample_rate), "-ac", "2"])

        if fmt == "flac24":
            cmd.extend(["-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24", "-compression_level", "8"])
        elif fmt == "flac16":
            cmd.extend(["-c:a", "flac", "-sample_fmt", "s16", "-compression_level", "8"])
        elif fmt == "wav32":
            cmd.extend(["-c:a", "pcm_f32le"])
        elif fmt == "wav24":
            cmd.extend(["-c:a", "pcm_s24le"])
        elif fmt == "wav16":
            cmd.extend(["-c:a", "pcm_s16le"])
        elif fmt == "mp3":
            cmd.extend(["-c:a", "libmp3lame", "-b:a", f"{mp3_kbps}k"])
        else:
            raise ValueError(f"Unsupported export format: {fmt}")

        cmd.append(str(out_path))
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            raise RuntimeError(proc.stderr.strip() or f"ffmpeg export failed ({proc.returncode})")

        # Embed tags + cover art into FLAC / MP3
        cover_bytes = cover_file.read_bytes()
        if fmt in ("flac24", "flac16"):
            audio = FLAC(str(out_path))
            audio["title"] = title
            audio["artist"] = artist
            audio["album"] = album
            if lyrics:
                audio["lyrics"] = lyrics
                audio["unsyncedlyrics"] = lyrics
            if caption:
                audio["comment"] = caption[:500]
            if bpm:
                audio["bpm"] = str(bpm)
            if keyscale:
                audio["initialkey"] = str(keyscale)
            pic = Picture()
            pic.type = 3
            pic.mime = "image/png"
            pic.desc = "Cover"
            pic.data = cover_bytes
            with Image.open(cover_file) as im:
                pic.width, pic.height = im.size
            pic.depth = 24
            audio.clear_pictures()
            audio.add_picture(pic)
            audio.save()
        elif fmt == "mp3":
            mp3 = MP3(str(out_path), ID3=ID3)
            try:
                mp3.add_tags()
            except Exception:
                pass
            mp3.tags.add(TIT2(encoding=3, text=title))
            mp3.tags.add(TPE1(encoding=3, text=artist))
            mp3.tags.add(TALB(encoding=3, text=album))
            if bpm:
                mp3.tags.add(TBPM(encoding=3, text=str(bpm)))
            if keyscale:
                mp3.tags.add(TKEY(encoding=3, text=str(keyscale)))
            if caption:
                mp3.tags.add(COMM(encoding=3, lang="eng", desc="Style", text=caption[:500]))
            if lyrics:
                mp3.tags.add(USLT(encoding=3, lang="eng", desc="Lyrics", text=lyrics))
            mp3.tags.add(
                APIC(encoding=3, mime="image/png", type=3, desc="Cover", data=cover_bytes)
            )
            mp3.save(v2_version=3)

    after = measure_loudness(out_path, ffmpeg_exe)
    return {
        "ok": True,
        "outPath": str(out_path),
        "format": fmt,
        "sampleRate": sample_rate,
        "targetLufs": target_lufs,
        "tagged": fmt in ("flac24", "flac16", "mp3"),
        "before": before,
        "after": after,
        "sha256": hashlib.sha256(out_path.read_bytes()).hexdigest()[:16],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--format", default="flac24", choices=["flac24", "flac16", "wav32", "wav24", "wav16", "mp3"])
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--sample-rate", type=int, default=48000)
    parser.add_argument("--target-lufs", type=float, default=None)
    parser.add_argument("--true-peak", type=float, default=-1.0)
    parser.add_argument("--mp3-kbps", type=int, default=320)
    parser.add_argument("--title", default="ACE Flash Track")
    parser.add_argument("--artist", default="ACE Flash Studio")
    parser.add_argument("--album", default="ACE Flash Studio Sessions")
    parser.add_argument("--lyrics-file", type=Path, default=None)
    parser.add_argument("--caption", default="")
    parser.add_argument("--bpm", default="")
    parser.add_argument("--keyscale", default="")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--cover-png", type=Path, default=None)
    parser.add_argument("--repo-dir", type=Path, default=None)
    args = parser.parse_args()

    lyrics = args.lyrics_file.read_text(encoding="utf-8") if args.lyrics_file and args.lyrics_file.is_file() else ""
    res = export_release_audio(
        args.input,
        args.output,
        args.format,
        ffmpeg_exe=args.ffmpeg,
        sample_rate=args.sample_rate,
        target_lufs=args.target_lufs,
        true_peak_db=args.true_peak,
        mp3_kbps=args.mp3_kbps,
        title=args.title,
        artist=args.artist,
        album=args.album,
        lyrics=lyrics,
        caption=args.caption,
        bpm=args.bpm,
        keyscale=args.keyscale,
        seed=args.seed,
        cover_png=args.cover_png,
        repo_dir=args.repo_dir,
    )
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
