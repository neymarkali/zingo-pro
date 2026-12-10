/* ZINGO standalone app — screens and state. No Telegram objects are touched here. */
import { API_BASE, ApiError, adoptToken, adminPass, api, errorText, load, otherAccounts, phoneLogin, phoneStart, store, storedId, useAccount } from "./api.js";
import { openAdminScreen } from "./admin.js";

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const esc = (s) => String(s == null ? "" : s);

const S = {
  tier: "free",
  tab: "matches",
  me: null,
  round: null,
  ranking: null,
  champions: null,
  stale: false,
  pending: {},   // matchId -> {wdl, btts, combo} before the save round-trips
  openM: null,
  totalGuess: "",
};

/* ---------- emblems (24 club crests) ---------- */
const CLUBS = [
 {n:'ريال مدريد',logo:'https://crests.football-data.org/86.png'},
 {n:'برشلونة',logo:'https://crests.football-data.org/81.png'},
 {n:'مانشستر يونايتد',logo:'https://crests.football-data.org/66.png'},
 {n:'مانشستر سيتي',logo:'https://crests.football-data.org/65.png'},
 {n:'ليفربول',logo:'https://crests.football-data.org/64.png'},
 {n:'تشيلسي',logo:'https://crests.football-data.org/61.png'},
 {n:'آرسنال',logo:'https://crests.football-data.org/57.png'},
 {n:'توتنهام',logo:'https://crests.football-data.org/73.png'},
 {n:'أتلتيكو مدريد',logo:'https://crests.football-data.org/78.png'},
 {n:'إنتر ميلان',logo:'https://crests.football-data.org/108.png'},
 {n:'يوفنتوس',logo:'https://crests.football-data.org/109.png'},
 {n:'نابولي',logo:'https://crests.football-data.org/113.png'},
 {n:'إيه سي ميلان',logo:'https://crests.football-data.org/98.png'},
 {n:'أتالانتا',logo:'https://crests.football-data.org/102.png'},
 {n:'لاتسيو',logo:'https://crests.football-data.org/110.png'},
 {n:'بايرن ميونخ',logo:'https://crests.football-data.org/5.png'},
 {n:'بوروسيا دورتموند',logo:'https://crests.football-data.org/4.png'},
 {n:'باير ليفركوزن',logo:'https://crests.football-data.org/3.png'},
 {n:'آر بي لايبزيغ',logo:'https://crests.football-data.org/721.png'},
 {n:'باريس سان جيرمان',logo:'https://crests.football-data.org/524.png'},
 {n:'أياكس',logo:'https://crests.football-data.org/678.png'},
 {n:'بنفيكا',logo:'https://crests.football-data.org/1903.png'},
 {n:'بورتو',logo:'https://crests.football-data.org/503.png'},
 {n:'آيندهوفن',logo:'https://crests.football-data.org/674.png'}
];

/* ---------- frames unlock with the level; the player picks any one already open ---------- */
// hole = القطر الشفاف في وسط الإطار كنسبة من عرض الصورة — الصورة بتقعد جواته بالضبط
const LEVEL_FRAMES = [
 {id:'frame-blue',    name:'إطار أزرق',    src:'./assets/frames/frame-blue.png',    hole:0.705, from:1,  to:6},
 {id:'frame-bronze',  name:'إطار برونزي',  src:'./assets/frames/frame-bronze.png',  hole:0.652, from:7,  to:12},
 {id:'frame-gold',    name:'الإطار الذهبي', src:'./assets/frames/frame-gold.png',    hole:0.615, from:13, to:18},
 {id:'frame-crystal', name:'بلّور الجليد',  src:'./assets/frames/frame-crystal.png', hole:0.548, from:19, to:23},
 {id:'frame-crown',   name:'تاج الياقوت',   src:'./assets/frames/frame-crown.png',   hole:0.575, from:24, to:29},
 {id:'frame-kasi',    name:'الكاسي',        src:'./assets/frames/frame-kasi.png',    hole:0.518, from:30, to:30},
];
const MAX_LEVEL = 30;
const clampLevel = (level) => Math.max(1, Math.min(MAX_LEVEL, Number(level) || 1));
// the frame a level has earned; the last band belongs to level 30 only
function frameAt(level) {
  const lvl = clampLevel(level);
  return LEVEL_FRAMES.find((f) => lvl >= f.from && lvl <= f.to) || LEVEL_FRAMES[LEVEL_FRAMES.length - 1];
}
// what the player actually wears: their own pick when the level opened it, else their band's frame
const frameFor = (level, want) => LEVEL_FRAMES.find((f) => f.id === want && clampLevel(level) >= f.from) || frameAt(level);
const levelOf = (p) => {
  const own = p && Number(p.level);
  if (own) return own;
  const mine = S.me && S.me.level && S.me.level.level;
  return Number(mine) || 1;
};

/* ---------- achievements (8) with how-to-earn ---------- */
const ACH_INFO = {
  first:     { icon:'★', name:'أول توقع', how:'احفظ توقعاً واحداً' },
  correct10: { icon:'✔', name:'10 توقعات صحيحة', how:'10 توقعات صحيحة بالمجمل' },
  streak7:   { icon:'⚡', name:'سلسلة 7 فوز', how:'7 توقعات صحيحة متتالية' },
  fullWeek:  { icon:'◆', name:'أسبوع كامل', how:'توقع كل مباريات أسبوع و80% صحيحة' },
  rank1x2:   { icon:'♛', name:'المركز الأول مرتين', how:'المركز الأول بالترتيب الأسبوعي مرتين' },
  exact3:    { icon:'✦', name:'نتيجة دقيقة', how:'3 نتائج دقيقة صحيحة' },
  weeks10:   { icon:'❖', name:'10 أسابيع', how:'10 أسابيع متتالية مع نقطة كل أسبوع' },
  legend:    { icon:'✺', name:'أسطورة زينغو', how:'المركز الأول 3 مرات، أو 500 نقطة مع 4 مرات ضمن أفضل 5' },
};

/* ---------- notifications: local notifications when packaged, in-app toast otherwise ---------- */
const Local = typeof window !== "undefined" && window.Capacitor && window.Capacitor.Plugins
  ? window.Capacitor.Plugins.LocalNotifications
  : null;
const Push = typeof window !== "undefined" && window.Capacitor && window.Capacitor.Plugins
  ? window.Capacitor.Plugins.PushNotifications
  : null;

/* ---------- push notifications (FCM) ---------- */
const FirebaseGuard = (typeof window !== "undefined" && window.Capacitor && window.Capacitor.Plugins)
  ? window.Capacitor.Plugins.FirebaseGuard
  : null;
async function firebaseAvailable() {
  if (!FirebaseGuard) return false;
  try {
    const r = await FirebaseGuard.available();
    return !!(r && r.value);
  } catch {
    return false;
  }
}
async function initPush() {
  if (!(await firebaseAvailable())) return;
  if (!Push) return;
  try {
    const perm = await Push.requestPermissions();
    if (perm.receive !== "granted") return;
    await Push.register();
  } catch (e) {
    console.warn("push init failed", e);
  }
}
Push && Push.addListener("registration", async (t) => {
  const token = t && t.value;
  if (!token) return;
  try { await api.pushRegister(token, "android"); } catch { /* best effort */ }
});
Push && Push.addListener("registrationError", (e) => console.warn("push reg error", e));
Push && Push.addListener("pushNotificationReceived", (n) => {
  const title = (n && n.title) || "ZINGO";
  const body = (n && n.body) || "";
  toast(title + " — " + body);
});
Push && Push.addListener("pushNotificationActionPerformed", (a) => {
  const data = (a && a.notification && a.notification.data) || {};
  if (data.screen === "matches") switchTab("matches");
  if (data.screen === "ranking") switchTab("ranking");
  if (data.screen === "champions") switchTab("champions");
  if (data.screen === "me") switchTab("me");
});
let notifId = 1;
async function notify(title, body) {
  toast(title + " — " + body);
  try { if (navigator.vibrate) navigator.vibrate(30); } catch (e) {}
  if (!Local) return;
  try {
    await Local.requestPermissions();
    await Local.schedule({
      notifications: [{ id: notifId++, title, body, schedule: { at: new Date(Date.now() + 1200) }, smallIcon: "ic_stat_icon" }],
    });
  } catch {
    /* permission denied: the in-app toast already showed it */
  }
}
async function remindLock(round) {
  if (!Local || !round || round.locked || round.status !== "open") return;
  const at = new Date((round.lock_at - 1800) * 1000);
  if (at.getTime() < Date.now() + 60_000) return;
  try {
    await Local.requestPermissions();
    await Local.schedule({
      notifications: [{
        id: 900 + round.id, title: "بعد نص ساعة يقفل التوقع",
        body: round.title + " — كمّل توقعاتك قبل القفل ⚽",
        schedule: { at },
      }],
    });
  } catch { /* best effort */ }
}

let toastTimer = 0;
function toast(msg) {
  const t = $("#toast");
  if (!t) return;
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ---------- frame unlock celebration ---------- */
function celebrateFrameUnlock(name, src) {
  const old = document.querySelector(".celeb");
  if (old) old.remove();
  const wrap = el("div", "celeb");
  const card = el("div", "celeb-card");
  const frame = el("div", "celeb-frame");
  const img = el("img");
  img.src = src; img.alt = name;
  frame.append(img);
  card.append(frame);
  card.append(el("div", "celeb-title", "تم الحصول على " + name + " 🎉"));
  card.append(el("div", "celeb-sub", "إطار جديد فُتح مع مستواك"));
  const xp = el("div", "celeb-xp");
  const i = el("i");
  xp.append(i);
  card.append(xp);
  const btn = el("button", "celeb-btn", "تمام");
  btn.onclick = () => wrap.remove();
  card.append(btn);
  wrap.append(card);
  document.body.append(wrap);
  // animate XP bar fill
  requestAnimationFrame(() => { i.style.width = "100%"; });
  // haptic
  try { if (navigator.vibrate) navigator.vibrate(40); } catch (e) {}
  setTimeout(() => { if (wrap.parentNode) wrap.remove(); }, 4000);
}
function checkFrameUnlocks() {
  if (!S.me) return;
  const lvl = (S.me.level && S.me.level.level) || 1;
  const prev = Number(store.get("seen_level", 0).data) || 0;
  if (lvl <= prev) { store.set("seen_level", lvl); return; }
  // find bands crossed
  LEVEL_FRAMES.forEach((fr) => {
    if (fr.from > prev && fr.from <= lvl) {
      celebrateFrameUnlock(fr.name, fr.src);
    }
  });
  store.set("seen_level", lvl);
}

/* ---------- boot screen ---------- */
let bootDone = false;
function hideBoot() {
  if (bootDone) return;
  bootDone = true;
  const b = $("#boot");
  if (!b) return;
  b.classList.add("out");
  setTimeout(() => b.remove(), 420);
}
setTimeout(hideBoot, 6000); // never let a slow network trap the user on the splash

/* ---------- network badge ---------- */
function net(on) {
  const n = $("#net");
  n.className = "pill net " + (on ? "on" : "off");
  n.textContent = on ? "متصل" : "بدون إنترنت";
}

/* ---------- data ---------- */
async function boot() {
  try { document.documentElement.dataset.tier = S.tier || "free"; } catch (e) {}
  try {
    const me = await api.me();
    S.me = me;
    net(true);
    hideBoot();
    initPush();
    if (!me.consent_ok || !me.player) { hideBoot(); return showOnboard(me); }
    $("#tabbar").hidden = false;
    $("#tiers").hidden = false;
    $("#onboard").hidden = true;
    await refresh(true);
    checkFrameUnlocks();
  } catch (e) {
    net(false);
    hideBoot();
    if (e.code === "offline") {
      const me = store.get("me");
      if (me && me.data) {
        S.me = me.data;
        $("#tabbar").hidden = false;
        await refresh(true);
        return;
      }
    }
    toast(errorText(e));
  }
}

async function refresh(silent) {
  if (!silent) net(navigator.onLine);
  if (!tierOpen(S.tier)) { S.round = null; S.ranking = null; render(); return; }
  const tasks = [];
  tasks.push(load("round:" + S.tier, () => api.round(S.tier)).then((r) => { S.round = r.data; if (r.stale) S.stale = true; }));
  if (S.tab === "ranking" || S.tab === "matches") {
    tasks.push(load("ranking:" + S.tier, () => api.ranking(S.tier)).then((r) => { S.ranking = r.data; }));
  }
  if (S.tab === "champions") {
    // each competition has its own hall of fame
    tasks.push(load("champions:" + S.tier, () => api.champions(8, S.tier)).then((r) => { S.champions = r.data; }));
  }
  const done = await Promise.allSettled(tasks);
  const failed = done.find((d) => d.status === "rejected");
  // a locked PRO/VIP section answers 403, that is not a connection problem
  const offline = failed && failed.reason && (failed.reason.status === 0 || failed.reason.code === "offline");
  net(!offline);
  render();
  checkFrameUnlocks();
  const round = S.round && S.round.round;
  if (round) {
    remindLock(round);
    const seen = store.get("seen-round");
    if (round.status === "settled" && (!seen || !seen.data || seen.data.id !== round.id)) {
      store.set("seen-round", { id: round.id });
      notify("خلصت " + round.title, "مجموع الأهداف: " + (round.total_goals == null ? "—" : round.total_goals) + " · شوف ترتيبك 🏆");
    }
  }
}

/* ---------- phone login: the 6-digit code arrives on Telegram ---------- */
function phoneBlock() {
  const box = el("div", "phone-box");
  const pRow = el("div", "total");
  const pInp = el("input");
  pInp.type = "tel";
  pInp.inputMode = "tel";
  pInp.autocomplete = "tel";
  pInp.placeholder = "0930123456";
  pInp.style.direction = "ltr";
  const sendBtn = el("button", "btn", "أرسل الكود");
  pRow.append(pInp, sendBtn);
  const cRow = el("div", "total");
  cRow.hidden = true;
  const cInp = el("input");
  cInp.type = "text";
  cInp.inputMode = "numeric";
  cInp.maxLength = 6;
  cInp.placeholder = "000000";
  cInp.style.direction = "ltr";
  const okBtn = el("button", "btn primary", "دخول");
  cRow.append(cInp, okBtn);
  const hint = el("div", "small muted");
  hint.hidden = true;
  box.append(pRow, cRow, hint);

  sendBtn.onclick = async () => {
    const phone = pInp.value.trim();
    if (phone.replace(/\D/g, "").length < 8) { toast("اكتب رقم هاتفك كامل."); return; }
    sendBtn.disabled = true;
    try {
      const r = await phoneStart(phone);
      if (!r.telegram) {
        hint.hidden = false;
        hint.replaceChildren(document.createTextNode("هالرقم مش مربوط بتلغرام. افتح البوت وشارك رقمك مرة واحدة، وبعدها جرّب من جديد: "));
        if (r.link) {
          const a = el("a", "link", r.link);
          a.href = r.link.trim();
          a.target = "_blank";
          a.rel = "noopener";
          hint.append(a);
        }
        return;
      }
      cRow.hidden = false;
      hint.hidden = true;
      cInp.focus();
      sendBtn.textContent = "أعد الإرسال";
      toast("بعتنا الكود على تلغرام ✅");
    } catch (e) {
      toast(errorText(e));
    } finally {
      sendBtn.disabled = false;
    }
  };
  okBtn.onclick = async () => {
    const code = cInp.value.replace(/\D/g, "");
    if (code.length !== 6) { toast("الكود ٦ أرقام."); return; }
    okBtn.disabled = true;
    try {
      await phoneLogin(pInp.value.trim(), code);
      toast("رجعت لحسابك ✅");
      setTimeout(() => location.reload(), 800);
    } catch (e) {
      toast(errorText(e));
      okBtn.disabled = false;
    }
  };
  return box;
}

// First run: the same phone login, for a player who already has a Telegram account.
function mountOnboardPhone() {
  const cardNode = document.querySelector("#onboard .sheet-card");
  if (!cardNode || cardNode.querySelector(".phone-box")) return;
  cardNode.append(el("div", "sep", "أو افتح حسابك على تلغرام"));
  cardNode.append(phoneBlock());
}

/* ---------- onboarding (standalone account, terms gate) ---------- */
function showOnboard(me) {
  $("#onboard").hidden = false;
  mountOnboardPhone();
  $("#tabbar").hidden = true;
  if (me && me.player && me.player.name) $("#ob-name").value = me.player.name;
  $("#ob-go").onclick = async () => {
    const name = $("#ob-name").value.trim();
    const ok = $("#ob-consent").checked;
    const err = $("#ob-err");
    err.hidden = true;
    if (name.length < 3) { err.textContent = "الاسم ٣ أحرف ع الأقل."; err.hidden = false; return; }
    if (!ok) { err.textContent = "لازم توافق على الشروط."; err.hidden = false; return; }
    const btn = $("#ob-go");
    btn.disabled = true;
    try {
      const version = (S.me && S.me.terms_version) || "2026-11-v1";
      await api.consent(version);
      S.me = await api.profile({ name });
      store.set("me", S.me);
      $("#onboard").hidden = true;
      $("#tabbar").hidden = false;
      $("#tiers").hidden = false;
      await refresh(true);
    } catch (e) {
      err.textContent = errorText(e);
      err.hidden = false;
    } finally {
      btn.disabled = false;
    }
  };
}

/* ---------- screens ---------- */
function render() {
  syncAdminBtn();
  const screen = $("#screen");
  screen.replaceChildren();
  if (!S.round && !S.ranking && !S.champions) return;
  if (S.stale) screen.append(el("p", "muted small", "بتشوف آخر نسخة محفوظة — في مشكلة بالاتصال."));
  if (S.tab === "matches") { if (tierOpen(S.tier)) renderMatches(screen); else renderTierLock(screen); }
  if (S.tab === "ranking") { if (tierOpen(S.tier)) renderRanking(screen); else renderTierLock(screen); }
  if (S.tab === "champions") renderChampions(screen);
  if (S.tab === "me") renderMe(screen);
}

const fmtTime = (ts) => new Date(ts * 1000).toLocaleString("ar", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

function renderTierLock(screen) {
  const label = tierName(S.tier);
  const card = el("div", "card");
  card.append(el("div", "section-title", "مسابقة " + label));
  card.append(el("div", "muted", "عذراً، لست مشتركاً بـ " + label + " — هالمسابقة للمشتركين بس."));
  const b = el("button", "btn primary", "عرض الاشتراك");
  b.onclick = () => showSubscribe(S.tier);
  card.append(b);
  screen.append(card);
}

function worldCard() {
  const card = el("div", "card wc");
  const saved = S.round && S.round.matches ? S.round.matches.filter((m) => m.pick).length : 0;
  const tot = S.round && S.round.matches ? S.round.matches.length : 0;
  const t = (v, l) => { const b = el("div", "wc-t"); b.append(el("b", null, String(v))); b.append(el("span", null, l)); return b; };
  if (S.tier === "pro") {
    const h = el("div", "wc-h"); h.append(el("span", "wc-k", "PRO · COMMAND CENTER")); h.append(el("span", "pill", (S.round && S.round.round ? (S.round.round.players || 0) : 0) + " لاعب"));
    card.append(h);
    const g = el("div", "wc-g"); g.append(t((S.me && S.me.level && S.me.level.level) || 1, "المستوى")); g.append(t(saved + "/" + tot, "محفوظة")); g.append(t("—", "جائزة الأول"));
    card.append(g);
    const c = el("div", "wc-c"); ["⚡ تعزيز ×2", "ركنيات", "بطاقات"].forEach((x) => c.append(el("span", null, x)));
    card.append(c);
  } else if (S.tier === "vip") {
    const h = el("div", "wc-h"); h.append(el("span", "wc-k", "VIP · COCKPIT")); h.append(el("span", "wc-d", "◆ DIAMOND"));
    card.append(h);
    const g = el("div", "wc-g"); g.append(t((S.me && S.me.level && S.me.level.level) || 1, "المستوى")); g.append(t(S.ranking && S.ranking.rows ? (S.ranking.rows.find((x) => x.me) || {}).rank || "—" : "—", "تصنيفي")); g.append(t((S.me && S.me.points != null ? S.me.points : "—"), "نقاطي"));
    card.append(g);
    const c = el("div", "wc-c"); ["✦ فرصة مزدوجة", "✦ نتيجة دقيقة", "✦ نقاط ذكية"].forEach((x) => c.append(el("span", null, x)));
    card.append(c);
  } else {
    const h = el("div", "wc-h"); h.append(el("span", "wc-k", "FREE · LEAGUE")); h.append(el("span", "pill", "أسبوعية"));
    card.append(h);
    const g = el("div", "wc-g"); g.append(t(saved + "/" + tot, "محفوظة")); g.append(t(S.round && S.round.round ? (S.round.round.players || 0) : 0, "مشارك")); g.append(t(tot, "مباراة"));
    card.append(g);
  }
  return card;
}

function renderMatches(screen) {
  const r = S.round && S.round.round;
  if (!r) {
    screen.append(el("div", "empty", "ما في جولة بهالفئة حالياً."));
    return;
  }
  screen.append(worldCard());
  if (!r) {
    screen.append(el("div", "empty", "ما في جولة بهالفئة حالياً."));
    return;
  }
  const head = el("div", "card round");
  const top = el("div", "row");
  top.append(el("strong", null, r.title));
  top.append(el("span", "badge " + (r.status === "settled" ? "done" : r.locked ? "live" : ""), r.status === "settled" ? "خلصت" : r.locked ? "مقفلة" : "مفتوحة"));
  head.append(top);
  const meta = el("div", "row small muted");
  meta.append(el("span", null, "تقفل: " + fmtTime(r.lock_at)));
  if (r.status === "settled") meta.append(el("span", "gold", "مجموع الأهداف: " + (r.total_goals == null ? "—" : r.total_goals)));
  head.append(meta);
  screen.append(head);

  const total = el("div", "card");
  total.append(el("div", "row", ""), el("div", "muted small", "توقع مجموع أهداف الجولة (الأقرب بياخد نقاط)"));
  const trow = el("div", "total");
  const inp = el("input");
  inp.type = "number";
  inp.inputMode = "numeric";
  inp.min = "0";
  inp.max = "99";
  inp.placeholder = "44";
  inp.value = S.totalGuess !== "" ? S.totalGuess : (S.round.total && S.round.total.guess != null ? S.round.total.guess : "");
  inp.oninput = () => { S.totalGuess = inp.value; };
  const saveT = el("button", "btn primary", S.round.total ? "تعديل التوقع" : "حفظ التوقع");
  saveT.onclick = async () => {
    const guess = Number(inp.value);
    if (!Number.isInteger(guess) || guess < 0 || guess > 99) { toast("اكتب رقم بين 0 و99."); return; }
    saveT.disabled = true;
    try {
      await api.total(r.id, guess);
      toast("انحفظ توقع مجموع الأهداف ✅");
      await refresh(true);
    } catch (e) {
      toast(errorText(e));
    } finally { saveT.disabled = false; }
  };
  trow.append(inp, saveT);
  total.append(trow);
  if (S.round.total && S.round.total.points != null) total.append(el("div", "saved", "نقاطك بالتوقع: " + S.round.total.points));
  screen.append(total);

  // a match that ended (and was scored) drops to the bottom; the next one takes its place on top
  const ms = [...S.round.matches].sort((a, b) => (a.result ? 1 : 0) - (b.result ? 1 : 0) || a.kickoff - b.kickoff || a.id - b.id);
  screen.append(el("div", "section-title", "المباريات (" + ms.length + ")"));
  for (const m of ms) screen.append(matchCard(m));
}

function pickOf(m) {
  const p = S.pending[m.id] || m.pick || {};
  return { wdl: p.wdl || null, btts: p.btts || null, combo: p.combo || null };
}

function matchCard(m) {
  const card = el("div", "card match");
  const teams = el("div", "teams");
  teams.append(el("span", "t home", m.home));
  if (m.result) teams.append(el("span", "score", m.result.hg + " - " + m.result.ag));
  else teams.append(el("span", "vs", "vs"));
  teams.append(el("span", "t away", m.away));
  card.append(teams);

  const meta = el("div", "meta");
  meta.append(el("span", null, fmtTime(m.kickoff)));
  if (m.locked && !m.result) meta.append(el("span", "badge", "مقفلة"));
  if (m.pick && m.pick.points != null) meta.append(el("span", m.pick.points > 0 ? "gold" : "muted", "نقاطك: " + m.pick.points));
  card.append(meta);

  const cur = pickOf(m);
  const locked = m.locked || (S.round.round && S.round.round.status === "settled");
  const open = S.openM === m.id;

  // arrow button that opens/closes the match options (keeps the list compact)
  const tog = el("button", "mtog" + (open ? " on" : ""));
  const saved = !!(m.pick && (m.pick.wdl || m.pick.btts || m.pick.combo));
  tog.textContent = saved ? "✔ توقعك محفوظ · " : "";
  tog.textContent += open ? "إخفاء الخيارات ▲" : "فتح الخيارات ▼";
  tog.onclick = () => { S.openM = open ? null : m.id; render(); };
  card.append(tog);

  if (!open) return card;

  // The fixture names are English, so the options that carry them are written
  // in Latin script and forced LTR: an Arabic label wrapped around an English
  // name gets re-ordered by the RTL page and the option reads backwards.
  const wdlRow = el("div", "chips");
  [["1", "W1", m.home], ["X", "D", "DRAW"], ["2", "W2", m.away]].forEach(([v, tag, name]) => {
    const b = el("button", "chip ltr" + (cur.wdl === v && !cur.combo ? " on" : ""));
    b.append(el("span", "chip-tag", tag), el("small", "chip-name", name));
    b.disabled = locked;
    b.onclick = () => savePick(m, { wdl: cur.wdl === v ? null : v, btts: cur.btts, combo: null });
    wdlRow.append(b);
  });
  card.append(wdlRow);

  card.append(el("div", "mklab", "BOTH TEAMS TO SCORE"));
  const bttsRow = el("div", "chips sub");
  [["y", "YES"], ["n", "NO"]].forEach(([v, label]) => {
    const b = el("button", "chip ltr" + (cur.btts === v && !cur.combo ? " on" : ""), label);
    b.disabled = locked;
    b.onclick = () => savePick(m, { wdl: cur.wdl, btts: cur.btts === v ? null : v, combo: null });
    bttsRow.append(b);
  });
  card.append(bttsRow);

  if (S.tier === "free") {
    card.append(el("div", "mklab", "COMBO · +4 PTS"));
    [["1", "W1"], ["X", "D"], ["2", "W2"]].forEach(([res, tag]) => {
      const row = el("div", "combo-row");
      row.append(el("span", "cl", tag + " & BTTS"));
      [["Y", "YES"], ["N", "NO"]].forEach(([sfx, label]) => {
        const v = res + sfx;
        const b = el("button", "chip ltr" + (cur.combo === v ? " on" : ""), label);
        b.disabled = locked;
        b.onclick = () => savePick(m, { wdl: null, btts: null, combo: cur.combo === v ? null : v });
        row.append(b);
      });
      card.append(row);
    });
  }
  return card;
}

async function savePick(m, pick) {
  const was = S.pending[m.id];
  S.pending[m.id] = pick;
  render();
  try {
    await api.predict({ match_id: m.id, wdl: pick.wdl || null, btts: pick.btts || null, combo: pick.combo || null });
    m.pick = { ...pick, points: m.pick ? m.pick.points : null };
    delete S.pending[m.id];
    toast("انحفظ ✅");
    render();
  } catch (e) {
    if (was) S.pending[m.id] = was; else delete S.pending[m.id];
    toast(errorText(e));
    render();
  }
}

function renderRanking(screen) {
  const d = S.ranking;
  if (!d || !d.rows || !d.rows.length) { screen.append(el("div", "empty", "ما في ترتيب لهالجولة بعد.")); return; }
  const head = el("div", "card");
  head.append(el("div", "row", ""));
  head.firstChild.append(el("strong", null, "ترتيب الجولة"));
  head.firstChild.append(el("span", "badge", d.players + " مشارك"));
  screen.append(head);
  const list = el("div", "card");
  for (const row of d.rows.slice(0, 50)) {
    const line = el("div", "rank-row" + (row.me ? " me" : ""));
    line.append(el("span", "pos", String(row.rank)));
    line.append(avatarNode({ name: row.name, emblem: row.emblem, level: row.level, lframe: row.lframe }, 32));
    const nm = el("span", "nm");
    nm.append(el("span", null, row.name || "لاعب"));
    if (row.level) nm.append(el("span", "small muted", " · مستوى " + row.level));
    line.append(nm);
    line.append(el("span", "pts", String(row.points)));
    list.append(line);
  }
  screen.append(list);
}

function renderChampions(screen) {
  const rounds = (S.champions && S.champions.rounds) || [];
  if (!rounds.length) { screen.append(el("div", "empty", "سجل الأبطال بيتعبّأ بعد أول جولة معتمدة.")); return; }
  for (const r of rounds) {
    const card = el("div", "card");
    const head = el("div", "row");
    head.append(el("strong", null, r.title));
    head.append(el("span", "badge", r.players + " مشارك · " + (r.total_goals == null ? "—" : r.total_goals) + " هدف"));
    card.append(head);
    const champ = el("div", "champ");
    for (const w of r.top) {
      const box = el("div", "w" + (w.rank === 1 ? " first" : ""));
      box.append(el("div", "small muted", w.rank === 1 ? "🥇" : w.rank === 2 ? "🥈" : "🥉"));
      box.append(avatarNode(w, 36));
      box.append(el("div", "n", w.name));
      box.append(el("div", "p", w.points + " نقطة"));
      champ.append(box);
    }
    card.append(champ);
    screen.append(card);
  }
}

/* ---------- access: PRO/VIP need a subscription (same rule as the bot) ---------- */
function access() {
  return (S.me && S.me.access) || { pro: false, vip: false, admin: false };
}
function tierOpen(tier) {
  if (tier === "free") return true;
  const acc = access();
  return !!(acc.admin || acc[tier]);
}
const tierName = (tier) => (tier === "vip" ? "VIP" : tier === "pro" ? "PRO" : "FREE");
const WORLD = { free: "FREE LEAGUE", pro: "PRO ARENA", vip: "DIAMOND CLUB" };
function setWorld(tier) {
  try { document.documentElement.dataset.tier = tier || "free"; } catch (e) {}
  S.tier = tier || S.tier;
}

/* ---------- bottom sheet: achievement details and the subscription offer ---------- */
function openSheet(build) {
  const sheet = el("div", "sheet");
  const card = el("div", "sheet-card");
  const close = () => sheet.remove();
  build(card, close);
  sheet.append(card);
  sheet.onclick = (e) => { if (e.target === sheet) close(); };
  document.body.append(sheet);
  return sheet;
}

function showSubscribe(tier) {
  const label = tierName(tier);
  openSheet((card, close) => {
    card.append(el("div", "logo big", "ZINGO " + label));
    card.append(el("p", "muted", "عذراً، لست مشتركاً بـ " + label + " — هالمسابقة للمشتركين بس."));
    const perks = tier === "vip"
      ? ["جولة VIP كل أسبوع", "كل مزايا PRO", "دبل شانسا (1X · 12 · X2)", "نقاط ذكية على قوة الفريقين", "إطارات وجوائز VIP"]
      : ["جولة PRO كل أسبوع", "نتيجة دقيقة (1-0 · 2-1 …)", "بوست يضاعف نقاطك", "إطارات PRO"];
    const list = el("div", "perks");
    for (const t of perks) list.append(el("div", "perk", "• " + t));
    card.append(list);
    card.append(el("p", "small muted", "الاشتراك بينفعّل من إدارة زينغو — اطلب الاشتراك من البوت وبيردّوا عليك."));
    const go = el("a", "btn primary", "اطلب الاشتراك");
    go.href = "https://t.me/ZINGOCOMPETITIONBOT";
    go.target = "_blank";
    go.rel = "noopener";
    card.append(go);
    const later = el("button", "btn", "بعدين");
    later.onclick = close;
    card.append(later);
  });
}

function showAchievement(a) {
  const info = ACH_INFO[a.id] || { icon: "★", name: a.name, how: "" };
  const name = a.name || info.name || a.id;
  const pct = Math.round((a.progress || 0) * 100);
  openSheet((card, close) => {
    card.append(el("div", "ach-big", info.icon || "★"));
    card.append(el("div", "logo big", name));
    card.append(el("div", "badge" + (a.unlocked ? " done" : ""), a.unlocked ? "مفتوح ✅" : "بعدك ما فتحته"));
    card.append(el("div", "small muted", "المطلوب: " + (info.how || "—")));
    if (!a.unknown) {
      const bar = el("div", "ach-bar");
      const fill = el("div", "ach-fill");
      fill.style.width = pct + "%";
      bar.append(fill);
      card.append(bar);
      card.append(el("div", "small muted", "تقدمك: " + pct + "%"));
    } else {
      card.append(el("div", "small muted", "التقدم بيبين لما يكون في اتصال."));
    }
    if (a.unlocked) card.append(el("div", "small gold", "الإنجاز محسوب على حسابك — بيفتح إطارات ويضيف XP."));
    const ok = el("button", "btn primary", "تمام");
    ok.onclick = close;
    card.append(ok);
  });
}

function crestUrl(p) {
  const embIdx = (p && typeof p.emblem === "number") ? p.emblem : 0;
  return CLUBS[embIdx] ? CLUBS[embIdx].logo : "";
}

// Every player wears the frame of their own level, so the ranking, the champions
// hall and the profile all show the same picture the player sees on their screen.
function avatarNode(p, size) {
  const s = size || 44;
  const fr = frameFor(levelOf(p), p && p.lframe);
  const hole = fr ? fr.hole : 0.6;
  // the frame is drawn around the picture: the picture sits inside the frame's hole, never over it
  const box = Math.round(s / hole);
  const wrap = el("div", "avatar-wrap");
  wrap.style.width = box + "px";
  wrap.style.height = box + "px";
  const av = el("span", "avatar", (p && p.name ? p.name : "?").slice(0, 2));
  av.style.width = s + "px";
  av.style.height = s + "px";
  av.style.fontSize = Math.round(s * 0.34) + "px";
  // emblem (club crest) as background image
  const crest = crestUrl(p);
  if (crest) {
    av.style.backgroundImage = "url(" + crest + ")";
    av.style.backgroundSize = "cover";
    av.style.backgroundPosition = "center";
    av.textContent = "";
  }
  wrap.append(av);
  // the level frame: a ring with a transparent middle, so the round crest stays visible inside it
  if (fr) {
    const img = el("img", "frame-overlay");
    img.src = fr.src;
    img.alt = fr.name;
    img.dataset.level = String(fr.from);
    img.dataset.frame = fr.id;
    wrap.append(img);
  }
  return wrap;
}

function renderMe(screen) {
  const me = S.me || {};
  const p = me.player || {};
  const crest = crestUrl(p);
  const t = me.titles || { titles: 0, podiums: 0, played: 0 };
  const lvl = (me.level && me.level.level) || 1;
  const xp = (me.level && me.level.xp) || 0;

  // profile card
  const card = el("div", "card");
  const row = el("div", "rank-row me");
  row.append(avatarNode(p, 52));
  const box = el("span", "nm");
  box.append(el("div", null, p.name || "بلا اسم"));
  const prog = Math.round((((me.level && me.level.progress) || 0) * 100));
  box.append(el("div", "small muted", "المستوى " + lvl + (prog >= 100 ? " · أقصى مستوى" : " · " + prog + "% للمستوى " + (lvl + 1))));
  const xw = el("div", "xp-wrap");
  const xb = el("div", "xp-bar");
  const xf = el("i");
  xf.style.width = Math.max(0, Math.min(100, prog)) + "%";
  xb.append(xf);
  xw.append(xb, el("div", "xp-txt", xp.toLocaleString("en-US") + " XP · كل توقع صحيح بيقرّبك للمستوى الجاي"));
  box.append(xw);
  if (me.rank && typeof me.rank === "object") {
    const div = me.rank.division ? " " + me.rank.division : "";
    box.append(el("div", "small muted", "الرتبة: " + (me.rank.name || me.rank.tier) + div + " · " + (me.rank.rp || 0) + " RP"));
  } else if (me.rank) {
    box.append(el("div", "small muted", "الرتبة: " + me.rank));
  }
  row.append(box);
  card.append(row);

  // stats
  const stats = el("div", "card");
  const sr = el("div", "row");
  [["ألقاب", t.titles], ["منصة", t.podiums], ["جولات", t.played]].forEach(([k, v]) => {
    const b = el("div", "w");
    b.style.flex = "1";
    b.append(el("div", "gold", String(v)));
    b.append(el("div", "small muted", k));
    sr.append(b);
  });
  stats.append(sr);
  screen.append(card);
  screen.append(stats);

  // name edit
  const form = el("div", "card");
  form.append(el("div", "small muted", "تغيير الاسم"));
  const f = el("div", "total");
  const inp = el("input");
  inp.type = "text";
  inp.maxLength = 16;
  inp.value = p.name || "";
  inp.style.width = "100%";
  const btn = el("button", "btn primary", "حفظ");
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      S.me = await api.profile({ name: inp.value.trim() });
      store.set("me", S.me);
      toast("تحدّث الاسم ✅");
      render();
    } catch (e) { toast(errorText(e)); } finally { btn.disabled = false; }
  };
  f.append(inp, btn);
  form.append(f);
  screen.append(form);

  // emblem picker
  const embCard = el("div", "card");
  embCard.append(el("div", "section-title", "اختيار صورة (شعار)"));
  const embGrid = el("div", "pick-grid");
  CLUBS.forEach((c, i) => {
    const b = el("button", "pick-item" + (i === (p.emblem || 0) ? " on" : ""));
    const img = el("img", "pick-img");
    img.src = c.logo; img.alt = c.n; img.loading = "lazy";
    b.append(img);
    b.title = c.n;
    b.onclick = async () => {
      try {
        S.me = await api.profile({ emblem: i });
        store.set("me", S.me);
        toast("تحدّثت الصورة ✅");
        render();
      } catch (e) { toast(errorText(e)); }
    };
    embGrid.append(b);
  });
  embCard.append(embGrid);
  screen.append(embCard);

  // frame: the level decides it, nothing to pick — the ladder shows what comes next
  const frCard = el("div", "card");
  frCard.append(el("div", "section-title", "إطاري"));
  const mineFrame = frameFor(lvl, p.lframe);
  const nextFrame = LEVEL_FRAMES.find((f) => f.from > lvl);
  const now = el("div", "frame-now");
  now.append(avatarNode(p, 44));
  const nowTxt = el("div", "grow");
  nowTxt.append(el("div", "frame-name", mineFrame.name));
  nowTxt.append(el("div", "small muted", nextFrame
    ? "مستواك " + lvl + " — إطارك الجاي «" + nextFrame.name + "» عند المستوى " + nextFrame.from
    : "وصلت للمستوى 30 — آخر إطار باللعبة 🏆"));
  now.append(nowTxt);
  frCard.append(now);
  const rail = el("div", "lv-rail");
  LEVEL_FRAMES.forEach((fr) => {
    const got = lvl >= fr.from;
    const cell = el("button", "lv-cell" + (fr.id === mineFrame.id ? " on" : "") + (got ? " got" : " locked"));
    cell.type = "button";
    cell.disabled = !got;
    const img = el("img", "pick-img");
    img.src = fr.src; img.alt = fr.name; img.loading = "lazy";
    cell.append(img);
    cell.append(el("div", "lv-range", fr.to > fr.from ? fr.from + "–" + fr.to : String(fr.from)));
    if (!got) cell.append(el("div", "lv-lock", "🔒"));
    cell.title = got
      ? fr.name + " — اضغط لتختاره"
      : fr.name + " — بينفتح على المستوى " + fr.from;
    if (got) cell.onclick = async () => {
      if (fr.id === mineFrame.id) return;
      try {
        S.me = await api.profile({ level_frame: fr.id });
        store.set("me", S.me);
        toast("تغيّر إطارك ✅");
        render();
      } catch (e) { toast(errorText(e)); }
    };
    rail.append(cell);
  });
  frCard.append(rail);
  frCard.append(el("div", "small muted", "اختار إطارك من اللي مفتوحين عندك — الباقي بينفتح مع مستواك، وآخر إطار للمستوى 30."));
  screen.append(frCard);

  // achievements: every tile opens its requirement and progress
  const achCard = el("div", "card");
  const real = (me.achievements && me.achievements.length) ? me.achievements : null;
  const achs = real || Object.keys(ACH_INFO).map((id) => ({ id, name: ACH_INFO[id].name, unlocked: false, progress: 0, unknown: true }));
  const got = real ? real.filter((a) => a.unlocked).length : 0;
  achCard.append(el("div", "section-title", real ? "الإنجازات (" + got + " / " + achs.length + ")" : "الإنجازات"));
  const achGrid = el("div", "ach-grid");
  achs.forEach((a) => {
    const info = ACH_INFO[a.id] || { icon: "★", name: a.name, how: "" };
    const cell = el("button", "ach-cell" + (a.unlocked ? " on" : ""));
    cell.type = "button";
    cell.append(el("div", "ach-icon", info.icon || "★"));
    cell.append(el("div", "ach-name", a.name || info.name || a.id));
    if (!a.unknown) {
      const prog = Math.round((a.progress || 0) * 100);
      const bar = el("div", "ach-bar");
      const fill = el("div", "ach-fill");
      fill.style.width = prog + "%";
      bar.append(fill);
      cell.append(bar);
    }
    cell.append(el("div", "ach-how", info.how || ""));
    cell.append(el("div", "ach-more", "التفاصيل ›"));
    cell.onclick = () => showAchievement(a);
    achGrid.append(cell);
  });
  achCard.append(achGrid);
  screen.append(achCard);

  // device account: keep the login across updates, and a recovery code for a new install
  const code = store.token();
  const acc = el("div", "card");
  acc.append(el("div", "section-title", "حساب الجهاز"));
  acc.append(el("div", "small muted", "حسابك محفوظ على هذا الجهاز. لمّا تجي نسخة جديدة من التطبيق ثبّتها فوق القديمة بدون حذف، وبيضل اسمك ونقاطك وإنجازاتك متل ما هي."));
  acc.append(el("div", "small muted", "معرّف الحساب: " + (storedId() || "—")));

  acc.append(el("div", "small muted", "رمز الاستعادة — احفظه بمكان آمن (لا تشاركه مع حدا، بيوصل لحسابك):"));
  const codeRow = el("div", "total");
  const codeInp = el("input");
  codeInp.value = code;
  codeInp.readOnly = true;
  codeInp.style.width = "100%";
  codeInp.style.direction = "ltr";
  codeInp.style.fontSize = "11px";
  codeInp.onclick = () => codeInp.select();
  const copyBtn = el("button", "btn", "نسخ");
  copyBtn.onclick = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(code); ok = true; } catch {}
    if (!ok) {
      try { codeInp.select(); codeInp.setSelectionRange(0, code.length); ok = document.execCommand("copy"); } catch {}
    }
    toast(ok ? "اننسخ رمز الاستعادة ✅" : "اضغط مطولاً على الرمز لنسخه.");
  };
  codeRow.append(codeInp, copyBtn);
  acc.append(codeRow);

  acc.append(el("div", "small muted", "استعادة حساب على جهاز جديد أو بعد ما تحذف التطبيق — الصق الرمز:"));
  const rRow = el("div", "total");
  const rInp = el("input");
  rInp.type = "text";
  rInp.placeholder = "web:...";
  rInp.autocomplete = "off";
  rInp.style.width = "100%";
  rInp.style.direction = "ltr";
  rInp.style.fontSize = "11px";
  const rBtn = el("button", "btn primary", "استعادة");
  rBtn.onclick = async () => {
    rBtn.disabled = true;
    try {
      await adoptToken(rInp.value);
      toast("رجعت لحسابك ✅");
      setTimeout(() => location.reload(), 700);
    } catch (e) {
      toast(errorText(e));
      rBtn.disabled = false;
    }
  };
  rRow.append(rInp, rBtn);
  acc.append(rRow);

  acc.append(el("div", "muted small", "بتقدر تنقل لحساب الميني آب على تلغرام (نفس النقاط) من «الدخول برقم الهاتف» تحت."));
  screen.append(acc);

  // phone login: the code is delivered on Telegram, no SMS
  const tgCard = el("div", "card");
  tgCard.append(el("div", "section-title", "الدخول برقم الهاتف"));
  const c = me.contact || {};
  if (c.phone) tgCard.append(el("div", "small muted", "رقمك المرتبط: " + c.phone));
  if (c.telegram) tgCard.append(el("div", "small muted", "هاد الحساب حساب تلغرام — نفس الاسم والنقاط والإنجازات تبع الميني آب."));
  tgCard.append(el("div", "small muted", "منبعت كود ٦ أرقام على تلغرام (بوت ZINGO) — بدون SMS. أول مرة؟ افتح البوت وشارك رقمك."));
  tgCard.append(phoneBlock());
  const saved = otherAccounts();
  if (saved.length) {
    tgCard.append(el("div", "section-title", "حسابات محفوظة على الجهاز"));
    for (const a of saved) {
      const row = el("div", "total");
      const b = el("button", "btn", a.id.length > 14 ? a.id.slice(0, 8) + "…" + a.id.slice(-4) : a.id);
      b.onclick = () => {
        try { useAccount(a.token); location.reload(); }
        catch { toast("ما قدرنا نبدّل الحساب."); }
      };
      row.append(b);
      tgCard.append(row);
    }
  }
  screen.append(tgCard);
}

/* ---------- Press feedback: sparks in the colour of the world ---------- */
const FXCOL = { free: ['#bfeaff', '#5ac8ff', '#e9f7ff'], pro: ['#ffe9a6', '#e6bf4d', '#fff8dd'], vip: ['#ffffff', '#dfeaff', '#b9cbe0'] };
function pressFX(x, y) {
  try {
    const t = ['free', 'pro', 'vip'].includes(S.tier) ? S.tier : 'free';
    const cols = FXCOL[t], n = t === 'vip' ? 10 : t === 'pro' ? 9 : 7;
    const d = document.createElement('div'); d.className = 'pfx' + (t === 'vip' ? ' vip' : t === 'pro' ? ' pro' : '');
    d.style.left = x + 'px'; d.style.top = y + 'px';
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 6.283 + Math.random() * .6, dist = 24 + Math.random() * (t === 'vip' ? 46 : 34), s = (t === 'vip' ? 5 : 4) + Math.random() * 3;
      const eli = document.createElement('i');
      eli.style.cssText = '--r:' + a + 'rad;--d:' + dist + 'px;--s:' + s + 'px;--c:' + cols[i % cols.length] + ';animation-delay:' + (i * 8) + 'ms';
      d.appendChild(eli);
    }
    document.body.appendChild(d);
    setTimeout(() => d.remove(), 780);
  } catch (e) {}
}
function pressSound() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!pressSound._c) pressSound._c = new AC();
    const c = pressSound._c;
    const out = c.createGain(); out.gain.value = .11; out.connect(c.destination);
    const vip = S.tier === 'vip', pro = S.tier === 'pro', t = c.currentTime + .001;
    const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = vip ? 1320 : pro ? 980 : 760; o.connect(out); o.start(t); o.stop(t + .12);
    out.gain.setTargetAtTime(0.0001, t + .4, .12);
  } catch (e) {}
}
document.addEventListener('click', (e) => { try { pressFX(e.clientX, e.clientY); } catch (e) {} }, true);

/* ---------- Cinematic: the PRO -> VIP film (the only scene) ---------- */
let cineBusy = false, cineSkip = false, cineStopSound = null;
let AC = null, _noise = null;
function audioCtx() {
  try {
    if (!AC) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; AC = new C(); }
    if (AC.state === 'suspended') AC.resume().catch(() => {});
    return AC;
  } catch (e) { return null; }
}
const GESTURES = ['pointerdown', 'keydown', 'touchstart', 'click'];
function unlockAudio() { const c = audioCtx(); if (!c) return; try { const b = c.createBuffer(1, 1, c.sampleRate); const s = c.createBufferSource(); s.buffer = b; s.connect(c.destination); s.start(0); } catch (e) {} }
GESTURES.forEach((t) => document.addEventListener(t, unlockAudio, { passive: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp01 = (v) => Math.max(0, Math.min(1, v));

/* PRO -> VIP: the commissioned cinematic film, skippable */
async function vipCinematic(to) {
  const wrap = $('#vipcine'), v = $('#vipvid'), bar = $('#vipbar'), sk = $('#vipskip');
  if (!wrap || !v) { S.tier = to; render(); await refresh(true); return; }
  let done = false;
  const finish = async () => {
    if (done) return; done = true;
    try { v.pause(); } catch (e) {}
    wrap.classList.add('fade'); await sleep(240);
    wrap.classList.remove('on', 'fade'); wrap.hidden = true;
    try { v.removeAttribute('src'); v.load(); } catch (e) {}
    sk.onclick = null; v.onended = null; v.onerror = null; v.ontimeupdate = null;
    try { v.muted = false; } catch (e) {}
    try { document.documentElement.dataset.tier = to; } catch (e) {}
    S.tier = to;
    document.querySelectorAll('.tier').forEach((x) => x.classList.toggle('on', x.dataset.tier === to));
    render(); await refresh(true);
    cineBusy = false;
  };
  cineBusy = true;
  bar.style.width = '0%';
  wrap.hidden = false; wrap.classList.add('on');
  sk.onclick = () => { finish(); };
  v.onended = finish;
  v.onerror = () => finish();
  v.ontimeupdate = () => { try { bar.style.width = (v.currentTime / (v.duration || 15) * 100).toFixed(1) + '%'; } catch (e) {} };
  const unmute = () => { try { v.muted = false; v.volume = 1; } catch (e) {} wrap.removeEventListener('pointerdown', unmute); };
  v.src = './media/vip-cinematic.mp4';
  try { v.load(); } catch (e) {}
  try { v.currentTime = 0; v.muted = false; v.volume = 1; const p = v.play(); if (p && p.catch) await p; }
  catch (e) { try { v.muted = true; await v.play(); wrap.addEventListener('pointerdown', unmute); } catch (e2) { finish(); } }
}

/* FREE <-> PRO: a short world warp (no video), tap anywhere to skip */
function warpSound(to) {
  const c = audioCtx();
  if (!c) return;
  try {
    const t = c.currentTime + 0.01;
    const out = c.createGain();
    out.gain.setValueAtTime(0.0001, t);
    out.connect(c.destination);
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(to === 'pro' ? 200 : 700, t);
    o.frequency.exponentialRampToValueAtTime(to === 'pro' ? 980 : 190, t + 0.55);
    o.connect(out);
    out.gain.exponentialRampToValueAtTime(0.09, t + 0.07);
    out.gain.exponentialRampToValueAtTime(0.0001, t + 1.25);
    o.start(t);
    o.stop(t + 1.3);
  } catch (e) { /* silent switch is fine */ }
}
async function worldWarp(to) {
  const up = to === 'pro';
  const wrap = el('div', 'warp ' + (up ? 'pro' : 'free'));
  wrap.setAttribute('dir', 'ltr');
  wrap.append(el('div', 'warp-ring'));
  wrap.append(el('div', 'warp-name', up ? 'PRO ARENA' : 'FREE LEAGUE'));
  wrap.append(el('div', 'warp-sub', up ? 'ZINGO · world up' : 'ZINGO · back to the league'));
  let closed = false;
  const close = () => { closed = true; try { wrap.remove(); } catch (e) {} };
  wrap.onclick = close;
  document.body.append(wrap);
  try { void wrap.offsetWidth; } catch (e) {}
  wrap.classList.add('on');
  warpSound(to);
  await sleep(1450);
  if (!closed) {
    try { wrap.classList.add('out'); } catch (e) {}
    await sleep(200);
    close();
  }
}

async function enterWorld(to) {
  if (cineBusy) { S.tier = to; render(); await refresh(true); return; }
  const from = S.tier;
  if (from === to) { try { document.documentElement.dataset.tier = to; } catch (e) {} S.tier = to; render(); await refresh(true); return; }
  // PRO -> VIP keeps its commissioned film; FREE <-> PRO gets the short world warp.
  if (to === 'vip' && from === 'pro') return vipCinematic(to);
  if ((to === 'pro' && from === 'free') || (to === 'free' && from === 'pro')) await worldWarp(to);
  try { document.documentElement.dataset.tier = to; } catch (e) {}
  S.tier = to;
  document.querySelectorAll('.tier').forEach((x) => x.classList.toggle('on', x.dataset.tier === to));
  render(); await refresh(true);
}

/* ---------- admin: the gear shows only for the admin account or after the password ---------- */
function adminReady() {
  return !!(access().admin || adminPass.get());
}
// The gear is visible to everyone; only the admin password (or the admin Telegram account)
// gets past it, so nobody else ever sees the panel.
function syncAdminBtn() {
  const b = $("#adm");
  if (b) b.hidden = false;
}
function adminGate() {
  openSheet((card, close) => {
    card.append(el("div", "logo big", "ZINGO ADMIN"));
    card.append(el("p", "muted", "هاللوحة للإدارة بس — اكتب كلمة السر."));
    const inp = el("input");
    inp.type = "password";
    inp.autocomplete = "off";
    inp.placeholder = "كلمة السر";
    inp.style.cssText = "width:100%;padding:13px 14px;border-radius:14px;font-family:inherit;font-size:15px;background:rgba(255,255,255,.06);border:1px solid var(--line);color:var(--text)";
    card.append(inp);
    const go = el("button", "btn primary", "دخول");
    go.onclick = async () => {
      const p = inp.value.trim();
      if (!p) return;
      go.disabled = true;
      try {
        await api.admin.rounds(p);
        adminPass.set(p);
        close();
        syncAdminBtn();
        openAdminScreen({ toast });
      } catch (e) {
        toast(e && e.code === "admin_pass_unset" ? "لازم تحدد كلمة سر الإدارة بالـWorker (ADMIN_PASS)." : e && e.status === 403 ? "كلمة السر غلط." : errorText(e));
      } finally { go.disabled = false; }
    };
    card.append(go);
    const later = el("button", "btn", "بعدين");
    later.onclick = close;
    card.append(later);
  });
}
$("#adm").onclick = () => {
  if (adminReady()) return openAdminScreen({ toast });
  adminGate();
};

/* ---------- events ---------- */
  document.querySelectorAll(".tier").forEach((b) => {
  b.onclick = async () => {
    const next = b.dataset.tier;
    if (!tierOpen(next)) { showSubscribe(next); return; }
    document.querySelectorAll(".tier").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
    S.round = null;
    S.ranking = null;
    S.totalGuess = "";
    await enterWorld(next);
  };
});
document.querySelectorAll(".tab").forEach((b) => {
  b.onclick = async () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
    S.tab = b.dataset.tab;
    if (S.tab === "me") { render(); return; }
    render();
    await refresh(true);
  };
});
$("#refresh").onclick = () => refresh(false);
window.addEventListener("online", () => { net(true); refresh(true); });
window.addEventListener("offline", () => net(false));

boot();

/* ---------- update check: only a real native change needs a download ----------
   The screens and the texts arrive from the server on every launch. This banner
   appears only when the APK itself must change (new permission, new plugin), and
   it shows the real download size. The install goes over the old app, so no
   uninstall and no lost account. */
const BUILD_INFO = (typeof window !== "undefined" && window.ZINGO_BUILD) || { code: 0, name: "" };
function showUpdateBar(v) {
  try {
    if (!v || !v.url || document.getElementById("upd")) return;
    let skip = 0;
    try { skip = Number(localStorage.getItem("zingo.skipUpdate") || 0); } catch (e) {}
    if (skip >= Number(v.code)) return;
    const mb = Number(v.size_mb) || (Number(v.size) ? Math.round(Number(v.size) / 1048576) : 0);
    const size = mb ? mb + " ميغا" : "حجم صغير";
    const bar = el("div", "upd");
    bar.id = "upd";
    const txt = el("div", "upd-t");
    txt.append(el("strong", null, "في تحديث جديد للتطبيق"));
    txt.append(el("span", null, size + (v.notes ? " — " + v.notes : "")));
    const go = el("button", "btn primary", "نزّل");
    go.onclick = () => {
      try { window.open(v.url, "_system"); } catch (e) { location.href = v.url; }
    };
    const x = el("button", "upd-x", "✕");
    x.setAttribute("aria-label", "إخفاء");
    x.onclick = () => {
      try { localStorage.setItem("zingo.skipUpdate", String(v.code)); } catch (e) {}
      bar.remove();
    };
    bar.append(txt, go, x);
    document.body.append(bar);
  } catch (e) { /* a banner must never break the app */ }
}
async function checkUpdate() {
  if (!BUILD_INFO.code) return; // website or Mini App: there is no APK to update
  try {
    const r = await fetch(API_BASE + "/api/app/version", { cache: "no-store" }).then((x) => x.json());
    if (!r || !r.ok || !r.code) return;
    if (Number(r.code) <= Number(BUILD_INFO.code)) return;
    showUpdateBar(r);
  } catch (e) { /* offline: tried again on the next launch */ }
}
setTimeout(checkUpdate, 2500);
// the app can stay open for days: check again each time it comes back to the front
document.addEventListener("visibilitychange", function () {
  if (!document.hidden) checkUpdate();
});
