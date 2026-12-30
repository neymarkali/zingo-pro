#!/usr/bin/env python3
"""Render one ZINGO Short from youtube/script.json.

Usage:
    python3 youtube/render_short.py [--script youtube/script.json] [--out build] [--keep-tts]

Outputs in --out:
    voiceover_final.mp3    voice + SFX (+ beat if in script), loudnorm -14 LUFS
    captions.srt           captions from the real voice clip timing
    output_short.mp4       1080x1920, 30 fps, h264 + aac

Needs: ffmpeg, ffprobe, edge-tts (network), pillow, numpy, arabic-reshaper, python-bidi.
"""
import argparse
import asyncio
import json
import os
import re
import subprocess
import sys
import wave

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

from make_thumbs import NEON, WHITE, WEIGHT_BLACK, WEIGHT_BOLD  # noqa: E402
from make_videos import (  # noqa: E402
    FPS, GLOW_SIZE, H, W, build_base, make_moving_glow, render_lines, smooth,
)

SR = 48000
PRE_ROLL = 0.08      # voice start of scene 0
GAP = 0.18           # silence kept between two voice clips
TAIL = 0.25          # extra hold after the last word
SFX_GAIN = {"whoosh": 0.32, "impact": 0.5, "riser": 0.22, "ding": 0.28}
HARAKAT = re.compile(r"[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]")

SFX_FILES = {}  # name -> numpy mono float32 at SR


# ------------------------------------------------------------------ SFX ----
def _envelope(n, attack=0.01, decay=0.12):
    t = np.arange(n) / SR
    return np.minimum(1.0, t / attack) * np.exp(-t / decay)


def _sfx(name):
    rng = np.random.default_rng(5)
    if name == "whoosh":
        n = int(0.45 * SR)
        noise = np.diff(rng.standard_normal(n), prepend=0)
        t = np.linspace(0, 1, n)
        env = np.sin(np.pi * t) ** 2
        return (noise * env * 0.5).astype(np.float32)
    if name == "impact":
        n = int(0.55 * SR)
        t = np.arange(n) / SR
        f = 38 + 75 * np.exp(-t / 0.04)
        boom = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.13)
        click = np.diff(rng.standard_normal(n), prepend=0) * np.exp(-t / 0.012) * 0.4
        return ((boom + click) * 0.9).astype(np.float32)
    if name == "riser":
        n = int(0.6 * SR)
        t = np.arange(n) / SR
        f = 280 + 900 * (t / t[-1]) ** 2
        tone = np.sin(2 * np.pi * np.cumsum(f) / SR) * 0.5
        noise = rng.standard_normal(n) * 0.15
        env = (t / t[-1]) ** 1.5
        env[-int(0.02 * SR):] *= np.linspace(1, 0, int(0.02 * SR))
        return ((tone + noise) * env).astype(np.float32)
    if name == "ding":
        n = int(0.7 * SR)
        t = np.arange(n) / SR
        tone = (np.sin(2 * np.pi * 1320 * t) + 0.5 * np.sin(2 * np.pi * 1980 * t))
        return (tone * np.exp(-t / 0.2) * 0.6).astype(np.float32)
    raise ValueError(f"unknown sfx: {name}")


def sfx_array(name):
    if name not in SFX_FILES:
        SFX_FILES[name] = _sfx(name)
    return SFX_FILES[name]


# ------------------------------------------------------------------ TTS ----
def tts_generate(text, voice, rate, out_mp3, retries=3):
    import edge_tts

    pct = round((rate - 1.0) * 100)
    rate_str = f"{pct:+d}%"
    last = None
    for _ in range(retries):
        try:
            async def run():
                comm = edge_tts.Communicate(text, voice, rate=rate_str)
                await comm.save(out_mp3)
            asyncio.run(run())
            if os.path.getsize(out_mp3) > 1000:
                return
        except Exception as exc:  # network hiccup
            last = exc
    raise RuntimeError(f"TTS failed for: {text!r} ({last})")


def ffprobe_duration(path):
    out = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "csv=p=0", path,
    ])
    return float(out.decode().strip())


def trim_silence(src, dst):
    af = (
        "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,"
        "areverse,"
        "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,"
        "areverse"
    )
    subprocess.check_call([
        "ffmpeg", "-y", "-loglevel", "error", "-i", src,
        "-af", af, "-ar", str(SR), "-ac", "1", "-c:a", "pcm_s16le", dst,
    ])


def read_wav(path):
    with wave.open(path, "rb") as w:
        assert w.getnchannels() == 1 and w.getframerate() == SR, path
        pcm = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2")
    return pcm.astype(np.float32) / 32768.0


def write_wav(path, data):
    pcm = (np.clip(data, -1, 1) * 32767).astype("<i2")
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def add_at(buf, sample, at_sec):
    i = int(round(at_sec * SR))
    if i >= len(buf):
        return
    j = min(len(buf), i + len(sample))
    buf[i:j] += sample[: j - i]


# -------------------------------------------------------------- captions ----
def srt_time(t):
    ms = int(round(t * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def write_srt(path, captions):
    with open(path, "w", encoding="utf-8") as f:
        for i, (t0, t1, text) in enumerate(captions, 1):
            f.write(f"{i}\n{srt_time(t0)} --> {srt_time(t1)}\n{text}\n\n")


# ----------------------------------------------------------------- video ----
def scene_layer(scene):
    lines = scene["lines"]
    role = scene["role"]
    if role == "hook":
        colors, ys, sizes, weights = [WHITE, NEON], [800, 1045], [230, 150], [WEIGHT_BLACK, WEIGHT_BLACK]
    elif role == "question":
        colors, ys, sizes, weights = [NEON, WHITE], [890, 1060], [132, 124], [WEIGHT_BLACK, WEIGHT_BLACK]
    elif len(lines) == 1:
        colors, ys, sizes, weights = [WHITE], [960], [130], [WEIGHT_BLACK]
    else:
        colors, ys, sizes, weights = [WHITE, WHITE], [880, 1050], [102, 102], [WEIGHT_BLACK, WEIGHT_BOLD]
    k = len(lines)
    return render_lines(lines, colors[:k], ys[:k], sizes[:k], weights[:k])


def render_video(scenes, starts, total, audio_mp3, out_mp4):
    base = build_base(scenes[0].get("kind", "حقيقة غريبة"))
    glow = make_moving_glow()
    layers = []
    for s in scenes:
        layer, x0, y0 = scene_layer(s)
        layers.append((layer, x0, y0, layer.getchannel("A")))

    # visual boundaries: first starts at 0, others half-way in the gap
    bounds = [0.0]
    for i in range(1, len(scenes)):
        bounds.append((starts[i - 1] + voice_durs[i - 1] + starts[i]) / 2)
    bounds.append(total)

    nframes = int(round(total * FPS))
    cmd = [
        "ffmpeg", "-y", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        "-i", audio_mp3,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", "-ar", "48000",
        "-movflags", "+faststart", "-shortest", out_mp4,
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    cur = 0
    from PIL import ImageDraw
    for f in range(nframes):
        t = f / FPS
        while cur < len(scenes) - 1 and t >= bounds[cur + 1]:
            cur += 1
        frame = base.copy()
        gx = int(W / 2 + 250 * np.sin(t * 0.55) - GLOW_SIZE / 2)
        gy = int(920 + 240 * np.cos(t * 0.41) - GLOW_SIZE / 2)
        if gx >= 0 and gy >= 0:
            frame.alpha_composite(glow, dest=(gx, gy))
        d = ImageDraw.Draw(frame)
        bar_x0, bar_x1, bar_y = 140, W - 140, 1560
        d.rounded_rectangle([bar_x0, bar_y, bar_x1, bar_y + 10], radius=5, fill=(30, 60, 50, 255))
        p = t / total
        d.rounded_rectangle([bar_x0, bar_y, bar_x0 + int((bar_x1 - bar_x0) * p), bar_y + 10],
                            radius=5, fill=NEON + (255,))
        layer, x0, y0, alpha0 = layers[cur]
        s0, s1 = bounds[cur], bounds[cur + 1]
        lt = t - s0
        fa = min(smooth(lt / 0.28), smooth((s1 - t) / 0.22))
        if fa > 0.01:
            layer.putalpha(alpha0.point(lambda val, k=fa: int(val * k)))
            dy = int((1 - smooth(lt / 0.28)) * 45)
            frame.alpha_composite(layer, dest=(x0, y0 + dy))
        proc.stdin.write(frame.convert("RGB").tobytes())
    proc.stdin.close()
    rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f"ffmpeg video failed (exit {rc})")


# ------------------------------------------------------------------ main ----
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--script", default=os.path.join(HERE, "script.json"))
    ap.add_argument("--out", default=os.path.join(ROOT, "build"))
    ap.add_argument("--keep-tts", action="store_true", help="reuse existing TTS clips in out/tts")
    args = ap.parse_args()

    script = json.load(open(args.script, encoding="utf-8"))
    out = os.path.abspath(args.out)
    tts_dir = os.path.join(out, "tts")
    os.makedirs(tts_dir, exist_ok=True)

    sid = script.get("id", "short")
    voice = script.get("voice", "ar-EG-ShakirNeural")
    scenes = script["scenes"]

    # 1) TTS + trim silence
    clips = []
    for i, sc in enumerate(scenes):
        raw_mp3 = os.path.join(tts_dir, f"{sid}-{i + 1:02d}.mp3")
        trimmed = os.path.join(tts_dir, f"{sid}-{i + 1:02d}.wav")
        if not (args.keep_tts and os.path.exists(raw_mp3) and os.path.getsize(raw_mp3) > 1000):
            tts_generate(sc["voice"], voice, sc.get("rate", 1.0), raw_mp3)
            print(f"tts {i + 1}/{len(scenes)}: {os.path.basename(raw_mp3)}", flush=True)
        trim_silence(raw_mp3, trimmed)
        clips.append(read_wav(trimmed))

    # 2) timeline (voice + sfx)
    global voice_durs
    voice_durs = [len(c) / SR for c in clips]
    starts = []
    t = PRE_ROLL
    for dur in voice_durs:
        starts.append(t)
        t += dur + GAP
    total = t - GAP + TAIL

    buf = np.zeros(int(round(total * SR)) + 1, dtype=np.float32)
    for i, (sc, clip) in enumerate(zip(scenes, clips)):
        add_at(buf, clip, starts[i])
        for cue in sc.get("sfx", []) or []:
            name = cue["name"] if isinstance(cue, dict) else cue
            at = cue.get("at", 0.0) if isinstance(cue, dict) else 0.0
            if at == "end":
                at = max(0.0, voice_durs[i] - 0.15)
            add_at(buf, sfx_array(name) * SFX_GAIN.get(name, 0.3), starts[i] + float(at))
    master = os.path.join(out, "_master.wav")
    write_wav(master, buf)

    # 3) loudnorm + optional music -> voiceover_final.mp3
    final_mp3 = os.path.join(out, "voiceover_final.mp3")
    music = script.get("music")
    if music:
        music = music if os.path.isabs(music) else os.path.join(ROOT, music)
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-i", master]
    if music and os.path.exists(music):
        mv = float(script.get("music_volume", 0.14))
        fc = (
            f"[1:a]volume={mv},afade=t=in:st=0:d=0.3,"
            f"afade=t=out:st={max(0.0, total - 0.8):.3f}:d=0.8[m];"
            f"[0:a][m]amix=inputs=2:duration=first:normalize=0,"
            f"loudnorm=I=-14:TP=-1.5:LRA=11,aresample={SR}[a]"
        )
        cmd += ["-stream_loop", "-1", "-i", music]
    else:
        fc = f"[0:a]loudnorm=I=-14:TP=-1.5:LRA=11,aresample={SR}[a]"
    cmd += ["-filter_complex", fc, "-map", "[a]", "-t", f"{total:.3f}",
            "-c:a", "libmp3lame", "-b:a", "192k", final_mp3]
    subprocess.check_call(cmd)
    total = ffprobe_duration(final_mp3)
    os.remove(master)

    # 4) captions from real timing
    captions = []
    for i, sc in enumerate(scenes):
        text = HARAKAT.sub("", sc["voice"]).strip()
        captions.append((starts[i], starts[i] + voice_durs[i], text))
    srt_path = os.path.join(out, "captions.srt")
    write_srt(srt_path, captions)

    # 5) video
    video_path = os.path.join(out, "output_short.mp4")
    render_video(scenes, starts, total, final_mp3, video_path)

    print(f"audio   : {final_mp3} ({total:.1f}s)")
    print(f"captions: {srt_path} ({len(captions)} lines)")
    print(f"video   : {video_path}")


if __name__ == "__main__":
    main()
