#!/usr/bin/env python3
"""
Deterministic 1400x1400 RGB PNG cover art generator for Alpha Radar Hub Micro-Podcast.

Apple Podcasts / Spotify / Xiaoyuzhou compliant:
- Exact dimensions: 1400 x 1400 px
- Color space: RGB (no alpha channel)
- Format: PNG

Usage:
  uv run --with pillow python3 scripts/generate_podcast_cover.py --output public/podcast-cover.png
"""

import argparse
import math
import os
from PIL import Image, ImageDraw, ImageFont

SIZE = 1400

FONT_CANDIDATES_BOLD = [
    "/System/Library/Fonts/Avenir Next.ttc",
    "/System/Library/Fonts/HelveticaNeue.ttc",
    "/System/Library/Fonts/Helvetica.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
]

FONT_CANDIDATES_CJK = [
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/PingFang.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
]

FONT_CANDIDATES_MONO = [
    "/System/Library/Fonts/Menlo.ttc",
    "/System/Library/Fonts/Monaco.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
]


def load_font(candidates: list[str], size: int, index: int = 0) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for path in candidates:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size=size, index=index)
            except Exception:
                try:
                    return ImageFont.truetype(path, size=size)
                except Exception:
                    continue
    return ImageFont.load_default()


def blend_rgb(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    return (
        int(c1[0] + (c2[0] - c1[0]) * t),
        int(c1[1] + (c2[1] - c1[1]) * t),
        int(c1[2] + (c2[2] - c1[2]) * t),
    )


def generate_cover(output_path: str) -> None:
    # Base deep-space slate background (#070b14) with subtle radial glow
    img = Image.new("RGB", (SIZE, SIZE), (7, 11, 20))
    px = img.load()

    # Deterministic radial glow (top-left cyan, bottom-right indigo)
    # Render at 350x350 then upscale smoothly for speed + buttery gradient
    small = Image.new("RGB", (350, 350), (7, 11, 20))
    spx = small.load()
    for y in range(350):
        ny = y / 349.0
        for x in range(350):
            nx = x / 349.0
            d1 = math.hypot(nx - 0.18, ny - 0.16)
            d2 = math.hypot(nx - 0.85, ny - 0.82)
            d3 = math.hypot(nx - 0.50, ny - 0.44)

            g1 = max(0.0, 1.0 - d1 / 0.72) ** 2.2
            g2 = max(0.0, 1.0 - d2 / 0.78) ** 2.2
            g3 = max(0.0, 1.0 - d3 / 0.52) ** 2.6

            r = 7 + 22 * g1 + 44 * g2 + 12 * g3
            g = 11 + 66 * g1 + 48 * g2 + 36 * g3
            b = 20 + 98 * g1 + 116 * g2 + 64 * g3
            spx[x, y] = (
                min(255, int(r)),
                min(255, int(g)),
                min(255, int(b)),
            )

    img = small.resize((SIZE, SIZE), Image.Resampling.BICUBIC)
    overlay = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    # Subtle technical grid lines
    grid_step = 70
    for pos in range(grid_step, SIZE, grid_step):
        draw.line([(pos, 0), (pos, SIZE)], fill=(148, 163, 184, 14), width=1)
        draw.line([(0, pos), (SIZE, pos)], fill=(148, 163, 184, 14), width=1)

    # Radar concentric rings centered slightly above middle
    cx, cy = 700, 560
    ring_radii = [140, 250, 360, 470, 580]
    for idx, r in enumerate(ring_radii):
        alpha = 68 if idx % 2 == 0 else 36
        draw.ellipse(
            [cx - r, cy - r, cx + r, cy + r],
            outline=(56, 189, 248, alpha),
            width=3 if idx == 2 else 2,
        )

    # Crosshair axes through radar center
    draw.line([(cx - 600, cy), (cx + 600, cy)], fill=(56, 189, 248, 32), width=2)
    draw.line([(cx, cy - 520), (cx, cy + 520)], fill=(56, 189, 248, 32), width=2)

    # Radar sweep wedge (emerald-cyan translucent arc)
    sweep_r = 470
    for step in range(42):
        angle_start = -58 + step
        angle_end = angle_start + 1.4
        alpha = int(6 + (step / 42.0) * 52)
        draw.pieslice(
            [cx - sweep_r, cy - sweep_r, cx + sweep_r, cy + sweep_r],
            start=angle_start,
            end=angle_end,
            fill=(56, 189, 248, alpha),
        )
    # Bright leading sweep ray
    rad_angle = math.radians(-16)
    draw.line(
        [(cx, cy), (cx + int(sweep_r * math.cos(rad_angle)), cy + int(sweep_r * math.sin(rad_angle)))],
        fill=(52, 211, 153, 210),
        width=4,
    )

    # Radar ping blips (detected open-source alpha nodes)
    blips = [
        (cx + 210, cy - 160, 14, (52, 211, 153)),
        (cx - 280, cy - 120, 11, (56, 189, 248)),
        (cx + 310, cy + 95, 10, (129, 140, 248)),
        (cx - 190, cy + 210, 9, (52, 211, 153)),
    ]
    for bx, by, br, color in blips:
        draw.ellipse([bx - br * 2.4, by - br * 2.4, bx + br * 2.4, by + br * 2.4], fill=(*color, 45))
        draw.ellipse([bx - br, by - br, bx + br, by + br], fill=(*color, 235))

    # Central glowing badge card
    badge_size = 240
    bx0, by0 = cx - badge_size // 2, cy - badge_size // 2
    bx1, by1 = cx + badge_size // 2, cy + badge_size // 2
    draw.rounded_rectangle(
        [bx0 - 16, by0 - 16, bx1 + 16, by1 + 16],
        radius=62,
        fill=(56, 189, 248, 36),
        outline=(56, 189, 248, 120),
        width=3,
    )
    draw.rounded_rectangle(
        [bx0, by0, bx1, by1],
        radius=50,
        fill=(14, 24, 46, 245),
        outline=(56, 189, 248, 220),
        width=4,
    )

    # Stylized waveform bars flanking the badge
    bar_heights_left = [34, 62, 94, 52, 118, 76, 44, 86, 56, 30]
    bar_heights_right = [30, 56, 86, 44, 76, 118, 52, 94, 62, 34]
    bar_w = 14
    bar_gap = 12
    for i, h in enumerate(bar_heights_left):
        x = bx0 - 46 - (len(bar_heights_left) - 1 - i) * (bar_w + bar_gap)
        color = blend_rgb((56, 189, 248), (129, 140, 248), i / max(1, len(bar_heights_left) - 1))
        draw.rounded_rectangle([x - bar_w, cy - h, x, cy + h], radius=7, fill=(*color, 225))
    for i, h in enumerate(bar_heights_right):
        x = bx1 + 46 + i * (bar_w + bar_gap)
        color = blend_rgb((52, 211, 153), (56, 189, 248), i / max(1, len(bar_heights_right) - 1))
        draw.rounded_rectangle([x, cy - h, x + bar_w, cy + h], radius=7, fill=(*color, 225))

    # Top eyebrow pill
    pill_w, pill_h = 620, 64
    px0 = (SIZE - pill_w) // 2
    py0 = 96
    draw.rounded_rectangle(
        [px0, py0, px0 + pill_w, py0 + pill_h],
        radius=32,
        fill=(14, 21, 38, 220),
        outline=(56, 189, 248, 130),
        width=2,
    )

    # Bottom typography panel
    panel_x0, panel_y0, panel_x1, panel_y1 = 96, 860, SIZE - 96, SIZE - 92
    draw.rounded_rectangle(
        [panel_x0, panel_y0, panel_x1, panel_y1],
        radius=40,
        fill=(11, 18, 34, 228),
        outline=(148, 163, 184, 72),
        width=2,
    )
    # Accent top bar inside panel
    draw.rounded_rectangle(
        [panel_x0 + 48, panel_y0 + 36, panel_x0 + 210, panel_y0 + 46],
        radius=5,
        fill=(56, 189, 248, 255),
    )

    # Outer frame border
    draw.rounded_rectangle([32, 32, SIZE - 32, SIZE - 32], radius=48, outline=(148, 163, 184, 52), width=3)

    # Composite overlay onto base RGB image
    composed = Image.alpha_composite(img.convert("RGBA"), overlay).convert("RGB")
    tdraw = ImageDraw.Draw(composed)

    # Typography
    font_alpha = load_font(FONT_CANDIDATES_BOLD, 160, index=0)
    font_pill = load_font(FONT_CANDIDATES_MONO, 28, index=0)
    font_title = load_font(FONT_CANDIDATES_BOLD, 98, index=0)
    font_cjk_main = load_font(FONT_CANDIDATES_CJK, 68, index=0)
    font_sub = load_font(FONT_CANDIDATES_CJK, 34, index=0)
    font_meta = load_font(FONT_CANDIDATES_MONO, 28, index=0)

    # Draw Greek alpha mark in center badge
    alpha_text = "α"
    abbox = tdraw.textbbox((0, 0), alpha_text, font=font_alpha)
    aw, ah = abbox[2] - abbox[0], abbox[3] - abbox[1]
    tdraw.text(
        (cx - aw / 2 - abbox[0], cy - ah / 2 - abbox[1] - 4),
        alpha_text,
        font=font_alpha,
        fill=(56, 189, 248),
    )

    # Top pill label
    pill_text = "AUTOMATED TECH MICRO-PODCAST"
    pbbox = tdraw.textbbox((0, 0), pill_text, font=font_pill)
    pw, ph = pbbox[2] - pbbox[0], pbbox[3] - pbbox[1]
    tdraw.text(
        (SIZE / 2 - pw / 2 - pbbox[0], py0 + (pill_h - ph) / 2 - pbbox[1]),
        pill_text,
        font=font_pill,
        fill=(56, 189, 248),
    )

    # Main Title
    tdraw.text((panel_x0 + 48, panel_y0 + 68), "ALPHA RADAR", font=font_title, fill=(241, 245, 249))
    tdraw.text((panel_x0 + 48, panel_y0 + 190), "AI 算力与开源微播客", font=font_cjk_main, fill=(56, 189, 248))
    tdraw.text(
        (panel_x0 + 48, panel_y0 + 286),
        "多云 GPU 比价 · LLM API 账单 · 防套壳开源雷达",
        font=font_sub,
        fill=(148, 163, 184),
    )
    tdraw.text(
        (panel_x0 + 48, panel_y0 + 362),
        "DUAL-HOST BRIEFING  |  RSS 2.0  |  ALPHA-RADAR-HUB",
        font=font_meta,
        fill=(52, 211, 153),
    )

    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    # Save explicitly as RGB PNG without alpha
    assert composed.mode == "RGB"
    assert composed.size == (SIZE, SIZE)
    composed.save(output_path, format="PNG", optimize=True)
    print(f"[podcast-cover] Generated {composed.size[0]}x{composed.size[1]} {composed.mode} PNG -> {output_path} ({os.path.getsize(output_path)} bytes)")


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate 1400x1400 RGB PNG podcast cover art.")
    parser.add_argument("--output", default="public/podcast-cover.png", help="Output PNG path")
    args = parser.parse_args()
    generate_cover(args.output)


if __name__ == "__main__":
    main()
