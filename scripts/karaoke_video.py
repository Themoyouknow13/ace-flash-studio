"""Word-level karaoke aligner (Faster-Whisper) + FFmpeg visualizer MP4 exporter."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont


ASPECT_RESOLUTIONS = {
    "16:9": (1920, 1080),
    "9:16": (1080, 1920),
    "1:1": (1080, 1080),
}


def _clean_written_lines(lyrics: str) -> list[list[str]]:
    """Parse user lyrics into singable lines of words, excluding [Section] headers."""
    lines: list[list[str]] = []
    for raw in lyrics.splitlines():
        s = raw.strip()
        if not s or (s.startswith("[") and s.endswith("]")):
            continue
        words = [w for w in re.split(r"\s+", s) if w]
        if words:
            lines.append(words)
    return lines


def _format_lrc_ts(sec: float) -> str:
    sec = max(0.0, sec)
    m = int(sec // 60)
    s = sec % 60.0
    return f"{m:02d}:{s:05.2f}"


def _format_ass_ts(sec: float) -> str:
    sec = max(0.0, sec)
    h = int(sec // 3600)
    m = int((sec % 3600) // 60)
    s = int(sec % 60)
    cs = int(round((sec - int(sec)) * 100))
    if cs >= 100:
        cs = 99
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def align_karaoke_words(
    audio_path: Path,
    lyrics_text: str = "",
    language: str | None = None,
    model_size: str = "base",
) -> dict:
    """Run faster-whisper with word_timestamps=True and map written lyrics if supplied."""
    from faster_whisper import WhisperModel

    model = WhisperModel(model_size, device="cpu", compute_type="int8")
    segments, info = model.transcribe(
        str(audio_path),
        word_timestamps=True,
        language=language or None,
        vad_filter=True,
    )

    asr_words: list[dict] = []
    asr_lines: list[dict] = []
    for seg in segments:
        seg_words = []
        for w in getattr(seg, "words", None) or []:
            token = (w.word or "").strip()
            if not token:
                continue
            item = {"word": token, "start": round(float(w.start), 3), "end": round(float(w.end), 3)}
            asr_words.append(item)
            seg_words.append(item)
        if seg_words:
            asr_lines.append(
                {
                    "start": seg_words[0]["start"],
                    "end": seg_words[-1]["end"],
                    "words": seg_words,
                }
            )

    written_lines = _clean_written_lines(lyrics_text)
    if written_lines and asr_words:
        # Keep the user's exact written words and distribute timestamps monotonically across ASR span
        total_written = sum(len(ln) for ln in written_lines)
        t_min = asr_words[0]["start"]
        t_max = max(t_min + 1.0, asr_words[-1]["end"])
        aligned_lines: list[dict] = []
        cursor = 0
        for ln in written_lines:
            ln_words: list[dict] = []
            for w in ln:
                frac0 = cursor / max(1, total_written)
                frac1 = (cursor + 1) / max(1, total_written)
                # Interpolate using ASR word anchor indices when available
                idx0 = min(len(asr_words) - 1, int(round(frac0 * (len(asr_words) - 1))))
                idx1 = min(len(asr_words) - 1, int(round(frac1 * (len(asr_words) - 1))))
                t0 = asr_words[idx0]["start"] if len(asr_words) >= total_written * 0.5 else (t_min + frac0 * (t_max - t_min))
                t1 = max(t0 + 0.14, asr_words[idx1]["end"] if len(asr_words) >= total_written * 0.5 else (t_min + frac1 * (t_max - t_min)))
                ln_words.append({"word": w, "start": round(t0, 3), "end": round(t1, 3)})
                cursor += 1
            if ln_words:
                aligned_lines.append(
                    {"start": ln_words[0]["start"], "end": ln_words[-1]["end"], "words": ln_words}
                )
        final_lines = aligned_lines
    else:
        final_lines = asr_lines

    lrc_rows = []
    for ln in final_lines:
        row = " ".join(f"<{_format_lrc_ts(w['start'])}> {w['word']}" for w in ln["words"])
        lrc_rows.append(f"[{_format_lrc_ts(ln['start'])}] {row}")

    return {
        "language": getattr(info, "language", language or "en"),
        "lines": final_lines,
        "enhancedLrc": "\n".join(lrc_rows),
        "wordCount": sum(len(ln["words"]) for ln in final_lines),
    }


def write_ass_karaoke(lines: list[dict], ass_path: Path, width: int, height: int) -> None:
    font_size = max(34, int(height * 0.044))
    margin_v = int(height * 0.09)
    header = "\n".join(
        [
            "[Script Info]",
            "ScriptType: v4.00+",
            f"PlayResX: {width}",
            f"PlayResY: {height}",
            "ScaledBorderAndShadow: yes",
            "",
            "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
            f"Style: Karaoke,Segoe UI,{font_size},&H002EE6A6,&H00EBE6DC,&H0010141D,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,2,48,48,{margin_v},1",
            "",
            "[Events]",
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
        ]
    )
    events = []
    for ln in lines:
        if not ln.get("words"):
            continue
        start = float(ln["start"])
        end = max(start + 0.4, float(ln["end"]) + 0.25)
        parts = []
        for idx, w in enumerate(ln["words"]):
            dur_cs = max(8, int(round((float(w["end"]) - float(w["start"])) * 100)))
            safe_word = str(w["word"]).replace("{", "(").replace("}", ")")
            parts.append(f"{{\\kf{dur_cs}}}{safe_word}" + (" " if idx < len(ln["words"]) - 1 else ""))
        events.append(
            f"Dialogue: 0,{_format_ass_ts(start)},{_format_ass_ts(end)},Karaoke,,0,0,0,,{''.join(parts)}"
        )
    ass_path.write_text(header + "\n" + "\n".join(events) + "\n", encoding="utf-8")


def _build_base_frame(
    dest_png: Path,
    width: int,
    height: int,
    title: str,
    subtitle: str,
    cover_png: Path | None,
) -> None:
    if cover_png and cover_png.is_file():
        cover = Image.open(cover_png).convert("RGB")
        bg = cover.resize((width, height), Image.Resampling.LANCZOS).filter(ImageFilter.GaussianBlur(24))
        bg = ImageEnhance.Brightness(bg).enhance(0.32).convert("RGBA")
    else:
        bg = Image.new("RGBA", (width, height), (11, 14, 21, 255))
        cover = None

    # Subtle outer frame
    overlay = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    draw.rectangle((28, 28, width - 29, height - 29), outline=(46, 230, 166, 90), width=2)

    # Sleeve card
    sleeve_sz = int(min(width, height) * (0.44 if width >= height else 0.56))
    if width >= height:
        sx, sy = int(width * 0.08), int((height - sleeve_sz) * 0.42)
    else:
        sx, sy = (width - sleeve_sz) // 2, int(height * 0.14)

    if cover is not None:
        sleeve = cover.resize((sleeve_sz, sleeve_sz), Image.Resampling.LANCZOS).convert("RGBA")
        bg.alpha_composite(sleeve, (sx, sy))
        draw.rectangle((sx, sy, sx + sleeve_sz, sy + sleeve_sz), outline=(245, 158, 11, 200), width=3)

    # Typography via Windows Segoe / fallback default font
    fonts_dir = Path(r"C:\Windows\Fonts")
    try:
        f_title = ImageFont.truetype(str(fonts_dir / "segoeuib.ttf"), max(34, int(min(width, height) * 0.05)))
        f_sub = ImageFont.truetype(str(fonts_dir / "consolab.ttf"), max(18, int(min(width, height) * 0.022)))
    except Exception:
        f_title = ImageFont.load_default()
        f_sub = ImageFont.load_default()

    if width >= height:
        tx, ty = sx + sleeve_sz + int(width * 0.05), sy + 20
    else:
        tx, ty = int(width * 0.09), sy + sleeve_sz + 36

    draw.text((tx, ty), title[:48], font=f_title, fill=(246, 248, 252, 255))
    draw.text((tx, ty + int(min(width, height) * 0.075)), subtitle[:72], font=f_sub, fill=(46, 230, 166, 230))
    draw.text((tx, ty + int(min(width, height) * 0.115)), "ACE FLASH STUDIO · 48 KHZ LOCAL MASTER", font=f_sub, fill=(148, 163, 184, 210))

    bg.alpha_composite(overlay)
    bg.convert("RGB").save(dest_png, "PNG")


def render_music_video(
    audio_path: Path,
    out_mp4: Path,
    *,
    ffmpeg_exe: str,
    title: str,
    subtitle: str = "ACE Music V1 Flash",
    aspect: str = "16:9",
    visualizer: str = "waveform",
    lyrics_text: str = "",
    burn_karaoke: bool = True,
    cover_png: Path | None = None,
    fps: int = 30,
) -> dict:
    if aspect not in ASPECT_RESOLUTIONS:
        raise ValueError(f"Unsupported aspect: {aspect}")
    width, height = ASPECT_RESOLUTIONS[aspect]
    out_mp4.parent.mkdir(parents=True, exist_ok=True)

    probe = subprocess.run(
        [
            ffmpeg_exe.replace("ffmpeg.exe", "ffprobe.exe") if ffmpeg_exe.lower().endswith("ffmpeg.exe") else "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=nw=1:nk=1",
            str(audio_path),
        ],
        capture_output=True,
        text=True,
    )
    duration = float(probe.stdout.strip() or "10.0")

    karaoke_data = None
    if burn_karaoke:
        try:
            karaoke_data = align_karaoke_words(audio_path, lyrics_text=lyrics_text)
        except Exception as exc:
            karaoke_data = {"error": str(exc), "lines": [], "enhancedLrc": "", "wordCount": 0}

    with tempfile.TemporaryDirectory(prefix="ace-video-") as tmp:
        tmp_dir = Path(tmp)
        base_png = tmp_dir / "base.png"
        _build_base_frame(base_png, width, height, title, subtitle, cover_png)

        vis_w = int(width * 0.84)
        vis_h = int(height * 0.14)
        vis_x = (width - vis_w) // 2
        vis_y = int(height * 0.72)

        if visualizer == "spectrum":
            vis_filter = (
                f"[aud_vis]showfreqs=s={vis_w}x{vis_h}:mode=bar:ascale=log:fscale=log:colors=#2EE6A6|#A78BFA|#F59E0B,"
                "format=rgba[vis]"
            )
        elif visualizer == "ring":
            vis_filter = (
                f"[aud_vis]avectorscope=s={vis_h*2}x{vis_h*2}:mode=polar:draw=line:rc=46:gc=230:bc=166,"
                f"scale={vis_w}:{vis_h},format=rgba[vis]"
            )
        elif visualizer == "sleeve":
            vis_filter = (
                f"[aud_vis]showvolume=b=2:w={vis_w}:h={max(24, vis_h // 4)}:c=0x2EE6A6:f=0.95,"
                f"scale={vis_w}:{max(24, vis_h // 4)},format=rgba[vis]"
            )
        else:
            vis_filter = (
                f"[aud_vis]aformat=channel_layouts=mono,"
                f"showwaves=s={max(360, vis_w // 2)}x{vis_h}:mode=cline:rate={fps}:colors=#2EE6A6:scale=sqrt:draw=full,"
                f"scale={vis_w}:{vis_h}:flags=bilinear,format=rgba[vis]"
            )

        sub_chain = ""
        if burn_karaoke and karaoke_data and karaoke_data.get("lines"):
            ass_path = tmp_dir / "karaoke.ass"
            write_ass_karaoke(karaoke_data["lines"], ass_path, width, height)
            escaped_ass = str(ass_path).replace("\\", "/").replace(":", "\\:")
            sub_chain = f",ass='{escaped_ass}'"

        filter_complex = (
            f"[1:a]loudnorm=I=-14:TP=-1.0:LRA=11,asplit=2[aout][aud_vis];"
            f"{vis_filter};"
            f"[0:v][vis]overlay=x={vis_x}:y={vis_y}:shortest=1{sub_chain},format=yuv420p[vout]"
        )

        cmd = [
            ffmpeg_exe,
            "-y",
            "-v",
            "error",
            "-loop",
            "1",
            "-framerate",
            str(fps),
            "-i",
            str(base_png),
            "-i",
            str(audio_path),
            "-filter_complex",
            filter_complex,
            "-map",
            "[vout]",
            "-map",
            "[aout]",
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "20",
            "-r",
            str(fps),
            "-c:a",
            "aac",
            "-b:a",
            "320k",
            "-ar",
            "48000",
            "-t",
            f"{duration:.2f}",
            "-movflags",
            "+faststart",
            str(out_mp4),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            raise RuntimeError(proc.stderr.strip() or f"ffmpeg video export failed ({proc.returncode})")

        lrc_out = out_mp4.with_suffix(".lrc")
        if karaoke_data and karaoke_data.get("enhancedLrc"):
            lrc_out.write_text(karaoke_data["enhancedLrc"], encoding="utf-8")

    return {
        "ok": True,
        "mp4Path": str(out_mp4),
        "lrcPath": str(out_mp4.with_suffix(".lrc")) if karaoke_data and karaoke_data.get("enhancedLrc") else None,
        "aspect": aspect,
        "resolution": f"{width}x{height}",
        "visualizer": visualizer,
        "durationSec": round(duration, 2),
        "wordCount": (karaoke_data or {}).get("wordCount", 0),
        "sizeBytes": out_mp4.stat().st_size,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--title", default="ACE Flash Track")
    parser.add_argument("--subtitle", default="ACE Music V1 Flash")
    parser.add_argument("--aspect", default="16:9", choices=["16:9", "9:16", "1:1"])
    parser.add_argument("--visualizer", default="waveform", choices=["waveform", "spectrum", "ring", "sleeve"])
    parser.add_argument("--lyrics-file", type=Path, default=None)
    parser.add_argument("--no-karaoke", action="store_true")
    parser.add_argument("--cover-png", type=Path, default=None)
    args = parser.parse_args()

    lyrics = args.lyrics_file.read_text(encoding="utf-8") if args.lyrics_file and args.lyrics_file.is_file() else ""
    res = render_music_video(
        args.input,
        args.output,
        ffmpeg_exe=args.ffmpeg,
        title=args.title,
        subtitle=args.subtitle,
        aspect=args.aspect,
        visualizer=args.visualizer,
        lyrics_text=lyrics,
        burn_karaoke=not args.no_karaoke,
        cover_png=args.cover_png,
    )
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
