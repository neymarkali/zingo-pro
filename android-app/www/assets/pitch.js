/* ZINGO live pitch — canvas match simulation.
   Real match data drives the score and events; the pitch draws a light 2D simulation.
   When the match is not live the pitch stays still (players in formation, ball on the centre spot). */

const CX = 52.5, CY = 34, W = 105, H = 68, M = 4;
const VW = W + M * 2, VH = H + M * 2;

const FORM = [
  ["gk", 6, 34],
  ["def", 22, 11], ["def", 22, 25], ["def", 22, 43], ["def", 22, 57],
  ["mid", 41, 17], ["mid", 39, 34], ["mid", 41, 51],
  ["fwd", 67, 14], ["fwd", 71, 34], ["fwd", 67, 54],
];

const TEAM_KITS = [
  ["#e23b3b", "#2f7cf6", "#f2c230", "#25b36b"],
  ["#f2c230", "#1f4fa8", "#e2503a", "#7be05a"],
  ["#1fa45b", "#c0282f", "#f2c230", "#2f7cf6"],
  ["#ee7a2c", "#2a4f9c", "#2fbf9a", "#f2c230"],
  ["#8e44ad", "#f0b429", "#3ecf7a", "#2f7cf6"],
  ["#18a5b8", "#8c2f2f", "#f2c230", "#e25a8a"],
];

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, k) => a + (b - a) * k;
const easeOut = (k) => 1 - Math.pow(1 - k, 3);
const easeBack = (k) => {
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2);
};
function hexRgb(c) {
  if (!c || c[0] !== "#") return [255, 255, 255];
  let h = c.slice(1);
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(c1, c2, k) {
  const a = hexRgb(c1), b = hexRgb(c2);
  return "rgb(" + Math.round(lerp(a[0], b[0], k)) + "," + Math.round(lerp(a[1], b[1], k)) + "," + Math.round(lerp(a[2], b[2], k)) + ")";
}
function rrect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.lineTo(x + w - r, y);
  g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r);
  g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h);
  g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r);
  g.quadraticCurveTo(x, y, x + r, y);
  g.closePath();
}

export function createPitch(canvas) {
  const ctx = canvas.getContext("2d");
  let alive = true, raf = 0, lastT = 0, now = performance.now();
  let cw = 0, ch = 0, scale = 1, ox = 0, oy = 0, lastCssW = -1, lastCssH = -1;
  let bg = null;

  const st = {
    live: false, status: "upcoming",
    names: ["", ""], colors: ["#e23b3b", "#2f7cf6"], gk: ["#f2c230", "#25b36b"],
  };
  const ball = { x: CX, y: CY, h: 0, rot: 0, holder: null, move: null, loose: null, trail: [] };
  const players = [];
  let fx = [];
  let script = null, celebrate = null, netShake = null, aiActAt = 0, cornerFlip = 0;

  /* ---------- formation ---------- */
  for (let t = 0; t < 2; t++) {
    for (let i = 0; i < FORM.length; i++) {
      const role = FORM[i][0], fx0 = FORM[i][1], fy0 = FORM[i][2];
      const bx = t === 0 ? fx0 : W - fx0;
      const by = t === 0 ? fy0 : H - fy0;
      players.push({
        team: t, role, bx, by, x: bx, y: by, tx: bx, ty: by, vx: 0, vy: 0,
        ph: i * 1.7 + t * 2.3, ov: null,
      });
    }
  }
  const gkOf = (t) => players[t * 11];
  const dirOf = (t) => (t === 0 ? 1 : -1);

  function pickKit() {
    const s = (st.names[0] || "") + "|" + (st.names[1] || "");
    let h = 7;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    const k = TEAM_KITS[h % TEAM_KITS.length];
    st.colors = [k[0], k[1]];
    st.gk = [k[2], k[3]];
  }

  /* ---------- static pitch background ---------- */
  function buildBg() {
    bg = document.createElement("canvas");
    bg.width = cw; bg.height = ch;
    const g = bg.getContext("2d");
    g.setTransform(scale, 0, 0, scale, ox, oy);

    // stadium apron
    const apron = g.createLinearGradient(0, -M, 0, H + M);
    apron.addColorStop(0, "#0c2318");
    apron.addColorStop(1, "#081810");
    g.fillStyle = apron;
    g.fillRect(-M, -M, VW, VH);

    // grass
    const grass = g.createLinearGradient(0, 0, 0, H);
    grass.addColorStop(0, "#2f7d4f");
    grass.addColorStop(0.5, "#286f46");
    grass.addColorStop(1, "#1f5c39");
    g.fillStyle = grass;
    g.fillRect(0, 0, W, H);

    // mowing stripes
    const bands = 12, bw = W / bands;
    for (let i = 0; i < bands; i++) {
      if (i % 2 === 0) {
        g.fillStyle = "rgba(255,255,255,0.045)";
        g.fillRect(i * bw, 0, bw, H);
      }
    }
    // grass texture speckles
    let seed = 1337;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < 260; i++) {
      const x = rnd() * W, y = rnd() * H;
      g.fillStyle = rnd() < 0.5 ? "rgba(255,255,255,0.035)" : "rgba(0,0,0,0.05)";
      g.fillRect(x, y, 0.7 + rnd() * 0.6, 0.25);
    }

    // pitch lines
    g.strokeStyle = "rgba(238,244,238,0.86)";
    g.lineWidth = 0.34;
    g.lineJoin = "round";
    g.strokeRect(0.2, 0.2, W - 0.4, H - 0.4);
    g.beginPath(); g.moveTo(CX, 0); g.lineTo(CX, H); g.stroke();
    g.beginPath(); g.arc(CX, CY, 9.15, 0, TAU); g.stroke();
    g.fillStyle = "rgba(238,244,238,0.86)";
    g.beginPath(); g.arc(CX, CY, 0.42, 0, TAU); g.fill();

    // penalty boxes
    g.strokeRect(0, 13.84, 16.5, 40.32);
    g.strokeRect(W - 16.5, 13.84, 16.5, 40.32);
    g.strokeRect(0, 24.84, 5.5, 18.32);
    g.strokeRect(W - 5.5, 24.84, 5.5, 18.32);
    g.beginPath(); g.arc(11, CY, 0.42, 0, TAU); g.fill();
    g.beginPath(); g.arc(W - 11, CY, 0.42, 0, TAU); g.fill();
    // penalty arcs
    const ang = Math.acos(5.5 / 9.15);
    g.beginPath(); g.arc(11, CY, 9.15, -ang, ang); g.stroke();
    g.beginPath(); g.arc(W - 11, CY, 9.15, Math.PI - ang, Math.PI + ang); g.stroke();

    // corner arcs
    g.beginPath(); g.arc(0, 0, 1.3, 0, Math.PI / 2); g.stroke();
    g.beginPath(); g.arc(W, 0, 1.3, Math.PI / 2, Math.PI); g.stroke();
    g.beginPath(); g.arc(0, H, 1.3, -Math.PI / 2, 0); g.stroke();
    g.beginPath(); g.arc(W, H, 1.3, Math.PI, Math.PI * 1.5); g.stroke();

    // goals + nets
    for (const side of [0, 1]) {
      const x0 = side === 0 ? -2.2 : W, x1 = side === 0 ? 0 : W + 2.2;
      g.fillStyle = "rgba(255,255,255,0.07)";
      g.fillRect(x0, 30.34, 2.2, 7.32);
      g.strokeStyle = "rgba(238,244,238,0.9)"; g.lineWidth = 0.38;
      g.strokeRect(x0, 30.34, 2.2, 7.32);
      g.strokeStyle = "rgba(255,255,255,0.32)"; g.lineWidth = 0.12;
      for (let i = 1; i < 4; i++) {
        const x = lerp(x0, x1, i / 4);
        g.beginPath(); g.moveTo(x, 30.34); g.lineTo(x, 37.66); g.stroke();
      }
      for (let j = 1; j < 6; j++) {
        const y = lerp(30.34, 37.66, j / 6);
        g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
      }
    }

    // corner flags
    for (const [fx0, fy0, dx, dy] of [[0.3, 0.3, 1, 1], [W - 0.3, 0.3, -1, 1], [0.3, H - 0.3, 1, -1], [W - 0.3, H - 0.3, -1, -1]]) {
      g.strokeStyle = "rgba(238,244,238,0.85)"; g.lineWidth = 0.16;
      g.beginPath(); g.moveTo(fx0, fy0); g.lineTo(fx0 - dx * 0.35, fy0 - dy * 2.1); g.stroke();
      g.fillStyle = "#ffd233";
      g.beginPath();
      g.moveTo(fx0 - dx * 0.35, fy0 - dy * 2.1);
      g.lineTo(fx0 - dx * 0.35 + dx * 1.1, fy0 - dy * 1.8);
      g.lineTo(fx0 - dx * 0.35, fy0 - dy * 1.5);
      g.closePath(); g.fill();
    }

    // light + vignette
    const light = g.createRadialGradient(CX, 0, 2, CX, 0, 70);
    light.addColorStop(0, "rgba(255,255,255,0.15)");
    light.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = light; g.fillRect(0, 0, W, H);
    const vig = g.createRadialGradient(CX, CY, 26, CX, CY, 66);
    vig.addColorStop(0, "rgba(0,0,0,0)");
    vig.addColorStop(1, "rgba(0,0,0,0.36)");
    g.fillStyle = vig; g.fillRect(0, 0, W, H);
  }

  function resize() {
    const r = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const pw = Math.max(1, Math.round(w * dpr)), ph = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    cw = pw; ch = ph;
    scale = Math.min(cw / VW, ch / VH);
    ox = (cw - VW * scale) / 2;
    oy = (ch - VH * scale) / 2;
    lastCssW = w; lastCssH = h;
    buildBg();
  }
  function checkResize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (w && h && (w !== lastCssW || h !== lastCssH)) resize();
  }

  /* ---------- live / static state ---------- */
  function setLive(live) {
    st.live = live;
    if (!live) {
      ball.holder = null; ball.move = null; ball.loose = null;
      ball.x = CX; ball.y = CY; ball.h = 0; ball.rot = 0; ball.trail.length = 0;
      for (const p of players) {
        p.ov = null; p.x = p.bx; p.y = p.by; p.vx = 0; p.vy = 0; p.tx = p.bx; p.ty = p.by;
      }
      fx.length = 0; celebrate = null; netShake = null;
    } else if (!script && !ball.holder && !ball.move && !ball.loose) {
      // kickoff: centre mid starts with the ball
      const m = players[6];
      m.x = CX - 1.5; m.y = CY;
      ball.holder = m;
      ball.x = m.x + 1.35; ball.y = m.y + 0.5;
      aiActAt = performance.now() + 700;
    }
  }

  /* ---------- effects ---------- */
  function addRing(x, y, color, size) {
    fx.push({ type: "ring", x, y, color, t0: now, dur: 700, r0: 1.3, r1: 2.4 + (size || 1) * 3.2 });
  }
  function addBurst(x, y, color) {
    for (let i = 0; i < 28; i++) {
      const a = Math.random() * TAU, sp = 8 + Math.random() * 26;
      fx.push({
        type: "spark", x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 8,
        t0: now, dur: 650 + Math.random() * 500, color: i % 3 === 0 ? "#ffe49a" : color, r: 0.32 + Math.random() * 0.42,
      });
    }
  }
  function pushTrail() {
    ball.trail.push({ x: ball.x, y: ball.y, h: ball.h, t: now });
    while (ball.trail.length && now - ball.trail[0].t > 320) ball.trail.shift();
  }

  /* ---------- normal play AI ---------- */
  function assignTargets() {
    for (const p of players) {
      if (p.ov) { p.tx = p.ov.x; p.ty = p.ov.y; continue; }
      p.tx = p.bx; p.ty = p.by;
    }
    for (const p of players) {
      if (p.ov) continue;
      const dir = dirOf(p.team);
      const relX = (ball.x - CX) * dir;
      const relY = ball.y - CY;
      if (p.role === "gk") {
        p.tx = dir > 0 ? 5.2 : W - 5.2;
        p.ty = clamp(CY + relY * 0.32, 29, 39);
        continue;
      }
      const adv = p.role === "def" ? 0.32 : p.role === "mid" ? 0.44 : 0.5;
      const lat = p.role === "def" ? 0.34 : p.role === "mid" ? 0.46 : 0.42;
      p.tx = clamp(p.bx + dir * relX * adv + Math.sin(now * 0.0011 + p.ph) * 1.1, 3, W - 3);
      p.ty = clamp(p.by + relY * lat + Math.cos(now * 0.0009 + p.ph * 1.6) * 1.0, 3, H - 3);
    }
  }
  function movePlayers(dt) {
    for (const p of players) {
      let tx = p.tx, ty = p.ty;
      if (ball.holder === p && !script) {
        // dribble toward the opponent goal
        const dir = dirOf(p.team);
        tx = clamp(p.x + dir * 8, 5, W - 5);
        ty = clamp(p.y + Math.sin(now * 0.0014 + p.ph) * 0.9 + (CY - p.y) * 0.07, 6, H - 6);
      }
      const dx = tx - p.x, dy = ty - p.y, d = Math.hypot(dx, dy) || 1;
      const sp = p.role === "gk" ? 8.5 : ball.holder === p ? 11.5 : (p.role === "fwd" ? 15.5 : p.role === "mid" ? 14.5 : 13.5);
      const want = d > 0.7 ? sp : 0;
      const dvx = want ? (dx / d) * want : 0, dvy = want ? (dy / d) * want : 0;
      const a = Math.min(1, dt * 7);
      p.vx += (dvx - p.vx) * a;
      p.vy += (dvy - p.vy) * a;
      p.x = clamp(p.x + p.vx * dt, 1.6, W - 1.6);
      p.y = clamp(p.y + p.vy * dt, 1.6, H - 1.6);
    }
  }
  function passTo(h, rec, inter) {
    const dir = dirOf(h.team);
    const tx = clamp(rec.x + dir * 3.2, 3, W - 3);
    const ty = clamp(rec.y + (Math.random() - 0.5) * 2, 3, H - 3);
    const d = Math.hypot(tx - ball.x, ty - ball.y);
    ball.move = {
      sx: ball.x, sy: ball.y, tx, ty, t: 0,
      dur: Math.max(0.28, d / 36 + 0.12), arc: 0.25 + d * 0.006,
      kind: "pass", target: rec, inter: inter || null, team: h.team,
    };
    ball.holder = null;
  }
  function startShot(h, t) {
    const dir = dirOf(t);
    const wide = Math.random() < 0.42;
    const tx = dir > 0 ? (wide ? W + 2.5 : W - 0.4) : (wide ? -2.5 : 0.4);
    const gy = wide ? CY + (Math.random() < 0.5 ? -1 : 1) * (6.2 + Math.random() * 2.5) : CY + (Math.random() - 0.5) * 9;
    const d = Math.hypot(tx - ball.x, gy - ball.y);
    const gk = gkOf(1 - t);
    gk.ov = { x: dir > 0 ? W - 3.4 : 3.4, y: clamp(gy, 29.5, 38.5) };
    ball.move = {
      sx: ball.x, sy: ball.y, tx, ty: gy, t: 0,
      dur: Math.max(0.42, d / 62 + 0.1), arc: 0.2,
      kind: "shot", team: t, target: null, inter: null, wide, gk,
    };
    ball.holder = null;
  }
  function kickFromGK(g) {
    const t = g.team, dir = dirOf(t);
    const mates = players.filter((p) => p.team === t && p !== g && p.role !== "def");
    const rec = mates[Math.floor(Math.random() * mates.length)];
    const tx = clamp(rec.x + dir * 8, 8, W - 8), ty = clamp(rec.y + (Math.random() - 0.5) * 6, 4, H - 4);
    const d = Math.hypot(tx - ball.x, ty - ball.y);
    ball.move = {
      sx: ball.x, sy: ball.y, tx, ty, t: 0,
      dur: Math.max(0.6, d / 34 + 0.2), arc: 2.2 + d * 0.03,
      kind: "pass", target: rec, inter: null, team: t,
    };
    ball.holder = null;
  }
  function decideAction(h) {
    const t = h.team, dir = dirOf(t);
    const depth = dir > 0 ? h.x : W - h.x;
    const r = Math.random();
    if (depth > 74 && r < 0.55) { startShot(h, t); return; }
    if (r < 0.05 && depth > 55) { startShot(h, t); return; }
    const mates = players.filter((p) => p.team === t && p !== h && p.role !== "gk");
    const cands = mates
      .map((p) => ({ p, s: dir * (p.x - h.x) + Math.random() * 22 - Math.hypot(p.x - h.x, p.y - h.y) * 0.35 }))
      .sort((a, b) => b.s - a.s).slice(0, 3);
    const rec = cands[Math.floor(Math.random() * cands.length)].p;
    let inter = null;
    if (Math.random() < 0.13) {
      const mx = (h.x + rec.x) / 2, my = (h.y + rec.y) / 2;
      const opps = players.filter((p) => p.team !== t && p.role !== "gk");
      inter = opps.reduce((a, b) => (Math.hypot(a.x - mx, a.y - my) < Math.hypot(b.x - mx, b.y - my) ? a : b));
    }
    passTo(h, rec, inter);
  }
  function arrive(m) {
    if (m.kind === "pass") {
      const p = m.inter || m.target;
      ball.holder = p;
      aiActAt = now + (p.role === "gk" ? 950 : 420 + Math.random() * 560);
    } else if (m.kind === "shot") {
      const gk = m.gk;
      if (gk && gk.ov) gk.ov = null;
      const keeper = gkOf(1 - m.team);
      addRing(keeper.x, keeper.y, "#ffffff", 0.7);
      ball.loose = {
        until: now + 420,
        then: keeper,
        fx: m.wide ? null : { x: keeper.x + dirOf(m.team) * 2.4, y: clamp(m.ty, 22, 46) },
      };
      if (!m.wide) { ball.x = keeper.x + dirOf(m.team) * 1.5; ball.y = keeper.y; }
      ball.h = 0;
    }
  }
  function advanceMove(dt) {
    const m = ball.move;
    m.t += dt;
    const k = Math.min(1, m.t / m.dur);
    const px = ball.x, py = ball.y;
    ball.x = lerp(m.sx, m.tx, k);
    ball.y = lerp(m.sy, m.ty, k);
    ball.h = Math.sin(Math.PI * k) * (m.arc || 0);
    ball.rot += Math.hypot(ball.x - px, ball.y - py) / 1.35;
    const speed = Math.hypot(m.tx - m.sx, m.ty - m.sy) / m.dur;
    if (speed > 26) pushTrail();
    if (k >= 1) { ball.move = null; ball.h = 0; arrive(m); }
  }
  function aiUpdate(dt) {
    if (ball.loose) {
      if (now >= ball.loose.until) {
        const p = ball.loose.then;
        const f = ball.loose.fx;
        if (f) { ball.x = f.x; ball.y = f.y; }
        ball.loose = null;
        ball.holder = p;
        aiActAt = now + (p.role === "gk" ? 850 : 420);
      }
      return;
    }
    if (ball.move) { advanceMove(dt); return; }
    if (!ball.holder) {
      let best = null, bd = 1e9;
      for (const p of players) {
        const d = Math.hypot(p.x - ball.x, p.y - ball.y);
        if (d < bd) { bd = d; best = p; }
      }
      ball.holder = best;
      aiActAt = now + 450 + Math.random() * 450;
      return;
    }
    const h = ball.holder;
    const dir = dirOf(h.team);
    ball.x = clamp(h.x + dir * 1.35, 1, W - 1);
    ball.y = clamp(h.y + 0.55 + Math.sin(now * 0.006 + h.ph) * 0.22, 1, H - 1);
    ball.h = 0;
    ball.rot += dt * 3.6 * dir;
    if (now >= aiActAt) {
      if (h.role === "gk") kickFromGK(h);
      else decideAction(h);
    }
  }

  /* ---------- event scripts ---------- */
  function beginScript(ev, resolve) {
    now = performance.now();
    const side = ev.side === "away" ? 1 : 0;
    const dir = dirOf(side);
    const base = { side, t0: now, resolve };
    let cueMs = 200, dur = 500;

    if (ev.type === "goal") {
      ball.holder = null; ball.move = null; ball.loose = null; ball.trail.length = 0;
      const gy = CY + (Math.random() - 0.5) * 6.6;
      script = Object.assign(base, {
        kind: "goal", dur: 2400, cue: 760,
        fly: { sx: ball.x, sy: ball.y, tx: dir > 0 ? W + 0.2 : -0.2, ty: gy, dur: 520 },
        gy,
      });
      cueMs = script.cue; dur = script.dur;
      let k = 0;
      for (const p of players) {
        if (p.team !== side || p.role === "gk") continue;
        const col = k % 3, row = k % 4;
        p.ov = { x: dir > 0 ? 97 - col * 1.5 : 8 + col * 1.5, y: row < 2 ? 8.5 + row * 3 + col * 0.8 : H - 8.5 - (row - 2) * 3 - col * 0.8 };
        k++;
      }
    } else if (ev.type === "corner") {
      ball.holder = null; ball.move = null; ball.loose = null; ball.trail.length = 0;
      cornerFlip ^= 1;
      const cx = dir > 0 ? W - 0.9 : 0.9;
      const cy = cornerFlip ? 0.9 : H - 0.9;
      const taker = players[side * 11 + 5];
      taker.ov = { x: dir > 0 ? W - 4 : 4, y: cy < CY ? 3.4 : H - 3.4 };
      script = Object.assign(base, {
        kind: "corner", dur: 2350, cue: 430,
        sx: ball.x, sy: ball.y, cx, cy,
        hx: dir > 0 ? 90 : 15, hy: 30 + Math.random() * 8,
        taker,
      });
      cueMs = script.cue; dur = script.dur;
      let ai = 0, di = 0;
      for (const p of players) {
        if (p.role === "gk" || p === taker) continue;
        if (p.team === side) {
          const col = ai % 3, row = ai % 5;
          p.ov = { x: clamp((dir > 0 ? 87 : 18) + dir * col * 2.6, 4, W - 4), y: 25 + row * 4.4 };
          ai++;
        } else if (p.role === "def") {
          p.ov = { x: clamp((dir > 0 ? 95 : 10) + dir * (di % 2) * 2.4, 4, W - 4), y: 28 + di * 4.4 };
          di++;
        }
      }
    } else if (ev.type === "card") {
      let p = null, bd = 1e9;
      for (let i = 1; i < 11; i++) {
        const q = players[side * 11 + i];
        const d = Math.hypot(q.x - ball.x, q.y - ball.y);
        if (d < bd) { bd = d; p = q; }
      }
      const red = /حمراء|red/i.test(ev.text || "");
      script = Object.assign(base, { kind: "card", dur: 1750, cue: 320, p, red });
      cueMs = script.cue; dur = script.dur;
      addRing(p.x, p.y, red ? "#ff4b4b" : "#ffd233", 0.8);
    } else if (ev.type === "shot") {
      ball.holder = null; ball.move = null; ball.loose = null; ball.trail.length = 0;
      const wide = Math.random() < 0.4;
      const tx = wide ? (dir > 0 ? W + 2.5 : -2.5) : (dir > 0 ? W - 0.4 : 0.4);
      const gy = wide ? CY + (Math.random() < 0.5 ? -1 : 1) * (6.5 + Math.random() * 2.5) : CY + (Math.random() - 0.5) * 7;
      const gk = gkOf(1 - side);
      gk.ov = { x: dir > 0 ? W - 3.2 : 3.2, y: clamp(gy, 29.5, 38.5) };
      script = Object.assign(base, {
        kind: "shot", dur: 1650, cue: 580, wide, gy, gk,
        fly: { sx: ball.x, sy: ball.y, tx, ty: gy, dur: 560 },
      });
      cueMs = script.cue; dur = script.dur;
    } else if (ev.type === "danger") {
      ball.holder = null; ball.move = null; ball.loose = null;
      const fwds = players.filter((p) => p.team === side && p.role === "fwd");
      const fwd = fwds[Math.floor(Math.random() * fwds.length)];
      const tx = dir > 0 ? 84 : W - 84, ty = 22 + Math.random() * 24;
      const d = Math.hypot(tx - ball.x, ty - ball.y);
      const fly = Math.max(500, (d / 30) * 1000);
      script = Object.assign(base, {
        kind: "danger", dur: fly + 500, cue: 320,
        fly: { sx: ball.x, sy: ball.y, tx, ty, dur: fly }, target: fwd,
      });
      script.dur = Math.max(1000, fly); cueMs = script.cue; dur = script.dur;
      fwd.ov = { x: clamp(tx - dir * 1.4, 4, W - 4), y: ty };
      for (const p of players) {
        if (p.team === side && p !== fwd && p.role !== "gk" && p.role !== "def") p.ov = { x: clamp(p.bx + dir * 9, 4, W - 4), y: p.by };
      }
    } else if (ev.type === "var") {
      script = Object.assign(base, { kind: "var", dur: 1700, cue: 220 });
      cueMs = script.cue; dur = script.dur;
      addRing(ball.x, ball.y, "#6ec3ff", 0.9);
    } else {
      script = Object.assign(base, { kind: "info", dur: 450, cue: 90 });
      cueMs = script.cue; dur = script.dur;
      addRing(ball.x, ball.y, "#ffffff", 0.5);
    }

    let done = false;
    const fire = () => { if (!done) { done = true; resolve(); } };
    script.resolveCue = fire;
    setTimeout(fire, cueMs);
    setTimeout(() => { if (script && script === s) finishScript(); }, dur + 30);
    const s = script;
  }

  function finishScript() {
    const s = script;
    if (!s) return;
    script = null;
    if (s.resolveCue) s.resolveCue();
    for (const p of players) p.ov = null;
    if (s.kind === "goal") {
      celebrate = null; netShake = null;
      ball.x = CX; ball.y = CY; ball.h = 0; ball.trail.length = 0;
      const t = 1 - s.side;
      const m = players[t * 11 + 6];
      m.x = CX + (t === 0 ? -1.6 : 1.6); m.y = CY; m.vx = 0; m.vy = 0;
      ball.holder = m;
      ball.x = m.x + dirOf(t) * 1.35; ball.y = m.y + 0.5;
      aiActAt = now + 650;
    } else if (s.kind === "corner") {
      celebrate = null;
      const gk = gkOf(1 - s.side);
      ball.holder = gk;
      ball.h = 0; ball.trail.length = 0;
      ball.x = gk.x + dirOf(1 - s.side) * 1.35; ball.y = gk.y + 0.5;
      aiActAt = now + 900;
    } else if (s.kind === "shot") {
      const gk = gkOf(1 - s.side);
      gk.ov = null;
      ball.holder = gk; ball.h = 0; ball.trail.length = 0;
      ball.x = gk.x + dirOf(1 - s.side) * 1.35; ball.y = gk.y + 0.5;
      aiActAt = now + 850;
    } else if (s.kind === "danger") {
      ball.holder = s.target || null;
      ball.h = 0; ball.trail.length = 0;
      aiActAt = now + 400;
    } else if (s.kind === "card" || s.kind === "var" || s.kind === "info") {
      if (!ball.holder && !ball.move && !ball.loose) {
        const p = players.reduce((a, b) => (Math.hypot(a.x - ball.x, a.y - ball.y) < Math.hypot(b.x - ball.x, b.y - ball.y) ? a : b));
        ball.holder = p; aiActAt = now + 450;
      }
    }
  }

  function updateScript(dt) {
    const s = script;
    if (!s) return;
    const e = now - s.t0;
    if (e >= s.dur) { finishScript(); return; }
    if (s.kind === "goal") {
      if (e < s.fly.dur) {
        const k = e / s.fly.dur;
        ball.x = lerp(s.fly.sx, s.fly.tx, k);
        ball.y = lerp(s.fly.sy, s.fly.ty, k);
        ball.h = Math.sin(Math.PI * k) * 0.3;
        ball.rot += 0.9;
        pushTrail();
      } else {
        const eg = (e - s.fly.dur) / 1000;
        if (!s.fxDone) {
          s.fxDone = true;
          const dir = dirOf(s.side);
          netShake = { side: s.side, t0: now };
          celebrate = { side: s.side, t0: now };
          addRing(ball.x, ball.y, "#ffe49a", 1.1);
          addBurst(ball.x, ball.y, st.colors[s.side]);
          ball.x = s.fly.tx - dir * 0.2; ball.y = s.fly.ty;
        }
        const bounce = Math.exp(-eg * 7) * Math.abs(Math.sin(eg * 22)) * 0.3;
        ball.x = s.fly.tx - dirOf(s.side) * (0.1 + bounce * 0.9);
        ball.y = s.fly.ty + Math.sin(eg * 19) * bounce * 0.5;
        ball.h = 0;
      }
    } else if (s.kind === "corner") {
      const dir = dirOf(s.side);
      if (e < 420) {
        const k = e / 420;
        ball.x = lerp(s.sx, s.cx, k); ball.y = lerp(s.sy, s.cy, k); ball.h = 0;
        ball.rot += 0.25;
      } else if (e < 1120) {
        if (!s.crossed) { s.crossed = true; addRing(s.cx, s.cy, "#ffe49a", 0.8); }
        const k = (e - 420) / 700;
        ball.x = lerp(s.cx, s.hx, k);
        ball.y = lerp(s.cy, s.hy, k);
        ball.h = Math.sin(Math.PI * k) * 6.5;
        ball.rot += 0.3;
        pushTrail();
      } else if (e < 1450) {
        const k = (e - 1120) / 330;
        ball.x = lerp(s.hx, dir > 0 ? W - 0.6 : 0.6, k);
        ball.y = lerp(s.hy, CY + (s.hy > CY ? -1.5 : 1.5), k);
        ball.h = Math.sin(Math.PI * k) * 2.2 + 0.9;
        ball.rot += 0.45;
        pushTrail();
        if (!s.headed) { s.headed = true; addRing(s.hx, s.hy, "#ffffff", 0.6); }
      } else if (e < 2300) {
        if (!s.saved) {
          s.saved = true;
          s.from = { x: ball.x, y: ball.y };
          s.clearTo = { x: dir > 0 ? 91 : 14, y: Math.random() < 0.5 ? 15 : 53 };
          const gk = gkOf(1 - s.side);
          addRing(gk.x, gk.y, "#ffffff", 0.7);
          celebrate = null;
        }
        const k = Math.min(1, (e - 1450) / 480);
        const ek = easeOut(k);
        ball.x = lerp(s.from.x, s.clearTo.x, ek);
        ball.y = lerp(s.from.y, s.clearTo.y, ek);
        ball.h = Math.sin(Math.PI * k) * 1.6;
      }
      if (ball.x !== ball._px || ball.y !== ball._py) ball._px = ball.x, ball._py = ball.y;
    } else if (s.kind === "shot") {
      const dir = dirOf(s.side);
      if (e < s.fly.dur) {
        const k = e / s.fly.dur;
        ball.x = lerp(s.fly.sx, s.fly.tx, k);
        ball.y = lerp(s.fly.sy, s.fly.ty, k);
        ball.h = Math.sin(Math.PI * k) * 0.2;
        ball.rot += 0.85;
        pushTrail();
      } else {
        if (!s.savedAt) {
          s.savedAt = true;
          s.from = { x: ball.x, y: ball.y };
          const gk = s.gk;
          addRing(gk.x, gk.y, "#ffffff", 0.7);
          s.after = { x: s.wide ? ball.x : gk.x + dir * 2.2, y: s.wide ? ball.y : clamp(s.gy, 22, 46) };
        }
        const k = Math.min(1, (e - s.fly.dur) / 380);
        const ek = easeOut(k);
        ball.x = lerp(s.from.x, s.after.x, ek);
        ball.y = lerp(s.from.y, s.after.y, ek);
        ball.h = 0;
      }
    } else if (s.kind === "danger") {
      const k = Math.min(1, e / s.fly.dur);
      ball.x = lerp(s.fly.sx, s.fly.tx, k);
      ball.y = lerp(s.fly.sy, s.fly.ty, k);
      ball.h = Math.sin(Math.PI * k) * (1 + Math.hypot(s.fly.tx - s.fly.sx, s.fly.ty - s.fly.sy) * 0.012);
      ball.rot += 0.3;
      pushTrail();
    }
  }

  function update(dt, t) {
    now = t;
    if (script) {
      updateScript(dt);
      assignTargets();
      movePlayers(dt);
      pruneFx();
      return;
    }
    if (!st.live) return;
    assignTargets();
    aiUpdate(dt);
    movePlayers(dt);
    if (ball.trail.length) while (ball.trail.length && now - ball.trail[0].t > 320) ball.trail.shift();
    pruneFx();
  }
  function pruneFx() {
    for (let i = fx.length - 1; i >= 0; i--) if (now - fx[i].t0 >= fx[i].dur) fx.splice(i, 1);
    if (fx.length > 160) fx.splice(0, fx.length - 160);
    if (celebrate && now - celebrate.t0 > 2400) celebrate = null;
  }

  /* ---------- drawing ---------- */
  function drawPent(cx, cy, r) {
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (i * TAU) / 5;
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath(); ctx.fill();
  }
  function drawPlayers() {
    const list = players.slice().sort((a, b) => a.y - b.y);
    const ce = celebrate ? now - celebrate.t0 : -1;
    let cr = null;
    if (script && script.kind === "corner") {
      const e = now - script.t0;
      if (e > 1050 && e < 1800) cr = e - 1050;
    }
    for (const p of list) {
      let y = p.y;
      if (ce > 0 && ce < 2400 && celebrate && p.team === celebrate.side && p.role !== "gk") {
        y -= Math.abs(Math.sin(ce * 0.012 + p.ph)) * 1.9 * Math.max(0, 1 - ce / 2400);
      }
      if (cr != null && p.ov && p.role !== "gk" && p !== (script && script.taker)) {
        y -= Math.abs(Math.sin(cr * 0.014 + p.ph)) * 1.6 * Math.max(0, 1 - cr / 750);
      }
      ctx.fillStyle = "rgba(0,0,0,0.32)";
      ctx.beginPath(); ctx.ellipse(p.x + 0.3, p.y + 0.56, 1.72, 0.66, 0, 0, TAU); ctx.fill();
      const col = p.role === "gk" ? st.gk[p.team] : st.colors[p.team];
      const g = ctx.createRadialGradient(p.x - 0.55, y - 0.8, 0.15, p.x, y, 2.1);
      g.addColorStop(0, mix(col, "#ffffff", 0.62));
      g.addColorStop(0.5, col);
      g.addColorStop(1, mix(col, "#000000", 0.45));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, y, 1.72, 0, TAU); ctx.fill();
      ctx.lineWidth = 0.16; ctx.strokeStyle = "rgba(255,255,255,0.5)"; ctx.stroke();
      // jersey collar dot so the shirt reads as a player, not a plain dot
      ctx.fillStyle = "rgba(255,255,255,0.75)";
      ctx.beginPath(); ctx.arc(p.x - 0.35, y - 0.55, 0.3, 0, TAU); ctx.fill();
      if (ball.holder === p) {
        ctx.strokeStyle = "rgba(255,255,255,0.6)"; ctx.lineWidth = 0.22;
        ctx.beginPath(); ctx.arc(p.x, p.y + 0.3, 2.18, 0, TAU); ctx.stroke();
      }
    }
  }
  function drawBall() {
    // motion trail
    if (ball.trail.length > 1 && now - ball.trail[ball.trail.length - 1].t < 120) {
      ctx.lineCap = "round";
      for (let i = 1; i < ball.trail.length; i++) {
        const a = ball.trail[i - 1], b = ball.trail[i];
        const k = Math.max(0, 1 - (now - b.t) / 320);
        ctx.strokeStyle = "rgba(255,248,220," + (k * 0.55).toFixed(3) + ")";
        ctx.lineWidth = 0.3 + k * 0.9;
        ctx.beginPath(); ctx.moveTo(a.x, a.y - a.h); ctx.lineTo(b.x, b.y - b.h); ctx.stroke();
      }
    }
    const sh = Math.max(0.2, 1 - ball.h * 0.07);
    ctx.fillStyle = "rgba(0,0,0," + (0.36 * sh).toFixed(3) + ")";
    ctx.beginPath(); ctx.ellipse(ball.x + 0.32, ball.y + 0.6, 1.55 * sh, 0.6 * sh, 0, 0, TAU); ctx.fill();

    const R = 1.75;
    ctx.save();
    ctx.translate(ball.x, ball.y - ball.h);
    ctx.rotate(ball.rot);
    const g = ctx.createRadialGradient(-R * 0.35, -R * 0.4, R * 0.1, 0, 0, R * 1.05);
    g.addColorStop(0, "#ffffff");
    g.addColorStop(0.65, "#f2f4f8");
    g.addColorStop(1, "#b6bec9");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.fill();
    ctx.save();
    ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.clip();
    ctx.fillStyle = "#1b2029";
    drawPent(0, 0, R * 0.44);
    for (let i = 0; i < 5; i++) {
      const a = (i * TAU) / 5 + Math.PI / 5;
      drawPent(Math.cos(a) * R * 1.14, Math.sin(a) * R * 1.14, R * 0.42);
    }
    ctx.restore();
    ctx.lineWidth = 0.15; ctx.strokeStyle = "rgba(30,40,55,0.65)";
    ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.6)";
    ctx.beginPath(); ctx.ellipse(-R * 0.38, -R * 0.42, R * 0.34, R * 0.19, -0.6, 0, TAU); ctx.fill();
    ctx.restore();
  }
  function drawNetShake() {
    if (!netShake) return;
    const k = (now - netShake.t0) / 900;
    if (k >= 1) { netShake = null; return; }
    const amp = (1 - k) * 0.6 * Math.sin((now - netShake.t0) * 0.045);
    const x0 = netShake.side === 0 ? W : -2.2, x1 = netShake.side === 0 ? W + 2.2 : 0;
    const y0 = 30.34, y1 = 37.66;
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255," + (0.6 * (1 - k)).toFixed(3) + ")";
    ctx.lineWidth = 0.16;
    for (let i = 0; i <= 6; i++) {
      const x = lerp(x0, x1, i / 6) + amp * (0.35 + 0.65 * (i / 6));
      ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.stroke();
    }
    for (let j = 0; j <= 5; j++) {
      const y = lerp(y0, y1, j / 5) + amp * 0.25 * Math.sin(j + k * 8);
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1 + amp, y); ctx.stroke();
    }
    ctx.restore();
  }
  function drawFx() {
    for (const f of fx) {
      const k = (now - f.t0) / f.dur;
      if (k < 0 || k >= 1) continue;
      if (f.type === "ring") {
        ctx.strokeStyle = f.color;
        ctx.globalAlpha = (1 - k) * 0.9;
        ctx.lineWidth = 0.32 + (1 - k) * 0.35;
        ctx.beginPath(); ctx.arc(f.x, f.y, lerp(f.r0, f.r1, easeOut(k)), 0, TAU); ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (f.type === "spark") {
        const t = (now - f.t0) / 1000;
        const x = f.x + f.vx * t, y = f.y + f.vy * t + 20 * t * t;
        ctx.globalAlpha = 1 - k;
        ctx.fillStyle = f.color;
        ctx.beginPath(); ctx.arc(x, y, f.r * (1 - k * 0.5), 0, TAU); ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
  }
  function drawCard(s) {
    const e = now - s.t0;
    if (e < 0 || e > s.dur || !s.p) return;
    const inK = clamp(e / 320, 0, 1);
    const sc = easeBack(inK);
    const outK = clamp((e - (s.dur - 380)) / 380, 0, 1);
    const p = s.p;
    ctx.save();
    ctx.globalAlpha = 1 - outK;
    ctx.translate(p.x, Math.max(p.y - 8.2 - outK * 1.8, 3.4));
    ctx.rotate(-0.16);
    ctx.scale(Math.max(0.01, sc), Math.max(0.01, sc));
    const w = 4.3, h = 5.9;
    ctx.shadowColor = s.red ? "rgba(255,60,60,0.95)" : "rgba(255,205,50,0.95)";
    ctx.shadowBlur = 4.5;
    const g = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
    if (s.red) {
      g.addColorStop(0, "#ff7a68"); g.addColorStop(0.55, "#e62727"); g.addColorStop(1, "#a30d18");
    } else {
      g.addColorStop(0, "#fff0a0"); g.addColorStop(0.5, "#ffcb24"); g.addColorStop(1, "#d99a00");
    }
    ctx.fillStyle = g;
    rrect(ctx, -w / 2, -h / 2, w, h, 0.8); ctx.fill();
    ctx.shadowBlur = 0; ctx.shadowColor = "transparent";
    ctx.lineWidth = 0.26; ctx.strokeStyle = "rgba(255,255,255,0.85)";
    rrect(ctx, -w / 2 + 0.3, -h / 2 + 0.3, w - 0.6, h - 0.6, 0.55); ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.26)";
    ctx.beginPath();
    ctx.moveTo(-w / 2 + 0.3, -h / 2 + 0.3);
    ctx.lineTo(-w / 2 + 1.5, -h / 2 + 0.3);
    ctx.lineTo(-w / 2 + 0.3, h / 2 - 1.5);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  function draw() {
    if (!bg) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(bg, 0, 0);
    ctx.setTransform(scale, 0, 0, scale, ox, oy);
    drawPlayers();
    drawBall();
    drawNetShake();
    drawFx();
    if (script && script.kind === "card") drawCard(script);
  }

  function frame(t) {
    if (!alive) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0.001, (t - lastT) / 1000));
    lastT = t;
    checkResize();
    update(dt, t);
    draw();
  }

  resize();
  lastT = performance.now();
  raf = requestAnimationFrame(frame);

  /* ---------- public API ---------- */
  function setState(o) {
    if (!o) return;
    let kitChanged = false;
    if (o.home != null && o.home !== st.names[0]) { st.names[0] = o.home; kitChanged = true; }
    if (o.away != null && o.away !== st.names[1]) { st.names[1] = o.away; kitChanged = true; }
    if (kitChanged) pickKit();
    if (o.status != null) {
      const live = o.status === "live";
      if (live !== st.live) setLive(live);
      st.status = o.status;
    }
  }
  function play(ev) {
    return new Promise((resolve) => {
      const begin = () => { if (alive) beginScript(ev || {}, resolve); else resolve(); };
      if (script) {
        const wait = () => {
          if (!alive) return resolve();
          if (script) setTimeout(wait, 50); else begin();
        };
        setTimeout(wait, 30);
      } else begin();
    });
  }
  function destroy() {
    alive = false;
    cancelAnimationFrame(raf);
    if (script) { const r = script.resolveCue; script = null; if (r) r(); }
  }

  return { setState, play, destroy, setLive, get state() { return st; }, get ball() { return ball; } };
}
