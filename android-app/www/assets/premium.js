/* ZINGO premium FX helpers — used by the tier card switcher and the motion layer.
   - Sound: Howler.js plays the voices. The voices are synthesized with Web Audio into WAV
     data URIs at runtime, so no audio file is needed and nothing 404s. Put real files in
     public/app/media/sfx/ later and set SFX_FILES to use them instead.
   - Particles: canvas-confetti with custom gold shards (PRO) and diamond shards (VIP).
   - Tilt: Atropos 3D parallax on the playing-card style tier cards.
   - Motion: Motion (motiondivision) drives the card fan, the card flip, TOP 3 stagger and
     the spring bars. Every helper is a safe no-op when a library is missing or the device
     asks for reduced motion. */
import confetti from "./vendor/confetti.esm.js";
import { Atropos } from "./vendor/atropos.esm.js";

const PREMIUM_BUILD = "premium 2026-12-20T07:00Z v2";
console.info("[ZINGO-DEBUG] premium loaded:", PREMIUM_BUILD);
export const prefersReduced = () => {
  try { return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches); }
  catch (e) { return false; }
};
export const Motion = () => (typeof window !== "undefined" && window.Motion) || null;

/* ------------------------------------------------------------------ sound */

const SFX_KEY = "zingo.sfxMuted";
// Swap slots: { whoosh: "./media/sfx/whoosh.mp3", impact: "./media/sfx/impact.mp3", ... }
// Keep them null while the files do not exist — the synthesized voices below are used then.
export const SFX_FILES = { whoosh: null, impact: null, dissolve: null, locked: null, tap: null };
const SFX_GAIN = { whoosh: 0.5, impact: 0.72, dissolve: 0.5, locked: 0.3, tap: 0.24 };
const RATE = 22050;

function makePcm(name) {
  const dur = name === "impact" ? 0.42 : name === "dissolve" ? 0.6 : name === "whoosh" ? 0.4 : 0.1;
  const n = Math.floor(RATE * dur);
  const pcm = new Float32Array(n);
  let seed = 9876543 + name.length * 313;
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed / 4294967296) * 2 - 1; };
  let phase = 0, phase2 = 0, phase3 = 0, low = 0, band = 0;
  for (let i = 0; i < n; i++) {
    const u = i / n, t = i / RATE, white = rnd();
    let s = 0;
    if (name === "whoosh") {
      // rising musical sweep: sine 220->1100 Hz + soft breath noise
      const f = 220 + 880 * Math.pow(u, 1.15);
      phase += (2 * Math.PI * f) / RATE;
      const tone = Math.sin(phase) * (0.55 + 0.2 * u);
      // gentle filtered noise (air)
      const fc = 0.04 + 0.32 * u;
      low += fc * (white - low);
      const air = low * 0.25 * (0.4 + 0.6 * u);
      const env = Math.sin(Math.PI * Math.pow(u, 0.75)) * (0.7 + 0.3 * u);
      s = (tone + air) * env;
    } else if (name === "dissolve") {
      // falling airy tone + soft noise
      const f = 900 * Math.pow(0.25, u) + 160;
      phase += (2 * Math.PI * f) / RATE;
      const tone = Math.sin(phase) * 0.4;
      const fc = 0.06 + 0.2 * (1 - u);
      low += fc * (white - low);
      const air = low * 0.2 * (1 - u);
      const env = Math.pow(Math.sin(Math.PI * u), 1.2) * Math.exp(-u * 0.6);
      s = (tone + air) * env;
    } else if (name === "impact") {
      // deep sub thump + mid punch + bright sparkle
      const fSub = 70 * Math.exp(-u * 6) + 32;
      phase += (2 * Math.PI * fSub) / RATE;
      const sub = Math.sin(phase) * Math.exp(-u * 4.5);
      phase2 += (2 * Math.PI * 180) / RATE;
      const punch = Math.sin(phase2) * Math.exp(-u * 9) * 0.5;
      phase3 += (2 * Math.PI * 2200) / RATE;
      const sparkle = Math.sin(phase3) * Math.exp(-u * 28) * 0.18;
      const click = white * Math.exp(-u * 40) * 0.12;
      const env = Math.min(1, t / 0.003);
      s = (sub * 0.9 + punch + sparkle + click) * env;
      // soft clip (not harsh)
      s = Math.tanh(s * 1.1) * 0.95;
    } else {
      // "locked" / "tap": soft two-tone sine blip
      const f0 = name === "locked" ? 440 : 660;
      const f = u < 0.45 ? f0 : f0 * 1.25;
      phase += (2 * Math.PI * f) / RATE;
      const env = Math.exp(-u * 7) * Math.min(1, t / 0.004);
      s = Math.sin(phase) * env * 0.5;
    }
    pcm[i] = Math.max(-1, Math.min(1, s)) * 0.78;
  }
  return { pcm, rate: RATE };
}

function wavUri(pcm, rate) {
  const bytes = 44 + pcm.length * 2;
  const buf = new ArrayBuffer(bytes);
  const dv = new DataView(buf);
  const wr = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  wr(0, "RIFF"); dv.setUint32(4, bytes - 8, true); wr(8, "WAVE"); wr(12, "fmt ");
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  wr(36, "data"); dv.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true);
  const u8 = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return "data:audio/wav;base64," + btoa(bin);
}

const _voices = {};
function voice(name) {
  if (_voices[name]) return _voices[name];
  const { pcm, rate } = makePcm(name);
  const file = SFX_FILES[name];
  const uri = file || wavUri(pcm, rate);
  let howl = null;
  try {
    if (window.Howl && !(window.Howler && window.Howler.noAudio)) {
      howl = new window.Howl({ src: [uri], format: file ? undefined : ["wav"], html5: false, preload: true, volume: 1 });
    }
  } catch (e) { howl = null; }
  _voices[name] = { pcm, rate, howl };
  return _voices[name];
}

let _ac = null;
function audioCtx() {
  try {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    if (!_ac) _ac = new C();
    if (_ac.state === "suspended") _ac.resume().catch(() => {});
    return _ac;
  } catch (e) { return null; }
}
function playPcm(v, gain) {
  const c = audioCtx();
  if (!c) return false;
  try {
    const buf = c.createBuffer(1, v.pcm.length, v.rate);
    buf.copyToChannel(v.pcm, 0);
    const src = c.createBufferSource();
    src.buffer = buf;
    const g = c.createGain();
    g.gain.value = gain;
    src.connect(g); g.connect(c.destination);
    src.start(0);
    return true;
  } catch (e) { return false; }
}

function readMuted() { try { return localStorage.getItem(SFX_KEY) === "1"; } catch (e) { return false; } }
function writeMuted(m) { try { localStorage.setItem(SFX_KEY, m ? "1" : "0"); } catch (e) { /* private mode */ } }

export function unlockAudio() {
  // Call this synchronously inside a pointerdown / click handler, before any Howler
  // or Web Audio playback, so the browser unlocks the audio context on the gesture.
  try {
    const c = audioCtx();
    if (c && c.state === "suspended") c.resume().catch(() => {});
    console.info("[ZINGO-DEBUG] unlockAudio: ctx.state=", (c && c.state) || "none", "muted=", readMuted());
  } catch (e) { /* ignore */ }
  try {
    if (window.Howler && window.Howler.ctx && window.Howler.ctx.state === "suspended") {
      window.Howler.ctx.resume().catch(() => {});
    }
  } catch (e) { /* ignore */ }
  return true;
}

export const sfx = {
  muted: readMuted,
  setMuted(m) { writeMuted(!!m); return !!m; },
  toggle() { return this.setMuted(!this.muted()); },
  unlock: unlockAudio,
  /** Play a short voice. Only call this from a user gesture. Returns true when a voice played. */
  play(name) {
    if (readMuted()) return false;
    const g = SFX_GAIN[name] || 0.4;
    try {
      const v = voice(name);
      if (v.howl) {
        try { v.howl.volume(g); v.howl.play(); return true; } catch (e) { /* fall through */ }
      }
      return playPcm(v, g);
    } catch (e) { return false; }
  },
};

/* -------------------------------------------------------------- particles */

let _shapes = null;
function shapes() {
  if (_shapes) return _shapes;
  try {
    _shapes = {
      diamond: confetti.shapeFromPath({ path: "M50 0 L100 50 L50 100 L0 50 Z" }),
      shard: confetti.shapeFromPath({ path: "M52 0 C64 20 82 30 100 48 C78 58 64 78 48 100 C38 76 20 64 0 50 C26 38 40 20 52 0 Z" }),
    };
  } catch (e) { _shapes = {}; }
  return _shapes;
}

/** Gold shards for PRO, prismatic diamond shards for VIP, small cyan sparks for FREE. */
export function burst(rect, tone) {
  if (prefersReduced() || !rect) return false;
  try {
    const W = window.innerWidth || 1, H = window.innerHeight || 1;
    const ox = Math.min(0.92, Math.max(0.08, (rect.left + rect.width / 2) / W));
    const oy = Math.min(0.9, Math.max(0.1, (rect.top + rect.height / 2) / H));
    const sh = shapes();
    let cfg;
    if (tone === "vip") {
      cfg = {
        colors: ["#ffffff", "#eaf4ff", "#c9b8ff", "#8ff3e4", "#ffc7ec", "#ffe9a6"],
        shapes: sh.diamond ? [sh.diamond, "circle"] : ["square", "circle"],
        particleCount: 45, scalar: 1.0, startVelocity: 40, spread: 110,
      };
    } else if (tone === "pro") {
      cfg = {
        colors: ["#fff6d8", "#ffd86b", "#f0cd68", "#b8862b", "#ffffff"],
        shapes: sh.shard ? [sh.shard, "square"] : ["square", "circle"],
        particleCount: 40, scalar: 0.95, startVelocity: 38, spread: 108,
      };
    } else {
      cfg = {
        colors: ["#c8f4ff", "#7fe0ff", "#5ac8ff", "#ffffff"],
        shapes: ["circle", "square"],
        particleCount: 18, scalar: 0.78, startVelocity: 30, spread: 100,
      };
    }
    const base = { origin: { x: ox, y: oy }, zIndex: 950, ticks: 90, gravity: 0.9, decay: 0.92, disableForReducedMotion: true };
    // main burst from the card origin + one accent from the top
    confetti({ ...base, ...cfg, angle: 90, spread: cfg.spread });
    confetti({ ...base, ...cfg, origin: { x: 0.5, y: 0.12 }, angle: 90, spread: 140, startVelocity: cfg.startVelocity + 4, particleCount: Math.round(cfg.particleCount * 0.5) });
    return true;
  } catch (e) { return false; }
}

/* ------------------------------------------------------------------- tilt */

export function tilt(el) {
  if (!el || prefersReduced()) return null;
  try {
    return new Atropos({
      el, activeOffset: 24, rotateXMax: 13, rotateYMax: 15, rotateTouch: false,
      shadow: false, highlight: false, duration: 280,
    });
  } catch (e) { return null; }
}

/* ----------------------------------------------------------------- motion */

/** Promise that resolves when a Motion animation ends (or after ms at the latest). */
export function animDone(anim, ms) {
  return new Promise((resolve) => {
    let done = false;
    const fin = () => { if (!done) { done = true; resolve(); } };
    try {
      if (anim && anim.finished && typeof anim.finished.then === "function") anim.finished.then(fin).catch(fin);
    } catch (e) { /* ignore */ }
    setTimeout(fin, ms);
  });
}

let top3Key = null;
/** Spring + stagger entrance for the TOP 3 podium cards (Motion). Falls back to visible. */
export function staggerTop3(root, key) {
  if (!root) return;
  const els = [...root.querySelectorAll(".podium-slot[data-motion]")];
  if (!els.length) return;
  const M = Motion();
  const finish = (el) => { el.style.opacity = "1"; el.style.transform = ""; };
  if (top3Key === key || prefersReduced() || !M || typeof M.animate !== "function") {
    if (top3Key !== key) top3Key = key;
    els.forEach(finish);
    return;
  }
  top3Key = key;
  els.forEach((el, i) => {
    el.style.opacity = "0";
    try {
      const a = M.animate(
        el,
        { opacity: [0, 1], y: [24, 0], scale: [0.92, 1] },
        { type: "spring", stiffness: 215, damping: 22, mass: 0.9, delay: 0.05 + i * 0.075 }
      );
      animDone(a, 900 + i * 80).then(() => finish(el));
    } catch (e) { finish(el); }
  });
}
