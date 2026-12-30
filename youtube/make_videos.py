#!/usr/bin/env python3
"""Generate ZINGO YouTube Shorts videos (1080x1920, 30 fps, ~20-24 s) for the football-facts series.

Usage:
    python3 youtube/make_videos.py          # all 12 videos
    python3 youtube/make_videos.py 3 5      # only videos 3..5 (1-based)
Outputs:
    youtube/videos/01.mp4 ... 12.mp4
Requires: pillow, arabic-reshaper, python-bidi, numpy, ffmpeg on PATH.
Edit VIDEOS below to change the text, then rerun.
"""
import json
import math
import os
import subprocess
import sys
import wave

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from make_thumbs import (  # noqa: E402
    FONT_BLACK, FONT_BOLD, MUTED, NEON, WEIGHT_BLACK, WEIGHT_BOLD, WHITE,
    add_glow, bg_gradient, draw_text_centered, fit_font, load_font, logo_with_glow, shape,
)

OUT = os.path.join(HERE, "videos")
AUDIO = os.path.join(HERE, "audio", "beat.wav")
W, H, FPS = 1080, 1920, 30

# kind: غريب / تاريخي / جديد
# hook = (big number line, second line)
# body = list of chunks, each chunk = tuple of 1-2 lines
# question = tuple of 1-2 lines
VIDEOS = [
    dict(kind="حقيقة غريبة",
         hook=("٧.٦٩ ثانية", "أسرع هدف بالدوري الإنجليزي"),
         body=[("ساوثهامبتون ضد واتفورد", "نيسان ٢٠١٩"),
               ("الكرة وصلت عندو بعد رمية البداية", "وشوتها عالمرمى"),
               ("الرقم لسا مسجّل لحد اليوم",)],
         question=("شو أسرع هدف", "شفته بحياتك؟")),
    dict(kind="حقيقة تاريخية",
         hook=("١٩٣٠", "أول كأس عالم: ١٣ فريق بس"),
         body=[("أوروغواي ١٩٣٠", "من أوروبا سافرت ٤ منتخبات بس"),
               ("فرنسا، بلجيكا، رومانيا، ويوغوسلافيا", "الرحلة كانت شهر بالسفينة"),
               ("وأوروغواي فازت ٤-٢ على الأرجنتين", "بالنهائي")],
         question=("كنت تعرف إنو أول مونديال", "كان ١٣ فريق؟")),
    dict(kind="حقيقة غريبة",
         hook=("كأس العالم انسرقت", "واللي لقاها كان كلب"),
         body=[("إنكلترا ١٩٦٦، قبل المونديال", "الكأس انسرقت من معرض بلندن"),
               ("والشرطة ما لقيتها", "كلب اسمه بيكلز شمّها تحت شجرة"),
               ("والكأس رجعت",)],
         question=("مين البطل برأيك؟", "بيكلز ولا الشرطة؟")),
    dict(kind="جديد",
         hook=("٤٨ منتخب", "و١٠٤ مباراة"),
         body=[("أكبر كأس عالم بالتاريخ", "أول مرة بثلاث دول مستضيفة"),
               ("أمريكا، كندا، والمكسيك", "١٢ مجموعة، ٤ فرق بكل مجموعة"),
               ("وأول مرة دور الـ٣٢", "أحسن ٨ ثوالث كمان تتأهل")],
         question=("شو رأيك بالنظام الجديد؟", "أكتر ولا أقل حماس؟")),
    dict(kind="حقيقة تاريخية",
         hook=("١٩٥٠", "٢٠٠ ألف برازيلي بالماراكانا"),
         body=[("البرازيل كانت بدها تعادل بس", "ما كان فيه نهائي رسمي"),
               ("آخر مباراة: البرازيل × أوروغواي", "البرازيل متصدرة والتعادل يكفيها"),
               ("أوروغواي فازت ٢-١", "صارت تعرف بماراكانازو")],
         question=("أكبر مفاجأة بتاريخ المونديال؟", "ولا في أكبر منها؟")),
    dict(kind="حقيقة غريبة",
         hook=("١٤٩ - ٠", "مباراة انتهت هيك"),
         body=[("مدغشقر، ٢٠٠٢", "فريق SOE خسر ١٤٩-٠"),
               ("بالأهداف العكسية", "الفريق الثاني كان محتجّ على التحكيم"),
               ("وقعد يسجّل بعكس مرماه", "النتيجة بغينيس كأكبر فوز بالتاريخ")],
         question=("عادي تعتبر هيك مباراة؟", "اكتب برأيك")),
    dict(kind="حقيقة تاريخية",
         hook=("١٩٨٢", "أول ركلات ترجيح بكأس العالم"),
         body=[("قبلها ما كان في ركلات ترجيح", "بالمونديال"),
               ("نصف نهائي ١٩٨٢", "ألمانيا الغربية × فرنسا ٣-٣"),
               ("ركلات الترجيح حسمتها لألمانيا ٥-٤", "ومن يومها صارت أشهر لحظة بالمونديال")],
         question=("شو أحسن ركلة ترجيح", "بتتذكرها؟")),
    dict(kind="جديد",
         hook=("٣٦ فريق", "و٨ مباريات لكل فريق"),
         body=[("دوري أبطال أوروبا ما عاد مثل قبل", "من موسم ٢٠٢٤-٢٥"),
               ("جدول واحد كبير بدل المجموعات", "كل فريق يلعب ضد ٨ فرق مختلفة"),
               ("أول ٨ يتأهلون مباشرة", "ومن ٩ لـ٢٤ ملحق، والباقي يخرج")],
         question=("النظام الجديد أحسن", "ولا القديم؟")),
    dict(kind="حقيقة غريبة",
         hook=("٩٦ متر", "حارس سجّل هدف"),
         body=[("توم كينغ، حارس نيوبورت", "ضد تشيلتنهام، ٢٠٢١"),
               ("شوت الكرة من منطقة جزاؤه", "ووقفت بالمرمى الثاني"),
               ("أطول هدف بالتاريخ بغينيس", "وبالبريميرليغ: بيغوفيتش ٩١.٩ متر، ٢٠١٣")],
         question=("أطول هدف شفته؟", "اكتبو بالتعليقات")),
    dict(kind="حقيقة تاريخية",
         hook=("١٩٧٠", "الكأس صارت للأبد"),
         body=[("قانون الفيفا وقتها", "أول منتخب يجيب ٣ كؤوس ياخد الكأس للأبد"),
               ("البرازيل فازت ١٩٥٨ و١٩٦٢", "وبـ١٩٧٠ كمّلت الثالثة"),
               ("الكأس بقت عندهم", "وسنة ١٩٨٣ انسرقت... ولحد اليوم مفقودة")],
         question=("وين برأيك الكأس اليوم؟", "اكتب بالتعليقات")),
    dict(kind="جديد",
         hook=("٣٢ فريق", "مونديال الأندية صار أكبر"),
         body=[("بطولة الأندية اللي كانت ٧ فرق", "صارت ٣٢ فريق من ٦ قارات"),
               ("من ٢٠٢٥ كل ٤ سنين", "بدل سنتين"),
               ("أول نسخة كانت بأمريكا", "والفايز تشيلسي الإنجليزي")],
         question=("مين فريقك المفضل", "بهالبطولة؟")),
    dict(kind="حقيقة تاريخية",
         hook=("٢٠٠٤", "ما حدا توقّعها"),
         body=[("اليونان كانت من أقل المنتخبات ترشيحاً", "وبالطريق طلّعت فرنسا وإنجلترا والتشيك"),
               ("وبالنهائي هزمت البرتغال ١-٠", "بالبيت عندها"),
               ("أول لقب كبير بتاريخها",)],
         question=("مفاجأة أكبر من اليونان", "ولا ليستر سيتي ٢٠١٦؟")),
]


# ---------------------------------------------------------------- music ----
SR = 44100
BPM = 120
STEP = 60.0 / BPM / 4          # one 16th note = 0.125 s
BARS = 4
LOOP = BARS * 16 * STEP        # 8 s loop


def _exp(n, decay):
    return np.exp(-np.arange(n) / SR / decay)


def _kick():
    n = int(0.32 * SR)
    t = np.arange(n) / SR
    f = 44 + 120 * np.exp(-t / 0.028)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.11)


def _bass(freq, dur=0.42):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = freq * (1 + 0.55 * np.exp(-t / 0.02))
    ph = 2 * np.pi * np.cumsum(f) / SR
    tone = np.sin(ph) + 0.25 * np.sin(2 * ph)
    return tone * np.exp(-t / 0.16) * np.minimum(1.0, t / 0.004)


def _snare():
    rng = np.random.default_rng(7)
    n = int(0.22 * SR)
    t = np.arange(n) / SR
    noise = rng.standard_normal(n)
    noise = np.concatenate([[0], np.diff(noise)])          # bright
    body = np.sin(2 * np.pi * 185 * t) * np.exp(-t / 0.03)
    return (0.7 * noise * _exp(n, 0.055) + 0.5 * body) * 0.55


def _hat(open_=False):
    rng = np.random.default_rng(11)
    n = int((0.16 if open_ else 0.05) * SR)
    noise = rng.standard_normal(n)
    noise = np.diff(noise)
    noise = np.concatenate([noise, [0]])
    return noise * _exp(n, 0.05 if open_ else 0.012) * 0.28


def _add(buf, sample, at):
    i = int(round(at * SR))
    if i >= len(buf):
        return
    j = min(len(buf), i + len(sample))
    buf[i:j] += sample[: j - i]


def make_beat(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    buf = np.zeros(int(LOOP * SR) + SR)
    kick, snare, hat, ohat = _kick(), _snare(), _hat(), _hat(True)
    kick_steps = [[0, 7, 10], [0, 6, 10, 13], [0, 7, 10], [0, 3, 10, 12]]
    bass_freqs = [[55.0, 55.0, 65.4], [55.0, 49.0, 65.4, 55.0], [55.0, 55.0, 61.7], [49.0, 49.0, 55.0, 49.0]]
    for bar in range(BARS):
        base = bar * 16 * STEP
        for i, s in enumerate(kick_steps[bar]):
            _add(buf, kick * 0.95, base + s * STEP)
            _add(buf, _bass(bass_freqs[bar][i]) * 0.42, base + s * STEP)
        for s in (4, 12):
            _add(buf, snare, base + s * STEP)
        for s in range(16):
            amp = 0.85 if s % 2 == 0 else 0.5
            if s == 14 and bar % 2 == 1:
                _add(buf, ohat * amp, base + s * STEP)
            else:
                _add(buf, hat * amp, base + s * STEP)
    buf = buf[: int(LOOP * SR)]
    buf = np.tanh(buf * 1.15) * 0.82
    mono = buf.astype(np.float32)
    d = int(0.008 * SR)
    right = np.concatenate([np.zeros(d, np.float32), mono[:-d]]) * 0.92
    stereo = np.stack([mono, right], axis=1)
    pcm = (np.clip(stereo, -1, 1) * 32767).astype("<i2")
    with wave.open(path, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    return path


# ------------------------------------------------------------ rendering ----
GLOW_SIZE = 760


def make_moving_glow():
    g = Image.new("RGBA", (GLOW_SIZE, GLOW_SIZE), (0, 0, 0, 0))
    d = ImageDraw.Draw(g)
    c = GLOW_SIZE // 2
    d.ellipse([c - 210, c - 210, c + 210, c + 210], fill=(57, 255, 106, 60))
    return g.filter(ImageFilter.GaussianBlur(120))


def build_base(tag):
    img = bg_gradient(W, H).convert("RGBA")
    add_glow(img, W // 2, 900, 520, 600, color=(16, 110, 55), alpha=150, blur=170)
    add_glow(img, W // 2, 280, 300, 200, color=(57, 255, 106), alpha=70, blur=120)
    logo_with_glow(img, W // 2, 190, 170)
    draw_text_centered(img, W // 2, 335, "ZINGO", load_font(FONT_BLACK, 42, WEIGHT_BLACK),
                       NEON, stroke=3, glow=False)
    # kind pill
    tf = load_font(FONT_BOLD, 34, WEIGHT_BOLD)
    t = shape(tag)
    tw = ImageDraw.Draw(img).textlength(t, font=tf)
    d = ImageDraw.Draw(img)
    py, pw = 415, tw / 2 + 46
    d.rounded_rectangle([W / 2 - pw, py - 32, W / 2 + pw, py + 32], radius=32,
                        fill=(6, 20, 38, 235), outline=(57, 255, 106, 190), width=3)
    draw_text_centered(img, W // 2, py - 2, t, tf, MUTED, stroke=0, glow=False)
    # footer pill
    fy = 1670
    d.rounded_rectangle([210, fy - 46, W - 210, fy + 46], radius=46,
                        fill=(6, 20, 38, 235), outline=(57, 255, 106, 200), width=4)
    draw_text_centered(img, W // 2, fy - 2, shape("حقائق كرة القدم • ZINGO"),
                       load_font(FONT_BOLD, 36, WEIGHT_BOLD), MUTED, stroke=0, glow=False)
    d.rectangle([0, 0, W, 12], fill=NEON)
    d.rectangle([0, H - 12, W, H], fill=NEON)
    return img


def render_lines(lines, colors, ys, start_size, weights, max_w=950):
    """Return (cropped RGBA layer, x0, y0)."""
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    for text, color, y, start, weight in zip(lines, colors, ys, start_size, weights):
        t = shape(text)
        font, _ = fit_font(t, FONT_BOLD, max_w, start, weight=weight)
        draw_text_centered(layer, W // 2, y, t, font, color, stroke=8, glow=True)
    box = layer.getbbox()
    pad = 20
    box = (max(0, box[0] - pad), max(0, box[1] - pad), min(W, box[2] + pad), min(H, box[3] + pad))
    return layer.crop(box), box[0], box[1]


def build_scenes(v):
    scenes = []  # (dur, layer, x0, y0)
    # hook: line1 white big, line2 neon
    l1, x0, y0 = render_lines(v["hook"], [WHITE, NEON], [800, 1045], [230, 150],
                              [WEIGHT_BLACK, WEIGHT_BLACK])
    scenes.append((3.1, l1, x0, y0))
    for chunk in v["body"]:
        chars = sum(len(c) for c in chunk)
        dur = min(6.6, max(4.2, 2.0 + chars / 13.0))
        if len(chunk) == 1:
            layer, x0, y0 = render_lines(chunk, [WHITE], [960], [130], [WEIGHT_BLACK])
        else:
            layer, x0, y0 = render_lines(chunk, [WHITE, WHITE], [880, 1050], [102, 102],
                                         [WEIGHT_BLACK, WEIGHT_BOLD])
        scenes.append((dur, layer, x0, y0))
    q = v["question"]
    qc = sum(len(c) for c in q)
    qdur = min(5.0, max(3.6, 2.6 + qc / 13.0))
    layer, x0, y0 = render_lines(q, [NEON, WHITE], [890, 1060], [132, 124],
                                 [WEIGHT_BLACK, WEIGHT_BLACK])
    scenes.append((qdur, layer, x0, y0))
    return scenes


def smooth(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def render_video(n, v, beat):
    scenes = build_scenes(v)
    total = sum(s[0] for s in scenes)
    nframes = int(round(total * FPS))
    base = build_base(v["kind"])
    glow = make_moving_glow()
    out = os.path.join(OUT, f"{n:02d}.mp4")
    cmd = [
        "ffmpeg", "-y", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        "-stream_loop", "-1", "-i", beat,
        "-t", f"{total:.3f}",
        "-af", f"afade=t=in:st=0:d=0.08,afade=t=out:st={total - 0.7:.3f}:d=0.7,volume=0.9",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-shortest", out,
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    orig_alphas = [s[1].getchannel("A") for s in scenes]
    # scene start times
    starts = []
    acc = 0.0
    for s in scenes:
        starts.append(acc)
        acc += s[0]
    cur = 0
    for f in range(nframes):
        t = f / FPS
        while cur < len(scenes) - 1 and t >= starts[cur] + scenes[cur][0]:
            cur += 1
        frame = base.copy()
        gx = int(W / 2 + 250 * math.sin(t * 0.55) - GLOW_SIZE / 2)
        gy = int(920 + 240 * math.cos(t * 0.41) - GLOW_SIZE / 2)
        frame.alpha_composite(glow, dest=(max(0, gx), max(0, gy - 0)) if gx >= 0 and gy >= 0 else (0, 0))
        # progress bar
        d = ImageDraw.Draw(frame)
        bar_x0, bar_x1, bar_y = 140, W - 140, 1560
        d.rounded_rectangle([bar_x0, bar_y, bar_x1, bar_y + 10], radius=5, fill=(30, 60, 50, 255))
        p = t / total
        d.rounded_rectangle([bar_x0, bar_y, bar_x0 + int((bar_x1 - bar_x0) * p), bar_y + 10],
                            radius=5, fill=NEON + (255,))
        # active scene text
        dur, layer, x0, y0 = scenes[cur]
        lt = t - starts[cur]
        fin = smooth(lt / 0.32)
        fout = smooth((dur - lt) / 0.25)
        fa = min(fin, fout)
        if fa > 0.01:
            alpha = orig_alphas[cur].point(lambda val, k=fa: int(val * k))
            layer.putalpha(alpha)
            dy = int((1 - fin) * 55)
            frame.alpha_composite(layer, dest=(x0, y0 + dy))
        proc.stdin.write(frame.convert("RGB").tobytes())
    proc.stdin.close()
    rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f"ffmpeg failed for video {n} (exit {rc})")
    info = (total, [round(s[0], 2) for s in scenes])
    print(f"{out}  {total:.1f}s  scenes={info[1]}", flush=True)
    return total


def main():
    os.makedirs(OUT, exist_ok=True)
    first = int(sys.argv[1]) if len(sys.argv) > 1 else 1
    last = int(sys.argv[2]) if len(sys.argv) > 2 else len(VIDEOS)
    if not os.path.exists(AUDIO):
        print("music:", make_beat(AUDIO), flush=True)
    manifest = {}
    mpath = os.path.join(OUT, "manifest.json")
    if os.path.exists(mpath):
        try:
            manifest = json.load(open(mpath, encoding="utf-8"))
        except Exception:
            manifest = {}
    for n in range(first, last + 1):
        dur = render_video(n, VIDEOS[n - 1], AUDIO)
        manifest[f"{n:02d}"] = {"file": f"videos/{n:02d}.mp4", "seconds": round(dur, 1)}
        json.dump(manifest, open(mpath, "w", encoding="utf-8"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
