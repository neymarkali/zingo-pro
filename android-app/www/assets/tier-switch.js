/* ZINGO tier switcher — one compact trigger + a fan of the two inactive tier playing cards.
   FREE (cyan) · PRO (metallic gold) · VIP (prismatic diamond).
   Access is read from /api/me -> access (server truth). Nothing in this file grants access:
   - available tier  -> «متاح» badge, tapping runs spin -> whoosh/impact -> particle burst -> tier UI
   - locked tier     -> «مقفل» badge, tapping opens the subscription / activation sheet
   - expired tier    -> overlay dissolves, app returns to FREE, renewal notice opens the sheet
   The impact burst only starts from a user tap, so a reload never replays it. */
import { hydrateLucide, lucideSvg } from "./vendor/lucide-mini.js";
import { prefersReduced, Motion, sfx, burst, tilt, animDone, unlockAudio } from "./premium.js";

const TIERS = {
  free: {
    mark: "FREE", sub: "LEAGUE", tone: "free", icon: "sparkles", ar: "الدوري المجاني",
    perks: ["مجاني ١٠٠٪", "٣ مباريات كل جولة"], cta: "ادخل المسابقة", ctaLock: "",
  },
  pro: {
    mark: "PRO", sub: "GOLD ARENA", tone: "pro", icon: "crown", ar: "الدوري الذهبي",
    perks: ["جولة ذهبية أسبوعية", "نتيجة دقيقة ودبل شانس"], cta: "ادخل PRO", ctaLock: "فعّل PRO",
  },
  vip: {
    mark: "VIP", sub: "DIAMOND CLUB", tone: "vip", icon: "gem", ar: "نادي الماسة",
    perks: ["جولة ماسية أسبوعية", "كل مزايا PRO + دبل شانسا"], cta: "ادخل VIP", ctaLock: "فعّل VIP",
  },
};
const ORDER = ["free", "pro", "vip"];
const SNAP_KEY = "zingo.accessSnap";
const TIER_SWITCH_BUILD = "tier-switch 2026-12-20T07:00Z v2";
console.info("[ZINGO-DEBUG] tier-switch loaded:", TIER_SWITCH_BUILD, "size", (document.currentScript && document.currentScript.src) || "module");

let opts = null;
let state = { tier: "free", access: { pro: false, vip: false, admin: false } };
const els = {};
const cards = {};
let built = false;
let fanOpen = false;
let busy = false;
let lastFocus = null;
let noticeTimer = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const span = (cls, text) => {
  const n = document.createElement("span");
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

function isOpen(t) {
  if (t === "free") return true;
  const a = state.access || {};
  return !!(a.admin || a[t]);
}
function visibleTiers() {
  const cur = ORDER.includes(state.tier) ? state.tier : "free";
  return ORDER.filter((t) => t !== cur);
}

/* ------------------------------------------------------------------ build */

function makeCard(t) {
  const meta = TIERS[t];
  const slot = span("fan-slot");
  slot.dataset.slot = t;
  const card = document.createElement("button");
  card.type = "button";
  card.className = "tier-card atropos";
  card.dataset.tier = t;
  card.dataset.tone = meta.tone;
  card.setAttribute("aria-label", meta.mark + " " + meta.sub);

  const scale = span("atropos-scale");
  const rotate = span("atropos-rotate");
  const inner = span("atropos-inner");
  const face = span("tc-face");
  face.innerHTML =
    '<span class="beam-ring" aria-hidden="true"></span>' +
    '<span class="tc-foil" aria-hidden="true"></span>' +
    '<span class="tc-spot" aria-hidden="true"></span>' +
    '<span class="tc-top"><span class="tc-glyph"></span><span class="tc-badge"></span></span>' +
    '<span class="tc-mark"></span><span class="tc-sub"></span>' +
    '<span class="tc-perks"></span><span class="tc-cta shimmer-btn"></span>';
  face.querySelector(".tc-glyph").append(lucideSvg(meta.icon));
  face.querySelector(".tc-mark").textContent = meta.mark;
  face.querySelector(".tc-sub").textContent = meta.sub;
  const perkIcon = t === "free" ? "check" : t === "pro" ? "zap" : "sparkles";
  meta.perks.forEach((p) => {
    const li = span("tc-perk");
    li.append(lucideSvg(perkIcon), span(null, p));
    face.querySelector(".tc-perks").append(li);
  });
  inner.append(face);
  rotate.append(inner);
  scale.append(rotate);
  card.append(scale);
  slot.append(card);

  // Aceternity-style spotlight that follows the pointer inside the card
  card.addEventListener("pointermove", (e) => {
    try {
      const r = card.getBoundingClientRect();
      face.style.setProperty("--mx", (((e.clientX - r.left) / r.width) * 100).toFixed(1) + "%");
      face.style.setProperty("--my", (((e.clientY - r.top) / r.height) * 100).toFixed(1) + "%");
    } catch (err) { /* ignore */ }
  });
  card.addEventListener("pointerleave", () => {
    face.style.setProperty("--mx", "50%");
    face.style.setProperty("--my", "0%");
  });
  card.addEventListener("pointerdown", () => { try { unlockAudio(); } catch (e) { /* ignore */ } });
  card.addEventListener("click", (e) => { e.stopPropagation(); onCardTap(t); });
  return { slot, card, face, atropos: null };
}

function buildFan() {
  const fan = els.fan;
  if (built || !fan) return;
  built = true;
  fan.replaceChildren();

  const scrim = document.createElement("div");
  scrim.className = "fan-scrim";
  scrim.dataset.close = "1";
  scrim.onclick = () => closeFan();

  const panel = document.createElement("div");
  panel.className = "fan-panel glass spotlight";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", "بدّل المسابقة");

  const head = document.createElement("div");
  head.className = "fan-head";
  const titles = document.createElement("div");
  titles.className = "fan-titles";
  const h = document.createElement("strong");
  h.textContent = "بدّل المسابقة";
  const sub = span("fan-sub", "اختر بطاقتك — البطاقة المتاحة عليها شارة «متاح»");
  titles.append(h, sub);
  const x = document.createElement("button");
  x.type = "button";
  x.className = "fan-x";
  x.setAttribute("aria-label", "إغلاق");
  x.append(lucideSvg("x"));
  x.onclick = () => closeFan();
  head.append(titles, x);

  const stage = document.createElement("div");
  stage.className = "fan-stage";
  for (const t of ORDER) {
    cards[t] = makeCard(t);
    stage.append(cards[t].slot);
  }
  const hint = document.createElement("p");
  hint.className = "fan-hint";

  panel.append(head, stage, hint);
  fan.append(scrim, panel);
  els.stage = stage;
  els.hint = hint;
  hydrateLucide(panel);
}

/* ------------------------------------------------------------------- sync */

export function syncTierSwitch(next) {
  if (!next) return;
  const tier = ORDER.includes(next.tier) ? next.tier : "free";
  state = { tier, access: next.access || state.access || { pro: false, vip: false, admin: false } };
  if (!els.trigger) return;
  buildFan();

  const meta = TIERS[tier];
  els.trigger.dataset.tone = meta.tone;
  els.trigger.dataset.tier = tier;
  els.ico.replaceChildren(lucideSvg(meta.icon));
  els.en.textContent = meta.mark;
  els.ar.textContent = meta.ar;
  els.count.textContent = visibleTiers().map((t) => TIERS[t].mark).join(" · ");
  const active = isOpen(tier);
  els.avail.hidden = tier === "free" || !active;
  els.avail.textContent = "متاح";

  for (const t of ORDER) {
    const c = cards[t];
    if (!c) continue;
    const open = isOpen(t);
    const current = t === tier;
    c.slot.hidden = current;
    c.card.dataset.state = open ? "available" : "locked";
    c.card.classList.toggle("is-current", current);
    c.card.style.opacity = "";
    c.card.style.transform = "";
    const badge = c.face.querySelector(".tc-badge");
    badge.className = "tc-badge " + (open ? "ok" : "lock");
    badge.replaceChildren(lucideSvg(open ? "circle-check" : "lock-keyhole"), span(null, open ? "متاح" : "مقفل"));
    const cta = c.face.querySelector(".tc-cta");
    cta.classList.toggle("locked", !open);
    cta.replaceChildren(document.createTextNode(open ? TIERS[t].cta : TIERS[t].ctaLock));
    c.card.setAttribute("aria-label", TIERS[t].mark + " · " + (open ? "متاح" : "مقفل"));
  }
  updateHint();
}

function updateHint() {
  if (!els.hint) return;
  const locked = visibleTiers().filter((t) => !isOpen(t));
  els.hint.textContent = locked.length
    ? "المسابقات المقفلة بتفتحلك شاشة الاشتراك — التفعيل يتم من الإدارة."
    : "كل البطاقات متاحة إلك.";
}

/* -------------------------------------------------------------- fan open/close */

function visibleSlots() {
  return visibleTiers().map((t) => cards[t]).filter(Boolean);
}

function openFan() {
  if (fanOpen || busy || !els.fan) return;
  buildFan();
  fanOpen = true;
  els.root.classList.add("fan-open");
  els.trigger.setAttribute("aria-expanded", "true");
  els.fan.hidden = false;
  lastFocus = document.activeElement;
  const slots = visibleSlots();
  slots.forEach(({ card, atropos }) => { if (!atropos) { const c = cards[card.dataset.tier]; if (c) c.atropos = tilt(card); } });
  const M = Motion();
  const reduced = prefersReduced();
  const tr = els.trigger.getBoundingClientRect();
  slots.forEach(({ slot }, i) => {
    const endRot = i === 0 ? 6.5 : -6.5;
    const end = `translate(0px, 0px) rotate(${endRot}deg)`;
    if (reduced || !M || typeof M.animate !== "function") {
      slot.style.opacity = "1";
      slot.style.transform = end;
      return;
    }
    const r = slot.getBoundingClientRect();
    const dx = (tr.left + tr.width / 2) - (r.left + r.width / 2);
    const dy = (tr.top + tr.height / 2) - (r.top + r.height / 2);
    slot.style.transform = `translate(${dx}px, ${dy}px) scale(.3) rotate(0deg)`;
    slot.style.opacity = "0";
    try {
      const a = M.animate(
        slot,
        { transform: [`translate(${dx}px, ${dy}px) scale(.3) rotate(0deg)`, end], opacity: [0, 1] },
        { type: "spring", stiffness: 240, damping: 21, mass: 0.85, delay: i * 0.07 }
      );
      animDone(a, 900 + i * 90).then(() => { slot.style.transform = end; slot.style.opacity = "1"; });
    } catch (e) { slot.style.transform = end; slot.style.opacity = "1"; }
  });
  // move focus to the first card for keyboard / screen-reader users
  setTimeout(() => { try { const first = slots[0]; if (first) first.card.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }, reduced ? 0 : 260);
}

async function closeFan(instant) {
  if (!fanOpen || !els.fan) return;
  fanOpen = false;
  els.root.classList.remove("fan-open");
  els.trigger.setAttribute("aria-expanded", "false");
  const slots = visibleSlots();
  const M = Motion();
  if (!instant && M && typeof M.animate === "function" && !prefersReduced()) {
    try {
      const anims = slots.map(({ slot }) => M.animate(slot, { opacity: [1, 0], scale: [1, 0.78] }, { duration: 0.2, ease: "ease-in" }));
      await Promise.all(anims.map((a) => animDone(a, 260)));
    } catch (e) { /* ignore */ }
  }
  els.fan.hidden = true;
  slots.forEach(({ slot }) => { slot.style.opacity = ""; slot.style.transform = ""; });
  if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  lastFocus = null;
}

/* ------------------------------------------------------------------ impact */

function flyGhost(from, to, t) {
  const M = Motion();
  if (!M || typeof M.animate !== "function" || prefersReduced()) return;
  try {
    const g = document.createElement("div");
    g.className = "tc-ghost";
    g.dataset.tone = t;
    g.setAttribute("aria-hidden", "true");
    g.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px;`;
    document.body.append(g);
    const dx = (to.left + to.width / 2) - (from.left + from.width / 2);
    const dy = (to.top + to.height / 2) - (from.top + from.height / 2);
    const sc = Math.max(0.16, Math.min(0.55, to.height / Math.max(1, from.height)));
    // shared-element feel (layoutId): the chosen card flies into the compact trigger
    const a = M.animate(
      g,
      { transform: ["translate(0px, 0px) scale(1)", `translate(${dx}px, ${dy}px) scale(${sc})`], opacity: [1, 0.95, 0], borderRadius: ["22px", "16px"] },
      { duration: 0.42, ease: [0.3, 0.1, 0.2, 1], times: [0, 0.55, 1] }
    );
    animDone(a, 600).then(() => g.remove());
    setTimeout(() => g.remove(), 800);
    els.trigger.classList.remove("tt-receive");
    void els.trigger.offsetWidth;
    els.trigger.classList.add("tt-receive");
    setTimeout(() => els.trigger.classList.remove("tt-receive"), 700);
  } catch (e) { /* ignore */ }
}

async function onCardTap(t) {
  if (busy) return;
  try { unlockAudio(); } catch (e) { /* ignore */ }
  try { window.__zingoTierTransitioning = true; } catch (e) { /* ignore */ }
  const c = cards[t];
  if (!c) return;

  if (!isOpen(t)) {
    // locked: no spin, no burst — a soft blip and the activation sheet
    sfx.play("locked");
    c.card.classList.remove("tc-shake");
    void c.card.offsetWidth;
    c.card.classList.add("tc-shake");
    await sleep(prefersReduced() ? 0 : 180);
    await closeFan(true);
    if (opts && opts.onLocked) opts.onLocked(t);
    try { window.__zingoTierTransitioning = false; } catch (e) { /* ignore */ }
    return;
  }
  if (t === state.tier) { await closeFan(); try { window.__zingoTierTransitioning = false; } catch (e) { /* ignore */ } return; }

  busy = true;
  try {
    const card = c.card;
    const reduced = prefersReduced();
    const M = Motion();
    const rect = card.getBoundingClientRect();
    const trigRect = els.trigger.getBoundingClientRect();

    // Lightweight proxy (no heavy DOM / blur / running animations) so the grow is buttery smooth.
    const proxy = document.createElement("div");
    proxy.className = "tc-transition-proxy tc-transition-proxy--" + t;
    const toneGrad = t === "vip"
      ? "linear-gradient(135deg,#c9b8ff 0%,#8ff3e4 50%,#ffe9a6 100%)"
      : t === "pro" ? "linear-gradient(135deg,#ffe9a6 0%,#f5c542 50%,#b8860b 100%)"
      : "linear-gradient(135deg,#7dd3fc 0%,#38bdf8 50%,#0ea5e9 100%)";
    proxy.style.cssText =
      "position:fixed;left:" + rect.left + "px;top:" + rect.top + "px;width:" + rect.width + "px;height:" + rect.height + "px;" +
      "margin:0;z-index:900;pointer-events:none;transform-origin:center center;will-change:transform,opacity;" +
      "border-radius:16px;background:" + toneGrad + ";" +
      "box-shadow:0 30px 90px -20px rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center;";
    const lbl = document.createElement("div");
    lbl.textContent = t === "vip" ? "VIP" : t === "pro" ? "PRO" : "FREE";
    lbl.style.cssText = "font-weight:900;font-size:22px;letter-spacing:.08em;color:rgba(15,23,42,.85);text-shadow:0 1px 0 rgba(255,255,255,.4);";
    proxy.append(lbl);
    document.body.append(proxy);

    // 1) whoosh + spin (card rotates in place)
    sfx.play("whoosh");
    if (!reduced && M && typeof M.animate === "function") {
      const a = M.animate(
        proxy,
        { transform: ["perspective(1200px) rotateY(0deg) scale(1)", "perspective(1200px) rotateY(360deg) scale(1.15)"] },
        { duration: 0.45, ease: [0.22, 0.8, 0.2, 1] }
      );
      await animDone(a, 500);
    } else {
      await sleep(reduced ? 0 : 120);
    }

    // 2) card grows toward the screen until it fills it
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const cardCx = rect.left + rect.width / 2;
    const cardCy = rect.top + rect.height / 2;
    const dx = cx - cardCx;
    const dy = cy - cardCy;
    const targetScale = Math.max(window.innerWidth / Math.max(1, rect.width), window.innerHeight / Math.max(1, rect.height)) * 1.08;
    if (!reduced && M && typeof M.animate === "function") {
      const a = M.animate(
        proxy,
        { transform: ["perspective(1200px) translate(0px,0px) rotateY(0deg) scale(1.15)", "perspective(1200px) translate(" + dx + "px," + dy + "px) rotateY(0deg) scale(" + targetScale + ")"] },
        { duration: 0.75, ease: [0.16, 0.86, 0.1, 1] }
      );
      await animDone(a, 800);
    } else {
      await sleep(reduced ? 0 : 250);
    }

    // 3) impact: thud + full-screen burst + dissolve of the card
    sfx.play("impact");
    if (!reduced) {
      burst(rect, t);
      proxy.classList.add("tc-impact");
      if (M && typeof M.animate === "function") {
        const a = M.animate(
          proxy,
          { opacity: [1, 0], transform: ["perspective(1200px) translate(" + dx + "px," + dy + "px) scale(" + targetScale + ")", "perspective(1200px) translate(" + dx + "px," + dy + "px) scale(" + (targetScale * 1.35) + ")"] },
          { duration: 0.45, ease: "ease-out" }
        );
        await animDone(a, 500);
      }
    } else {
      await sleep(0);
    }
    // no replay on reload: the celebration is started only from this tap
    try { sessionStorage.setItem("zingo.tierBurst", t + ":" + Date.now()); } catch (e) { /* ignore */ }
    try { proxy.remove(); } catch (e) { /* ignore */ }

    // let the burst frames play before the fan folds away
    await sleep(reduced ? 0 : 200);
    await closeFan(true);
    await sleep(reduced ? 0 : 80);

    // 4) settle into the tier UI
    if (opts && opts.onEnter) await opts.onEnter(t);
  } catch (e) {
    if (opts && opts.toast) opts.toast("ما قدرنا نبدّل المسابقة");
  } finally {
    busy = false;
    try { window.__zingoTierTransitioning = false; } catch (e) { /* ignore */ }
  }
}

/* --------------------------------------------------------- expiry + notice */

export function showRenewNotice(lost) {
  const L = lost === "vip" ? "vip" : "pro";
  document.querySelectorAll(".tier-notice").forEach((n) => n.remove());
  const meta = TIERS[L];
  const n = document.createElement("div");
  n.className = "tier-notice glass spotlight";
  n.dataset.tone = meta.tone;
  n.setAttribute("role", "alert");
  const ico = span("tn-ico");
  ico.append(lucideSvg("timer-reset"));
  const body = span("tn-body");
  const title = document.createElement("strong");
  title.textContent = "انتهى اشتراك " + meta.mark;
  const p = document.createElement("p");
  p.textContent = "رجعنا لك على FREE LEAGUE. جدّد اشتراك " + meta.mark + " لتكمل من حيث وقفت.";
  const row = span("tn-row");
  const cta = document.createElement("button");
  cta.type = "button";
  cta.className = "shimmer-btn tn-cta";
  cta.append(lucideSvg("rotate-ccw"), span(null, "جدّد " + meta.mark));
  cta.onclick = () => { n.remove(); if (opts && opts.onLocked) opts.onLocked(L); };
  const later = document.createElement("button");
  later.type = "button";
  later.className = "tn-later";
  later.textContent = "لاحقاً";
  later.onclick = () => n.remove();
  row.append(cta, later);
  body.append(title, p, row);
  const x = document.createElement("button");
  x.type = "button";
  x.className = "tn-x";
  x.setAttribute("aria-label", "إخفاء");
  x.append(lucideSvg("x"));
  x.onclick = () => n.remove();
  n.append(ico, body, x);
  document.body.append(n);
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { try { n.remove(); } catch (e) { /* ignore */ } }, 30000);
}

function expireDissolve(lost, acc) {
  const reduced = prefersReduced();
  const veil = document.createElement("div");
  veil.className = "tier-veil";
  veil.dataset.tone = TIERS[lost].tone;
  veil.setAttribute("aria-hidden", "true");
  const core = span("veil-core");
  veil.append(core);
  document.body.append(veil);
  requestAnimationFrame(() => veil.classList.add("play"));
  sfx.play("dissolve");
  setTimeout(() => veil.remove(), reduced ? 160 : 1150);
  // return to FREE right away: the app never shows the "not subscribed" lock screen for an expired tier
  Promise.resolve(opts && opts.onExpire ? opts.onExpire(lost, acc) : null).catch(() => {});
  showRenewNotice(lost);
}

/** Compare the fresh /api/me access with the last snapshot we saw on this device. */
export function observeAccess(acc) {
  if (!acc) return;
  let prev = null;
  try { const raw = localStorage.getItem(SNAP_KEY); prev = raw ? JSON.parse(raw) : null; } catch (e) { prev = null; }
  try {
    localStorage.setItem(SNAP_KEY, JSON.stringify({ pro: !!acc.pro, vip: !!acc.vip, admin: !!acc.admin, at: Date.now() }));
  } catch (e) { /* private mode */ }
  if (!prev || prev.admin || acc.admin) return;
  const lostVip = prev.vip && !acc.vip;
  const lostPro = prev.pro && !acc.pro;
  if (lostVip || lostPro) {
    // if the user is standing on the tier that just expired, announce that one first
    const onLost = (state.tier === "vip" && lostVip) || (state.tier === "pro" && lostPro);
    expireDissolve(onLost ? state.tier : (lostVip ? "vip" : "pro"), acc);
  }
}

/* -------------------------------------------------------------- sfx toggle */

export function syncSfxBtn() {
  const b = document.getElementById("sfx-toggle");
  if (!b) return;
  const on = !sfx.muted();
  b.classList.toggle("off", !on);
  b.setAttribute("aria-pressed", on ? "true" : "false");
  b.setAttribute("aria-label", on ? "الصوت مفعّل — اضغط للكتم" : "الصوت مكتوم — اضغط للتشغيل");
  b.title = on ? "الصوت مفعّل" : "الصوت مكتوم";
  b.replaceChildren(lucideSvg(on ? "volume-2" : "volume-x"));
}

export function openTierSheetFromNotice(lost) {
  if (opts && opts.onLocked) opts.onLocked(lost);
}

/* -------------------------------------------------------------------- init */

export function initTierSwitch(options) {
  opts = options || {};
  els.root = document.getElementById("tiers");
  els.trigger = document.getElementById("tier-trigger");
  els.fan = document.getElementById("tier-fan");
  els.ico = document.getElementById("tt-ico");
  els.en = document.getElementById("tt-en");
  els.ar = document.getElementById("tt-ar");
  els.count = document.getElementById("tt-count");
  els.avail = document.getElementById("tt-avail");
  if (!els.root || !els.trigger) return;

  els.trigger.addEventListener("pointerdown", () => { try { unlockAudio(); } catch (e) { /* ignore */ } });
  els.trigger.addEventListener("click", () => { if (fanOpen) closeFan(); else openFan(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && fanOpen) closeFan(); });

  const sb = document.getElementById("sfx-toggle");
  if (sb) {
    sb.addEventListener("click", () => {
      const muted = sfx.toggle();
      syncSfxBtn();
      if (!muted) sfx.play("tap");
    });
    syncSfxBtn();
  }
  buildFan();
  syncTierSwitch(state);
}
