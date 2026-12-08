/* ZINGO standalone app — screens and state. No Telegram objects are touched here. */
import { ApiError, adoptToken, api, errorText, load, otherAccounts, phoneLogin, phoneStart, store, storedId, useAccount } from "./api.js";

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
  totalGuess: "",
  localFrame: (function(){ try { return localStorage.getItem("zingo.localFrame") || ""; } catch { return ""; } })(),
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

/* ---------- local frames (6 image frames) ---------- */
// hole = القطر الفارغ في وسط الإطار كنسبة من عرض الصورة (الوسط شفاف، فتبين الصورة تحته)
const FRAME_HOLE = 0.72; // نسبة القطر الفارغ اللي بدنا ياها حول الصورة
const LOCAL_FRAMES = [
 {id:'frame-blue', name:'إطار أزرق', src:'./assets/frames/frame-blue.png', hole:0.70},
 {id:'frame-bronze', name:'إطار برونزي', src:'./assets/frames/frame-bronze.png', hole:0.65},
 {id:'frame-gold', name:'الإطار الذهبي', src:'./assets/frames/frame-gold.png', hole:0.62},
 {id:'frame-crystal', name:'بلّور الجليد', src:'./assets/frames/frame-crystal.png', hole:0.55},
 {id:'frame-crown', name:'تاج الياقوت', src:'./assets/frames/frame-crown.png', hole:0.57},
 {id:'frame-kasi', name:'الكاسي', src:'./assets/frames/frame-kasi.png', hole:0.51},
];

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
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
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
    tasks.push(load("champions", () => api.champions(8)).then((r) => { S.champions = r.data; }));
  }
  const done = await Promise.allSettled(tasks);
  const failed = done.find((d) => d.status === "rejected");
  // a locked PRO/VIP section answers 403, that is not a connection problem
  const offline = failed && failed.reason && (failed.reason.status === 0 || failed.reason.code === "offline");
  net(!offline);
  render();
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

  const wdlRow = el("div", "chips");
  [["1", m.home], ["X", "تعادل"], ["2", m.away]].forEach(([v, label]) => {
    const b = el("button", "chip" + (cur.wdl === v && !cur.combo ? " on" : ""), v);
    b.disabled = locked;
    b.onclick = () => savePick(m, { wdl: cur.wdl === v ? null : v, btts: cur.btts, combo: null });
    wdlRow.append(b);
  });
  card.append(wdlRow);

  const bttsRow = el("div", "chips sub");
  [["y", "الهدفين: نعم"], ["n", "الهدفين: لا"]].forEach(([v, label]) => {
    const b = el("button", "chip" + (cur.btts === v && !cur.combo ? " on" : ""), label);
    b.disabled = locked;
    b.onclick = () => savePick(m, { wdl: cur.wdl, btts: cur.btts === v ? null : v, combo: null });
    bttsRow.append(b);
  });
  card.append(bttsRow);

  if (S.tier === "free") {
    const comboRow = el("div", "chips sub");
    [["1Y", "1 + هدفين"], ["XY", "تعادل + هدفين"], ["2Y", "2 + هدفين"]].forEach(([v, label]) => {
      const b = el("button", "chip" + (cur.combo === v ? " on" : ""), label);
      b.disabled = locked;
      b.onclick = () => savePick(m, { wdl: null, btts: null, combo: cur.combo === v ? null : v });
      comboRow.append(b);
    });
    card.append(comboRow);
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
    const av = el("span", "avatar" + (row.frame === "gold" ? " gold" : ""), (row.name || "?").slice(0, 2));
    line.append(av);
    const nm = el("span", "nm", row.name || "لاعب");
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

function avatarNode(p, size) {
  const s = size || 44;
  const wrap = el("div", "avatar-wrap");
  wrap.style.width = s + "px";
  wrap.style.height = s + "px";
  const av = el("span", "avatar" + (p && p.frame === "gold" ? " gold" : ""), (p && p.name ? p.name : "?").slice(0, 2));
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
  // local frame overlay: a ring with a transparent middle, so the crest stays visible
  if (S.localFrame) {
    const fr = LOCAL_FRAMES.find((f) => f.id === S.localFrame);
    if (fr) {
      const img = el("img", "frame-overlay");
      img.src = fr.src;
      img.alt = fr.name;
      img.style.width = ((FRAME_HOLE / (fr.hole || FRAME_HOLE)) * 100).toFixed(0) + "%";
      wrap.append(img);
    }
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
  row.append(avatarNode(p, 64));
  const box = el("span", "nm");
  box.append(el("div", null, p.name || "بلا اسم"));
  box.append(el("div", "small muted", "المستوى " + lvl + " · " + xp + " XP"));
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

  // local frame picker
  const frCard = el("div", "card");
  frCard.append(el("div", "section-title", "إطار (محلي)"));
  frCard.append(el("div", "small muted", "إطارات صور — تُحفظ على الجهاز."));
  const frGrid = el("div", "pick-grid");
  // option: none
  const noneBtn = el("button", "pick-item" + (S.localFrame === "" ? " on" : ""), "بدون");
  noneBtn.onclick = () => { S.localFrame = ""; try { localStorage.setItem("zingo.localFrame", ""); } catch {} render(); };
  frGrid.append(noneBtn);
  LOCAL_FRAMES.forEach((fr) => {
    const b = el("button", "pick-item" + (S.localFrame === fr.id ? " on" : ""));
    // معاينة: الشعار تحت فتحة الإطار
    if (crest) {
      b.style.backgroundImage = "url(" + crest + ")";
      b.style.backgroundSize = Math.round((fr.hole || 0.6) * 100) + "%";
    }
    const img = el("img", "pick-img");
    img.src = fr.src; img.alt = fr.name; img.loading = "lazy";
    b.append(img);
    b.title = fr.name;
    b.onclick = () => { S.localFrame = fr.id; try { localStorage.setItem("zingo.localFrame", fr.id); } catch {} toast(fr.name + " ✅"); render(); };
    frGrid.append(b);
  });
  frCard.append(frGrid);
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

/* ---------- Cinematic audio + transitions ---------- */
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
function noiseBuf(c) { if (!_noise || _noise.sampleRate !== c.sampleRate) { _noise = c.createBuffer(1, c.sampleRate, c.sampleRate); const d = _noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; } return _noise; }
function aTick(c, out, t, freq, reg) { try { const o = c.createOscillator(), g = c.createGain(); o.type = 'triangle'; o.frequency.setValueAtTime(freq, t); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.10, t + .006); g.gain.exponentialRampToValueAtTime(0.0001, t + .09); o.connect(g).connect(out); o.start(t); o.stop(t + .1); if (reg) reg.push(o); } catch (e) {} }
function aImpact(c, out, t, vip, reg) { try {
  const o = c.createOscillator(), g = c.createGain(); o.type = 'sine';
  o.frequency.setValueAtTime(vip ? 215 : 185, t); o.frequency.exponentialRampToValueAtTime(42, t + .42);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(.5, t + .012); g.gain.exponentialRampToValueAtTime(0.0001, t + .62);
  o.connect(g).connect(out); o.start(t); o.stop(t + .66); if (reg) reg.push(o);
  const n = c.createBufferSource(); n.buffer = noiseBuf(c);
  const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(3400, t); lp.frequency.exponentialRampToValueAtTime(240, t + .5);
  const ng = c.createGain(); ng.gain.setValueAtTime(0.0001, t); ng.gain.exponentialRampToValueAtTime(.2, t + .01); ng.gain.exponentialRampToValueAtTime(0.0001, t + .45);
  n.connect(lp).connect(ng).connect(out); n.start(t); n.stop(t + .5); if (reg) reg.push(n);
} catch (e) {} }
function aShimmer(c, out, t, vip, reg) { const base = vip ? 1568 : 1174.7; [0, 1, 2, 3].forEach((i) => { try {
  const o = c.createOscillator(), g = c.createGain(); o.type = 'triangle'; o.frequency.value = base * (i % 2 ? 1.5 : 1) * Math.pow(2, i / 12);
  const st = t + i * .08; g.gain.setValueAtTime(0.0001, st); g.gain.exponentialRampToValueAtTime(.05, st + .01); g.gain.exponentialRampToValueAtTime(0.0001, st + .5);
  o.connect(g).connect(out); o.start(st); o.stop(st + .55); if (reg) reg.push(o);
} catch (e) {} }); }
function hap() {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp01 = (v) => Math.max(0, Math.min(1, v));

function warpSound(to) {
  const c = audioCtx(); if (!c) return () => {};
  const t = c.currentTime, out = c.createGain(), nodes = [];
  out.gain.setValueAtTime(0.0001, t); out.gain.exponentialRampToValueAtTime(.16, t + .05); out.connect(c.destination);
  try {
    const o = c.createOscillator(), lp = c.createBiquadFilter(), g = c.createGain(); nodes.push(o);
    o.type = 'sawtooth'; o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(880, t + .82);
    lp.type = 'lowpass'; lp.Q.value = 6; lp.frequency.setValueAtTime(300, t); lp.frequency.exponentialRampToValueAtTime(3200, t + .85);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(.11, t + .75); g.gain.exponentialRampToValueAtTime(0.0001, t + .95);
    o.connect(lp).connect(g).connect(out); o.start(t); o.stop(t + 1);
    const n = c.createBufferSource(), bp = c.createBiquadFilter(), ng = c.createGain(); nodes.push(n);
    n.buffer = noiseBuf(c); bp.type = 'bandpass'; bp.Q.value = 1; bp.frequency.setValueAtTime(400, t); bp.frequency.exponentialRampToValueAtTime(4800, t + .8);
    ng.gain.setValueAtTime(0.0001, t); ng.gain.exponentialRampToValueAtTime(.06, t + .7); ng.gain.exponentialRampToValueAtTime(0.0001, t + .9);
    n.connect(bp).connect(ng).connect(out); n.start(t); n.stop(t + .95);
  } catch (e) {}
  for (let i = 0; i < 3; i++) aTick(c, out, t + .18 + i * .2, 520 * Math.pow(1.22, i), nodes);
  aImpact(c, out, t + .88, to === 'vip', nodes);
  return () => { try { out.gain.cancelScheduledValues(c.currentTime); out.gain.setTargetAtTime(0.0001, c.currentTime, .01); } catch (e) {} for (const n of nodes) { try { n.stop(0); } catch (e) {} try { n.disconnect && n.disconnect(); } catch (e) {} } };
}
async function worldWarp(to) {
  if (cineBusy) { S.tier = to; render(); await refresh(true); return; }
  cineBusy = true; cineSkip = false;
  const el = $('#cine'), cv = $('#cv'), fl = $('#fl'), tt = $('#tt'), ctx = cv.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = cv.width = innerWidth * dpr, H = cv.height = innerHeight * dpr, cx = W / 2, cy = H * .42;
  const accent = to === 'pro' ? '#e6bf4d' : '#5ac8ff', accent2 = to === 'pro' ? '#fff2c0' : '#bfeaff', glowRGB = to === 'pro' ? '230,190,77' : '90,200,255';
  const bgc = to === 'pro' ? '#080602' : '#04070e';
  el.hidden = false; el.classList.add('on'); el.style.background = bgc;
  tt.textContent = to === 'pro' ? 'PRO' : 'FREE'; tt.style.top = '42%'; tt.style.color = accent2; tt.style.textShadow = '0 0 40px ' + accent; tt.style.opacity = '0'; tt.style.transform = 'scale(.8)';
  let stop = null; try { stop = warpSound(to); } catch (e) { stop = null; }
  const streaks = [...Array(30)].map(() => ({ a: Math.random() * 6.283, r: Math.random(), s: .5 + Math.random(), w: 1 + Math.random() * 2.2 }));
  const D = 1600, t0 = performance.now();
  await new Promise((res) => {
    const sk = $('#skip'); if (sk) sk.onclick = () => { cineSkip = true; };
    (function f(now) {
      const k = Math.min((cineSkip ? D : now - t0) / D, 1);
      ctx.clearRect(0, 0, W, H); ctx.fillStyle = bgc; ctx.fillRect(0, 0, W, H);
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(W, H) * .7);
      g.addColorStop(0, 'rgba(' + glowRGB + ',' + (.06 + .25 * k) + ')'); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      const maxR = Math.max(W, H) * .72, ho = Math.min(1, k * 5);
      for (const s of streaks) {
        const rr = ((s.r + k * 2.4) % 1), rad = (.04 + rr * 1.15) * maxR, len = 42 * s.s * dpr * (.4 + k);
        ctx.globalAlpha = .5 * (1 - rr) * ho; ctx.strokeStyle = k > .55 ? accent2 : accent; ctx.lineWidth = s.w * dpr; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(cx + Math.cos(s.a) * rad, cy + Math.sin(s.a) * rad); ctx.lineTo(cx + Math.cos(s.a) * (rad + len), cy + Math.sin(s.a) * (rad + len)); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      const tk = Math.max(0, Math.min(1, (k - .6) / .22)), outk = Math.max(0, (k - .93) / .07);
      ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.globalAlpha = tk * (1 - outk);
      ctx.font = 'italic 800 ' + Math.min(W * .3, H * .18) + 'px sans-serif';
      ctx.fillStyle = accent2; ctx.shadowColor = accent; ctx.shadowBlur = 30 * dpr;
      ctx.fillText(tt.textContent, cx, cy); ctx.restore(); ctx.shadowBlur = 0;
      tt.style.opacity = String(tk * (1 - outk)); tt.style.transform = 'scale(' + (.8 + .25 * tk) + ')';
      const fk = k > .86 && k < .94 ? (k - .86) / .08 : k >= .94 && k < 1 ? 1 - (k - .94) / .06 : 0;
      fl.style.opacity = String(fk * .85);
      if (k >= 1) return res(); requestAnimationFrame(f);
    })(performance.now());
  });
  try { document.documentElement.dataset.tier = to; } catch (e) {}
  S.tier = to;
  const btns = document.querySelectorAll('.tier'); btns.forEach((x) => x.classList.toggle('on', x.dataset.tier === to));
  render(); await refresh(true);
  try { stop && stop(); } catch (e) {}
  el.style.transition = 'opacity .3s'; el.style.opacity = '0'; await sleep(320);
  el.classList.remove('on'); el.hidden = true; el.style.opacity = ''; el.style.transition = '';
  tt.style.opacity = 0; fl.style.opacity = 0;
  cineBusy = false;
}

function armorSound() {
  const c = audioCtx(); if (!c) return () => {};
  const t = c.currentTime, out = c.createGain(), nodes = [];
  out.gain.setValueAtTime(0.0001, t); out.gain.exponentialRampToValueAtTime(.2, t + .08); out.connect(c.destination);
  try {
    const o = c.createOscillator(), lp = c.createBiquadFilter(), g = c.createGain(); nodes.push(o);
    o.type = 'sawtooth'; o.frequency.setValueAtTime(46, t); o.frequency.exponentialRampToValueAtTime(410, t + 4.2);
    lp.type = 'lowpass'; lp.Q.value = 6; lp.frequency.setValueAtTime(200, t); lp.frequency.exponentialRampToValueAtTime(2400, t + 4.2);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(.11, t + 3.9); g.gain.exponentialRampToValueAtTime(0.0001, t + 4.4);
    o.connect(lp).connect(g).connect(out); o.start(t); o.stop(t + 4.5);
    const n = c.createBufferSource(), bp = c.createBiquadFilter(), ng = c.createGain(); nodes.push(n);
    n.buffer = noiseBuf(c); bp.type = 'bandpass'; bp.Q.value = .9; bp.frequency.setValueAtTime(320, t); bp.frequency.exponentialRampToValueAtTime(3200, t + 4);
    ng.gain.setValueAtTime(0.0001, t); ng.gain.exponentialRampToValueAtTime(.055, t + 3.8); ng.gain.exponentialRampToValueAtTime(0.0001, t + 4.2);
    n.connect(bp).connect(ng).connect(out); n.start(t); n.stop(t + 4.2);
  } catch (e) {}
  for (let i = 0; i < 11; i++) aTick(c, out, t + 1.0 + i * .235, 760 + ((i * 137) % 9) * 110, nodes);
  aImpact(c, out, t + 4.5, true, nodes);
  aShimmer(c, out, t + 5.35, true, nodes);
  aImpact(c, out, t + 6.25, true, nodes);
  return () => { try { out.gain.cancelScheduledValues(c.currentTime); out.gain.setTargetAtTime(0.0001, c.currentTime, .01); } catch (e) {} for (const n of nodes) { try { n.stop(0); } catch (e) {} try { n.disconnect && n.disconnect(); } catch (e) {} } };
}
async function armorCinematic(to) {
  if (cineBusy) { S.tier = to; render(); await refresh(true); return; }
  cineBusy = true; cineSkip = false;
  const el = $('#cine'), cv = $('#cv'), fl = $('#fl'), tt = $('#tt'), ctx = cv.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = cv.width = innerWidth * dpr, H = cv.height = innerHeight * dpr, cx = W / 2, cy = H * .42;
  el.hidden = false; el.classList.add('on'); el.style.background = '#03040a';
  tt.textContent = ''; tt.style.opacity = 0; tt.style.top = '67%'; tt.style.color = '#f4f9ff'; tt.style.textShadow = '0 0 40px #cfe6ff';
  fl.style.opacity = 0;
  let stop = null; try { stop = armorSound(); } catch (e) { stop = null; }
  const R = Math.min(W * .24, H * .19);
  const P = 40, pts = [];
  for (let i = 0; i < P; i++) { const a = -Math.PI / 2 + i / P * 6.283, ny = Math.sin(a), nx = Math.cos(a), rr = R * (1 - .28 * Math.max(0, ny)); pts.push({ x: cx + nx * rr * .86, y: cy + ny * rr * 1.06 }); }
  const shards = pts.map((p, i) => { const ang = i / P * 6.283; return { tx: p.x, ty: p.y, a: ang, delay: 850 + Math.random() * 2400, dur: 480 + Math.random() * 420, len: (3 + Math.random() * 9) * dpr, rot: Math.random() * 6.283, from: ang + (Math.random() - .5) * 2, spin: (Math.random() - .5) * 1.4 }; });
  const D = 7000, t0 = performance.now();
  await new Promise((res) => {
    const sk = $('#skip'); if (sk) sk.onclick = () => { cineSkip = true; };
    (function f(now) {
      const k = Math.min((cineSkip ? D : now - t0) / D, 1), ms = k * D;
      ctx.clearRect(0, 0, W, H); ctx.fillStyle = '#03040a'; ctx.fillRect(0, 0, W, H);
      const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(W, H) * .72);
      bg.addColorStop(0, 'rgba(90,150,230,' + (.05 + .09 * Math.sin(ms / 320)) + ')'); bg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < 3; i++) { const q = ((ms / 950 + i / 3) % 1); ctx.globalAlpha = .22 * (1 - q) * Math.min(1, ms / 500); ctx.strokeStyle = '#9fc8ff'; ctx.lineWidth = 1.2 * dpr; ctx.beginPath(); ctx.arc(cx, cy, R * (.32 + q * 2.2), 0, 6.283); ctx.stroke(); }
      ctx.globalAlpha = 1;
      let snapped = 0;
      for (let si = 0; si < shards.length; si++) {
        const s = shards[si], t = (ms - s.delay) / s.dur;
        if (t <= 0) continue;
        if (t < 1) {
          const e = t * t * (3 - 2 * t), ang = s.from + e * 3.4, rad = R * (2.9 * (1 - e) + .16);
          const x = cx + Math.cos(ang) * rad, y = cy + Math.sin(ang) * rad * 1.08;
          const x2 = x + (s.tx - x) * .14, y2 = y + (s.ty - y) * .14;
          ctx.globalAlpha = .9 * (.35 + .65 * e);
          const gr = ctx.createLinearGradient(x, y, s.tx, s.ty); gr.addColorStop(0, 'rgba(190,225,255,.04)'); gr.addColorStop(1, '#eaf4ff');
          ctx.strokeStyle = gr; ctx.lineWidth = 2 * dpr; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x2, y2); ctx.stroke();
          ctx.globalAlpha = 1; ctx.fillStyle = '#dbeaff';
          ctx.save(); ctx.translate(x, y); ctx.rotate(s.rot + ms * .002 * s.spin);
          ctx.fillRect(-s.len / 2, -1.2 * dpr, s.len, 2.4 * dpr); ctx.restore();
        } else {
          snapped++;
          const n = pts[(si + 1) % P];
          ctx.strokeStyle = 'rgba(232,244,255,.95)'; ctx.lineWidth = 3.2 * dpr; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(s.tx, s.ty); ctx.lineTo((s.tx + n.x) / 2, (s.ty + n.y) / 2); ctx.stroke();
          if (t < 1.4) { const a = 1 - (t - 1) / .4; ctx.globalAlpha = .5 * a; ctx.strokeStyle = '#bcd9ff'; ctx.lineWidth = 1.6 * dpr; ctx.beginPath(); ctx.arc(s.tx, s.ty, (5 + 22 * (t - 1)) * dpr, 0, 6.283); ctx.stroke(); ctx.globalAlpha = 1; }
        }
      }
      const done = Math.min(1, Math.max(0, (ms - 3500) / 700));
      if (done > 0) {
        ctx.globalAlpha = .92 * done; ctx.strokeStyle = 'rgba(244,250,255,.92)'; ctx.lineWidth = 1.7 * dpr;
        ctx.beginPath(); for (let i = 0; i < pts.length; i++) { const p = pts[i]; i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); } ctx.closePath(); ctx.stroke();
        const inner = ctx.createRadialGradient(cx, cy, R * .2, cx, cy, R * 1.6);
        inner.addColorStop(0, 'rgba(210,235,255,' + (.16 * done) + ')'); inner.addColorStop(1, 'rgba(210,235,255,0)');
        ctx.globalAlpha = 1; ctx.fillStyle = inner; ctx.beginPath(); ctx.arc(cx, cy, R * 1.6, 0, 6.283); ctx.fill();
      }
      const ck = Math.max(0, Math.min(1, (ms - 5050) / 950));
      if (ck > 0) {
        const sc = .55 + .45 * ck, yy = cy - R * 1.42;
        ctx.save(); ctx.translate(cx, yy); ctx.scale(sc, sc); ctx.rotate(Math.PI / 4);
        ctx.globalAlpha = Math.min(1, ck * 2); ctx.fillStyle = 'rgba(238,247,255,.92)'; ctx.shadowColor = '#cfe6ff'; ctx.shadowBlur = 24 * dpr;
        ctx.fillRect(-R * .11, -R * .11, R * .22, R * .22); ctx.restore(); ctx.shadowBlur = 0; ctx.globalAlpha = 1;
      }
      const tk = Math.max(0, Math.min(1, (ms - 5450) / 700)), outk = Math.max(0, (ms - 6700) / 300);
      tt.textContent = 'VIP'; tt.style.opacity = String(tk * (1 - outk)); tt.style.transform = 'scale(' + (.85 + .25 * tk) + ')';
      const fk = ms > 4350 && ms < 4650 ? (ms - 4350) / 300 : ms >= 4650 && ms < 4950 ? 1 - (ms - 4650) / 300 : 0;
      fl.style.opacity = String(fk * .9);
      if (k >= 1) return res(); requestAnimationFrame(f);
    })(performance.now());
  });
  try { document.documentElement.dataset.tier = to; } catch (e) {}
  S.tier = to;
  const btns = document.querySelectorAll('.tier'); btns.forEach((x) => x.classList.toggle('on', x.dataset.tier === to));
  render(); await refresh(true);
  try { stop && stop(); } catch (e) {}
  el.style.transition = 'opacity .3s'; el.style.opacity = '0'; await sleep(320);
  el.classList.remove('on'); el.hidden = true; el.style.opacity = ''; el.style.transition = '';
  tt.style.opacity = 0; fl.style.opacity = 0;
  cineBusy = false;
}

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

async function enterWorld(to) {
  if (cineBusy) { S.tier = to; render(); await refresh(true); return; }
  const from = S.tier;
  if (from === to) { try { document.documentElement.dataset.tier = to; } catch (e) {} S.tier = to; render(); await refresh(true); return; }
  if (to === 'vip' && from === 'pro') return vipCinematic(to);
  if (to === 'vip') return armorCinematic(to);
  if (to === 'pro' && (from === 'free')) return worldWarp(to);
  if (to === 'free' && (from === 'pro' || from === 'vip')) return worldWarp(to);
  try { document.documentElement.dataset.tier = to; } catch (e) {}
  S.tier = to; render(); await refresh(true);
}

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
