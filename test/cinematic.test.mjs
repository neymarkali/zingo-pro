// Runs the cinematic transition that is actually deployed on the Worker, extracted straight
// from the served HTML, inside a fake DOM + canvas + Web Audio. No npm packages.
// Usage: node test/cinematic.test.mjs [local-index.html]
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";

const LIVE = "https://patient-frost-753bzingo-pro.leithhasan1999.workers.dev/";

// ---------- fake Web Audio ----------
class Param {
  constructor() { this.events = []; this.value = 0; }
  setValueAtTime(v, t) { this.events.push(["set", v, t]); this.value = v; return this; }
  exponentialRampToValueAtTime(v, t) {
    if (!(v > 0)) throw new Error("exponentialRampToValueAtTime(" + v + ") at " + t);
    this.events.push(["exp", v, t]); return this;
  }
  linearRampToValueAtTime(v, t) { this.events.push(["lin", v, t]); return this; }
  setTargetAtTime(v, t, c) { this.events.push(["target", v, t, c]); return this; }
  cancelScheduledValues(t) { this.events.push(["cancel", 0, t]); return this; }
}
function makeAudio() {
  const log = { nodes: [], resumes: 0 };
  const ctx = { sampleRate: 48000, state: "suspended", currentTime: 0, resumes: 0 };
  ctx.destination = { connect() {}, __dest: true };
  const mk = (kind) => {
    const n = {
      kind, startedAt: null, stoppedAt: null, connections: [],
      connect(t) {
        if (!t || (typeof t.connect !== "function" && !t.__dest)) throw new Error("connect() to an invalid node");
        n.connections.push(t); return t;
      },
      disconnect() { n.connections.length = 0; },
      start(t = 0) { if (n.startedAt !== null) throw new Error(kind + ".start() called twice"); n.startedAt = t; return n; },
      stop(t = 0) { n.stoppedAt = t; n.stopCount = (n.stopCount || 0) + 1; return n; },
    };
    if (kind === "osc") { n.frequency = new Param(); n.type = "sine"; }
    if (kind === "gain") n.gain = new Param();
    if (kind === "filter") { n.frequency = new Param(); n.Q = new Param(); n.gain = new Param(); n.type = "lowpass"; }
    if (kind === "buffer") { n.buffer = null; n.playbackRate = new Param(); }
    log.nodes.push(n);
    return n;
  };
  ctx.createGain = () => mk("gain");
  ctx.createOscillator = () => mk("osc");
  ctx.createBiquadFilter = () => mk("filter");
  ctx.createBufferSource = () => mk("buffer");
  ctx.createBuffer = (ch, len, rate) => ({ sampleRate: rate, length: len, getChannelData: () => new Float32Array(len) });
  ctx.resume = () => { ctx.resumes++; log.resumes++; ctx.state = "running"; return Promise.resolve(); };
  ctx.close = () => Promise.resolve();
  return { log, ctx };
}

// ---------- fake DOM ----------
const inlineScripts = (html) => {
  const out = [];
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
};
const cls = () => {
  const s = new Set();
  return { add: (c) => s.add(c), remove: (c) => s.delete(c), contains: (c) => s.has(c), _set: s };
};

function makeEnv(html) {
  const found = inlineScripts(html).find((s) => /function cinematic\s*\(/.test(s));
  if (!found) throw new Error("the deployed page has no cinematic script");
  // The cinematic lives in the same <script> as the app code; run exactly its section.
  const end = found.indexOf("/* ---------- Events ---------- */");
  const block = end > 0 ? found.slice(0, end) : found;
  if (!/function cinematic\s*\(/.test(block)) throw new Error("could not isolate the cinematic section");

  const { log, ctx: actx } = makeAudio();
  const created = [];
  let vnow = 0;
  let frames = [];
  const haptics = [], renders = [];
  const samples = [];
  const calls = { stroke: [], fill: [], arc: [], rect: [], gradients: 0, clears: 0 };

  const ctx2d = {
    _font: "", _dash: [], lineWidth: 1, strokeStyle: "", fillStyle: "", globalAlpha: 1,
    shadowBlur: 0, shadowColor: "", lineJoin: "", lineCap: "", textAlign: "", textBaseline: "",
    set font(v) { this._font = v; }, get font() { return this._font; },
    setLineDash(d) { this._dash = d.slice(); }, getLineDash() { return this._dash.slice(); },
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, beginPath() {}, closePath() {},
    moveTo() {}, lineTo() {}, strokeRect() {}, fillText2() {},
    clearRect() { calls.clears++; },
    fillRect(x, y, w, h) { calls.rect.push({ x, y, w, h }); },
    arc(x, y, r) { calls.arc.push(r); },
    stroke() {}, fill() {},
    strokeText(t, x, y) { calls.stroke.push({ t, x, y, dash: this._dash[0], dashLen: this._dash[1] }); },
    fillText(t) { calls.fill.push(t); },
    createRadialGradient() { calls.gradients++; return { addColorStop() {} }; },
    createLinearGradient() { calls.gradients++; return { addColorStop() {} }; },
    measureText(t) {
      const m = /(\d+(?:\.\d+)?)px/.exec(this._font);
      const fs = m ? Number(m[1]) : 40;
      return { width: t.length * fs * 0.55 };
    },
  };

  const els = {};
  for (const id of ["cine", "fl", "tt", "skip"]) els[id] = { id, style: {}, textContent: "", classList: cls(), onclick: null };
  els.cv = { id: "cv", width: 0, height: 0, style: {}, getContext: () => ctx2d };

  const doc = {
    _handlers: {},
    addEventListener(t, f) { (this._handlers[t] ||= []).push(f); },
    removeEventListener(t, f) { this._handlers[t] = (this._handlers[t] || []).filter((x) => x !== f); },
    dispatch(t) { for (const f of [...(this._handlers[t] || [])]) f({ type: t }); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getElementById(id) { return els[id] || null; },
    documentElement: { classList: { contains: () => false, add() {}, remove() {} } },
    body: { appendChild() {} },
  };
  const win = {
    devicePixelRatio: 2,
    AudioContext: function () { created.push(actx); return actx; },
  };

  const sandbox = {
    window: win, document: doc, console, Math, Date, Promise, JSON,
    setTimeout, clearTimeout, setImmediate,
    innerWidth: 390, innerHeight: 844, devicePixelRatio: 2,
    performance: { now: () => vnow },
    requestAnimationFrame: (cb) => { frames.push(cb); return frames.length; },
    cancelAnimationFrame() {},
    $: (s) => els[String(s).slice(1)] || null,
    sleep: () => Promise.resolve(),
    hap: (k) => haptics.push(k),
    S: { tier: "pro" },
    render: () => renders.push(vnow),
  };
  sandbox.globalThis = sandbox;
  win.document = doc;
  const context = vm.createContext(sandbox);
  vm.runInContext(block, context, { filename: "deployed-cinematic.js" });

  const step = (ms = 16) => {
    vnow += ms;
    const q = frames; frames = [];
    for (const cb of q) cb(vnow);
    samples.push({
      t: vnow,
      flash: Number(els.fl.style.opacity || 0) || 0,
      title: Number(els.tt.style.opacity || 0) || 0,
    });
  };
  return { sandbox, els, doc, calls, log, actx, created, haptics, renders, samples, step, get now() { return vnow; }, frames: () => frames.length };
}

async function runTimeline(env, tier, { onFrame } = {}) {
  let state = "pending", error = null;
  const p = env.sandbox.cinematic(tier);
  p.then(() => { state = "done"; }, (e) => { state = "error"; error = e; });
  for (let i = 0; i < 400 && state === "pending"; i++) {
    env.step(16);
    if (onFrame) await onFrame(env, i);
    await new Promise((r) => setImmediate(r));
  }
  if (state === "pending") throw new Error("timeline never finished (400 frames)");
  if (state === "error") throw error;
  return p;
}

// ---------- checks ----------
const failures = [];
const check = async (name, fn) => {
  try { await fn(); console.log("PASS  " + name); }
  catch (e) { failures.push({ name, e }); console.log("FAIL  " + name + "\n      " + (e && e.message)); }
};

const html = process.argv[2] ? fs.readFileSync(process.argv[2], "utf8") : await (async () => {
  const r = await fetch(LIVE, { headers: { "cache-control": "no-cache" } });
  assert.equal(r.status, 200, "live page responds 200");
  return r.text();
})();
console.log("source: " + (process.argv[2] ? "file " + process.argv[2] : LIVE) + " (" + html.length + " bytes)");

await check("full VIP timeline runs without any exception", async () => {
  const env = makeEnv(html);
  await runTimeline(env, "vip");
  const e = env.els;

  // all timeline phases actually drew something
  const dashes = env.calls.stroke.filter((c) => c.t === "ZINGO" && c.dashLen > 0 && c.dash > 0.01).map((c) => c.dash);
  const uniq = [...new Set(dashes.map((d) => Math.round(d * 100) / 100))];
  assert.ok(uniq.length >= 20, "the word is drawn progressively (distinct dash steps: " + uniq.length + ")");
  assert.ok(Math.max(...uniq) > 100, "the stroke reaches the whole word (max dash " + Math.max(...uniq).toFixed(1) + ")");
  assert.ok(env.calls.fill.includes("ZINGO"), "the word gets filled at the impact");
  assert.ok(env.calls.rect.some((r) => r.w <= 4), "background motes are drawn");
  assert.ok(env.calls.gradients >= 5, "ambient gradients are drawn every frame (" + env.calls.gradients + ")");
  assert.ok(env.calls.arc.length >= 3, "shockwave rings are drawn (" + env.calls.arc.length + ")");
  assert.ok(new Set(env.calls.arc.map((r) => Math.round(r))).size >= 3, "three expanding rings");
  assert.ok(env.samples.some((s) => s.flash > 0.5), "white flash peaks above 0.5");
  assert.equal(e.tt.textContent, "VIP", "tier title shows VIP");
  assert.ok(env.samples.some((s) => s.title > 0.8), "tier title fades in");
  assert.equal(env.sandbox.S.tier, "vip", "the tier is switched after the animation");
  assert.ok(env.renders.length >= 1, "the page re-renders after the animation");
  assert.equal(e.cine.classList.contains("on"), false, "the overlay is removed");
  assert.equal(env.frames(), 0, "no animation frame is left queued");
});

await check("sound: riser, 5 letter ticks, impact, shimmer and haptics", async () => {
  const env = makeEnv(html);
  await runTimeline(env, "vip");
  const srcs = env.log.nodes.filter((n) => n.startedAt !== null);
  const osc = (type) => srcs.filter((n) => n.kind === "osc" && n.type === type);

  assert.ok(osc("sawtooth").length >= 1, "riser oscillator requested");
  const riser = osc("sawtooth")[0];
  const riserExp = riser.frequency.events.filter((x) => x[0] === "exp");
  assert.ok(riserExp.length >= 1 && riserExp.at(-1)[1] > 400, "riser sweeps up (" + (riserExp.at(-1) || [])[1] + " Hz)");
  assert.ok(srcs.some((n) => n.kind === "buffer"), "noise riser requested");

  const ticks = osc("triangle").filter((n) => n.startedAt > 0.05 && n.startedAt < 1.4);
  assert.equal(ticks.length, 5, "exactly 5 letter ticks, found " + ticks.length);

  const impact = osc("sine").find((n) => n.frequency.events.some((x) => x[0] === "exp" && x[1] === 42));
  assert.ok(impact, "deep impact sine sweep to 42 Hz");
  assert.ok(osc("square").length >= 1, "metallic ping requested");
  const shimmer = osc("triangle").filter((n) => n.startedAt >= 1.4);
  assert.equal(shimmer.length, 4, "4 shimmer notes after the impact, found " + shimmer.length);

  const gains = env.log.nodes.filter((n) => n.kind === "gain" && n.gain.events.some((x) => x[0] === "exp" && x[1] === 0.18));
  assert.equal(gains.length, 1, "one master gain opens to 0.18");
  assert.deepEqual(env.haptics, ["i", "ok"], "haptics at start and at the switch");
});

await check("skip stops the timeline and cuts every scheduled sound instantly", async () => {
  const env = makeEnv(html);
  let state = "pending", error = null;
  env.sandbox.cinematic("pro").then(() => { state = "done"; }, (e) => { state = "error"; error = e; });
  for (let i = 0; i < 24 && state === "pending"; i++) { env.step(16); await new Promise((r) => setImmediate(r)); }
  assert.equal(state, "pending", "the timeline is still running before skip");
  assert.ok(env.log.nodes.filter((n) => n.startedAt !== null).length >= 6, "sound nodes are already scheduled");
  env.els.skip.onclick();
  const audioStoppedAt = env.log.nodes.filter((n) => n.startedAt !== null);
  for (let i = 0; i < 20 && state === "pending"; i++) { env.step(16); await new Promise((r) => setImmediate(r)); }
  if (state === "error") throw error;
  assert.equal(state, "done", "skip finishes the transition");
  assert.equal(env.sandbox.S.tier, "pro", "the tier is applied after skip");
  assert.ok(env.renders.length >= 1, "the page re-renders after skip");
  assert.equal(env.els.cine.classList.contains("on"), false, "the overlay is removed after skip");
  const master = env.log.nodes.find((n) => n.kind === "gain" && n.gain.events.some((x) => x[0] === "exp" && x[1] === 0.18));
  assert.ok(master.gain.events.some((x) => x[0] === "target" && x[1] < 0.001), "the master gain is muted immediately");
  // A source still due to play after the skip must be cut at 0 (stop in the future would ring out).
  const skipSec = env.now / 1000;
  const stillFuture = audioStoppedAt.filter((n) => !(n.stoppedAt !== null && n.stoppedAt <= skipSec));
  assert.equal(stillFuture.length, 0, "every still-scheduled source is cut at 0 on skip (still audible: " + stillFuture.map((n) => n.kind + "/" + (n.type || "buffer") + " stop@" + n.stoppedAt).join(", ") + ")");
  assert.ok(audioStoppedAt.every((n) => n.stoppedAt === 0 || n.stoppedAt === null || n.stoppedAt <= skipSec), "skip rewrites the audio stop times");
});

async function drive(env, promise, maxFrames = 600) {
  let state = "pending", error = null;
  promise.then(() => { state = "done"; }, (e) => { state = "error"; error = e; });
  for (let i = 0; i < maxFrames && state === "pending"; i++) { env.step(16); await new Promise((r) => setImmediate(r)); }
  if (state === "pending") throw new Error("animation never finished (" + maxFrames + " frames)");
  if (state === "error") throw error;
}

await check("PRO -> VIP armour assembly runs and enters VIP", async () => {
  const env = makeEnv(html);
  await drive(env, env.sandbox.armorCinematic("vip"), 700);
  assert.equal(env.sandbox.S.tier, "vip", "the tier is switched after the assembly");
  assert.equal(env.els.tt.textContent, "VIP", "the VIP wordmark is set");
  assert.ok(env.calls.rect.some((r) => r.h <= 6), "shards are drawn as small metal pieces");
  assert.ok(env.calls.arc.length >= 3, "magnetic field rings are drawn");
  assert.ok(env.log.nodes.filter((n) => n.startedAt !== null).length >= 6, "the armour sound is scheduled");
  assert.equal(env.els.cine.classList.contains("on"), false, "the overlay is removed");
  assert.equal(env.frames(), 0, "no frame is left queued");
});

await check("FREE -> PRO and PRO -> FREE use the world warp", async () => {
  const env = makeEnv(html);
  await drive(env, env.sandbox.worldWarp("pro"));
  assert.equal(env.sandbox.S.tier, "pro", "the warp enters PRO");
  await drive(env, env.sandbox.worldWarp("free"));
  assert.equal(env.sandbox.S.tier, "free", "the warp switches tier both ways");
  assert.equal(env.els.cine.classList.contains("on"), false);
  assert.equal(env.frames(), 0);
});

await check("audio unlock is wired to several gestures and cleans up after the first", async () => {
  for (const gesture of ["pointerdown", "keydown", "touchstart", "click"]) {
    const env = makeEnv(html);
    assert.equal(env.created.length, 0, "no AudioContext before a gesture");
    assert.ok((env.doc._handlers[gesture] || []).length >= 1, gesture + " listener registered");
    env.doc.dispatch(gesture);
    assert.equal(env.created.length, 1, gesture + " creates the AudioContext");
    assert.ok(env.actx.resumes >= 1, gesture + " resumes a suspended context");
    for (const g of ["pointerdown", "keydown", "touchstart", "click"]) {
      assert.equal((env.doc._handlers[g] || []).length, 0, "the " + g + " unlock listener is removed after unlocking");
    }
  }
});

await check("a second transition plays again (audio context reused)", async () => {
  const env = makeEnv(html);
  await runTimeline(env, "vip");
  await runTimeline(env, "pro");
  assert.equal(env.sandbox.S.tier, "pro");
  assert.equal(env.created.length, 1, "only one AudioContext is created");
  assert.ok(env.log.nodes.filter((n) => n.startedAt !== null).length >= 18, "both transitions scheduled their sounds");
});

if (failures.length) {
  console.log("\n" + failures.length + " FAILED CHECK(S)");
  for (const f of failures) if (f.e && f.e.stack) console.log("\n" + f.name + "\n" + f.e.stack.split("\n").slice(0, 4).join("\n"));
  process.exit(1);
}
console.log("\nALL CINEMATIC CHECKS PASSED");
