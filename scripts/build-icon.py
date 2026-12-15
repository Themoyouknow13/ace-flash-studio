"""Build multi-resolution Windows .ico and PNG app icons from assets/ace-flash-studio-raw.png."""

from __future__ import annotations

import shutil
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw

REPO_ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = REPO_ROOT / "assets"
PUBLIC_DIR = REPO_ROOT / "client" / "public"
RAW_PATH = ASSETS_DIR / "ace-flash-studio-raw.png"
PNG_256_PATH = ASSETS_DIR / "ace-flash-studio-256.png"
ICO_PATH = ASSETS_DIR / "ace-flash-studio.ico"

ICO_SIZES = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]


def center_crop_square_1024(img: Image.Image) -> Image.Image:
    """Center-crop an image to a 1:1 square and resample to 1024x1024 RGBA."""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    side = min(w, h)
    left = (w - side) // 2
    top = (h - side) // 2
    cropped = rgba.crop((left, top, left + side, top + side))
    if cropped.size != (1024, 1024):
        cropped = cropped.resize((1024, 1024), Image.Resampling.LANCZOS)
    return cropped


def build_squircle_icon(base_1024: Image.Image) -> Image.Image:
    """Apply an anti-aliased rounded-square mask with dark metallic bezel and emerald sheen."""
    size = 1024
    ss = 4  # 4x supersampling for crisp anti-aliased curves
    hi = size * ss
    pad = int(hi * 0.04)
    inner_box = (pad, pad, hi - pad - 1, hi - pad - 1)
    inner_w = hi - 2 * pad
    radius = int(inner_w * 0.22)

    # Outer alpha mask (rounded plate with ~4% transparent margin)
    mask_hi = Image.new("L", (hi, hi), 0)
    mask_draw = ImageDraw.Draw(mask_hi)
    mask_draw.rounded_rectangle(inner_box, radius=radius, fill=255)
    mask = mask_hi.resize((size, size), Image.Resampling.LANCZOS)

    # Fit plate inside padded bounds with clean alignment
    plate = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    pad_1x = int(size * 0.04)
    inner_1x = size - 2 * pad_1x
    resized_src = base_1024.resize((inner_1x, inner_1x), Image.Resampling.LANCZOS)
    plate.paste(resized_src, (pad_1x, pad_1x))

    # Overlay 3px dark-metallic bezel & subtle top-edge #2EE6A6 sheen on 4x canvas
    bezel_hi = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
    b_draw = ImageDraw.Draw(bezel_hi)
    # Dark metallic outer stroke (3px @ 1x = 12px @ 4x)
    b_draw.rounded_rectangle(
        inner_box,
        radius=radius,
        outline=(44, 52, 68, 220),
        width=3 * ss,
    )
    # Subtle inner rim highlight
    rim_inset = 3 * ss
    b_draw.rounded_rectangle(
        (pad + rim_inset, pad + rim_inset, hi - pad - rim_inset - 1, hi - pad - rim_inset - 1),
        radius=max(1, radius - rim_inset),
        outline=(90, 108, 134, 95),
        width=1 * ss,
    )
    # Delicate #2EE6A6 top-edge sheen clipped to upper band of the rounded bezel
    sheen_hi = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
    s_draw = ImageDraw.Draw(sheen_hi)
    s_draw.rounded_rectangle(
        (pad + 2 * ss, pad + 2 * ss, hi - pad - 2 * ss - 1, hi - pad - 2 * ss - 1),
        radius=max(1, radius - 2 * ss),
        outline=(46, 230, 166, 155),
        width=2 * ss,
    )
    # Fade sheen vertically so it highlights only the top ~28% arc
    sheen_alpha = sheen_hi.getchannel("A")
    grad_l = Image.new("L", (1, hi), 0)
    for y in range(hi):
        if y < pad:
            val = 0
        elif y < pad + int(inner_w * 0.30):
            t = 1.0 - (y - pad) / max(1.0, inner_w * 0.30)
            val = int(255 * (t ** 1.8))
        else:
            val = 0
        grad_l.putpixel((0, y), val)
    grad_mask = grad_l.resize((hi, hi), Image.Resampling.BILINEAR)
    sheen_hi.putalpha(ImageChops.multiply(sheen_alpha, grad_mask))

    overlay = Image.alpha_composite(bezel_hi, sheen_hi).resize(
        (size, size), Image.Resampling.LANCZOS
    )
    composed = Image.alpha_composite(plate, overlay)
    composed.putalpha(mask)
    return composed


def main() -> None:
    if not RAW_PATH.exists():
        raise FileNotFoundError(f"Missing raw icon artwork: {RAW_PATH}")

    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
    with Image.open(RAW_PATH) as src:
        base_1024 = center_crop_square_1024(src)

    icon_1024 = build_squircle_icon(base_1024)
    icon_256 = icon_1024.resize((256, 256), Image.Resampling.LANCZOS)
    icon_256.save(PNG_256_PATH, format="PNG")
    icon_1024.save(ICO_PATH, format="ICO", sizes=ICO_SIZES)

    shutil.copy2(ICO_PATH, PUBLIC_DIR / "favicon.ico")
    shutil.copy2(PNG_256_PATH, PUBLIC_DIR / "icon-256.png")
    print(f"Wrote {PNG_256_PATH}")
    print(f"Wrote {ICO_PATH} with sizes={ICO_SIZES}")
    print(f"Copied favicons into {PUBLIC_DIR}")


if __name__ == "__main__":
    main()
