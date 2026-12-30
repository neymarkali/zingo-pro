#!/usr/bin/env python3
"""Generate ZINGO YouTube Shorts thumbnails (1080x1920) and the channel banner.

Usage: python3 youtube/make_thumbs.py
Outputs: youtube/thumbs/01.jpg .. 12.jpg, youtube/banner.jpg
Requires: pillow, arabic-reshaper, python-bidi; fonts in youtube/fonts/.
Edit VIDEO_THUMBS below to change the text and rerun.
"""
import os
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import arabic_reshaper
from bidi.algorithm import get_display

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FONT_BLACK = os.path.join(HERE, "fonts", "NotoKufiArabic.ttf")
FONT_BOLD = os.path.join(HERE, "fonts", "NotoKufiArabic.ttf")
WEIGHT_BLACK = "Black"
WEIGHT_BOLD = "Bold"
LOGO = os.path.join(ROOT, "public", "icon-512.png")
OUT = os.path.join(HERE, "thumbs")
BANNER_OUT = os.path.join(HERE, "banner.jpg")

NEON = (57, 255, 106)
WHITE = (255, 255, 255)
MUTED = (160, 190, 210)

# line1 (white) / line2 (neon green) — sports facts series
VIDEO_THUMBS = [
    ("٧ ثواني", "أسرع هدف"),
    ("١٩٣٠", "١٣ فريق بس"),
    ("كلب بطل", "١٩٦٦"),
    ("٤٨ منتخب", "١٠٤ مباراة"),
    ("١٩٥٠", "خسروا بالبيت"),
    ("١٤٩ - ٠", "مباراة واحدة"),
    ("١٩٨٢", "أول ركلات ترجيح"),
    ("٣٦ فريق", "٨ مباريات"),
    ("٩٦ متر", "حارس سجّل"),
    ("١٩٧٠", "الكأس للأبد"),
    ("٣٢ فريق", "مونديال الأندية"),
    ("٢٠٠٤", "ما حدا توقّعها"),
]


def shape(text):
    return get_display(arabic_reshaper.reshape(text))


def bg_gradient(w, h, top=(6, 18, 34), bottom=(2, 6, 13)):
    img = Image.new("RGB", (w, h), bottom)
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(1, h - 1)
        d.line(
            [(0, y), (w, y)],
            fill=tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)),
        )
    return img


def add_glow(img, cx, cy, rx, ry, color=(20, 120, 60), alpha=150, blur=140):
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=color + (alpha,))
    layer = layer.filter(ImageFilter.GaussianBlur(blur))
    img.alpha_composite(layer)


def load_font(path, size, weight):
    f = ImageFont.truetype(path, size)
    try:
        f.set_variation_by_name(weight)
    except Exception:
        pass
    return f


def fit_font(text, font_path, max_width, start, weight=WEIGHT_BLACK):
    size = start
    while size > 30:
        f = load_font(font_path, size, weight)
        box = f.getbbox(text)
        if box[2] - box[0] <= max_width:
            return f, size
        size -= 4
    return load_font(font_path, 30, weight), 30


def draw_text_centered(img, cx, cy, text, font, fill, stroke=8, stroke_fill=(0, 0, 0), glow=True):
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.text((cx, cy), text, font=font, fill=fill, anchor="mm",
           stroke_width=stroke, stroke_fill=stroke_fill)
    if glow:
        g = Image.new("RGBA", img.size, (0, 0, 0, 0))
        dg = ImageDraw.Draw(g)
        dg.text((cx, cy), text, font=font, fill=fill[:3] + (170,), anchor="mm",
                stroke_width=stroke, stroke_fill=fill[:3] + (170,))
        g = g.filter(ImageFilter.GaussianBlur(22))
        img.alpha_composite(g)
    img.alpha_composite(layer)


def rounded_logo(size):
    logo = Image.open(LOGO).convert("RGBA").resize((size, size), Image.LANCZOS)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=size // 4, fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(logo, (0, 0), mask)
    return out


def logo_with_glow(img, cx, cy, size):
    logo = rounded_logo(size)
    g = Image.new("RGBA", img.size, (0, 0, 0, 0))
    glow = Image.new("RGBA", (size, size), (57, 255, 106, 220))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=size // 4, fill=255)
    glow.putalpha(mask)
    g.paste(glow, (cx - size // 2, cy - size // 2), mask)
    g = g.filter(ImageFilter.GaussianBlur(36))
    img.alpha_composite(g)
    img.alpha_composite(logo, (cx - size // 2, cy - size // 2))


def make_thumb(n, line1, line2):
    W, H = 1080, 1920
    img = bg_gradient(W, H).convert("RGBA")
    add_glow(img, W // 2, H // 2, 520, 600, color=(16, 110, 55), alpha=170, blur=170)
    add_glow(img, W // 2, 320, 300, 200, color=(57, 255, 106), alpha=90, blur=120)

    # brand block at top
    logo_with_glow(img, W // 2, 250, 240)
    brand_font = load_font(FONT_BLACK, 52, WEIGHT_BLACK)
    draw_text_centered(img, W // 2, 440, "ZINGO", brand_font, NEON, stroke=4, glow=True)

    # main text
    t1, t2 = shape(line1), shape(line2)
    f1, _ = fit_font(t1, FONT_BLACK, 940, 190)
    f2, _ = fit_font(t2, FONT_BLACK, 940, 150)
    draw_text_centered(img, W // 2, 790, t1, f1, WHITE, stroke=10, glow=True)
    draw_text_centered(img, W // 2, 1040, t2, f2, NEON, stroke=8, glow=True)

    # bottom strip
    d = ImageDraw.Draw(img)
    strip_y = 1620
    d.rounded_rectangle([160, strip_y - 52, W - 160, strip_y + 52], radius=52,
                        fill=(6, 20, 38, 235), outline=(57, 255, 106, 200), width=4)
    foot_font = load_font(FONT_BOLD, 40, WEIGHT_BOLD)
    draw_text_centered(img, W // 2, strip_y - 2,
                       shape("حقائق كرة القدم • ZINGO"), foot_font, MUTED,
                       stroke=0, glow=False)

    # thin accent line top and bottom
    d.rectangle([0, 0, W, 14], fill=NEON)
    d.rectangle([0, H - 14, W, H], fill=NEON)

    out = img.convert("RGB")
    path = os.path.join(OUT, f"{n:02d}.jpg")
    out.save(path, quality=92)
    return path


def make_banner():
    W, H = 2560, 1440
    img = bg_gradient(W, H).convert("RGBA")
    add_glow(img, 1100, H // 2, 700, 500, color=(16, 110, 55), alpha=180, blur=220)
    add_glow(img, 860, H // 2, 320, 260, color=(57, 255, 106), alpha=90, blur=140)

    # safe area centre: 1546x423 -> x 507..2053, y 508..931
    d = ImageDraw.Draw(img)
    title = shape("ZINGO — حقائق كرة القدم")
    sub = shape("حقائق غريبة • تاريخية • جديدة")
    # logo on the right edge of the safe area, text block to its left
    logo_cx, logo_cy, logo_size = 1880, 720, 240
    max_text_w = (logo_cx - logo_size // 2 - 50) - 560
    title_font, _ = fit_font(title, FONT_BLACK, max_text_w, 108, WEIGHT_BLACK)
    sub_font, _ = fit_font(sub, FONT_BOLD, max_text_w, 46, WEIGHT_BOLD)
    end_x = logo_cx - logo_size // 2 - 50
    logo_with_glow(img, logo_cx, logo_cy, logo_size)
    d = ImageDraw.Draw(img)
    tw = d.textlength(title, font=title_font)
    d.text((end_x - tw, 590), title, font=title_font, fill=WHITE,
           stroke_width=6, stroke_fill=(0, 0, 0))
    sw = d.textlength(sub, font=sub_font)
    d.text((end_x - sw, 730), sub, font=sub_font, fill=NEON)
    d.rectangle([0, 0, W, 16], fill=NEON)
    d.rectangle([0, H - 16, W, H], fill=NEON)
    img.convert("RGB").save(BANNER_OUT, quality=92)
    return BANNER_OUT


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    for i, (a, b) in enumerate(VIDEO_THUMBS, 1):
        print(make_thumb(i, a, b))
    print(make_banner())
