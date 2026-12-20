/* ZINGO standalone app — screens and state. No Telegram objects are touched here. */
import { API_BASE, ApiError, adoptToken, adminPass, api, errorText, load, otherAccounts, phoneLogin, phoneStart, store, storedId, useAccount } from "./api.js";
import { openAdminScreen } from "./admin.js";
import { mountChallenge } from "./challenge.js";
import { createPitch } from "./pitch.js";
import { ziEl, hydrateIcons } from "./zicons.js";
import { motion } from "./motion.js";
import { initTierSwitch, syncTierSwitch, observeAccess } from "./tier-switch.js";
import { staggerTop3 } from "./premium.js";

hydrateIcons(document);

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
  tab: "competitions",
  rankView: "ranking",
  me: null,
  round: null,
  ranking: null,
  champions: null,
  stale: false,
  claims: [],    // prize claims of this player
  forms: {},     // match id -> last five results (or null)
  duels: [],     // friend challenges
  leagues: [],   // private leagues of this player
  settings: null,
  pending: {},   // matchId -> {wdl, btts, combo} before the save round-trips
  openM: null,
  liveMatchId: null,   // ext_id / match id currently being watched in the live tab
  livePrevScore: null, // last score seen, to trigger the goal animation
  totalGuess: "",
  todayMatches: null,   // { leagues: [...] } from /live/today
  liveSubs: [],          // [{type,id,events}] notification subscriptions
  todayOpen: {},        // league id -> bool collapsed state
  winnersOpen: {},      // match id -> bool (winning picks list open)
  todayOnlyLive: false, // «مباشر» filter: hide every match that is not in play
  liveReturnTab: "matches",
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
const CARD_SKINS = [
 {id:'sk-classic', name:'كلاسيك', from:1},
 {id:'sk-stad',    name:'ملعب',     from:1},
 {id:'sk-space',   name:'فضاء',     from:15},
 {id:'sk-gold',    name:'ذهب',      from:25},
 {id:'sk-aurora',  name:'أوّرورا',  from:10},
 {id:'sk-obs',     name:'أوبسيديان', from:20},
 {id:'sk-crys',    name:'كريستال',  from:30},
 {id:'sk-neon',    name:'نيون',     from:12},
 {id:'sk-emer',    name:'زمرد',     from:22},
];
const TITLES = [
 {id:'t-novice', name:'المتنبئ', from:1},
 {id:'t-pro', name:'المحترف', from:5},
 {id:'t-expert', name:'الخبير', from:10},
 {id:'t-legend', name:'الأسطورة', from:20},
 {id:'t-seer', name:'العرّاف', from:25},
 {id:'t-touch', name:'اللامس', from:30},
];
const BADGES = [
 {id:'b-first', name:'أول توقع', icon:'★', from:'ach'},
 {id:'b-ten', name:'١٠ صحيح', icon:'✓', from:'ach'},
 {id:'b-streak', name:'سلسلة ٧', icon:'⚡', from:'ach'},
 {id:'b-week', name:'أسبوع كامل', icon:'◆', from:'ach'},
 {id:'b-podium', name:'أول مركز', icon:'🎯', from:'ach'},
 {id:'b-exact', name:'نتيجة دقيقة', icon:'✦', from:'ach'},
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
function cardSkinUnlocked(skin, lvl) { return lvl >= (skin.from || 1); }
function cardSkinSelected(lvl) {
  let id = null;
  try { id = localStorage.getItem("zingo_card_skin"); } catch (e) { id = null; }
  const skin = CARD_SKINS.find((s) => s.id === id);
  if (skin && cardSkinUnlocked(skin, lvl)) return skin.id;
  return "sk-classic";
}
function titleUnlocked(t, lvl) { return lvl >= (t.from || 1); }
function titleSelected(lvl) {
  let id = null;
  try { id = localStorage.getItem("zingo_title"); } catch (e) { id = null; }
  const t = TITLES.find((x) => x.id === id);
  if (t && titleUnlocked(t, lvl)) return t.id;
  // default: highest unlocked
  const unlocked = TITLES.filter((x) => titleUnlocked(x, lvl));
  return unlocked.length ? unlocked[unlocked.length - 1].id : TITLES[0].id;
}
function earnedBadges(me) {
  const achs = (me && me.achievements) || [];
  const unlocked = achs.filter((a) => a.unlocked).map((a) => a.id);
  const lvl = (me && me.level && me.level.level) || (S.me && S.me.level && S.me.level.level) || 1;
  const levelThresholds = [1, 5, 10, 15, 20, 25];
  const out = [];
  for (let i = 0; i < BADGES.length; i++) {
    const byAch = unlocked.length >= i + 1;
    const byLvl = lvl >= levelThresholds[i];
    if (byAch || byLvl) out.push(BADGES[i]);
  }
  return out;
}
function badgeSelected(me) {
  const earned = earnedBadges(me);
  let id = null;
  try { id = localStorage.getItem("zingo_badge"); } catch (e) { id = null; }
  const b = earned.find((x) => x.id === id);
  if (b) return b;
  return earned.length ? earned[0] : null;
}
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

/* ---------- push notifications (OneSignal + FCM) ---------- */
const OneSignalPush = (typeof window !== "undefined" && window.Capacitor && window.Capacitor.Plugins)
  ? window.Capacitor.Plugins.OneSignalPush
  : null;
async function registerPushToken() {
  if (!Push) return;
  try { await Push.register(); } catch (e) { console.warn("push register failed", e); }
}
Push && Push.addListener("registration", async (t) => {
  const token = t && t.value;
  if (!token) return;
  try { await api.pushRegister(token, "android"); } catch { /* best effort */ }
});
Push && Push.addListener("registrationError", (e) => console.warn("push reg error", e));
const LIVE_ALERT_CH = { goal: "zingo_goal_v1", card: "zingo_card_v1", corner: "zingo_corner_v1" };
const LIVE_ALERT_ICON = { goal: "ic_stat_goal", card: "ic_stat_card", corner: "ic_stat_corner" };
Push && Push.addListener("pushNotificationReceived", async (n) => {
  const title = (n && n.title) || "ZINGO";
  const body = (n && n.body) || "";
  const data = (n && n.data) || {};
  const ev = data.event || "";
  // while the app is open, show a heads-up notification (same channel + sound as in background)
  if (Local && LIVE_ALERT_CH[ev]) {
    try {
      await Local.requestPermissions();
      await Local.schedule({
        notifications: [{
          id: notifId++,
          title, body,
          channelId: LIVE_ALERT_CH[ev],
          smallIcon: LIVE_ALERT_ICON[ev],
          iconColor: "#E6BF4D",
          largeIcon: "res://ic_launcher",
          extra: { screen: "live", match_id: data.match_id || null, event: ev },
        }],
      });
      return;
    } catch (e) { /* fall through to the in-app banner */ }
  }
  showLiveAlert(title, body, ev, data);
});
Local && Local.addListener("localNotificationActionPerformed", (a) => {
  const extra = (a && a.notification && a.notification.extra) || {};
  if (extra.screen === "live") {
    if (extra.match_id) S.liveMatchId = Number(extra.match_id);
    switchTab("live");
  }
});
let liveAlertTimer = 0;
function showLiveAlert(title, body, ev, data) {
  const old = document.getElementById("live-alert-banner");
  if (old) old.remove();
  const icons = { goal: "⚽", card: "🟨", corner: "🚩" };
  const b = el("div", "live-alert-banner " + (ev || "info"));
  b.id = "live-alert-banner";
  b.append(el("div", "la-icon", icons[ev] || "🔔"));
  const tx = el("div", "la-text");
  tx.append(el("div", "la-title", title), el("div", "la-body", body));
  b.append(tx);
  b.onclick = () => {
    b.remove();
    if (data && data.match_id) S.liveMatchId = Number(data.match_id);
    switchTab("live");
  };
  document.body.append(b);
  try { if (navigator.vibrate) navigator.vibrate(ev === "goal" ? [0, 180, 90, 180] : 90); } catch (e) {}
  requestAnimationFrame(() => b.classList.add("show"));
  clearTimeout(liveAlertTimer);
  liveAlertTimer = setTimeout(() => { b.classList.remove("show"); setTimeout(() => b.remove(), 350); }, 5500);
}
Push && Push.addListener("pushNotificationActionPerformed", (a) => {
  const data = (a && a.notification && a.notification.data) || {};
  if (data.screen === "matches") switchTab("matches");
  if (data.screen === "ranking") switchTab("ranking");
  if (data.screen === "champions") switchTab("champions");
  if (data.screen === "challenge") switchTab("challenge");
  if (data.screen === "live") switchTab("live");
  if (data.screen === "me") switchTab("me");
});
async function pushPermissionGranted() {
  try {
    if (OneSignalPush) { const r = await OneSignalPush.permission(); return !!(r && r.granted); }
    if (Push) { const r = await Push.checkPermissions(); return !!(r && r.receive === "granted"); }
  } catch (e) { /* plugin missing or old app */ }
  return false;
}
async function requestPushPermission() {
  try {
    if (OneSignalPush) { const r = await OneSignalPush.requestPermission(); return !!(r && r.granted); }
    if (Push) { const r = await Push.requestPermissions(); return !!(r && r.receive === "granted"); }
    if (typeof Notification !== "undefined") {
      const p = await Notification.requestPermission();
      return p === "granted";
    }
  } catch (e) { /* old app without the plugin */ }
  return false;
}
async function ensurePushPermission() {
  if (await pushPermissionGranted()) { registerPushToken(); return true; }
  const ok = await requestPushPermission();
  if (ok) registerPushToken();
  return ok;
}
/* Ask for notification permission only after the user finished onboarding and
   saw the app. The explanation screen says what the alerts are for; the system
   dialog opens only when the user taps «فعّل الإشعارات». Never on first launch. */
async function maybeAskPush() {
  if (!OneSignalPush && !Push) return;
  if (await pushPermissionGranted()) { registerPushToken(); return; }
  const last = Number((store.get("push_prompt_at", 0) || {}).data) || 0;
  if (last && Date.now() - last < 3 * 24 * 3600 * 1000) return;
  if (document.getElementById("push-prompt")) return;
  const sheet = openSheet((card, close) => {
    card.append(el("div", "logo big", "ZINGO"));
    card.append(el("div", "poll-q", "خلّينا نبلّغك بالأهم 🔔"));
    card.append(el("p", "muted small", "فعّل الإشعارات لتصلك هالأخبار أول ما تصير:"));
    const list = el("div", "perks");
    for (const line of ["⚽ جولة جديدة ونزول المباريات", "⏰ تذكير قبل ما يقفل التوقع بنص ساعة", "🏆 جائزة أو تحدّي جديد"]) {
      list.append(el("div", "perk", "• " + line));
    }
    card.append(list);
    card.append(el("p", "small muted", "ما في دعايات — منبعتلك بس المهم."));
    const yes = el("button", "btn primary", "فعّل الإشعارات");
    yes.onclick = async () => {
      yes.disabled = true;
      const ok = await requestPushPermission();
      store.set("push_prompt_at", Date.now());
      close();
      if (ok) { toast("تم تفعيل الإشعارات ✅"); registerPushToken(); }
      else toast("ما في إذن إشعارات — فيك تفعّلها من إعدادات التطبيق.");
    };
    const later = el("button", "btn", "ليس الآن");
    later.onclick = () => { store.set("push_prompt_at", Date.now()); close(); };
    card.append(yes);
    card.append(later);
  });
  sheet.id = "push-prompt";
}
let notifId = 1;
async function notify(title, body) {
  toast(title + " — " + body);
  try { if (navigator.vibrate) navigator.vibrate(30); } catch (e) {}
  if (!Local) return;
  try {
    await Local.requestPermissions();
    await Local.schedule({
      notifications: [{ id: notifId++, title, body, schedule: { at: new Date(Date.now() + 1200) }, smallIcon: "ic_stat_icon", iconColor: "#E6BF4D", largeIcon: "res://ic_launcher" }],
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
        schedule: { at }, smallIcon: "ic_stat_icon", iconColor: "#E6BF4D", largeIcon: "res://ic_launcher",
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

/* ---------- phone back button: one step back, double press to exit ---------- */
const AppPlugin = (typeof window !== "undefined" && window.Capacitor && window.Capacitor.Plugins)
  ? window.Capacitor.Plugins.App
  : null;
let backPressedAt = 0;
function goBackOneStep() {
  // close the top sheet first (match details, wheel, settings, admin login)
  const sheets = document.querySelectorAll(".sheet");
  if (sheets.length) { sheets[sheets.length - 1].remove(); return true; }
  // then the admin panel
  const adm = document.querySelector(".adm");
  if (adm) { adm.remove(); return true; }
  // any other tab goes back to the main matches screen
  if (S.tab !== "competitions") { switchTab("competitions"); return true; }
  return false;
}
if (AppPlugin && AppPlugin.addListener) {
  AppPlugin.addListener("backButton", () => {
    if (goBackOneStep()) return;
    if (Date.now() - backPressedAt < 2000) {
      try { AppPlugin.exitApp(); } catch (e) {}
      return;
    }
    backPressedAt = Date.now();
    toast("اضغط رجوع مرة تانية للخروج");
  });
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
  n.innerHTML = '<i class="net-dot"></i><span>' + (on ? "متصل" : "بدون إنترنت") + "</span>";
}

/* ---------- data ---------- */
async function boot() {
  // a Telegram post opens the app straight on the right screen
  try {
    const p = new URLSearchParams(location.search);
    const s = p.get("s"), tr = p.get("tier");
    if (tr && ["free", "pro", "vip"].includes(tr)) S.tier = tr;
    if (s && ["matches", "ranking", "champions", "me", "challenge", "live"].includes(s)) {
      S.tab = s;
      document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("on", x.dataset.tab === s));
    }
  } catch (e) {}
  try { document.documentElement.dataset.tier = S.tier || "free"; } catch (e) {}
  try {
    const me = await api.me();
    S.me = me;
    net(true);
    hideBoot();
    // a deep link can never open a tier the backend did not grant
    if (!tierOpen(S.tier)) S.tier = "free";
    try { document.documentElement.dataset.tier = S.tier || "free"; } catch (e) {}
    syncTierSwitch(tierState());
    if (!me.consent_ok || !me.player) { hideBoot(); return showOnboard(me); }
    if (!me.poll_voted) { hideBoot(); return showPollGate(me); }
    await enterApp();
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

async function enterApp() {
  $("#tabbar").hidden = false;
  $("#tiers").hidden = false;
  $("#onboard").hidden = true;
  await refresh(true);
  checkFrameUnlocks();
  loadWheel();
  loadNotifs();
  api.settings().then((d) => { S.settings = d; }).catch(() => {});
  api.duels().then((d) => { S.duels = d.duels || []; }).catch(() => {});
  // ask about notifications after the user is inside the app and sees what it is
  setTimeout(() => { maybeAskPush().catch(() => {}); }, 1500);
}

/* ---------- mandatory PRO poll: one answer before entering the app ---------- */
const PRO_POLL_Q = "مين رح يشارك بمسابقة PRO؟";
const PRO_POLL_OPTS = ["✅ رح شارك", "❌ ما رح شارك", "🤔 مش متأكد"];
function showPollGate(me) {
  if (document.getElementById("poll-gate")) return;
  const gate = el("div", "poll-gate");
  gate.id = "poll-gate";
  const card = el("div", "poll-card");
  card.append(el("div", "logo big", "ZINGO"));
  card.append(el("div", "poll-q", PRO_POLL_Q));
  card.append(el("p", "muted small", "صوّت مرة واحدة بس، وبعدها بتفوت عالتطبيق."));
  const btns = [];
  PRO_POLL_OPTS.forEach((label, i) => {
    const b = el("button", "btn poll-opt", label);
    b.onclick = async () => {
      btns.forEach((x) => { x.disabled = true; });
      try {
        await api.poll(i);
        S.me = { ...(S.me || me || {}), poll_voted: true };
        gate.remove();
        await enterApp();
      } catch (e) {
        btns.forEach((x) => { x.disabled = false; });
        toast(errorText(e));
      }
    };
    btns.push(b);
    card.append(b);
  });
  gate.append(card);
  document.body.append(gate);
}

async function refresh(silent) {
  // do not re-render / re-fetch while a tier transition is animating,
  // unless the transition itself is performing the content switch (enterWorld)
  try {
    const transitioning = !!window.__zingoTierTransitioning;
    const byEnter = !!window.__zingoTierTransitionEnter;
    if (transitioning && !byEnter) { console.info("[ZINGO-DEBUG] refresh skipped (transitioning)"); return; }
  } catch (e) { /* ignore */ }
  if (!silent) net(navigator.onLine);
  // read fresh entitlement first, so an expired tier never fires a 403 request
  if (S.me) await checkAccess(false);
  S.stale = false;
  if (!tierOpen(S.tier)) { S.round = null; S.ranking = null; render(); return; }
  const tasks = [];
  tasks.push(load("round:" + S.tier, () => api.round(S.tier)).then((r) => { S.round = r.data; if (r.stale) S.stale = true; S.liveAt = Math.floor(Date.now() / 1000); }));
  if (S.tab === "ranking" || S.tab === "competitions") {
    tasks.push(load("ranking:" + S.tier, () => api.ranking(S.tier)).then((r) => { S.ranking = r.data; }));
    tasks.push(loadClaims());
    tasks.push(api.forms(S.tier).then((d) => { S.forms = (d && d.forms) || {}; }).catch(() => {}));
  }
  if (S.tab === "competitions") tasks.push(api.duels().then((d) => { S.duels = d.duels || []; }).catch(() => {}));
  if (S.tab === "ranking") tasks.push(api.leagues().then((d) => { S.leagues = d.leagues || []; }).catch(() => {}));
  if (S.tab === "me") tasks.push(api.settings().then((d) => { S.settings = d; }).catch(() => {}));
  if (S.tab === "ranking" || S.tab === "champions") {
    // each competition has its own hall of fame; the ranking tab carries the «أبطال» toggle too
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
    // one finished-round alert per tier, and only once even when FREE and PRO
    // finish together with the same title and total goals
    const seenAll = store.get("seen-round:all");
    const seenIds = (seenAll && Array.isArray(seenAll.data) && seenAll.data) || [];
    // carry the old single key over, so a round already seen does not pop up again
    const legacy = store.get("seen-round");
    if (legacy && legacy.data && legacy.data.id != null && !seenIds.includes(legacy.data.id)) seenIds.push(legacy.data.id);
    const last = store.get("round-notif");
    const lastAt = (last && last.at) || 0;
    const lastD = (last && last.data) || {};
    const sameRecent = Date.now() - lastAt < 6 * 3600 * 1000 && lastD.title === round.title && lastD.goals === round.total_goals;
    if (round.status === "settled" && !seenIds.includes(round.id) && !sameRecent) {
      notify("خلصت " + round.title, "مجموع الأهداف: " + (round.total_goals == null ? "—" : round.total_goals) + " · شوف ترتيبك 🏆");
    }
    if (round.status === "settled" && !seenIds.includes(round.id)) {
      seenIds.push(round.id);
      if (seenIds.length > 30) seenIds.splice(0, seenIds.length - 30);
      store.set("seen-round:all", seenIds);
      store.set("round-notif", { title: round.title, goals: round.total_goals });
    }
  }
  syncTierSwitch(tierState());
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
  fab.hidden = true;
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
      if (!S.me.poll_voted) return showPollGate(S.me);
      await enterApp();
    } catch (e) {
      err.textContent = errorText(e);
      err.hidden = false;
    } finally {
      btn.disabled = false;
    }
  };
}

/* ---------- screens ---------- */
function motionKey() {
  const v = S.visit || 0;
  if (S.tab === "ranking") return `rank:${S.tier}:${S.rankView}:${v}:${(S.ranking && S.ranking.round_id) || ""}:${((S.ranking && S.ranking.rows) || []).length}`;
  if (S.tab === "competitions") { const r = S.round && S.round.round; return `comp:${S.tier}:${v}:${r ? r.id : ""}:${((S.round && S.round.matches) || []).length}`; }
  if (S.tab === "matches") { const lgs = (S.todayMatches && S.todayMatches.leagues) || []; return `today:${S.tier}:${v}:${lgs.length}:${S.todayOnlyLive ? 1 : 0}`; }
  if (S.tab === "live") return `live:${S.tier}:${v}:${S.liveMatchId == null ? "list" : "m" + S.liveMatchId}`;
  return `${S.tab}:${S.tier}:${v}`;
}
function render() {
  syncAdminBtn();
  if (S.tab !== "competitions") stopLiveReload();
  if (S.tab !== "matches") stopTodayReload();
  if (S.tab !== "live") stopLivePitch();
  const screen = $("#screen");
  // «حسابي»، «التحدي» و«المباشر» ما بيستنوا جولة: بيبينوا حتى قبل ما تنزل المباريات
  const own = S.tab === "me" || S.tab === "challenge" || S.tab === "live" || S.tab === "matches";
  // keep the current screen until data arrives, so switching tabs never flashes empty
  if (!own && !S.round && !S.ranking && !S.champions) return;
  screen.replaceChildren();
  if (!S.round && !S.ranking && !S.champions && !own) return;
  if (S.stale) screen.append(el("p", "muted small", "بتشوف آخر نسخة محفوظة — في مشكلة بالاتصال."));
  if (S.tab === "competitions") { if (tierOpen(S.tier)) renderMatches(screen); else renderTierLock(screen); }
  if (S.tab === "matches") { renderTodayMatches(screen); }
  if (S.tab === "ranking") { if (tierOpen(S.tier)) renderRanking(screen); else renderTierLock(screen); }
  if (S.tab === "champions") renderChampions(screen);
  if (S.tab === "challenge") mountChallenge(screen, { toast });
  if (S.tab === "live") renderLive(screen);
  if (S.tab === "me") renderMe(screen);
  if (screen.children.length) { const mk = motionKey(); motion.enter(screen, mk); staggerTop3(screen, mk); }
}

/* ---------- «المباشر»: الملعب الحي (بيانات حقيقية من /live/{id}) ---------- */
let lpTimer = null, lpDrift = null, lpCtl = null;
function stopLivePitch() {
  if (lpTimer) { clearInterval(lpTimer); lpTimer = null; }
  if (lpDrift) { clearInterval(lpDrift); lpDrift = null; }
  if (lpCtl) { if (lpCtl.pitch) lpCtl.pitch.destroy(); lpCtl.active = false; lpCtl = null; }
}
let lpBannerTimers = new WeakMap();
function lpBanner(c, text, kind, ms) {
  const b = c.els.banner;
  b.className = "lp-banner";
  void b.offsetWidth;
  b.textContent = text;
  b.className = "lp-banner show " + (kind || "info");
  clearTimeout(lpBannerTimers.get(b));
  lpBannerTimers.set(b, setTimeout(() => b.classList.remove("show"), ms || 1500));
}
const lpWait = (ms) => new Promise((r) => setTimeout(r, ms));
function lpPaintScore(c, pop) {
  c.els.scoreEl.textContent = c.hg + " - " + c.ag;
  if (pop) {
    c.els.scoreEl.classList.remove("pop");
    void c.els.scoreEl.offsetWidth;
    c.els.scoreEl.classList.add("pop");
  }
  const lead = c.hg > c.ag ? c.homeName + " متقدم" : (c.ag > c.hg ? c.awayName + " متقدم" : "مباراة متعادلة");
  c.els.statusEl.textContent = lead;
}
function lpAddEventRow(c, ev) {
  const empty = c.els.eventsEl.querySelector(".lp-empty");
  if (empty) empty.remove();
  const row = el("div", "lp-ev " + (ev.type || "info"));
  const tm = el("time", null, (ev.minute != null ? ev.minute : 0) + "'");
  const tx = el("span", null, ev.text || "");
  row.append(tm, tx);
  c.els.eventsEl.prepend(row);
}
async function lpPlayEvent(c, ev) {
  c.busy = true;
  const isHome = ev.side === "home";
  const teamName = isHome ? c.homeName : c.awayName;
  const pitch = c.pitch;
  if (ev.type === "danger") {
    lpBanner(c, "هجوم خطير", "danger", 1300);
    await pitch.play(ev);
    await lpWait(550);
  } else if (ev.type === "shot") {
    lpBanner(c, "تسديدة!", "gold", 1100);
    await pitch.play(ev);
    await lpWait(450);
  } else if (ev.type === "var") {
    lpBanner(c, "فار: مراجعة الهدف", "var", 2200);
    await pitch.play(ev);
    await lpWait(350);
  } else if (ev.type === "goal") {
    lpBanner(c, "هدف لـ " + teamName + "!", "gold", 2300);
    await pitch.play(ev);
    if (isHome) c.hg++; else c.ag++;
    lpPaintScore(c, true);
    c.els.pitchWrap.classList.remove("flash");
    void c.els.pitchWrap.offsetWidth;
    c.els.pitchWrap.classList.add("flash");
    await lpWait(1500);
  } else if (ev.type === "corner") {
    lpBanner(c, ev.text || "ركنية", "corner", 1500);
    await pitch.play(ev);
    await lpWait(1100);
  } else if (ev.type === "card") {
    lpBanner(c, ev.text || "بطاقة", "card", 1600);
    await pitch.play(ev);
    await lpWait(750);
  } else {
    lpBanner(c, ev.text || "تحديث المباراة", "info", 1600);
    await pitch.play(ev);
    await lpWait(300);
  }
  c.busy = false;
}
async function lpPump(c) {
  if (c.playing) return;
  c.playing = true;
  while (c.queue.length && c.active) await lpPlayEvent(c, c.queue.shift());
  c.playing = false;
  if (!c.active) return;
  // the snapshot score is the truth once every goal animation has finished
  const changed = c.hg !== c.target.hg || c.ag !== c.target.ag;
  c.hg = c.target.hg; c.ag = c.target.ag;
  lpPaintScore(c, changed);
}
function lpUpdatePickRow(c) {
  const row = c.els.pickRow;
  if (!row) return;
  const ms = (S.round && S.round.matches) || [];
  const m = ms.find((x) => Number(x.live_id) === Number(c.matchId));
  const p = m && m.pick;
  if (!p || !p.wdl) { row.hidden = true; return; }
  const txt = p.wdl === "1" ? ("فوز " + c.homeName) : (p.wdl === "2" ? ("فوز " + c.awayName) : "تعادل");
  c.els.pickTxt.textContent = txt;
  c.els.pickState.textContent = c.hg > c.ag ? (p.wdl === "1" ? "توقعك على الطريق" : "توقعك بخطر")
    : (c.ag > c.hg ? (p.wdl === "2" ? "توقعك على الطريق" : "توقعك بخطر") : (p.wdl === "X" ? "توقعك على الطريق" : "لسا مفتوح"));
  row.hidden = false;
}
function lpSetOffline(c, on) {
  c.offline = on;
  c.els.content.hidden = on;
  if (on) {
    c.els.liveTag.textContent = "غير متصل";
    c.els.liveTag.className = "lp-live-tag off";
    c.els.banner.classList.remove("show");
    if (!c.els.offlineEl) {
      const box = el("div", "lp-offline");
      box.append(el("div", "lp-off-ic", "📡"));
      box.append(el("h3", null, "ما في اتصال، حاول مرة ثانية"));
      box.append(el("p", null, "ما منعرض بيانات قديمة كأنها حية. اتأكد من الإنترنت وجرّب من جديد."));
      const retry = el("button", "lp-retry", "حاول مرة ثانية");
      retry.type = "button";
      retry.onclick = () => { if (c.active) { lpSetOffline(c, false); lpPoll(c); } };
      box.append(retry);
      c.els.offlineEl = box;
      c.els.wrap.append(box);
    }
    c.els.offlineEl.hidden = false;
  } else if (c.els.offlineEl) {
    c.els.offlineEl.hidden = true;
  }
}
function lpApply(c, d) {
  if (!c.active || !d) return;
  c.homeName = d.home.name; c.awayName = d.away.name;
  c.els.homeName.textContent = d.home.name;
  c.els.awayName.textContent = d.away.name;
  c.target = { hg: Number(d.home.score) || 0, ag: Number(d.away.score) || 0 };
  const st = d.status;
  const tagTxt = st === "live" ? "مباشر" : st === "ht" ? "بين الشوطين" : st === "ft" ? "انتهت" : "لم تبدأ";
  c.els.liveTag.className = "lp-live-tag " + (st === "live" ? "on" : st === "ht" ? "ht" : "off");
  c.els.liveTag.replaceChildren();
  if (st === "live") c.els.liveTag.append(el("i", "live-dot"));
  c.els.liveTag.append(el("span", null, tagTxt));
  const mTxt = st === "ht" ? "بين الشوطين" : st === "ft" ? "انتهت المباراة" : st === "upcoming" ? "لم تبدأ" : "الدقيقة " + (Number(d.minute) || 0) + "'";
  if (c.els.minuteEl.textContent !== mTxt) {
    c.els.minuteEl.textContent = mTxt;
    if (!c.first) motion.play(c.els.minuteEl, "tick");
  }
  if (st !== "live" && st !== "ht") {
    c.els.statusEl.textContent = st === "ft" ? "النتيجة النهائية" : (d.status_text || "");
  }
  // the pitch only simulates when the match is live; otherwise it stays still
  if (c.pitch) c.pitch.setState({ home: c.homeName, away: c.awayName, status: st });
  if (c.first) { c.first = false; c.hg = c.target.hg; c.ag = c.target.ag; lpPaintScore(c, false); }
  lpUpdatePickRow(c);
  const events = d.events || [];
  lpPaintStats(c, events);
  if (!c.seenContent) c.seenContent = new Set();
  for (const ev of events) {
    if (!ev) continue;
    const cid = ev.id || (ev.type + "|" + ev.side + "|" + ev.minute + "|" + (ev.player || ev.text || ""));
    const ckey = ev.type + "|" + ev.side + "|" + (ev.minute != null ? ev.minute : 0) + "|" + (ev.player || "");
    if (c.seen.has(cid) || c.seenContent.has(ckey)) continue;
    c.seen.add(cid);
    c.seenContent.add(ckey);
    lpAddEventRow(c, ev);
    c.queue.push(ev);
  }
  lpPump(c);
}
function lpPaintStats(c, events) {
  const v = c.els.statVals;
  if (!v) return;
  for (const key of ["goal", "card", "corner"]) {
    let h = 0, a = 0;
    for (const e of events) {
      if (!e || e.type !== key) continue;
      if (e.side === "home") h++; else if (e.side === "away") a++;
    }
    v[key].h.textContent = String(h);
    v[key].a.textContent = String(a);
  }
  // red cards are a subset of card events
  let rh = 0, ra = 0;
  for (const e of events) {
    if (!e || e.type !== "card") continue;
    if (!/حمراء|red/i.test(e.text || "")) continue;
    if (e.side === "home") rh++; else if (e.side === "away") ra++;
  }
  if (v.red) { v.red.h.textContent = String(rh); v.red.a.textContent = String(ra); }
}
async function lpPoll(c) {
  if (!c.active) return;
  const seq = ++c.seq;
  try {
    const d = await api.liveMatch(c.matchId);
    if (!c.active || seq !== c.seq) return;
    lpSetOffline(c, false);
    lpApply(c, d);
  } catch (e) {
    if (!c.active || seq !== c.seq) return;
    lpSetOffline(c, true);
  }
}
// SportScore terms: visible credit on every screen that shows its live data.
function ssCredit() {
  const a = el("a", "ss-credit", "Powered by SportScore");
  a.href = "https://sportscore.com/";
  a.target = "_blank";
  a.rel = "noopener dofollow";
  a.style.cssText = "display:block;text-align:center;font-size:11px;color:#8b93a7;text-decoration:none;padding:8px 0 2px;opacity:.85";
  return a;
}
function renderLiveList(wrap) {
  const top = el("div", "lp-top");
  const listTag = el("span", "lp-live-tag off");
  listTag.append(el("span", null, "مباشر"));
  const setListTag = (on) => {
    listTag.className = "lp-live-tag " + (on ? "on" : "off");
    listTag.replaceChildren();
    if (on) listTag.append(el("i", "live-dot"));
    listTag.append(el("span", null, "مباشر"));
  };
  top.append(el("span", "lp-head-title", "المباشر"), listTag);
  wrap.append(top);
  wrap.append(el("p", "lp-sub", "مباريات الدوري الإنكليزي المباشرة هلق — اضغط على مباراة لتشوف الملعب."));
  const listBox = el("div", "lp-list");
  wrap.append(listBox);
  wrap.append(ssCredit());
  async function load(quiet) {
    if (!quiet) listBox.replaceChildren(el("p", "lp-empty", "عم ندوّر على مباريات مباشرة..."));
    try {
      const d = await api.liveList();
      const ms = d.matches || [];
      setListTag(ms.some((m) => m.status === "live"));
      listBox.replaceChildren();
      if (!ms.length) {
        const box = el("div", "lp-empty-box");
        box.append(el("div", "lp-off-ic", "⚽"), el("p", null, "ما في مباريات مباشرة هلق بالدوري الإنكليزي."));
        const retry = el("button", "lp-retry", "حدّث");
        retry.type = "button";
        retry.onclick = () => load(false);
        box.append(retry);
        listBox.append(box);
        return;
      }
      for (const m of ms) {
        const row = el("button", "lp-pick");
        row.type = "button";
        row.dataset.in = "";
        const sc = el("span", "lp-pick-score", m.score.hg + " - " + m.score.ag);
        const tx = el("span", "lp-pick-tx");
        tx.append(el("strong", null, m.home + " × " + m.away));
        tx.append(el("small", null, m.status === "ht" ? "بين الشوطين" : "الدقيقة " + (Number(m.minute) || 0) + "'"));
        row.append(sc, tx);
        row.onclick = () => { motion.play(row, "pop"); stopLivePitch(); S.liveMatchId = m.id; render(); };
        listBox.append(row);
      }
      motion.enter(listBox, "livelist:" + (S.visit || 0) + ":" + ms.map((m) => m.id).join(","), "livelist");
    } catch (e) {
      setListTag(false);
      if (quiet) return;
      listBox.replaceChildren();
      const box = el("div", "lp-offline");
      box.append(el("div", "lp-off-ic", "📡"));
      box.append(el("h3", null, "ما في اتصال، حاول مرة ثانية"));
      box.append(el("p", null, "ما قدرنا نجيب المباريات الحية هلق."));
      const retry = el("button", "lp-retry", "حاول مرة ثانية");
      retry.type = "button";
      retry.onclick = () => load(false);
      box.append(retry);
      listBox.append(box);
    }
  }
  lpTimer = setInterval(() => { if (!document.hidden && S.tab === "live" && S.liveMatchId == null) load(false); }, 20000);
  load(false);
}

function startLivePitchScreen(wrap, matchId) {
  const top = el("div", "lp-top");
  const back = el("button", "lp-back", "‹ رجوع");
  back.type = "button";
  back.onclick = () => { stopLivePitch(); S.liveMatchId = null; switchTab(S.liveReturnTab || "matches"); };
  // neutral until the first poll answers: the live pulse never shows on an unconfirmed state
  const liveTag = el("span", "lp-live-tag off");
  liveTag.append(el("span", null, "…"));
  top.append(back, el("span", "lp-head-title", "المباراة الحية"), liveTag);
  wrap.append(top);

  const content = el("div", "lp-content");

  const sb = el("section", "lp-scoreboard");
  sb.dataset.in = "";
  const homeName = el("div", "lp-team home", "…"), awayName = el("div", "lp-team away", "…");
  const scoreEl = el("div", "lp-score", "0 - 0");
  const meta = el("div", "lp-meta");
  const minuteEl = el("span", "lp-minute", "—"), statusEl = el("span", "lp-status", "");
  meta.append(minuteEl, statusEl);
  sb.append(homeName, scoreEl, awayName, meta);

  const pitchWrap = el("div", "lp-pitch-wrap");
  pitchWrap.dataset.in = "";
  const canvas = el("canvas", "lp-pitch-canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "ملعب كرة قدم والكرة بمكانها الحالي");
  const banner = el("div", "lp-banner", "");
  pitchWrap.append(canvas, banner);
  const pitch = createPitch(canvas);

  const pickRow = el("div", "lp-pickrow");
  pickRow.dataset.in = "";
  pickRow.hidden = true;
  const pickMine = el("span", "lp-pick-mine");
  pickMine.append(el("span", "lp-pick-label", "توقعك"), el("strong", "lp-pick-txt", ""));
  const pickState = el("span", "lp-pick-state", "");
  pickRow.append(pickMine, pickState);

  // match stats (goals, cards, corners for each team) right above the pitch
  const statsEl = el("section", "lp-stats");
  statsEl.dataset.in = "";
  const statVals = {};
  for (const [key, label, ic] of [["goal", "أهداف", "ball"], ["card", "بطاقات", "card"], ["red", "حمراء", "card"], ["corner", "ركنيات", "flag"]]) {
    const row = el("div", "lp-stat-row");
    const h = el("b", "lp-stat-n home", "0"), a = el("b", "lp-stat-n away", "0");
    statVals[key] = { h, a };
    const lab = el("span", "lp-stat-label" + (key === "red" ? " red" : ""));
    lab.append(ziEl(ic), el("span", null, label));
    row.append(h, lab, a);
    statsEl.append(row);
  }

  const eventsEl = el("section", "lp-events");
  eventsEl.append(el("p", "lp-empty", "الأحداث بتنعرض هون بالترتيب الزمني."));
  content.append(sb, statsEl, pitchWrap, pickRow, eventsEl);

  const c = {
    active: true, matchId: Number(matchId), seq: 0, first: true, hg: 0, ag: 0, target: { hg: 0, ag: 0 },
    homeName: "", awayName: "", busy: false, queue: [], playing: false, seen: new Set(), offline: false, pitch,
    els: {
      wrap, content, homeName, awayName, scoreEl, minuteEl, statusEl, banner, pitchWrap, eventsEl, liveTag, pickRow, statVals,
      pickTxt: pickMine.querySelector(".lp-pick-txt"), pickState,
      offlineEl: null,
    },
  };
  wrap.append(content);
  wrap.append(ssCredit());
  lpCtl = c;

  lpTimer = setInterval(() => { if (!document.hidden && S.tab === "live" && c.active) lpPoll(c); }, 5000);
  lpPoll(c);
}

function renderLive(screen) {
  stopLivePitch();
  const wrap = el("div", "lp-page");
  screen.append(wrap);
  if (S.liveMatchId == null) { renderLiveList(wrap); return; }
  startLivePitchScreen(wrap, S.liveMatchId);
}

const fmtTime = (ts) => new Date(ts * 1000).toLocaleString("ar", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const fmtKickoff = (ts) => new Date(ts * 1000).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" });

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
  const matches = (S.round && S.round.matches) || [];
  const saved = matches.filter((m) => m.pick).length;
  const total = matches.length;
  const players = (S.round && S.round.round && S.round.round.players) || 0;
  const h = el("div", "wc-h");
  h.append(el("span", "wc-k", S.tier === "vip" ? "◆ VIP · COCKPIT ◆" : S.tier === "pro" ? "♛ PRO · LEAGUE" : "✦ FREE · LEAGUE"));
  h.append(el("span", "wc-period", "أسبوعية"));
  card.append(h);
  const g = el("div", "wc-g");
  const metric = (value, label) => {
    const item = el("div", "wc-t");
    item.append(el("b", null, String(value)));
    item.append(el("span", null, label));
    return item;
  };
  g.append(metric(total, "مباراة"));
  g.append(metric(players, "مشارك"));
  g.append(metric(saved + "/" + total, "محفوظة"));
  card.append(g);
  return card;
}

let cdTimer = null;
function stopCountdown() { if (cdTimer) { clearInterval(cdTimer); cdTimer = null; } }
// While a match of the open round is in play, the round screen asks for fresh scores
// (live state, minute, half time, full time) once a minute.
let liveReload = null;
function stopLiveReload() { if (liveReload) { clearInterval(liveReload); liveReload = null; } }
let todayReload = null;
function stopTodayReload() { if (todayReload) { clearInterval(todayReload); todayReload = null; } }
const liveKind = (m) => {
  const st = String((m.live && m.live.state) || "");
  if (m.result || /finish|awarded/i.test(st)) return "ft";
  if (/half.?time|break.?time/i.test(st)) return "ht";
  if (/first half|second half|extra time|penalt|in progress|live/i.test(st)) return "live";
  return "";
};
// the minute text ticks on the phone between two refreshes
setInterval(() => {
  if (document.hidden) return;
  const nowSec = Math.floor(Date.now() / 1000);
  document.querySelectorAll(".live-clock").forEach((n) => {
    const base = Number(n.dataset.base) || 0;
    const at = Number(n.dataset.at) || nowSec;
    const mins = base + Math.max(0, Math.floor((nowSec - at) / 60));
    n.textContent = Math.min(mins, 130) + "'";
  });
}, 15000);
function startCountdown(node, targetSec, onDone) {
  stopCountdown();
  const fmt = (sec) => {
    const s = Math.max(0, Math.floor(sec));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    const p = (n) => String(n).padStart(2, "0");
    return (d > 0 ? d + " يوم " : "") + p(h) + ":" + p(m) + ":" + p(x);
  };
  const paint = () => { node.textContent = fmt(Number(targetSec) - Math.floor(Date.now() / 1000)); };
  paint();
  cdTimer = setInterval(() => {
    paint();
    if (Number(targetSec) <= Math.floor(Date.now() / 1000)) {
      stopCountdown();
      if (onDone) onDone();
    }
  }, 1000);
}
// After a round ends the matches leave the list: the champion and a countdown stay.
function nextRoundCard(screen, nextStart, champion) {
  const card = el("div", "card finish-card");
  if (champion && champion.name) {
    card.append(el("div", "finish-crown", "👑"));
    card.append(el("div", "finish-kicker", "بطل الجولة"));
    card.append(el("div", "finish-name", champion.name));
    card.append(el("div", "finish-pts", champion.points + " نقطة"));
  } else {
    card.append(el("div", "finish-kicker", "خلصت الجولة"));
  }
  const wrap = el("div", "finish-next");
  wrap.append(el("div", "finish-next-k", "الجولة الجديدة بتبلش بعد"));
  const cd = el("div", "finish-cd", "—");
  wrap.append(cd);
  if (nextStart) wrap.append(el("div", "small muted", "الانطلاق: " + fmtTime(nextStart)));
  card.append(wrap);
  screen.append(card);
  if (nextStart) startCountdown(cd, nextStart, () => {
    if (S._cdReloadFor === nextStart) return;
    S._cdReloadFor = nextStart;
    refresh(true);
  });
}

function renderMatches(screen) {
  stopCountdown();
  stopLiveReload();
  const r = S.round && S.round.round;
  if (!r || r.status === "settled") {
    const nextStart = (S.round && S.round.next_start) || (r && r.next_start) || null;
    nextRoundCard(screen, nextStart, r && r.status === "settled" ? r.champion : null);
    return;
  }
  screen.append(worldCard());

  const total = el("div", "card total-card compact");
  total.append(el("div", "muted small total-caption", "توقع مجموع أهداف الجولة (الأقرب بياخد نقاط)"));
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

  // matches are grouped by day (Damascus time) in kickoff order, so a long round with
  // many matches is easy to follow and nothing is missed
  const ms = [...S.round.matches].sort((a, b) => a.kickoff - b.kickoff || a.id - b.id);
  screen.append(el("div", "section-title matches-heading", "💎 المباريات (" + ms.length + ")"));
  let lastDay = "";
  for (const m of ms) {
    const day = new Date(Number(m.kickoff) * 1000).toLocaleDateString("ar-SY", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: "Asia/Damascus" });
    if (day !== lastDay) { lastDay = day; screen.append(el("div", "day-head", "📅 " + day)); }
    screen.append(matchCard(m));
  }
  screen.append(total);
  // refresh once a minute while any match is live or at half time
  if (ms.some((m) => ["live", "ht"].includes(liveKind(m)))) {
    liveReload = setInterval(() => { if (!document.hidden && (S.tab === "competitions" || S.tab === "live")) refresh(true); }, 30000);
  }
}

async function loadTodayMatches() {
  if (!S.todayMatches) S.todayMatches = { leagues: [], loading: true };
  try {
    const d = await api.todayMatches();
    S.todayMatches = (d && Array.isArray(d.leagues)) ? { leagues: d.leagues, updated_at: d.updated_at || null, loading: false } : { leagues: [], loading: false };
  } catch (e) {
    S.todayMatches = S.todayMatches || { leagues: [], loading: false };
    S.todayMatches.loading = false;
  }
  render();
}

async function loadLiveSubs() {
  try {
    const d = await api.liveSubs();
    S.liveSubs = (d && Array.isArray(d.subs)) ? d.subs : [];
  } catch (e) { S.liveSubs = S.liveSubs || []; }
  render();
}
function isSubscribed(type, id) {
  return (S.liveSubs || []).some((s) => s.type === type && String(s.id) === String(id));
}
function subEvents(type, id) {
  const s = (S.liveSubs || []).find((x) => x.type === type && String(x.id) === String(id));
  return s ? (s.events || ["goal"]) : ["goal"];
}
async function openLiveSubDialog(type, id, title) {
  const ok = await ensurePushPermission();
  if (!ok) { toast("فعّل إشعارات التطبيق من الإعدادات أولاً."); return; }
  const current = subEvents(type, id);
  openSheet((card, close) => {
    card.append(el("div", "poll-q", "إشعارات: " + title));
    const checks = {};
    for (const ev of ["goal", "card", "corner"]) {
      const label = ev === "goal" ? "أهداف" : ev === "card" ? "بطاقات" : "ركنيات";
      const wrap = el("label", "row");
      const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = current.includes(ev);
      checks[ev] = cb;
      wrap.append(cb, document.createTextNode(" " + label));
      card.append(wrap);
    }
    const save = el("button", "btn primary", "حفظ");
    save.onclick = async () => {
      const evs = Object.keys(checks).filter((k) => checks[k].checked);
      try {
        if (!evs.length) {
          await api.liveUnsubscribe(type, id);
          S.liveSubs = (S.liveSubs || []).filter((s) => !(s.type === type && String(s.id) === String(id)));
          S._bellOn = null;
        } else {
          await api.liveSubscribe(type, id, evs);
          const idx = (S.liveSubs || []).findIndex((s) => s.type === type && String(s.id) === String(id));
          const obj = { type: type, id: String(id), events: evs };
          if (idx >= 0) S.liveSubs[idx] = obj; else S.liveSubs.push(obj);
          S._bellOn = type + ":" + String(id);
        }
      } catch (e) { toast("تعذّر حفظ الإعدادات"); return; }
      toast("تم حفظ الإعدادات ✅");
      close();
      render();
    };
    const unsub = el("button", "btn", "إلغاء الاشتراك");
    unsub.onclick = async () => {
      try { await api.liveUnsubscribe(type, id); } catch (e) {}
      S.liveSubs = (S.liveSubs || []).filter((s) => !(s.type === type && String(s.id) === String(id)));
      toast("تم إلغاء الاشتراك");
      close();
      render();
    };
    card.append(save, unsub);
  });
}

function renderTodayMatches(screen) {
  const data = S.todayMatches;
  if (!data || data.loading) {
    screen.append(el("p", "muted", "جاري تحميل مباريات اليوم..."));
    if (!data) loadTodayMatches();
    return;
  }
  const leagues = data.leagues || [];
  if (!leagues.length) {
    screen.append(el("p", "muted", "ما في مباريات اليوم للدوريات الخمسة."));
    const btn = el("button", "btn", "تحديث");
    btn.onclick = () => { S.todayMatches = { leagues: [], loading: true }; loadTodayMatches(); };
    screen.append(btn);
    return;
  }
  // live-only filter («مباشر») hides everything that is not in play right now
  const isLiveNow = (m) => { const st = m.status || "upcoming"; return st === "live" || st === "ht"; };
  const liveCount = leagues.reduce((n, lg) => n + (lg.matches || []).filter(isLiveNow).length, 0);
  const shown = S.todayOnlyLive
    ? leagues.map((lg) => ({ ...lg, matches: (lg.matches || []).filter(isLiveNow) })).filter((lg) => lg.matches.length)
    : leagues;

  // sticky control bar: red pulsing «مباشر» filter + fold/unfold every league at once
  const bar = el("div", "today-bar");
  const liveBtn = el("button", "live-filter" + (liveCount ? " live-on" : "") + (S.todayOnlyLive ? " on" : ""));
  liveBtn.type = "button";
  liveBtn.setAttribute("aria-pressed", S.todayOnlyLive ? "true" : "false");
  if (liveCount) liveBtn.append(el("i", "live-dot"));
  liveBtn.append(document.createTextNode("مباشر"));
  if (liveCount) liveBtn.append(el("span", "live-count", String(liveCount)));
  liveBtn.onclick = () => { S.todayOnlyLive = !S.todayOnlyLive; render(); };
  const allClosed = shown.length > 0 && shown.every((lg) => S.todayOpen[lg.id] === false);
  const foldBtn = el("button", "btn small fold-all", allClosed ? "▸ فتح الكل" : "▾ طيّ الكل");
  foldBtn.type = "button";
  foldBtn.setAttribute("aria-label", allClosed ? "فتح كل الدوريات" : "طيّ كل الدوريات");
  foldBtn.onclick = () => {
    const close = !allClosed;
    for (const lg of shown) S.todayOpen[lg.id] = !close;
    render();
  };
  bar.append(liveBtn, foldBtn);
  screen.append(bar);

  if (S.todayOnlyLive && !shown.length) {
    screen.append(el("p", "muted", "ما في مباريات مباشرة هلق — اضغط «مباشر» مرة تانية لترجع تشوف كل المباريات."));
  }
  const listSig = (S.visit || 0) + ":" + leagues.length + ":" + liveCount + ":" + (S.todayOnlyLive ? 1 : 0);
  for (const lg of shown) {
    const open = S.todayOpen[lg.id] !== false;
    const lgWrap = el("div", "today-lg");
    const headRow = el("div", "league-head");
    const head = el("button", "league-toggle" + (open ? " open" : ""));
    head.type = "button";
    head.setAttribute("aria-expanded", open ? "true" : "false");
    const chev = ziEl("chev", "chev");
    if (S._chev === lg.id) { S._chev = null; chev.classList.add(open ? "m-open" : "m-close"); }
    head.append(chev, el("span", null, lg.name_ar || lg.name || "دوري"));
    head.onclick = () => { S._chev = lg.id; S.todayOpen[lg.id] = !open; render(); };
    headRow.append(head);
    const onLg = isSubscribed("league", lg.name);
    const bell = el("button", "btn small notif-toggle" + (onLg ? " on" : ""));
    bell.type = "button";
    bell.setAttribute("aria-label", onLg ? "إشعارات الدوري مفعّلة" : "فعّل إشعارات الدوري");
    bell.append(ziEl(onLg ? "bell" : "bellOff"));
    if (onLg && S._bellOn === "league:" + lg.name) { bell.classList.add("m-ring"); S._bellOn = null; }
    bell.onclick = (e) => { e.stopPropagation(); motion.play(bell, "pop"); openLiveSubDialog("league", lg.name, lg.name_ar || lg.name); };
    headRow.append(bell);
    lgWrap.append(headRow);
    const lgMatches = open ? (lg.matches || []) : [];
    for (const m of lgMatches) {
      const card = el("div", "card match today-match");
      card.dataset.in = "";
      card.style.cursor = "pointer";
      const teams = el("div", "teams");
      teams.append(el("span", "t home", m.home));
      const st = m.status || "upcoming";
      // live, half time and finished matches always show the score, never the kickoff time
      if (st === "live" || st === "ht" || st === "ft") {
        const sc = m.score || {};
        teams.append(el("span", "score", (sc.hg != null ? sc.hg : 0) + " - " + (sc.ag != null ? sc.ag : 0)));
      } else {
        teams.append(el("span", "kickoff-time", fmtKickoff(m.kickoff)));
      }
      teams.append(el("span", "t away", m.away));
      card.append(teams);
      const meta = el("div", "meta");
      if (st === "live") {
        const pill = el("span", "live-pill"); pill.append(el("i", "live-dot"), document.createTextNode("LIVE")); meta.append(pill);
        if (m.minute != null) meta.append(el("span", "live-clock", m.minute + "'"));
      } else if (st === "ht") {
        const pill = el("span", "live-pill ht"); pill.append(el("i", "live-dot"), document.createTextNode("HT")); meta.append(pill);
      } else if (st === "ft") {
        meta.append(el("span", "ft-tag", "FT"));
      } else {
        meta.append(el("span", null, fmtKickoff(m.kickoff)));
      }
      const onM = isSubscribed("match", m.id);
      const bell = el("button", "btn small notif-toggle" + (onM ? " on" : ""));
      bell.type = "button";
      bell.setAttribute("aria-label", onM ? "إشعارات المباراة مفعّلة" : "فعّل إشعارات المباراة");
      bell.append(ziEl(onM ? "bell" : "bellOff"));
      if (onM && S._bellOn === "match:" + m.id) { bell.classList.add("m-ring"); S._bellOn = null; }
      bell.onclick = (e) => { e.stopPropagation(); motion.play(bell, "pop"); openLiveSubDialog("match", m.id, m.home + " - " + m.away); };
      meta.append(bell);
      card.append(meta);
      card.onclick = () => { S.liveReturnTab = "matches"; S.liveMatchId = m.id; switchTab("live"); };
      lgWrap.append(card);
    }
    motion.enter(lgWrap, "lg:" + listSig + ":" + lg.id + ":" + open, "lg:" + lg.id);
    screen.append(lgWrap);
  }
  screen.append(ssCredit());
  // keep the matches list (scores, status) fresh while it is open
  if (!todayReload) {
    todayReload = setInterval(() => { if (!document.hidden && S.tab === "matches") loadTodayMatches(); }, 30000);
  }
}

function pickOf(m) {
  const p = S.pending[m.id] || m.pick || {};
  return { wdl: p.wdl || null, btts: p.btts || null, combo: p.combo || null, cor: p.cor || null, car: p.car || null };
}

function matchCard(m) {
  const card = el("div", "card match");
  card.dataset.in = "";
  const kind = liveKind(m);
  const lv = m.live || {};
  // live score comes from the provider until the final result is saved
  const score = m.result ? { hg: m.result.hg, ag: m.result.ag }
    : (lv.hg != null && lv.ag != null && kind ? { hg: lv.hg, ag: lv.ag } : null);
  const cardLive = kind === "live" || kind === "ht";
  if (cardLive) card.classList.add("is-live");
  const teams = el("div", "teams");
  teams.append(el("span", "t home", m.home));
  if (score) teams.append(el("span", "score", score.hg + " - " + score.ag));
  else teams.append(el("span", "vs", "vs"));
  teams.append(el("span", "t away", m.away));
  card.append(teams);

  const meta = el("div", "meta");
  if (kind === "live") {
    // red pulsing broadcast dot + LIVE + the running match minute instead of kickoff time
    const pill = el("span", "live-pill");
    pill.append(el("i", "live-dot"), document.createTextNode("LIVE"));
    meta.append(pill);
    const nowSec = Math.floor(Date.now() / 1000);
    const base = lv.clock != null ? Number(lv.clock) : Math.max(1, Math.floor((nowSec - Number(m.kickoff)) / 60));
    const clk = el("span", "live-clock", base + "'");
    clk.dataset.base = String(base);
    clk.dataset.at = String(S.liveAt || nowSec);
    meta.append(clk);
  } else if (kind === "ht") {
    // end of the first half: HT takes the place of the time
    const pill = el("span", "live-pill ht");
    pill.append(el("i", "live-dot"), document.createTextNode("HT"));
    meta.append(pill);
  } else if (kind === "ft") {
    // full time: FT takes the place of the time
    meta.append(el("span", "ft-tag", "FT"));
  } else {
    meta.append(el("span", null, fmtKickoff(m.kickoff)));
  }
  if (m.locked && !m.result && !kind) meta.append(el("span", "badge", "مقفلة"));
  if (m.pick && m.pick.points != null) meta.append(el("span", m.pick.points > 0 ? "gold" : "muted", "نقاطك: " + m.pick.points));
  card.append(meta);
  if (kind === "live" || kind === "ht") {
    const watch = el("button", "btn primary lv-watch");
    watch.append(ziEl("tv"), el("span", null, "مشاهدة"));
    watch.onclick = (e) => { e.stopPropagation(); S.liveReturnTab = "competitions"; S.liveMatchId = m.live_id || m.id; switchTab("live"); };
    card.append(watch);
  }

  // the double match, the crowd, the analyst and the two social buttons sit above the options
  if (m.double) {
    const dt = el("div", "dbl-tag");
    dt.append(ziEl("bolt"), el("span", null, "مباراة مضاعفة · نقاط هالمباراة ×2"));
    card.append(dt);
  }
  const fm = S.forms[m.id];
  if (fm) card.append(formCard(m, fm));
  if (m.share && m.share.n > 0) {
    const pulse = S._crowd === m.id;
    let from = null;
    if (pulse) { S._crowd = null; from = S._crowdFrom || null; S._crowdFrom = null; }
    card.append(crowdRow(m, pulse, from));
  }
  if (m.winners && m.winners.length) card.append(winnersBox(m));
  if (m.top_reason) {
    const tr = el("div", "reason-top");
    const ric = el("span", "rt-ic");
    ric.append(ziEl("mic"));
    tr.append(ric);
    tr.append(el("span", null, m.top_reason.name + ": " + m.top_reason.txt));
    tr.append(el("span", "rt-v", m.top_reason.votes + "👍"));
    card.append(tr);
  }
  const tools = el("div", "m-tools");
  const rb = el("button", "mini-btn");
  rb.type = "button";
  rb.append(ziEl("mic"), el("span", null, "المُحلل"));
  rb.onclick = () => { motion.play(rb, "pop"); openReasons(m); };
  tools.append(rb);
  const db = el("button", "mini-btn");
  db.type = "button";
  db.append(ziEl("swords"), el("span", null, "تحدي صديق"));
  db.onclick = () => { motion.play(db, "cross"); openDuelSheet(m); };
  tools.append(db);
  card.append(tools);

  const cur = pickOf(m);
  const locked = m.locked || (S.round.round && S.round.round.status === "settled");
  const open = S.openM === m.id;

  // arrow button that opens/closes the match options (keeps the list compact)
  const tog = el("button", "mtog" + (open ? " on" : ""));
  tog.type = "button";
  const saved = !!(m.pick && (m.pick.wdl || m.pick.btts || m.pick.combo || m.pick.cor || m.pick.car));
  const justSaved = S._saved === m.id;
  if (justSaved) S._saved = null;
  if (saved) {
    const ok = el("span", "saved-ok" + (justSaved ? " just-saved" : ""));
    ok.append(ziEl("check"), el("span", null, "توقعك محفوظ"));
    tog.append(ok);
    if (open) tog.append(el("span", "tog-tx", " · إخفاء الخيارات"));
  } else {
    tog.append(el("span", "tog-tx", open ? "إخفاء الخيارات" : "فتح الخيارات"));
  }
  const togChev = ziEl("chev", "tog-chev");
  if (S._tog === m.id) { togChev.classList.add(open ? "m-open" : "m-close"); S._tog = null; }
  tog.append(togChev);
  tog.onclick = () => { S._tog = m.id; S.openM = open ? null : m.id; render(); };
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
    b.onclick = () => savePick(m, { wdl: cur.wdl === v ? null : v, btts: cur.btts, combo: null, cor: cur.cor, car: cur.car });
    wdlRow.append(b);
  });
  card.append(wdlRow);

  card.append(el("div", "mklab", "BOTH TEAMS TO SCORE"));
  const bttsRow = el("div", "chips sub");
  [["y", "YES"], ["n", "NO"]].forEach(([v, label]) => {
    const b = el("button", "chip ltr" + (cur.btts === v && !cur.combo ? " on" : ""), label);
    b.disabled = locked;
    b.onclick = () => savePick(m, { wdl: cur.wdl, btts: cur.btts === v ? null : v, combo: null, cor: cur.cor, car: cur.car });
    bttsRow.append(b);
  });
  card.append(bttsRow);

  // PRO plays the same card as FREE (including the combo), plus corners and cards.
  if (S.tier === "free" || S.tier === "pro") {
    card.append(el("div", "mklab", "COMBO · +4 PTS"));
    [["1", "W1"], ["X", "D"], ["2", "W2"]].forEach(([res, tag]) => {
      const row = el("div", "combo-row");
      row.append(el("span", "cl", tag + " & BTTS"));
      [["Y", "YES"], ["N", "NO"]].forEach(([sfx, label]) => {
        const v = res + sfx;
        const b = el("button", "chip ltr" + (cur.combo === v ? " on" : ""), label);
        b.disabled = locked;
        b.onclick = () => savePick(m, { wdl: null, btts: null, combo: cur.combo === v ? null : v, cor: cur.cor, car: cur.car });
        row.append(b);
      });
      card.append(row);
    });
  }

  if (S.tier !== "free") {
    card.append(el("div", "mklab", "CORNERS · " + m.cor_line + " · +1 PT"));
    const corRow = el("div", "chips sub");
    [["o", "OVER"], ["u", "UNDER"]].forEach(([v, label]) => {
      const b = el("button", "chip ltr" + (cur.cor === v ? " on" : ""), label);
      b.disabled = locked;
      b.onclick = () => savePick(m, { wdl: cur.wdl, btts: cur.btts, combo: cur.combo, cor: cur.cor === v ? null : v, car: cur.car });
      corRow.append(b);
    });
    card.append(corRow);

    card.append(el("div", "mklab", "CARDS · " + m.car_line + " · +1 PT"));
    const carRow = el("div", "chips sub");
    [["o", "OVER"], ["u", "UNDER"]].forEach(([v, label]) => {
      const b = el("button", "chip ltr" + (cur.car === v ? " on" : ""), label);
      b.disabled = locked;
      b.onclick = () => savePick(m, { wdl: cur.wdl, btts: cur.btts, combo: cur.combo, cor: cur.cor, car: cur.car === v ? null : v });
      carRow.append(b);
    });
    card.append(carRow);
  }
  return card;
}

/* ---------- match extras: recent form, the crowd, the analyst, friend duels ---------- */
function formDots(list) {
  const row = el("div", "f-dots");
  for (const x of list) row.append(el("span", "f-dot " + x.r, x.r === "W" ? "✅" : x.r === "D" ? "➖" : "❌"));
  return row;
}
function formCard(m, fm) {
  const card = el("div", "form-card");
  const side = (x) => {
    const b = el("div", "f-side");
    b.append(el("span", "f-team", x.team));
    b.append(formDots(x.last));
    return b;
  };
  card.append(side(fm.home));
  card.append(el("span", "f-vs", "vs"));
  card.append(side(fm.away));
  card.onclick = () => openFormDetails(fm);
  return card;
}
function openFormDetails(fm) {
  openSheet((card, close) => {
    card.append(el("div", "wheel-title", "خلفية المباراة"));
    card.append(el("div", "small muted", "آخر ٥ نتايج من مباريات زينغو لكل فريق."));
    for (const x of [fm.home, fm.away]) {
      card.append(el("div", "rules-h", x.team));
      if (!x.last.length) { card.append(el("div", "small muted", "ما في نتايج محفوظة لهالفريق بعد.")); continue; }
      for (const g of x.last) {
        const row = el("div", "f-row");
        row.append(el("span", "f-dot " + g.r, g.r === "W" ? "✅" : g.r === "D" ? "➖" : "❌"));
        row.append(el("span", null, (g.home ? "ضد " : "عند ") + g.vs));
        row.append(el("span", "f-score", g.gf + " - " + gaTxt(g)));
        card.append(row);
      }
    }
    const ok = el("button", "btn primary", "تمام");
    ok.onclick = close;
    card.append(ok);
  });
}
const gaTxt = (g) => String(g.ga);
function crowdRow(m, pulse, from) {
  const box = el("div", "crowd");
  const lab = el("span", "cr-l");
  lab.append(ziEl("users"), el("span", null, "توقعات الجمهور"));
  box.append(lab);
  const bar = el("div", "cr-bar");
  for (const k of ["1", "X", "2"]) {
    const p = (m.share.pct && m.share.pct[k]) || 0;
    if (!p) continue;
    const seg = el("i", "cr-seg s" + (k === "X" ? "x" : k));
    seg.style.width = p + "%";
    seg.dataset.w = String(p);
    if (from && from[k] != null) seg.dataset.from = String(from[k]);
    bar.append(seg);
  }
  box.append(bar);
  const legs = el("div", "cr-legs");
  [["1", m.home], ["X", "تعادل"], ["2", m.away]].forEach(([k, label]) => {
    const p = (m.share.pct && m.share.pct[k]) || 0;
    const sp = el("span");
    const b = el("b");
    b.dataset.count = String(Math.round(p));
    if (from && from[k] != null) b.dataset.from = String(Math.round(from[k]));
    b.textContent = String(Math.round(p));
    sp.append(b, document.createTextNode("% " + label));
    legs.append(sp);
  });
  box.append(legs);
  // grows on load, and again after the pick is saved (pulse = true)
  motion.bars(box, pulse ? "pulse:" + (++_crowdSeq) : "crowd:" + m.id + ":" + Math.round((m.share.n || 0)), "crowd:" + m.id);
  return box;
}
let _crowdSeq = 0;
/* After a match finishes, the winning picks of the other players are shown (winners only). */
function winOptLabel(k, v, m) {
  if (k === "wdl") return v === "1" ? "W1" : v === "2" ? "W2" : "تعادل";
  if (k === "btts") return v === "y" ? "BTTS نعم" : "BTTS لا";
  if (k === "combo") {
    const r = v[0] === "1" ? "W1" : v[0] === "2" ? "W2" : "D";
    return r + " + " + (v[1] === "Y" ? "BTTS نعم" : "BTTS لا");
  }
  if (k === "cor") return "ركنيات " + (v === "o" ? "أكثر من " : "أقل من ") + m.cor_line;
  if (k === "car") return "بطاقات " + (v === "o" ? "أكثر من " : "أقل من ") + m.car_line;
  if (k === "dc") return "DC " + v;
  if (k === "ex") return "النتيجة " + v;
  return v;
}
function winnersBox(m) {
  const box = el("div", "winners");
  const open = !!S.winnersOpen[m.id];
  const head = el("button", "cr-l winners-toggle", "🏆 التوقعات الرابحة عند اللاعبين");
  head.type = "button";
  const arrow = el("span", "winners-arrow", open ? "▾" : "▸");
  head.append(arrow);
  head.onclick = () => { S.winnersOpen[m.id] = !S.winnersOpen[m.id]; render(); };
  box.append(head);
  const list = el("div", "winners-list");
  list.hidden = !open;
  for (const w of m.winners) {
    const row = el("div", "win-row");
    row.append(el("span", "win-name", w.name));
    const opts = el("span", "win-opts");
    for (const o of w.opts) opts.append(el("span", "win-chip ltr", winOptLabel(o.k, o.v, m)));
    row.append(opts);
    list.append(row);
  }
  box.append(list);
  return box;
}
function openReasons(m) {
  openSheet(async (card, close) => {
    card.append(el("div", "wheel-title", "المُحلل"));
    card.append(el("div", "small muted", m.home + " - " + m.away));
    const box = el("div", "rules-body");
    card.append(box);
    const loadList = async () => {
      box.replaceChildren();
      let d;
      try { d = await api.reasons(m.id); } catch (e) { box.append(el("div", "small muted", "تعذر التحميل.")); return; }
      if (d.hidden) box.append(el("div", "small muted", "الأسباب بتطلع بعد قفل المباراة — توقعات اللاعبين بتضل خاصة لحتى القفل."));
      else if (!d.items.length) box.append(el("div", "small muted", "ما في أسباب على هالمباراة."));
      for (const it of (d.items || [])) {
        const row = el("div", "rs-row");
        row.append(el("div", "rs-t", it.name + ": " + it.txt));
        const v = el("button", "mini-btn" + (d.voted === it.tg || it.me ? " on" : ""), "👍 " + it.votes);
        v.disabled = it.me;
        v.onclick = async () => {
          try {
            await api.voteReason(m.id, it.tg);
            toast("صوتك انحسب ✅");
            loadList();
          } catch (e) { toast(errorText(e)); }
        };
        row.append(v);
        box.append(row);
      }
    };
    // write a reason: only before the lock, and only after a saved pick
    if (!m.locked && (m.pick || S.pending[m.id])) {
      card.append(el("div", "rules-h", "سببك (حتى ٨٠ حرف)"));
      const inp = el("input");
      inp.maxLength = 80;
      inp.placeholder = "ليش هالتوقع؟";
      const keep = el("button", "mini-btn", "احفظ السبب");
      keep.onclick = async () => {
        try { await api.saveReason(m.id, inp.value); toast("انحفظ سببك ✅"); } catch (e) { toast(errorText(e)); }
      };
      const row = el("div", "total");
      row.append(inp, keep);
      card.append(row);
    }
    await loadList();
    const ok = el("button", "btn primary", "سكّر");
    ok.onclick = close;
    card.append(ok);
  });
}
function openDuelSheet(m) {
  openSheet((card, close) => {
    card.append(el("div", "wheel-title", "تحدي صديق ⚔️"));
    card.append(el("div", "small muted", "اكتب اسم صاحبك متل ما هو على زينغو. النتيجة بتطلع بعد المباراة."));
    const inp = el("input");
    inp.placeholder = "اسم الصديق";
    inp.maxLength = 16;
    const go = el("button", "btn primary", "أرسل التحدي");
    go.onclick = async () => {
      if (inp.value.trim().length < 3) return toast("اكتب اسم الصديق.");
      go.disabled = true;
      try {
        await api.duel(m.id, inp.value.trim());
        close();
        toast("انبعت التحدي ⚔️");
        S.duels = (await api.duels().catch(() => ({ duels: S.duels }))).duels || [];
        render();
      } catch (e) { go.disabled = false; toast(errorText(e)); }
    };
    card.append(inp, go);
  });
}

/* one screen for a challenge: both names, both scores, result, and a revenge button */
function openDuelDetail(d) {
  openSheet((card, close) => {
    card.append(el("div", "wheel-title", "تحدي صديق ⚔️"));
    const mm = el("div", "duel-detail-match");
    mm.append(el("span", null, d.match.home));
    mm.append(el("span", "duel-dash", "×"));
    mm.append(el("span", null, d.match.away));
    card.append(mm);
    let when = "انطلاق المباراة: " + fmtTime(d.match.kickoff);
    if (d.match.result) when += " · النتيجة " + d.match.result.hg + " - " + d.match.result.ag;
    card.append(el("div", "small muted", when));
    const board = el("div", "duel-board");
    const side = (isMe, name, pts) => {
      const col = el("div", "duel-side" + (isMe ? " me" : ""));
      col.append(el("div", "duel-name", name || (isMe ? "أنا" : "صاحبك")));
      col.append(el("div", "duel-pts", pts == null ? "—" : String(pts)));
      col.append(el("div", "small muted", "نقطة"));
      return col;
    };
    board.append(side(true, d.me.name || "أنا", d.me.points));
    board.append(el("div", "duel-dash", "—"));
    board.append(side(false, d.them.name || "صاحبك", d.them.points));
    card.append(board);
    if (d.done) {
      card.append(el("div", d.win === true ? "gold duel-res" : "muted duel-res", d.win === true ? "كسبت التحدي ⚔️" : d.win === false ? "خسرت التحدي" : "تعادل"));
      const rv = el("button", "btn primary", "🔁 انتقم على مباراة الجولة الجاية");
      rv.onclick = async () => {
        rv.disabled = true;
        try {
          await api.revenge(d.id);
          close();
          toast("انبعت التحدي ⚔️");
          S.duels = (await api.duels().catch(() => ({ duels: S.duels }))).duels || [];
          render();
        } catch (e) { rv.disabled = false; toast(errorText(e)); }
      };
      card.append(rv);
    } else {
      card.append(el("div", "muted duel-res", "النتيجة بتطلع بعد المباراة. توقعاتك محفوظة."));
    }
    const ok = el("button", "btn", "تمام");
    ok.onclick = close;
    card.append(ok);
  });
}
async function openDuelFromNotif(n) {
  try {
    const d = await api.duels();
    S.duels = d.duels || [];
  } catch (e) { /* offline: use the last list */ }
  const txt = String(n.body || "");
  let d = (S.duels || []).find((x) => txt.includes(x.match.home + " - " + x.match.away));
  if (!d) d = (S.duels || [])[0];
  if (!d) { toast("ما في تحدي محفوظ هلق."); await switchTab("me"); return; }
  openDuelDetail(d);
}

async function savePick(m, pick) {
  const was = S.pending[m.id];
  S.pending[m.id] = pick;
  render();
  try {
    await api.predict({ match_id: m.id, wdl: pick.wdl || null, btts: pick.btts || null, combo: pick.combo || null, cor: pick.cor || null, car: pick.car || null });
    const before = m.share && m.share.pct ? { ...m.share.pct } : null;
    m.pick = { ...pick, points: m.pick ? m.pick.points : null };
    delete S.pending[m.id];
    // re-read the round so the crowd board carries the real new percentages,
    // and the bars move from the old value to the new one
    try {
      const r = await api.round(S.tier);
      if (r && Array.isArray(r.matches)) {
        S.round = r;
        const nm = r.matches.find((x) => Number(x.id) === Number(m.id));
        if (nm && nm.share && nm.share.n > 0) {
          m.share = nm.share;
          S._crowdFrom = before;
        }
      }
    } catch (e) { /* the pick is saved; the board catches up on the next refresh */ }
    S._saved = m.id;
    if (m.share && m.share.n > 0) S._crowd = m.id;
    toast("انحفظ ✅");
    render();
  } catch (e) {
    if (was) S.pending[m.id] = was; else delete S.pending[m.id];
    toast(errorText(e));
    render();
  }
}

/** Time left on a running subscription, in the same words a player would use. */
function timeLeft(sec) {
  const m = Math.max(0, Math.round(Number(sec) / 60));
  if (m < 60) return "باقي " + m + " دقيقة";
  const h = Math.round(m / 60);
  if (h < 24) return "باقي " + h + " ساعة";
  return "باقي " + Math.round(h / 24) + " يوم";
}

/* remembers each player's rank on the last visit, so a move up or down shows a live arrow */
const RANK_PREV_KEY = "zingo.rankPrev";
function rankMoves(roundId, rows) {
  if (!roundId) return null;
  const cur = {};
  for (const r of rows) cur[r.key] = Number(r.rank);
  let prev = null;
  try { prev = JSON.parse(localStorage.getItem(RANK_PREV_KEY) || "null"); } catch (e) { prev = null; }
  const out = {};
  if (prev && String(prev.round) === String(roundId) && prev.r) {
    for (const k in cur) {
      if (prev.r[k] != null && Number(prev.r[k]) !== cur[k]) out[k] = Number(prev.r[k]) - cur[k];
    }
  }
  try { localStorage.setItem(RANK_PREV_KEY, JSON.stringify({ round: roundId, r: cur })); } catch (e) {}
  return out;
}
function renderRanking(screen) {
  const d = S.ranking;
  const viewToggle = el("div", "rank-tabs");
  viewToggle.dataset.in = "";
  const seg = el("div", "seg" + (S.rankSwitch ? " m-slide" : ""));
  S.rankSwitch = 0;
  const bRank = el("button", "seg-btn" + (S.rankView === "ranking" ? " on" : ""));
  bRank.type = "button";
  bRank.append(ziEl("trophy"), el("span", null, "ترتيب"));
  bRank.onclick = () => { if (S.rankView === "ranking") return; S.rankView = "ranking"; S.rankSwitch = 1; render(); };
  const bChamp = el("button", "seg-btn" + (S.rankView === "champions" ? " on" : ""));
  bChamp.type = "button";
  bChamp.append(ziEl("crown"), el("span", null, "أبطال"));
  bChamp.onclick = () => { if (S.rankView === "champions") return; S.rankView = "champions"; S.rankSwitch = 1; render(); if (!(S.champions && S.champions.rounds)) refresh(true); };
  seg.append(bRank, bChamp);
  viewToggle.append(seg);
  screen.append(viewToggle);
  if (S.rankView === "champions") { renderChampions(screen); return; }
  const prizesCard = () => {
    const lines = (d && d.prize_lines) || [];
    if (!lines.length) return;
    const card = el("div", "card prizes");
    card.dataset.in = "";
    const head = el("div", "row");
    head.append(el("strong", null, "جوائز ختام الأسبوع"));
    head.append(el("span", "badge", tierName(S.tier)));
    card.append(head);
    lines.forEach((t) => card.append(el("div", "prize-line", t)));
    if ((S.tier || "free") === "free") {
      card.append(el("div", "free-note", "المشاركة مجانية ١٠٠٪ — توقّع واربح بلا ما تدفع ولا ليرة 🎁"));
    } else if (d.entry_fee) {
      card.append(el("div", "small muted", "الدخول: " + d.entry_fee + " ليرة سورية · الجمع " + (d.pool || 0) + " ليرة من " + (d.players || 0) + " لاعب"));
    }
    const myRow = (d.rows || []).find((r) => r.me);
    if (d.status === "settled" && d.round_id && myRow && myRow.rank <= 3) {
      const old = (S.claims || []).find((c) => Number(c.round_id) === Number(d.round_id));
      const b = el("button", "btn primary claim-btn", old ? (old.status === "done" ? "تسلّمت جائزتي ✅" : "وصل طلبك — بنتواصل معك ✅") : "طالب بجائزتي 🏅");
      if (old) b.disabled = true;
      b.onclick = () => {
        if (old) return;
        openClaimSheet(d.round_id, myRow.rank, () => { b.disabled = true; b.textContent = "وصل طلبك — بنبعتلك ✅"; });
      };
      card.append(b);
      card.append(el("div", "small muted", "مركزك " + myRow.rank + " — اضغط مرة وحدة وبنرجع نتواصل معك للتسليم."));
    }
    screen.append(card);
  };
  if (!d || !d.rows || !d.rows.length) {
    screen.append(el("div", "empty", "ما في ترتيب لهالجولة بعد."));
    prizesCard();
    return;
  }
  const head = el("div", "card");
  head.dataset.in = "";
  head.append(el("div", "row", ""));
  head.firstChild.append(el("strong", null, "ترتيب الجولة"));
  head.firstChild.append(el("span", "badge", d.players + " مشارك"));
  screen.append(head);

  const rows = (d.rows || []).slice(0, 50);
  const top3 = rows.filter((r) => Number(r.rank) <= 3).sort((a, b) => Number(a.rank) - Number(b.rank));
  const rest = rows.filter((r) => Number(r.rank) > 3);

  const moves = rankMoves(d.round_id, rows);
  if (top3.length) {
    const podiumWrap = el("div", "card");
    podiumWrap.dataset.in = "";
    podiumWrap.append(el("div", "row", ""));
    podiumWrap.firstChild.append(el("strong", null, "TOP 3"));
    const podium = el("div", "rank-podium");
    const order = [top3.find((r) => Number(r.rank) === 2), top3.find((r) => Number(r.rank) === 1), top3.find((r) => Number(r.rank) === 3)].filter(Boolean);
    order.forEach((r) => {
      const rn = Number(r.rank);
      const slot = el("div", "podium-slot podium-" + rn);
      slot.dataset.in = "";
      slot.dataset.i = String(rn - 1);
      slot.dataset.motion = "top3";
      slot.style.cursor = "pointer";
      slot.onclick = () => openPlayerProfile(r.key);
      if (rn === 1) { const cr = el("div", "podium-crown"); cr.append(ziEl("crown")); slot.append(cr); }
      slot.append(avatarNode({ name: r.name, emblem: r.emblem, level: r.level, lframe: r.lframe }, rn === 1 ? 56 : 44, r.me ? (badgeSelected(S.me || {}) ? [badgeSelected(S.me || {})] : []) : []));
      slot.append(el("div", "podium-name", r.name || "لاعب"));
      if (r.level) slot.append(el("div", "podium-level", "مستوى " + r.level));
      slot.append(el("div", "podium-pts", String(r.points)));
      podium.append(slot);
    });
    podiumWrap.append(podium);
    screen.append(podiumWrap);
  }

  if (rest.length) {
    const sep = el("div", "rank-sep");
    screen.append(sep);
    const list = el("div", "card");
    for (const row of rest) {
      const line = el("div", "rank-row" + (row.me ? " me" : ""));
      line.dataset.in = "";
      line.style.cursor = "pointer";
      line.onclick = () => openPlayerProfile(row.key);
      line.append(el("span", "pos", String(row.rank)));
      const mv = moves && moves[row.key];
      if (mv) {
        const mEl = el("span", "mv " + (mv > 0 ? "up" : "down"));
        mEl.style.setProperty("--k", String(Math.abs(mv) % 4));
        mEl.append(ziEl(mv > 0 ? "up" : "down"), document.createTextNode(String(Math.abs(mv))));
        mEl.title = mv > 0 ? "طلع " + mv + " مركز" : "نزل " + Math.abs(mv) + " مركز";
        line.append(mEl);
      }
      line.append(avatarNode({ name: row.name, emblem: row.emblem, level: row.level, lframe: row.lframe }, 32, row.me ? (badgeSelected(S.me || {}) ? [badgeSelected(S.me || {})] : []) : []));
      const nm = el("span", "nm");
      nm.append(el("span", null, row.name || "لاعب"));
      if (row.level) nm.append(el("span", "small muted", " · مستوى " + row.level));
      if (row.temp != null) nm.append(el("span", "temp-tag", "مؤقت · " + timeLeft(row.temp)));
      line.append(nm);
      line.append(el("span", "pts", String(row.points)));
      list.append(line);
    }
    screen.append(list);
  }

  championCinematic(d);
  prizesCard();
  storyCardButton();
  renderLeagues(screen);
}

/* ---------- champion reveal: one celebration per device when the round has ended ---------- */
function championCinematic(d) {
  if (!d || d.status !== "settled" || !d.round_id) return;
  const top = (d.rows || [])[0];
  if (!top || top.points == null) return;
  const key = "zingo_champ_seen_" + d.round_id;
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "1");
  } catch (e) {
    if (window.__zinChampShown === key) return;
    window.__zinChampShown = key;
  }
  if (document.querySelector(".champ-cine")) return;
  const root = el("div", "champ-cine");
  root.append(el("div", "champ-rays"));
  const colors = ["#ffd86b", "#ffb347", "#fff4c2", "#7dd3fc", "#ffffff", "#ff8fd1"];
  for (let i = 0; i < 64; i++) {
    const c = el("div", "champ-conf");
    c.style.left = (Math.random() * 100) + "vw";
    c.style.background = colors[i % colors.length];
    c.style.setProperty("--dx", (Math.random() * 220 - 110).toFixed(0) + "px");
    c.style.setProperty("--dur", (2.4 + Math.random() * 2.2).toFixed(2) + "s");
    c.style.setProperty("--del", (Math.random() * 0.9).toFixed(2) + "s");
    c.style.setProperty("--rot", (Math.random() * 720 - 360).toFixed(0) + "deg");
    root.append(c);
  }
  const card = el("div", "champ-card");
  card.append(el("div", "champ-crown", "👑"));
  card.append(el("div", "champ-kicker", "بطل الجولة"));
  card.append(el("div", "champ-name", top.name || "لاعب"));
  card.append(el("div", "champ-pts", String(top.points) + " نقطة"));
  card.append(el("div", "champ-note", top.me ? "مبروك! إنت بطل هالجولة 🎉" : "ألف مبروك للبطل — منافسة قوية!"));
  card.append(el("button", "btn primary champ-btn", "شوف الترتيب"));
  root.append(card);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    root.classList.add("out");
    setTimeout(() => root.remove(), 420);
  };
  root.onclick = close;
  document.body.append(root);
  setTimeout(close, 8000);
}

/* ---------- private leagues: a code, your friends, one board ---------- */
function renderLeagues(screen) {
  const card = el("div", "card league");
  const head = el("div", "row");
  head.append(el("strong", null, "الليغ الخاص"));
  head.append(el("span", "badge", (S.leagues || []).length + " ليغ"));
  card.append(head);
  if (!(S.leagues || []).length) card.append(el("div", "small muted", "اعمل ليغ، ابعت الكود لأصحابك، وشوفوا مين الأفضل بينكم."));
  for (const lg of S.leagues || []) {
    const box = el("div", "lg-box");
    const top = el("div", "row");
    top.append(el("strong", null, lg.name));
    top.append(el("span", "small muted", lg.members + " عضو"));
    box.append(top);
    const codeRow = el("div", "lg-code");
    codeRow.append(el("span", null, "الكود: "));
    codeRow.append(el("b", null, lg.code));
    const cp = el("button", "mini-btn", "انسخ");
    cp.onclick = async () => {
      try { await navigator.clipboard.writeText(lg.code); toast("انسخ الكود: " + lg.code); } catch (e) { toast("الكود: " + lg.code); }
    };
    codeRow.append(cp);
    box.append(codeRow);
    if (lg.round) box.append(el("div", "small muted", lg.round.title));
    for (const r of (lg.rows || []).slice(0, 10)) {
      const ln = el("div", "rank-row" + (r.me ? " me" : ""));
      ln.append(el("span", "pos", String(r.rank)));
      ln.append(el("span", "nm", r.name));
      ln.append(el("span", "pts", String(r.points)));
      box.append(ln);
    }
    card.append(box);
  }
  const row = el("div", "m-tools");
  const make = el("button", "mini-btn", "➕ أنشئ ليغ");
  make.onclick = () => leagueForm(false);
  const join = el("button", "mini-btn", "🔑 انضم بكود");
  join.onclick = () => leagueForm(true);
  row.append(make, join);
  card.append(row);
  screen.append(card);
}
function leagueForm(isJoin) {
  openSheet((card, close) => {
    card.append(el("div", "wheel-title", isJoin ? "انضم لليغ" : "ليغ جديد"));
    card.append(el("div", "small muted", isJoin ? "حط الكود يلي وصلك من صاحبك." : "اختار اسم ليغك وبنطلعلك كود."));
    const inp = el("input");
    inp.placeholder = isJoin ? "كود الليغ" : "اسم الليغ";
    inp.maxLength = isJoin ? 8 : 24;
    if (isJoin) inp.style.direction = "ltr";
    const go = el("button", "btn primary", isJoin ? "انضم" : "أنشئ");
    go.onclick = async () => {
      go.disabled = true;
      try {
        if (isJoin) await api.joinLeague(inp.value.trim());
        else await api.createLeague(inp.value.trim());
        S.leagues = (await api.leagues()).leagues || [];
        close();
        toast(isJoin ? "انضميت لليغ ✅" : "انشأ ليغك ✅");
        render();
      } catch (e) { go.disabled = false; toast(errorText(e)); }
    };
    card.append(inp, go);
  });
}

/* ---------- story card: one shareable picture per settled round ---------- */
function storyCardButton() {
  const b = el("button", "btn", "📸 بطاقة الجولة — شاركها");
  b.onclick = async () => {
    b.disabled = true;
    try { await shareStory(); } catch (e) { toast(errorText(e)); } finally { b.disabled = false; }
  };
  const card = el("div", "card");
  card.append(b);
  const sroot = $("#screen");
  if (sroot) sroot.append(card);
}
function wrapText(ctx, text, x, y, maxW, lh) {
  const words = String(text || "").split(" ");
  let line = "", out = 0;
  for (const w of words) {
    const test = line ? line + " " + w : w;
    if (ctx.measureText(test).width > maxW && line) {
      ctx.fillText(line, x, y + out * lh);
      line = w; out++;
    } else line = test;
  }
  if (line) { ctx.fillText(line, x, y + out * lh); }
  return out + 1;
}
async function shareStory() {
  const d = await api.story(S.tier);
  const st = d && d.story;
  if (!st) return toast("ما في جولة معتمدة بعد.");
  const cv = document.createElement("canvas");
  cv.width = 1080; cv.height = 1350;
  const c = cv.getContext("2d");
  const bg = c.createLinearGradient(0, 0, 1080, 1350);
  bg.addColorStop(0, "#0a1224"); bg.addColorStop(0.5, "#122040"); bg.addColorStop(1, "#0a1224");
  c.fillStyle = bg; c.fillRect(0, 0, 1080, 1350);
  c.strokeStyle = "rgba(230,191,77,0.35)"; c.lineWidth = 6; c.strokeRect(40, 40, 1000, 1270);
  c.direction = "rtl"; c.textAlign = "right"; c.fillStyle = "#e6bf4d";
  c.font = "bold 64px sans-serif"; c.fillText("ZINGO", 1000, 160);
  c.fillStyle = "#fff"; c.font = "bold 46px sans-serif"; c.fillText(st.round.title, 1000, 240);
  c.fillStyle = "#9fb0cc"; c.font = "32px sans-serif";
  c.fillText("مجموع الأهداف: " + (st.round.total_goals == null ? "—" : st.round.total_goals), 1000, 300);
  const block = (title, lines, y) => {
    c.fillStyle = "#e6bf4d"; c.font = "bold 40px sans-serif"; c.textAlign = "right";
    c.fillText(title, 1000, y);
    c.fillStyle = "#fff"; c.font = "34px sans-serif";
    let yy = y + 60;
    for (const t of lines) { yy += wrapText(c, t, 1000, yy, 880, 50) * 50; }
  };
  if (st.best) block("🏆 أفضل توقع", [st.best.name + " — " + st.best.points + " نقطة", st.best.home + " " + st.best.result.hg + " - " + st.best.result.ag + " " + st.best.away], 420);
  if (st.luckiest) block("🍀 أغرب توقع صح", [st.luckiest.name + " — كان " + st.luckiest.pct + "% بس من اللاعبين", st.luckiest.home + " " + st.luckiest.result.hg + " - " + st.luckiest.result.ag + " " + st.luckiest.away], 700);
  if (st.surprise) block("😮 أكبر مفاجأة", [st.surprise.home + " " + st.surprise.result.hg + " - " + st.surprise.result.ag + " " + st.surprise.away, st.surprise.pct + "% بس توقعوا هالنتيجة"], 980);
  c.fillStyle = "#9fb0cc"; c.font = "28px sans-serif"; c.textAlign = "center";
  c.fillText("مسابقة ترفيهية ١٨+ · بلا وعد بربح مادي", 540, 1250);
  const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
  const file = new File([blob], "zingo-round.png", { type: "image/png" });
  const nav = navigator;
  if (nav.canShare && nav.canShare({ files: [file] }) && nav.share) {
    await nav.share({ files: [file], text: "بطاقة " + st.round.title + " — ZINGO" });
  } else {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "zingo-round.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast("نزلت البطاقة — شاركها من معرض الصور.");
  }
}

/* ---------- duels and settings, shown on «حسابي» ---------- */
function duelsCard() {
  const card = el("div", "card duel-card");
  const head = el("div", "row");
  head.append(el("strong", null, "تحدياتي مع الأصحاب"));
  head.append(el("span", "badge", (S.duels || []).length + " تحدي"));
  card.append(head);
  if (!(S.duels || []).length) card.append(el("div", "small muted", "من صفحة المباريات: «⚔️ تحدي صديق» على أي مباراة."));
  for (const d of (S.duels || []).slice(0, 6)) {
    const box = el("div", "duel-row");
    box.onclick = () => openDuelDetail(d);
    box.append(el("div", "small muted", d.match.home + " - " + d.match.away));
    const sc = el("div", "duel-sc");
    sc.append(el("span", d.me.name || "أنا"));
    sc.append(el("b", null, (d.me.points == null ? "—" : d.me.points) + " - " + (d.them.points == null ? "—" : d.them.points)));
    sc.append(el("span", d.them.name || "صاحبك"));
    box.append(sc);
    if (d.done) {
      const res = el("div", d.win === true ? "gold" : d.win === false ? "muted" : "muted", d.win === true ? "كسبت ⚔️" : d.win === false ? "خسرت — جرّب انتقام" : "تعادل");
      box.append(res);
      const rv = el("button", "mini-btn", "🔁 انتقم");
      rv.onclick = async (e) => {
        if (e) e.stopPropagation();
        rv.disabled = true;
        try { await api.revenge(d.id); toast("انبعت التحدي على مباراة الجولة الجاية ⚔️"); } catch (e2) { rv.disabled = false; toast(errorText(e2)); }
      };
      box.append(rv);
    } else box.append(el("div", "small muted", "النتيجة بتطلع بعد المباراة."));
    card.append(box);
  }
  return card;
}
const NOTIF_LABELS = {
  round: "نتيجة الجولة والترتيب", sub: "الاشتراك", wheel: "عجلة الحظ", claim: "طلبات الجوايز",
  lock: "تنبيه قبل القفل بساعة", double: "المباراة المضاعفة", overtake: "لما حدا يتجاوزك", duel: "تحديات الأصحاب", league: "الليغ الخاص",
};
function settingsCard() {
  const card = el("div", "card");
  card.append(el("div", "section-title", "الإشعارات"));
  card.append(el("div", "small muted", "اختار إيش بدك يوصلك عالجرس."));
  const prefs = (S.settings && S.settings.prefs) || {};
  if (!S.settings) { card.append(el("div", "small muted", "بيتحمل لما يكون في اتصال.")); return card; }
  for (const k of (S.settings.kinds || Object.keys(NOTIF_LABELS))) {
    const row = el("label", "set-row");
    row.append(el("span", null, NOTIF_LABELS[k] || k));
    const sw = el("input");
    sw.type = "checkbox";
    sw.checked = prefs[k] !== false;
    sw.onchange = async () => {
      sw.disabled = true;
      try {
        const d = await api.saveSettings({ [k]: sw.checked });
        S.settings = { ...(S.settings || {}), prefs: d.prefs };
      } catch (e) { sw.checked = !sw.checked; toast(errorText(e)); } finally { sw.disabled = false; }
    };
    row.append(sw);
    card.append(row);
  }
  return card;
}

function openEditProfile() {
  const me = S.me || {};
  const p = me.player || {};
  const lvl = (me.level && me.level.level) || 1;
  openSheet((card, close) => {
    card.append(el("div", "section-title", "تعديل الملف ✏️"));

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
    card.append(form);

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
    card.append(embCard);

    // frame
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
    card.append(frCard);

    // card skin
    const skinCard = el("div", "card");
    skinCard.append(el("div", "section-title", "خلفيات بطاقة «حسابي»"));
    const curSkin = CARD_SKINS.find((s) => s.id === cardSkinSelected(lvl)) || CARD_SKINS[0];
    const skinNow = el("div", "frame-now");
    const skinDot = el("div", "skin-preview " + curSkin.id);
    skinNow.append(skinDot);
    const skinTxt = el("div", "grow");
    skinTxt.append(el("div", "frame-name", curSkin.name));
    skinTxt.append(el("div", "small muted", "المستوى " + lvl + " — " + (CARD_SKINS.filter((s) => cardSkinUnlocked(s, lvl)).length) + " / " + CARD_SKINS.length + " مفتوحة"));
    skinNow.append(skinTxt);
    skinCard.append(skinNow);
    const skinRail = el("div", "lv-rail");
    CARD_SKINS.forEach((sk) => {
      const got = cardSkinUnlocked(sk, lvl);
      const cell = el("button", "lv-cell flip" + (sk.id === curSkin.id ? " on" : "") + (got ? " got flipped" : " locked"));
      cell.type = "button";
      cell.disabled = !got;
      const inner = el("div", "flip-inner");
      const front = el("div", "flip-front");
      front.append(el("div", "flip-icon", got ? "✦" : "🔒"));
      front.append(el("div", "lv-range", sk.id === "sk-classic" ? "كلاسيك" : (sk.from === 30 ? "30" : sk.from + "+")));
      const back = el("div", "flip-back");
      const preview = el("div", "skin-preview " + sk.id);
      back.append(preview);
      back.append(el("div", "skin-cell-name", sk.name));
      inner.append(front, back);
      cell.append(inner);
      cell.title = got ? sk.name + " — اضغط لاختياره" : sk.name + " — بينفتح على المستوى " + sk.from;
      if (got) cell.onclick = () => {
        try { localStorage.setItem("zingo_card_skin", sk.id); } catch (e) {}
        render();
      };
      skinRail.append(cell);
    });
    skinCard.append(skinRail);
    skinCard.append(el("div", "small muted", "اختار خلفية بطاقة «حسابي» من اللي مفتوحة عندك — الباقي بينفتح مع مستواك."));
    card.append(skinCard);

    // titles
    const titleCard = el("div", "card");
    titleCard.append(el("div", "section-title", "ألقابي"));
    const curTitleSel = TITLES.find((t) => t.id === titleSelected(lvl)) || TITLES[0];
    const titleNow = el("div", "frame-now");
    const titlePreviewNow = el("div", "title-preview");
    titlePreviewNow.textContent = curTitleSel.name;
    titleNow.append(titlePreviewNow);
    const titleNowTxt = el("div", "grow");
    titleNowTxt.append(el("div", "frame-name", curTitleSel.name));
    titleNowTxt.append(el("div", "small muted", "المستوى " + lvl + " — " + TITLES.filter((t) => titleUnlocked(t, lvl)).length + " / " + TITLES.length + " مفتوحة"));
    titleNow.append(titleNowTxt);
    titleCard.append(titleNow);
    const titleRail = el("div", "lv-rail");
    TITLES.forEach((t) => {
      const got = titleUnlocked(t, lvl);
      const cell = el("button", "lv-cell flip" + (t.id === curTitleSel.id ? " on" : "") + (got ? " got flipped" : " locked"));
      cell.type = "button";
      cell.disabled = !got;
      const inner = el("div", "flip-inner");
      const front = el("div", "flip-front");
      front.append(el("div", "flip-icon", got ? "✦" : "🔒"));
      front.append(el("div", "lv-range", t.from === 1 ? "١" : t.from + "+"));
      const back = el("div", "flip-back");
      const preview = el("div", "title-preview");
      preview.textContent = t.name;
      back.append(preview);
      inner.append(front, back);
      cell.append(inner);
      cell.title = got ? t.name + " — اضغط لاختياره" : t.name + " — بينفتح على المستوى " + t.from;
      if (got) cell.onclick = () => {
        try { localStorage.setItem("zingo_title", t.id); } catch (e) {}
        render();
      };
      titleRail.append(cell);
    });
    titleCard.append(titleRail);
    titleCard.append(el("div", "small muted", "اختار لقبك من اللي مفتوحة عندك — الباقي بينفتح مع مستواك."));
    card.append(titleCard);

    // badges
    const badgeCard = el("div", "card");
    const earned = earnedBadges(me);
    const selBadge = badgeSelected(me);
    badgeCard.append(el("div", "section-title", "شاراتي (" + earned.length + " / " + BADGES.length + ")"));
    const badgeNow = el("div", "frame-now");
    const badgePreviewNow = el("div", "av-badge", selBadge ? (selBadge.icon || "★") : "—");
    badgePreviewNow.style.width = "34px"; badgePreviewNow.style.height = "34px"; badgePreviewNow.style.fontSize = "16px";
    badgeNow.append(badgePreviewNow);
    const badgeNowTxt = el("div", "grow");
    badgeNowTxt.append(el("div", "frame-name", selBadge ? selBadge.name : "لا توجد شارة"));
    badgeNowTxt.append(el("div", "small muted", selBadge ? "تظهر على صورتك" : "افتح شارة أولاً"));
    badgeNow.append(badgeNowTxt);
    badgeCard.append(badgeNow);
    const badgeGrid = el("div", "ach-grid");
    BADGES.forEach((b, i) => {
      const got = earned.some((e) => e.id === b.id);
      const cell = el("button", "ach-cell" + (got ? " got" : "") + (selBadge && selBadge.id === b.id ? " on" : "") + (got ? "" : " locked"));
      cell.type = "button";
      cell.disabled = !got;
      cell.append(el("div", "ach-icon", b.icon));
      cell.append(el("div", "ach-name", b.name));
      if (!got) cell.append(el("div", "small muted", "🔒"));
      if (got) cell.onclick = () => {
        try { localStorage.setItem("zingo_badge", b.id); } catch (e) {}
        render();
      };
      badgeGrid.append(cell);
    });
    badgeCard.append(badgeGrid);
    badgeCard.append(el("div", "small muted", "اختر شارة واحدة تظهر على صورتك — تُفتح بالإنجازات."));
    card.append(badgeCard);
  });
}

function titleLine(t) {
  const o = t || {}, n = (v) => Number(v) || 0;
  return "🏆 بطل " + n(o.titles) + " " + (n(o.titles) === 1 ? "جولة" : "جولات") + " · منصة " + n(o.podiums) + " " + (n(o.podiums) === 1 ? "مرة" : "مرات") + " · شارك في " + n(o.played) + " جولة";
}

async function openPlayerProfile(key) {
  if (!key) return;
  openSheet(async (card, close) => {
    card.append(el("div", "small muted", "بيتحمل ملف اللاعب..."));
    let r;
    try { r = await api.player(key); } catch (e) { card.textContent = ""; card.append(el("div", "empty", "ما قدرنا نجيب ملف اللاعب.")); return; }
    if (!r || !r.ok) { card.textContent = ""; card.append(el("div", "empty", "ما قدرنا نجيب ملف اللاعب.")); return; }
    card.textContent = "";
    const p = { name: r.name, emblem: r.emblem, level: r.level, lframe: r.frame };
    const avWrap = el("div", "pc-av");
    avWrap.style.margin = "0 auto";
    avWrap.append(avatarNode(p, 64, []));
    card.append(avWrap);
    card.append(el("div", "pc-name", r.name || "لاعب"));
    const fr = (r.frames || []).includes(r.frame) ? r.frame : r.frame;
    const frName = (LEVEL_FRAMES.find((f) => f.id === r.frame) || {}).name || "";
    if (frName) card.append(el("div", "small muted", frName));
    card.append(el("div", "pc-rank", ""));
    const rk = card.lastChild;
    rk.append(el("span", "pc-chip", "المستوى " + (r.level || 1)));
    card.append(el("div", "small muted", titleLine(r.titles)));
    const unlocked = (r.achievements || []).filter((a) => a.unlocked);
    card.append(el("div", "section-title", "الإنجازات المحققة (" + unlocked.length + ")"));
    const grid = el("div", "ach-grid");
    if (!unlocked.length) grid.append(el("div", "small muted", "لا توجد إنجازات محققة بعد."));
    unlocked.forEach((a) => {
      const info = ACH_INFO[a.id] || { icon: "★", name: a.name || a.id };
      const cell = el("div", "ach-cell on");
      cell.append(el("div", "ach-icon", info.icon || "★"));
      cell.append(el("div", "ach-name", a.name || info.name || a.id));
      grid.append(cell);
    });
    card.append(grid);

    // round history: championships and positions
    const hist = r.history || [];
    if (hist.length) {
      card.append(el("div", "section-title", "نتائج الجولات"));
      hist.forEach((h) => {
        const row = el("div", "frame-now");
        const badge = el("div", "av-badge", h.rank === 1 ? "🥇" : h.rank === 2 ? "🥈" : h.rank === 3 ? "🥉" : ("#" + h.rank));
        badge.style.width = "34px"; badge.style.height = "34px"; badge.style.fontSize = "14px";
        row.append(badge);
        const txt = el("div", "grow");
        txt.append(el("div", "frame-name", h.title || ("جولة " + h.round_id)));
        txt.append(el("div", "small muted", "المركز " + h.rank + " · " + (h.points || 0) + " نقطة" + (h.tier ? " · " + h.tier.toUpperCase() : "")));
        row.append(txt);
        card.append(row);
      });
    }
  });
}

function renderChampions(screen) {
  const rounds = (S.champions && S.champions.rounds) || [];
  if (!rounds.length) { screen.append(el("div", "empty", "سجل الأبطال بيتعبّأ بعد أول جولة معتمدة.")); return; }
  for (const r of rounds) {
    const card = el("div", "card");
    card.dataset.in = "";
    const head = el("div", "row");
    head.append(el("strong", null, r.title));
    head.append(el("span", "badge", r.players + " مشارك · " + (r.total_goals == null ? "—" : r.total_goals) + " هدف"));
    card.append(head);
    const champ = el("div", "champ");
    for (const w of r.top) {
      const box = el("div", "w" + (w.rank === 1 ? " first" : ""));
      box.append(ziEl("medal", { cls: "medal medal-" + w.rank, text: String(w.rank) }));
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
/* ---------- entitlement refresh: /api/me is the only source of access ---------- */
let lastMeAt = 0, accessBusy = false;
function tierState() { return { tier: S.tier, access: access() }; }
async function checkAccess(force) {
  if (accessBusy || !S.me) return;
  try { if (window.__zingoTierTransitioning && !force) { return; } } catch (e) { /* ignore */ }
  if (!force && Date.now() - lastMeAt < 45000) return;
  accessBusy = true;
  try {
    const me = await api.me();
    lastMeAt = Date.now();
    const was = S.tier;
    S.me = { ...(S.me || {}), ...me };
    store.set("me", S.me);
    // an expired tier never stays open on screen: fall back to FREE
    if (!tierOpen(S.tier)) S.tier = "free";
    try { document.documentElement.dataset.tier = S.tier || "free"; } catch (e) {}
    observeAccess(me.access); // dissolves the overlay + renewal notice when a tier just expired
    if (was !== S.tier) { S.stale = false; S.round = null; S.ranking = null; await refresh(true); }
  } catch (e) { /* offline: keep the last known access */ }
  finally { accessBusy = false; syncTierSwitch(tierState()); }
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
  const t = tier === "vip" ? "vip" : "pro";
  const label = tierName(t);
  openSheet((card, close) => {
    const body = el("div", "sub-flow");
    card.append(body);
    let chose = false;
    const renderHome = (mine) => {
      body.replaceChildren();
      body.append(el("div", "logo big", "ZINGO " + label));
      body.append(el("p", "muted", "عذراً، لست مشتركاً بـ " + label + " — هالمسابقة للمشتركين بس."));
      const perks = t === "vip"
        ? ["جولة VIP كل أسبوع", "كل مزايا PRO", "دبل شانسا (1X · 12 · X2)", "نقاط ذكية على قوة الفريقين", "إطارات وجوائز VIP"]
        : ["جولة PRO كل أسبوع", "نتيجة دقيقة (1-0 · 2-1 …)", "بوست يضاعف نقاطك", "إطارات PRO"];
      const list = el("div", "perks");
      for (const x of perks) list.append(el("div", "perk", "• " + x));
      body.append(list);
      const price = (mine && mine.price && mine.price[t]) || 250;
      const openReq = ((mine && mine.requests) || []).find((r) => r.tier === t && r.status === "open");
      if (openReq) {
        const box = el("div", "sub-box");
        box.append(el("strong", null, "طلبك قيد المراجعة ⏳"));
        box.append(el("div", "small muted", "المبلغ: " + openReq.price + " ليرة جديدة · " + openReq.wallet_label));
        box.append(el("div", "small", "رقم العملية: " + openReq.txn));
        box.append(el("div", "small muted", "الكود: " + openReq.code + " — رح يوصلك إشعار أول ما ينفعّل اشتراكك."));
        body.append(box);
        const ok = el("button", "btn", "تمام");
        ok.onclick = close;
        body.append(ok);
        return;
      }
      body.append(el("p", "sub-price", "المبلغ المطلوب: " + price + " ليرة سورية جديدة"));
      body.append(el("p", "small muted", "اختار طريقة الدفع، بعدها بيطلعلك كود مخصص تحطه مع الحوالة."));
      const row = el("div", "sub-methods");
      for (const [key, name] of [["syriatel", "سيرياتل كاش"], ["sham", "شام كاش"]]) {
        const b = el("button", "btn primary sub-method", name);
        b.onclick = async () => {
          chose = true;
          b.disabled = true;
          try {
            const r = await api.subStart(t, key);
            renderPay(r.req);
          } catch (e) {
            b.disabled = false;
            toast(errorText(e));
          }
        };
        row.append(b);
      }
      body.append(row);
      const later = el("button", "btn", "بعدين");
      later.onclick = close;
      body.append(later);
    };
    const renderPay = (req) => {
      body.replaceChildren();
      body.append(el("div", "logo big", "ZINGO " + label));
      body.append(el("p", "muted", "حوّل " + req.price + " ليرة سورية جديدة وابعتها بهالخطوات:"));
      const box = el("div", "sub-box");
      box.append(el("div", "sub-step", "١ · حوّل " + req.price + " ليرة جديدة عبر " + req.wallet_label));
      if (req.wallet_no) box.append(el("div", "sub-num", "على الرقم: " + req.wallet_no));
      else box.append(el("div", "small muted", "الإدارة لسا ما حددت رقم المحفظة — تواصل مع البوت."));
      box.append(el("div", "sub-step", "٢ · حط الكود التالي مع الحوالة:"));
      box.append(el("div", "sub-code", req.code));
      const copy = el("button", "btn small", "انسخ الكود");
      copy.onclick = async () => {
        try { await navigator.clipboard.writeText(req.code); toast("انسخ الكود ✅"); }
        catch (e) { toast(req.code); }
      };
      box.append(copy);
      body.append(box);
      const txn = el("input", "sub-txn");
      txn.placeholder = "رقم العملية";
      txn.style.direction = "ltr";
      body.append(txn);
      const send = el("button", "btn primary", "قدّم الطلب");
      send.onclick = async () => {
        const v = txn.value.trim();
        if (v.length < 4) return toast("اكتب رقم العملية.");
        send.disabled = true;
        send.textContent = "عم نرسل…";
        try {
          await api.subConfirm(req.id, v);
          body.replaceChildren();
          body.append(el("div", "logo big", "ZINGO " + label));
          const done = el("div", "sub-box");
          done.append(el("strong", null, "وصل طلبك ✅"));
          done.append(el("div", "small muted", "الإدارة بتتأكد من الحوالة وبتفعّل اشتراكك. رح يوصلك إشعار أول ما يصير جاهز."));
          done.append(el("div", "small", "رقم العملية: " + v + " · الكود: " + req.code));
          body.append(done);
          const ok = el("button", "btn primary", "تمام");
          ok.onclick = close;
          body.append(ok);
        } catch (e) {
          send.disabled = false;
          send.textContent = "قدّم الطلب";
          toast(errorText(e));
        }
      };
      body.append(send);
      const back = el("button", "btn", "رجوع");
      back.onclick = () => { chose = false; renderHome(null); };
      body.append(back);
    };
    renderHome(null);
    api.subMine().then((d) => { if (!chose && body.isConnected && !body.querySelector(".sub-box")) renderHome(d); }).catch(() => {});
  });
}

/* ---------- daily wheel (عجلة الحظ): a small floating icon + one free spin a day ----------
   The spin itself is decided by the Worker. Prizes are PRO/VIP days, a free name change
   or nothing — never points, so the ranking stays about knowledge, not luck. */
const W = { spins: 0, next_at: 0, prizes: [], angle: 0, busy: false, on: false };
const WCOLS = ["#ffd86b", "#16223a", "#e6bf4d", "#1b2a45", "#b8862b", "#54648a"];

function wheelBg() {
  const cols = wheelCols();
  const n = W.prizes.length || 1;
  const parts = W.prizes.map((p, i) => {
    const a = (i / n) * 360;
    const b = ((i + 1) / n) * 360;
    return cols[i % cols.length] + " " + a + "deg " + b + "deg";
  });
  return "conic-gradient(" + parts.join(",") + ")";
}

function wheelLeft() {
  if (W.spins > 0) return "متاح";
  const sec = Math.max(0, Math.ceil(W.next_at - Date.now() / 1000));
  if (!sec) return "متاح";
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h) return h + "س " + String(m).padStart(2, "0") + "د";
  return m + ":" + String(s).padStart(2, "0");
}

const fab = el("button", "wheel-fab");
fab.id = "wheelFab";
fab.hidden = true;
fab.setAttribute("aria-label", "عجلة الحظ");
const fabIc = el("span", "wf-ic", "🎡");
const fabTip = el("span", "wf-tip", "");
fab.append(fabIc, fabTip);
document.body.append(fab);

function paintFab() {
  if (W.spins > 0) {
    fab.classList.add("on");
    fabTip.textContent = W.spins > 1 ? W.spins + " لفات" : "لفة متاحة";
  } else {
    fab.classList.remove("on");
    fabTip.textContent = W.on ? wheelLeft() : "";
  }
}
setInterval(() => { if (!fab.hidden && !document.hidden) paintFab(); }, 1000);

const WCOLS_BY_TIER = {
  free: [
    { bg: "#f0fbff", fg: "#05101f" }, { bg: "#8ad8ff", fg: "#05101f" }, { bg: "#33b5f0", fg: "#f0faff" },
    { bg: "#1e4a8a", fg: "#f0faff" }, { bg: "#0e2858", fg: "#f0faff" }, { bg: "#05122e", fg: "#f0faff" },
  ],
  pro: [
    { bg: "#fffbe8", fg: "#1a1204" }, { bg: "#fbd97a", fg: "#1a1204" }, { bg: "#e8b030", fg: "#1a1204" },
    { bg: "#c08018", fg: "#fff6d0" }, { bg: "#7e520e", fg: "#fff6d0" }, { bg: "#321e04", fg: "#fff6d0" },
  ],
  vip: [
    { bg: "#ffffff", fg: "#080c18" }, { bg: "#ddf0ff", fg: "#080c18" }, { bg: "#c9b0ff", fg: "#080c18" },
    { bg: "#9cf7ec", fg: "#080c18" }, { bg: "#3e4e72", fg: "#f6faff" }, { bg: "#161c32", fg: "#f6faff" },
  ],
};
function wheelCols() { const c = WCOLS_BY_TIER[S.tier] || WCOLS_BY_TIER.free; return c.map((x) => x.bg); }
function wheelFg(i) { const c = WCOLS_BY_TIER[S.tier] || WCOLS_BY_TIER.free; return (c[i] || {}).fg || "#f3f7ff"; }
async function loadWheel() {
  try {
    const d = await api.wheel(S.tier || "free");
    W.on = true;
    W.spins = Number(d.spins) || 0;
    W.next_at = Number(d.next_at) || 0;
    W.prizes = Array.isArray(d.prizes) ? d.prizes : [];
    fab.hidden = false;
    paintFab();
  } catch (e) {
    // offline or an old Worker: the icon stays away and the app works as before
  }
}

/* ---------- wheel visuals ----------
   A real canvas wheel: metal rim with lit bulbs, a gloss shaded disc,
   prize labels on the wedges, a sprung pointer that ticks on every peg,
   and a friction spin that shows the result the Worker already picked. */
const WHEEL_LOOK = {
  free: {
    seg: ["#0a2a58", "#1e78d6"], text: ["#eef8ff", "#ffffff"],
    sep: "rgba(214,240,255,.85)", rim: ["#f4fcff", "#b6e3ff", "#4f9fe0", "#1b4d86"],
    bulb: "#e6f7ff", glow: "90,185,255",
    pointer: ["#f6fcff", "#a6dcff", "#2e6fa8"], hub: ["#f6fdff", "#9fdcff", "#2c76b8"], hubText: "#06203c", hubSub: "مجاناً",
  },
  pro: {
    seg: ["#6a1522", "#1d0a0d"], text: ["#fff1cf", "#ffe2a8"],
    sep: "rgba(255,224,150,.9)", rim: ["#fff8d6", "#f6cf6a", "#c1851f", "#6f4307"],
    bulb: "#fff0b8", glow: "255,196,84",
    pointer: ["#fff8dc", "#eab84a", "#7d4f0e"], hub: ["#fff9e2", "#edc661", "#9c6b1c"], hubText: "#2a1a04", hubSub: "PRO",
  },
  vip: {
    seg: ["#edf4ff", "#121c36"], text: ["#0e1c36", "#eef5ff"],
    sep: "rgba(255,255,255,.9)", rim: ["#ffffff", "#e2edfc", "#93a7c6", "#46566f"],
    bulb: "#ffffff", glow: "178,208,255",
    pointer: ["#ffffff", "#c9d8ef", "#7386a6"], hub: ["#ffffff", "#dfeafc", "#8fa3c2"], hubText: "#12203c", hubSub: "VIP",
  },
};
const WHEEL_CONFETTI = {
  free: ["#e0f2fe", "#7dd3fc", "#ffffff", "#38bdf8", "#a5f3fc"],
  pro: ["#fff3c4", "#ffd86b", "#ffffff", "#e6bf4d", "#f8e3a0"],
  vip: ["#ffffff", "#dbe8fa", "#c4b5fd", "#9cf7ec", "#bfe3ff"],
};

let wheelAudio = null;
function wheelTick(vol) {
  try {
    if (!wheelAudio) wheelAudio = new (window.AudioContext || window.webkitAudioContext)();
    if (wheelAudio.state === "suspended") wheelAudio.resume();
    const t0 = wheelAudio.currentTime;
    const o = wheelAudio.createOscillator();
    const gn = wheelAudio.createGain();
    o.type = "triangle";
    o.frequency.setValueAtTime(1250 + Math.random() * 260, t0);
    o.frequency.exponentialRampToValueAtTime(430, t0 + 0.045);
    gn.gain.setValueAtTime(Math.min(0.2, 0.04 + vol * 0.18), t0);
    gn.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.075);
    o.connect(gn).connect(wheelAudio.destination);
    o.start(t0);
    o.stop(t0 + 0.09);
  } catch (e) { /* audio is a bonus, never a blocker */ }
}

function wheelBurstConfetti(tier) {
  const colors = WHEEL_CONFETTI[tier] || WHEEL_CONFETTI.free;
  for (let i = 0; i < 70; i++) {
    const c = document.createElement("div");
    c.className = "confetti";
    c.style.left = Math.random() * 100 + "vw";
    c.style.background = colors[i % colors.length];
    c.style.setProperty("--dx", (Math.random() * 220 - 110) + "px");
    c.style.animationDuration = (2.2 + Math.random() * 2.2) + "s";
    c.style.animationDelay = Math.random() * 0.35 + "s";
    c.style.zIndex = "45";
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 5200);
  }
}

function wheelCanvasView(stage, tier, prizes) {
  const look = WHEEL_LOOK[tier] || WHEEL_LOOK.free;
  const TAU = Math.PI * 2;
  const SIZE = 600, CX = 300, CY = 314, R = 226, RIM = 268, RB = (R + RIM) / 2 - 1;
  const seg = TAU / Math.max(1, prizes.length);
  const cv = el("canvas", "lw-canvas");
  cv.width = SIZE; cv.height = SIZE;
  stage.append(cv);
  const ctx = cv.getContext("2d");
  const st = {
    rot: Number(W.angle) || 0, spin: null, win: -1, lastK: null,
    defl: 0, tickAt: -1e9, lastT: 0, t0: performance.now(),
  };

  const rg = (x0, y0, r0, x1, y1, r1, stops) => {
    const g = ctx.createRadialGradient(x0, y0, r0, x1, y1, r1);
    stops.forEach((s) => g.addColorStop(s[0], s[1]));
    return g;
  };
  const lg = (x0, y0, x1, y1, stops) => {
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    stops.forEach((s) => g.addColorStop(s[0], s[1]));
    return g;
  };

  function draw(now) {
    const t = now - st.t0;
    const spinning = !!st.spin;
    ctx.clearRect(0, 0, SIZE, SIZE);

    // glow behind the wheel
    ctx.fillStyle = rg(CX, CY, R * 0.55, CX, CY, 302, [
      [0, "rgba(" + look.glow + ",.30)"], [0.62, "rgba(" + look.glow + ",.15)"], [1, "rgba(" + look.glow + ",0)"],
    ]);
    ctx.fillRect(0, 0, SIZE, SIZE);

    // soft ground shadow under the rim
    ctx.save();
    ctx.beginPath(); ctx.arc(CX, CY + 14, RIM - 2, 0, TAU);
    ctx.fillStyle = "rgba(0,0,0,.55)";
    ctx.shadowColor = "rgba(0,0,0,.8)"; ctx.shadowBlur = 34; ctx.shadowOffsetY = 16;
    ctx.fill();
    ctx.restore();

    // rotating disc
    ctx.save();
    ctx.beginPath(); ctx.arc(CX, CY, R, 0, TAU); ctx.clip();
    for (let i = 0; i < prizes.length; i++) {
      const a0 = i * seg + st.rot, a1 = a0 + seg;
      ctx.beginPath(); ctx.moveTo(CX, CY); ctx.arc(CX, CY, R + 1, a0, a1); ctx.closePath();
      ctx.fillStyle = look.seg[i % look.seg.length];
      ctx.fill();
    }
    // the winning wedge lights up in place
    if (st.win >= 0) {
      const a0 = st.win * seg + st.rot, a1 = a0 + seg;
      const glowA = 0.13 + 0.11 * (0.5 + 0.5 * Math.sin(t * 0.007));
      ctx.beginPath(); ctx.moveTo(CX, CY); ctx.arc(CX, CY, R + 1, a0, a1); ctx.closePath();
      ctx.fillStyle = "rgba(255,255,255," + glowA.toFixed(3) + ")";
      ctx.fill();
    }
    // glossy shading: light from the upper left, shade at the edges
    ctx.fillStyle = rg(CX - R * 0.32, CY - R * 0.38, R * 0.05, CX, CY, R * 1.04, [
      [0, "rgba(255,255,255,.34)"], [0.38, "rgba(255,255,255,.06)"],
      [0.72, "rgba(0,0,0,.10)"], [1, "rgba(0,0,0,.46)"],
    ]);
    ctx.beginPath(); ctx.arc(CX, CY, R, 0, TAU); ctx.fill();

    // wedge separators
    ctx.strokeStyle = look.sep; ctx.lineWidth = 3;
    for (let i = 0; i < prizes.length; i++) {
      const a = i * seg + st.rot;
      ctx.beginPath();
      ctx.moveTo(CX + Math.cos(a) * R * 0.12, CY + Math.sin(a) * R * 0.12);
      ctx.lineTo(CX + Math.cos(a) * R, CY + Math.sin(a) * R);
      ctx.stroke();
    }

    // labels along the radius
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    for (let i = 0; i < prizes.length; i++) {
      const a = i * seg + seg / 2 + st.rot;
      ctx.save();
      ctx.translate(CX, CY); ctx.rotate(a);
      const midX = R * 0.62, maxW = R * 0.74;
      let size = 30;
      for (;;) {
        ctx.font = '900 ' + size + 'px "Cairo","Noto Naskh Arabic",system-ui,sans-serif';
        if (ctx.measureText(prizes[i].label).width <= maxW || size <= 13) break;
        size -= 1;
      }
      ctx.shadowColor = "rgba(0,0,0,.55)"; ctx.shadowBlur = 6; ctx.shadowOffsetY = 2;
      ctx.fillStyle = look.text[i % look.text.length];
      ctx.fillText(prizes[i].label, midX, 0);
      ctx.restore();
    }
    ctx.restore();

    // metal rim
    ctx.save();
    ctx.lineWidth = RIM - R + 2;
    ctx.strokeStyle = lg(CX - RIM, CY - RIM, CX + RIM, CY + RIM, look.rim.map((c, i) => [i / (look.rim.length - 1), c]));
    ctx.beginPath(); ctx.arc(CX, CY, (R + RIM) / 2, 0, TAU); ctx.stroke();
    ctx.lineWidth = 4; ctx.strokeStyle = "rgba(0,0,0,.55)";
    ctx.beginPath(); ctx.arc(CX, CY, R + 1, 0, TAU); ctx.stroke();
    ctx.beginPath(); ctx.arc(CX, CY, RIM - 1, 0, TAU); ctx.stroke();
    ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.6)";
    ctx.beginPath(); ctx.arc(CX, CY, (R + RIM) / 2 + 8, -Math.PI * 0.96, -Math.PI * 0.58); ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,.22)";
    ctx.beginPath(); ctx.arc(CX, CY, (R + RIM) / 2 - 9, -Math.PI * 0.94, -Math.PI * 0.6); ctx.stroke();
    ctx.restore();

    // bulbs on the rim, in a running chase
    const NB = 24, bulbSpeed = spinning ? 0.014 : 0.0035;
    for (let i = 0; i < NB; i++) {
      const a = (i / NB) * TAU - Math.PI / 2;
      const x = CX + Math.cos(a) * RB, y = CY + Math.sin(a) * RB;
      const v = 0.5 + 0.5 * Math.cos((i / NB) * TAU * 5 - t * bulbSpeed);
      ctx.save();
      ctx.globalAlpha = 0.35 + 0.65 * v;
      ctx.shadowColor = look.bulb; ctx.shadowBlur = 16;
      ctx.fillStyle = look.bulb;
      ctx.beginPath(); ctx.arc(x, y, 5.2, 0, TAU); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = "rgba(255,255,255,.95)";
      ctx.beginPath(); ctx.arc(x - 1.2, y - 1.4, 2.1, 0, TAU); ctx.fill();
      ctx.restore();
    }

    // hub
    const HR = 52;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,.6)"; ctx.shadowBlur = 14; ctx.shadowOffsetY = 4;
    ctx.fillStyle = rg(CX - 16, CY - 20, 4, CX, CY, HR, [[0, look.hub[0]], [0.45, look.hub[1]], [1, look.hub[2]]]);
    ctx.beginPath(); ctx.arc(CX, CY, HR, 0, TAU); ctx.fill();
    ctx.restore();
    ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,.5)";
    ctx.beginPath(); ctx.arc(CX, CY, HR - 1, 0, TAU); ctx.stroke();
    ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(255,255,255,.55)";
    ctx.beginPath(); ctx.arc(CX, CY, HR - 7, 0, TAU); ctx.stroke();
    ctx.fillStyle = look.hubText; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.font = '900 15px "Segoe UI", system-ui, sans-serif';
    ctx.fillText("ZINGO", CX, CY - 8);
    ctx.font = '800 13px "Cairo", system-ui, sans-serif';
    ctx.fillText(look.hubSub, CX, CY + 11);

    // sprung pointer at the top
    const py = 30, tipY = CY - R + 16, L = tipY - py;
    ctx.save();
    ctx.translate(CX, py); ctx.rotate(st.defl);
    ctx.shadowColor = "rgba(0,0,0,.6)"; ctx.shadowBlur = 12; ctx.shadowOffsetY = 5;
    ctx.beginPath();
    ctx.moveTo(0, L);
    ctx.lineTo(15, 18);
    ctx.lineTo(15, 4);
    ctx.arc(0, 4, 15, 0, Math.PI, true);
    ctx.lineTo(-15, 18);
    ctx.closePath();
    ctx.fillStyle = lg(0, -12, 0, L, look.pointer.map((c, i) => [i / (look.pointer.length - 1), c]));
    ctx.fill();
    ctx.shadowColor = "transparent"; ctx.shadowBlur = 0;
    ctx.lineWidth = 2.4; ctx.strokeStyle = "rgba(0,0,0,.55)"; ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,.5)";
    ctx.beginPath(); ctx.moveTo(-4, 10); ctx.lineTo(0, L - 18); ctx.lineTo(4, 10); ctx.closePath(); ctx.fill();
    ctx.fillStyle = rg(-4, 0, 1, 0, 6, 8, [[0, "#ffffff"], [1, "rgba(120,140,170,.9)"]]);
    ctx.beginPath(); ctx.arc(0, 5, 7, 0, TAU); ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(0,0,0,.4)"; ctx.stroke();
    ctx.restore();
  }

  function frame(now) {
    if (!cv.isConnected) return;
    const dt = Math.min(64, now - (st.lastT || now));
    st.lastT = now;
    if (st.spin) {
      const sp = st.spin;
      const p = Math.min(1, (now - sp.start) / sp.dur);
      const e = 1 - Math.pow(1 - p, 5);
      st.rot = sp.from + (sp.to - sp.from) * e;
      const k = Math.floor((-Math.PI / 2 - st.rot) / seg);
      if (st.lastK !== null && k !== st.lastK) {
        const omega = Math.abs((sp.to - sp.from) * 5 * Math.pow(1 - p, 4)) / (sp.dur / 1000);
        if (now - st.tickAt > 22) {
          st.tickAt = now;
          st.defl = -Math.min(0.26, 0.09 + omega * 0.007);
          wheelTick(Math.min(1, omega / 22));
        }
      }
      st.lastK = k;
      if (p >= 1) {
        const done = sp.done;
        st.rot = sp.to; st.win = sp.idx; st.spin = null; W.angle = st.rot;
        st.defl = -0.12;
        if (done) done();
      }
    } else if (st.defl) {
      st.defl *= Math.exp(-dt * 0.02);
      if (Math.abs(st.defl) < 0.0015) st.defl = 0;
    }
    draw(now);
    requestAnimationFrame(frame);
  }

  draw(st.t0);
  requestAnimationFrame(frame);

  return {
    spinTo(idx, done) {
      const from = st.rot;
      const local = (idx + 0.2 + Math.random() * 0.6) * seg;
      let to = -Math.PI / 2 - local;
      const turns = 7 + Math.floor(Math.random() * 2);
      const delta = ((to - from) % TAU + TAU) % TAU;
      to = from + turns * TAU + delta;
      st.win = -1;
      st.lastK = Math.floor((-Math.PI / 2 - st.rot) / seg);
      st.spin = { from, to, start: performance.now(), dur: 5400 + Math.random() * 600, idx, done };
    },
  };
}

function openWheel() {
  const tier = S.tier || "free";
  const vip = tier === "vip";
  openSheet((card, close) => {
    card.classList.add("wt-" + tier, "lw-sheet");
    card.append(el("div", "wheel-title", vip ? "عجلة الماسة" : "عجلة الحظ"));
    card.append(el("div", "small muted", vip ? "لفة مجانية كل يوم · VIP · جوائز ماسية" : "لفة مجانية كل يوم · اللفات يلي ما استعملتها بتتجمع"));

    const stage = el("div", "lw-stage lw-" + tier);
    stage.append(el("div", "lw-aura"));
    card.append(stage);

    const prizeEl = el("div", "lw-prize", "");
    card.append(prizeEl);

    const res = el("div", "wheel-res", W.spins > 0 ? "عندك " + W.spins + (W.spins > 1 ? " لفات" : " لفة") : "اللفة الجاية بعد " + wheelLeft());
    card.append(res);

    const btn = el("button", "btn primary", W.spins > 0 ? "لِف العجلة" : "اللفة الجاية بعد " + wheelLeft());
    btn.disabled = W.spins < 1;
    card.append(btn);

    const later = el("button", "btn", "سكّر");
    later.onclick = close;
    card.append(later);
    card.append(el("p", "small muted", "الجوائز ميزات وشكل بس — ولا وحدة بتضيف نقاط أو بتغيّر ترتيب المسابقة."));

    const prizes = W.prizes.length ? W.prizes : [{ key: "none", label: "حظ أوفر", w: 1 }];
    const view = wheelCanvasView(stage, tier, prizes);

    const tick = setInterval(() => {
      if (!document.body.contains(card)) { clearInterval(tick); return; }
      if (W.busy || W.spins > 0) return;
      res.textContent = "اللفة الجاية بعد " + wheelLeft();
      btn.textContent = "اللفة الجاية بعد " + wheelLeft();
    }, 1000);

    btn.onclick = async () => {
      if (W.busy || W.spins < 1) return;
      W.busy = true;
      btn.disabled = true;
      prizeEl.classList.remove("show");
      prizeEl.textContent = "";
      res.classList.remove("win");
      try {
        const d = await api.wheelSpin(tier);
        W.spins = Number(d.spins) || 0;
        W.next_at = Number(d.next_at) || 0;
        paintFab();
        let idx = prizes.findIndex((p) => p.key === d.prize.key);
        if (idx < 0) idx = 0;
        res.textContent = "العجلة عم تدور…";
        btn.textContent = "العجلة عم تدور…";
        view.spinTo(idx, () => {
          const won = d.prize.key !== "none";
          prizeEl.textContent = won ? "🎉 ربحت: " + d.prize.label : "حظ أوفر — جرّب اللفة الجاية";
          prizeEl.classList.add("show");
          res.textContent = W.spins > 0 ? "عندك " + W.spins + (W.spins > 1 ? " لفات" : " لفة") : "اللفة الجاية بعد " + wheelLeft();
          if (won) wheelBurstConfetti(tier);
          btn.textContent = W.spins > 0 ? "لِف مرة تانية (" + W.spins + ")" : "اللفة الجاية بعد " + wheelLeft();
          btn.disabled = W.spins < 1;
          W.busy = false;
        });
      } catch (e) {
        W.busy = false;
        btn.disabled = W.spins < 1;
        toast(errorText(e));
      }
    };
  });
}
fab.onclick = openWheel;

/* ---------- prize claims ---------- */
// The money cannot be sent without an address, so the player fills the wallet first.
function openClaimSheet(roundId, rank, done) {
  openSheet((card, close) => {
    card.append(el("div", "wheel-title", "طالب بجائزتك"));
    card.append(el("p", "muted", "مركزك " + rank + ". حط وين نبعتلك الجائزة، وبنرسلها بعد التحقق."));
    const wl = el("select", "claim-sel");
    wl.append(new Option("سيرياتل كاش", "syriatel"), new Option("شام كاش", "sham"));
    const fw = el("label", "field");
    fw.append(el("span", null, "المحفظة"), wl);
    const no = el("input");
    no.type = "tel";
    no.inputMode = "numeric";
    no.placeholder = "رقم المحفظة";
    no.style.direction = "ltr";
    const fn = el("label", "field");
    fn.append(el("span", null, "رقم المحفظة"), no);
    const hn = el("input");
    hn.type = "text";
    hn.maxLength = 40;
    hn.placeholder = "الاسم المسجل على المحفظة";
    const fh = el("label", "field");
    fh.append(el("span", null, "اسم صاحب المحفظة"), hn);
    card.append(fw, fn, fh);
    const send = el("button", "btn primary", "أرسل الطلب");
    const note = el("div", "small muted", "الطلب بيوصل للإدارة مع رقمك، وبس نسلمك الجائزة بيوصلك إشعار.");
    send.onclick = async () => {
      const digits = String(no.value || "").replace(/[^0-9]/g, "");
      if (digits.length < 6) return toast("اكتب رقم المحفظة صح.");
      if (String(hn.value || "").trim().length < 2) return toast("اكتب اسم صاحب المحفظة.");
      send.disabled = true;
      send.textContent = "عم نرسل…";
      try {
        const res = await api.claim(roundId, wl.value, digits, hn.value.trim());
        await loadClaims();
        close();
        toast(res.already ? "طلبك كان مرسل من قبل." : "وصل طلب جائزتك ✅");
        done();
      } catch (e) {
        send.disabled = false;
        send.textContent = "أرسل الطلب";
        toast(errorText(e));
      }
    };
    card.append(send, note);
  });
}

async function loadClaims() {
  try {
    const d = await api.claims();
    S.claims = Array.isArray(d.claims) ? d.claims : [];
  } catch (e) { /* offline: keep the last answer */ }
}

/* ---------- rules (القواعد): a small icon, the full page sits behind it ---------- */
const RULES = [
  {
    h: "شو هي زينغو؟",
    rows: [
      "مسابقة توقعات كرة قدم أسبوعية، للترفيه بس وللأعمار ١٨ سنة وأكثر.",
      "ما في وعد بربح مادي. الجوايز حافز للعبة، واللعب ممكن يكون بلا أي دفع.",
      "هدفك: تجمع أكبر عدد نقاط بجولة الأسبوع وتطلع من أول ٣.",
    ],
  },
  {
    h: "الفئات الثلاث",
    rows: [
      "FREE: مجانية ١٠٠٪ — أي حساب بيدخلها بلا ما يدفع ولا ليرة.",
      "PRO: للمشتركين. الدخول ٢٥٠ ليرة سورية عن كل لاعب بالجولة.",
      "VIP: للمشتركين، وفيها مزايا زيادة. الدخول ٢٥٠ ليرة سورية كمان.",
      "كل فئة إلها ترتيبها وجوايزها وأبطالها — ما بينخلطوا مع بعض.",
    ],
  },
  {
    h: "كيف توقع",
    rows: [
      "افتح المباراة من زر «فتح الخيارات» واختار توقعك، وينحفظ لحاله.",
      "الفائز: 1 (مضيف) · X (تعادل) · 2 (ضيف).",
      "هل يسجل الفريقين: YES أو NO.",
      "كومبو (FREE وPRO): الفائز + هل يسجل الفريقين سوا، باختيار واحد.",
      "PRO وVIP: عدد الركنيات وعدد البطاقات (أكثر أو أقل من الرقم المعلن).",
      "توقع مجموع أهداف الجولة كاملة — الأقرب للمجموع الحقيقي بياخد نقاط.",
      "VIP: نقاط ذكية — نقاط الفائز بتتغير حسب قوة الفريقين (١ لـ٦ نقاط).",
    ],
  },
  {
    h: "النقاط",
    rows: [
      "الفائز الصح: ٢ نقاط · يسجل الفريقين صح: ١ · كومبو صح: ٤.",
      "ركنيات صح: ١ · بطاقات صح: ١.",
      "النتيجة الدقيقة (PRO وVIP): ٥ نقاط بدل نقاط الفائز.",
      "مجموع الأهداف: ٣ نقاط لو دقيق، ٢ لو فرقت هدف، ١ لو فرقت هدفين.",
      "البوست بيضاعف نقاطك بهالمباراة ×2.",
      "التعادل بالترتيب بينحل بالاسم.",
    ],
  },
  {
    h: "القفل والوقت",
    rows: [
      "كل مباراة بتتقفل ٣٠ دقيقة قبل صافرتها — بعدها ما في تعديل ولا توقع جديد فيها.",
      "الجولة بتخلص بعد آخر مباراة بساعتين تقريباً، وبعدها بينزل الترتيب والجوايز.",
      "الجولة المفتوحة بتظهر بالصفحة الرئيسية مع وقت القفل.",
    ],
  },
  {
    h: "جوايز ختام الأسبوع",
    rows: [
      "FREE: الأول ٢٥ ألف ليرة سورية + اشتراك PRO لأسبوع · التاني ٢٥ ألف ليرة سورية · التالت اشتراك PRO.",
      "PRO: الأول ٤٠٪ من الجمع + VIP أسبوع · التاني ٢٥٪ · التالت ١٥٪. الجمع = ٢٥٠ × عدد اللاعبين.",
      "VIP: جوايز الدياموند بتتحدد قريباً.",
      "الجوايز بتظهر تحت الترتيب بكل فئة، وبتتحدث مع عدد اللاعبين.",
    ],
  },
  {
    h: "المباراة المضاعفة",
    rows: [
      "كل جولة فيها مباراة وحدة نقاطها ×2 — مو مضاعفة مالية، نقاط بس.",
      "بتنعلن قبل القفل بـ٦ ساعات، وبتظهر عليها علامة ⚡ بصفحة المباريات.",
      "اختيارها ثابت: أول مباراة بالجولة حسب موعد صافرتها.",
      "إذا الجولة انفتحت أقل من ٦ ساعات قبل القفل، ما إلها مباراة مضاعفة.",
    ],
  },
  {
    h: "توقعات الجمهور",
    rows: [
      "بعد ما تحفظ توقعك، بيطلعلك تحت المباراة نسبة اللاعبين يلي اختاروا كل نتيجة.",
      "قبل ما تحفظ توقعك النسب مخفية — توقعك بيضل خاص.",
      "عند قفل المباراة النسب بتتجمد وبتنعرض مع النتيجة.",
      "معلومة للاطلاع بس، ما بتعطي ولا نقطة زيادة.",
    ],
  },
  {
    h: "المُحلل",
    rows: [
      "بعد ما تحفظ توقعك، بتقدر تكتب سبب قصير للمباراة (٨٠ حرف كحد أقصى).",
      "الأسباب بتظهر للباقي بعد قفل المباراة، وكل لاعب بيصوت لسبب واحد.",
      "أعلى سبب تصويتاً بيظهر فوق بطاقة المباراة.",
      "صاحب أعلى سبب بالجولة بياخد شارة «المحلل» على بروفايله.",
    ],
  },
  {
    h: "الليغ الخاص والتحديات",
    rows: [
      "اعمل ليغ من صفحة الترتيب وبيطلعلك كود من ٦ حروف — ابعتو لأصحابك.",
      "كل واحد بيضم بالكود، وترتيب الليغ بين أعضائه بس.",
      "«تحدي صديق» على أي مباراة: اكتب اسم صاحبه، والنتيجة بتطلع بعد المباراة.",
      "إذا خسرت، زر «انتقم» بيعمل تحدي جديد على مباراة الجولة الجاية.",
    ],
  },
  {
    h: "السلاسل والشارات",
    rows: [
      "السلسلة = عدد الجولات المتتالية يلي فيها توقع صح واحد على الأقل، وبتنعرض بحسابك.",
      "أعلى نقاط بالأسبوع بتاخد شارة ⭐ «أفضل لاعب بالأسبوع».",
      "بطاقة الجولة: صورة جاهزة للمشاركة فيها أفضل توقع وأغرب توقع صح وأكبر مفاجأة.",
    ],
  },
  {
    h: "كيف تطالب بجائزتك",
    rows: [
      "لازم تكون من أول ٣ بجولة معتمدة (خلصت).",
      "اضغط «طالب بجائزتي» تحت كارت الجوايز بالترتيب.",
      "اختار المحفظة: سيرياتل كاش أو شام كاش، وحط رقم المحفظة والاسم المسجل عليها.",
      "الطلب بيوصل للإدارة مع رقمك — بنرسل الجائزة وبعدها بيوصلك إشعار «تم تسليم جائزتك».",
      "مطالبة وحدة بس لكل جولة، فاكتب الرقم صح قبل ما ترسل.",
    ],
  },
  {
    h: "عجلة الحظ",
    rows: [
      "لفة مجانية كل يوم، واللفات يلي ما استعملتها بتتجمع.",
      "جوايزها اشتراكات أيام أو تغيير الاسم أو «حظ أوفر».",
      "ولا جائزة من العجلة بتضيف نقاط أو بتغير ترتيب المسابقة.",
    ],
  },
  {
    h: "الاشتراك",
    rows: [
      "اشتراك PRO أو VIP بينفعّل من إدارة زينغو لمدة أسبوع (٧ أيام) من تاريخ المنح.",
      "لطلب الاشتراك راسل البوت @ZINGOCOMPETITIONBOT.",
      "الاشتراك بيفتح لك فئة PRO أو VIP، وإذا إنت أدمن بتفتح كل الفئات.",
    ],
  },
  {
    h: "حسابك والإشعارات",
    rows: [
      "حساب واحد لكل لاعب، والاسم لازم يكون محترم وواضح.",
      "تغيير الاسم مرة كل ٣٠ يوم.",
      "الجرس بيعرض إشعارات الجولات والاشتراكات والعجلة والمطالبات، وبيتحدث كل ٩٠ ثانية والتطبيق مفتوح.",
    ],
  },
  {
    h: "اللعب النظيف",
    rows: [
      "ممنوع عدة حسابات لنفس الشخص، أو محاولة تغيير النتائج.",
      "أي حساب مخالف ممكن تنشال توقعاته أو ينحظر بلا تعويض.",
      "القرار النهائي لإدارة زينغو، والجوايز بتتسلم بعد التحقق من الطلب.",
    ],
  },
];

function openRules() {
  openSheet((card, close) => {
    card.append(el("div", "wheel-title", "قواعد المسابقة"));
    card.append(el("div", "small muted", "كل شي عن اللعب والنقاط والجوايز بمكان واحد."));
    const body = el("div", "rules-body");
    for (const sec of RULES) {
      body.append(el("div", "rules-h", sec.h));
      const ul = el("ul", "rules-list");
      for (const t of sec.rows) ul.append(el("li", null, t));
      body.append(ul);
    }
    card.append(body);
    card.append(el("div", "small muted", "المسابقة ترفيهية ١٨+ — بلا وعد بربح مادي."));
    const ok = el("button", "btn primary", "تمام");
    ok.onclick = close;
    card.append(ok);
  });
}
$("#rules").onclick = openRules;

/* ---------- notifications bell (جرس التنبيهات) ---------- */
const NB = { items: [], unread: 0 };
const NOTIF_IC = { round: "🏆", sub: "⭐", wheel: "🎡" };
function ago(ts) {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - Number(ts || 0)));
  if (s < 60) return "هلق";
  const m = Math.floor(s / 60);
  if (m < 60) return "قبل " + m + " د";
  const h = Math.floor(m / 60);
  if (h < 24) return "قبل " + h + " س";
  return "قبل " + Math.floor(h / 24) + " ي";
}
function paintBell() {
  const b = $("#bell");
  const dot = b && b.querySelector(".bell-dot");
  if (!dot) return;
  if (NB.unread > 0) {
    dot.hidden = false;
    dot.textContent = NB.unread > 9 ? "9+" : String(NB.unread);
    if (NB._shown !== NB.unread) { NB._shown = NB.unread; motion.play(b, "shake"); }
  } else { dot.hidden = true; NB._shown = 0; }
}
async function loadNotifs() {
  try {
    const d = await api.notifications();
    NB.items = Array.isArray(d.items) ? d.items : [];
    NB.unread = Number(d.unread) || 0;
    paintBell();
  } catch (e) { /* offline: the last badge stays */ }
}
/* where a tap on each kind of notification takes the player */
const NOTIF_GO = {
  round: { tab: "ranking", focus: ".card.prizes" },
  claim: { tab: "ranking", focus: ".claim-btn" },
  overtake: { tab: "ranking" },
  league: { tab: "ranking" },
  sub: { tab: "me" },
  wheel: { tab: "me" },
  lock: { tab: "competitions" },
  double: { tab: "competitions" },
  duel: { tab: "competitions" },
};
async function switchTab(tab, focus) {
  if (tab === "champions") { tab = "ranking"; S.rankView = "champions"; }
  if (!tab) return;
  const prevTab = S.tab;
  const TAB_ORDER = { ranking: 0, challenge: 1, competitions: 2, matches: 3, me: 4 };
  const dir = (TAB_ORDER[tab] ?? 1) >= (TAB_ORDER[prevTab] ?? 1) ? 1 : -1;
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("on", x.dataset.tab === tab));
  if (tab !== prevTab) S.visit = (S.visit || 0) + 1;
  S.tab = tab;
  const activeTab = document.querySelector(".tab.on i.zi");
  if (activeTab && tab !== prevTab) motion.play(activeTab, "pop");
  const screen = $("#screen");
  if (screen && tab !== prevTab) {
    screen.style.setProperty("--tab-dir", String(dir));
    screen.classList.add("tab-switching");
  }
  // render immediately from cached/current data, refresh in the background
  render();
  // «التحدي» و«المباشر» بيدبّروا حالهن (بيانات التحدي من /api/challenge وبولّنغ خاص)
  const bg = (tab === "me")
    ? Promise.allSettled([
        api.settings().then((d) => { S.settings = d; }).catch(() => {}),
        api.duels().then((d) => { S.duels = d.duels || []; }).catch(() => {}),
      ]).then(() => { render(); })
    : (tab === "challenge" || tab === "live") ? Promise.resolve()
    : (tab === "matches") ? Promise.allSettled([loadTodayMatches(), loadLiveSubs()])
    : refresh(true);
  setTimeout(() => { if (screen) screen.classList.remove("tab-switching"); }, 160);
  if (focus) {
    const t = document.querySelector(focus);
    if (t) setTimeout(() => t.scrollIntoView({ block: "center", behavior: "smooth" }), 80);
  }
}
async function openNotif(n, close) {
  close();
  if (n.kind === "duel") { openDuelFromNotif(n); return; }
  const go = NOTIF_GO[n.kind] || { tab: "competitions" };
  await switchTab(go.tab, go.focus);
}
function openNotifs() {
  openSheet((card, close) => {
    card.append(el("div", "wheel-title", "الإشعارات"));
    if (!NB.items.length) {
      card.append(el("p", "muted", "ما في إشعارات هلق. أول ما يصير شي مهم بيطلع هون."));
    } else {
      const list = el("div", "notif-list");
      for (const n of NB.items) {
        const row = el("button", "notif-row" + (n.read ? "" : " new"));
        row.type = "button";
        row.append(el("span", "notif-ic", NOTIF_IC[n.kind] || "🔔"));
        const tx = el("span", "notif-tx");
        tx.append(el("span", "notif-t", n.title || "تنبيه"));
        if (n.body) tx.append(el("span", "notif-b", n.body));
        tx.append(el("span", "notif-at", ago(n.at)));
        row.append(tx);
        row.append(el("span", "notif-go", "‹"));
        row.onclick = () => openNotif(n, close);
        list.append(row);
      }
      card.append(list);
      card.append(el("div", "small muted notif-hint", "اضغط على أي إشعار لتفتح مكانه. اضغط برات البطاقة لسكّرها."));
    }
    const ok = el("button", "btn primary", "تم");
    ok.onclick = close;
    card.append(ok);
    if (NB.unread) {
      NB.unread = 0;
      NB.items.forEach((n) => { n.read = true; });
      paintBell();
      api.notifRead().catch(() => {});
    }
  });
}
$("#bell").onclick = openNotifs;
setInterval(() => { if (!document.hidden && S.me) loadNotifs(); }, 90000);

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
function avatarNode(p, size, badges) {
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
  // badges: small icons overlaid on the avatar (bottom-right)
  const bgs = (size >= 44 && badges && badges.length) ? badges : [];
  if (bgs.length) {
    const row = el("div", "av-badges");
    bgs.slice(0, 3).forEach((b) => {
      const ic = el("span", "av-badge", b.icon || "★");
      row.append(ic);
    });
    wrap.append(row);
  }
  return wrap;
}

const PC_LAUREL = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 90" fill="none" stroke="#ffd86b" stroke-width="2" stroke-linecap="round"><path d="M20 88C6 74 2 52 8 30c3-11 8-19 14-24"/><path d="M12 62c7-2 11-7 12-13M10 44c7-1 12-5 15-11M11 26c6 0 11-3 15-8"/></svg>');

// small moving bits on the card: snow for FREE, gold dust for PRO, sparkles for VIP
function cardParticles(card, tier) {
  const kind = tier === "vip" ? "spark" : tier === "pro" ? "dust" : "snow";
  const n = tier === "vip" ? 11 : tier === "pro" ? 10 : 8;
  for (let i = 0; i < n; i++) {
    const d = el("span", "pc-p");
    const size = kind === "spark" ? 3 + Math.random() * 2.5 : 1.6 + Math.random() * 2;
    d.style.width = d.style.height = size.toFixed(1) + "px";
    d.style.left = (4 + Math.random() * 92).toFixed(1) + "%";
    d.style.top = (kind === "dust" ? 58 + Math.random() * 30 : 8 + Math.random() * 30).toFixed(1) + "%";
    d.style.background = kind === "dust" ? "#ffd86b" : "#eaf6ff";
    d.style.boxShadow = "0 0 " + Math.round(4 + size * 2) + "px " + (kind === "dust" ? "#ffcf6b" : "#bfe3ff");
    d.style.animation =
      (kind === "snow" ? "pcFall" : kind === "dust" ? "pcRise" : "pcTwinkle") + " " +
      (2.6 + Math.random() * 3).toFixed(2) + "s " + (kind === "spark" ? "ease-in-out" : "linear") + " " +
      (Math.random() * 4).toFixed(2) + "s infinite";
    card.append(d);
  }
}

function nameFxClass(lvl, tier) {
  if (tier === "vip" || lvl >= 30) return "nf-cosmic";
  if (lvl >= 20) return "nf-rainbow";
  if (tier === "pro" || lvl >= 10) return "nf-shine";
  return "nf-glow";
}

function renderMe(screen) {
  const me = S.me || {};
  const p = me.player || {};
  const crest = crestUrl(p);
  const t = me.titles || { titles: 0, podiums: 0, played: 0 };
  const lvl = (me.level && me.level.level) || 1;
  const xp = (me.level && me.level.xp) || 0;
  const prog = Math.round((((me.level && me.level.progress) || 0) * 100));

  // player card: avatar in the middle of a designed cover, and the look follows the player's tier
  const myAcc = me.access || {};
  const tier = myAcc.vip ? "vip" : myAcc.pro ? "pro" : "free";
  const skinId = cardSkinSelected(lvl);
  const card = el("div", "pcard t-" + tier + (skinId && skinId !== "sk-classic" ? " " + skinId : ""));
  card.append(el("span", "pc-inlay"));

  const cover = el("div", "pc-cover");
  if (tier === "vip") cover.append(el("span", "pc-facets"));
  cover.append(el("span", "pc-rays"), el("span", "pc-glow"));
  if (crest) {
    const wm = el("img", "pc-wm");
    wm.src = crest;
    wm.alt = "";
    cover.append(wm);
  }
  cover.append(el("div", "pc-brand", tier === "vip" ? "◆ ZINGO PLAYER ◆" : "ZINGO PLAYER"));
  cover.append(el("div", "pc-orn", tier === "vip" ? "VIP · DIAMOND" : tier === "pro" ? "◆ PRO ◆" : "◆ FREE ◆"));
  cover.append(el("span", "pc-coverline"));
  card.append(cover);
  if (tier === "pro") {
    ["r", "l"].forEach((s) => {
      const im = el("img", "pc-laurel " + s);
      im.src = PC_LAUREL;
      im.alt = "";
      card.append(im);
    });
  }

  const hero = el("div", "pc-hero");
  const avBox = el("div", "pc-av");
  // keep the framed avatar the same overall size on every level: the picture is the frame's hole
  const avFrame = frameFor(levelOf(p), p && p.lframe);
  avBox.append(avatarNode(p, Math.round(96 * (avFrame ? avFrame.hole : 0.6)), badgeSelected(me) ? [badgeSelected(me)] : []));
  avBox.classList.add("has-badges");
  avBox.append(el("span", "pc-lvl", String(lvl)));
  const editBtn = el("button", "pc-edit", "✏️");
  editBtn.type = "button";
  editBtn.title = "تعديل الملف";
  editBtn.onclick = () => openEditProfile();
  avBox.append(editBtn);
  hero.append(avBox);
  const nameFx = nameFxClass(lvl, tier);
  hero.append(el("div", "pc-name" + (nameFx ? " " + nameFx : ""), p.name || "بلا اسم"));
  // title (selected)
  const curTitle = TITLES.find((t) => t.id === titleSelected(lvl));
  if (curTitle) hero.append(el("div", "pc-title", curTitle.name));
  // badge (selected, single)
  const selB = badgeSelected(me);
  if (selB) {
    const brow = el("div", "pc-badges");
    brow.append(el("span", "pc-badge", selB.icon));
    hero.append(brow);
  }

  const rk = el("div", "pc-rank");
  rk.append(el("span", "pc-chip", prog >= 100 ? "أقصى مستوى" : "المستوى " + lvl));
  if (me.rank && typeof me.rank === "object") {
    rk.append(el("b", null, (me.rank.name || me.rank.tier) + (me.rank.division ? " " + me.rank.division : "")));
    rk.append(el("bdi", "rp", (me.rank.rp || 0) + " RP"));
  } else if (me.rank) {
    rk.append(el("b", null, String(me.rank)));
  } else {
    rk.append(el("span", null, "لسا بلا رتبة — توقّع واربح نقاط"));
  }
  hero.append(rk);
  card.append(hero);

  const xw = el("div", "pc-xp");
  const xb = el("div", "xp-bar");
  const xf = el("i");
  xf.style.width = Math.max(0, Math.min(100, prog)) + "%";
  xb.append(xf);
  // numbers stay left-to-right inside the Arabic sentence
  const xpTxt = el("div", "xp-txt");
  xpTxt.append(el("bdi", null, xp.toLocaleString("en-US") + " XP"), " · ", el("bdi", null, prog + "%"));
  xpTxt.append(prog >= 100 ? " · وصلت لآخر مستوى" : " · للمستوى ");
  if (prog < 100) xpTxt.append(el("bdi", null, String(lvl + 1)));
  xw.append(xb, xpTxt);
  card.append(xw);

  const stats = el("div", "pc-stats");
  [["ألقاب", t.titles], ["منصة", t.podiums], ["جولات", t.played]].forEach(([k, v]) => {
    const b = el("div", "st");
    b.append(el("b", null, String(v)));
    b.append(el("span", null, k));
    stats.append(b);
  });
  card.append(stats);
  card.append(el("div", "pc-foot", "ZINGO COMPETITION"));
  cardParticles(card, tier);
  card.append(el("span", "pc-shine"));
  screen.append(card);

  // streak, weekly badge and the analyst badge
  const gl = el("div", "card glow-row");
  const st = el("div", "streak");
  st.append(el("span", "st-ic", "🔥"));
  st.append(el("b", null, String(me.streak || 0)));
  st.append(el("span", null, "جولة متتالية فيها توقع صح"));
  gl.append(st);
  const bd = (me.badges || []);
  if (bd.includes("week")) gl.append(el("span", "badge-chip", "⭐ أفضل لاعب بالأسبوع"));
  if (bd.includes("analyst")) gl.append(el("span", "badge-chip", "🎙 المحلل"));
  screen.append(gl);

  const actRow = el("div", "me-actions");
  const duelsBtn = el("button", "btn", "⚔️ تحديات الأصحاب");
  duelsBtn.onclick = () => openSheet((card, close) => { card.append(duelsCard()); });
  const notifBtn = el("button", "btn", "🔔 الإشعارات");
  notifBtn.onclick = () => openSheet((card, close) => { card.append(settingsCard()); });
  actRow.append(duelsBtn, notifBtn);
  screen.append(actRow);

  // edit profile moved into pencil sheet (openEditProfile)

  // themes selector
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

/* PRO -> VIP: direct switch (legacy cinematic removed) */
async function vipCinematic(to) {
  try { document.documentElement.dataset.tier = to; } catch (e) {}
  S.tier = to;
  syncTierSwitch(tierState());
  await refresh(true);
  loadWheel();
  render();
  cineBusy = false;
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
  // legacy warp removed: direct switch, no animation
  try { document.documentElement.dataset.tier = to; } catch (e) {}
  S.tier = to;
  syncTierSwitch(tierState());
  await refresh(true);
  loadWheel();
  render();
  return null;
}

async function enterWorld(to) {
  if (cineBusy) { S.tier = to; render(); await refresh(true); return; }
  const from = S.tier;
  if (from === to) { try { document.documentElement.dataset.tier = to; } catch (e) {} S.tier = to; render(); await refresh(true); loadWheel(); return; }
  // No legacy warp video / world-warp transition: switch directly. The tier card
  // transition (spin -> impact -> burst) is the only celebration now.
  try { window.__zingoTierTransitionEnter = true; } catch (e) { /* ignore */ }
  try { document.documentElement.dataset.tier = to; } catch (e) {}
  S.tier = to;
  syncTierSwitch(tierState());
  await refresh(true);
  try { window.__zingoTierTransitionEnter = false; } catch (e) { /* ignore */ }
  render();
  loadWheel();
}

/* ---------- admin: the gear shows only for the admin account or after the password ---------- */
function adminReady() {
  return !!(access().admin || adminPass.get());
}
// The gear is visible to everyone; only the admin password (or the admin Telegram account)
// gets past it, so nobody else ever sees the panel.
function syncAdminBtn() {
  // admin button is hidden; entry is via the ZINGO logo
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
const zl = document.getElementById("zingo-logo");
if (zl) zl.onclick = () => {
  if (adminReady()) return openAdminScreen({ toast });
  adminGate();
};

/* ---------- events ---------- */
/* tier switcher: compact trigger + fanned playing cards (see tier-switch.js) */
initTierSwitch({
  toast,
  getState: () => tierState(),
  onLocked: (t) => showSubscribe(t),
  onEnter: async (to) => {
    S.round = null;
    S.ranking = null;
    S.totalGuess = "";
    await enterWorld(to);
    syncTierSwitch(tierState());
  },
  onExpire: async () => {
    // PRO / VIP just expired: dissolve back to FREE and refresh the FREE data
    S.tier = "free"; S.round = null; S.ranking = null; S.totalGuess = "";
    try { document.documentElement.dataset.tier = "free"; } catch (e) {}
    syncTierSwitch(tierState());
    await refresh(true);
  },
});
document.querySelectorAll(".tab").forEach((b) => {
  b.onclick = () => switchTab(b.dataset.tab);
});
$("#refresh").onclick = () => { motion.play($("#refresh"), "spin"); refresh(false); };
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
    // min = oldest version still accepted: below it the update is required, not optional
    const must = Number(v.min) > Number(BUILD_INFO.code);
    let skip = 0;
    try { skip = Number(localStorage.getItem("zingo.skipUpdate") || 0); } catch (e) {}
    if (!must && skip >= Number(v.code)) return;
    const mb = Number(v.size_mb) || (Number(v.size) ? Math.round(Number(v.size) / 1048576) : 0);
    const size = mb ? mb + " ميغا" : "حجم صغير";
    const bar = el("div", "upd");
    bar.id = "upd";
    const txt = el("div", "upd-t");
    txt.append(el("strong", null, must ? "تحديث مطلوب — لازم تحدّث التطبيق" : "في تحديث جديد للتطبيق"));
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
    bar.append(txt, go, ...(must ? [] : [x]));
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
  if (!document.hidden) { checkUpdate(); checkAccess(false); }
});
// an open app can outlive a subscription: re-read access once a minute
setInterval(function () { if (!document.hidden && S.me) checkAccess(false); }, 60000);
