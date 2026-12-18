/* ZINGO standalone app — API layer.
   Same Cloudflare Worker + D1 as the Telegram Mini App, but the account lives on the device:
   POST /api/auth/device issues a signed session token (X-Session-Token), no Telegram needed. */
export const API_BASE = "https://patient-frost-753bzingo-pro.leithhasan1999.workers.dev";
const TOKEN_KEY = "zingo.token";
const CACHE_PREFIX = "zingo.cache:";

export class ApiError extends Error {
  constructor(code, status, detail) {
    super(code || "error");
    this.code = code || "error";
    this.status = status || 0;
    this.detail = detail || "";
  }
}

export const store = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(CACHE_PREFIX + key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ at: Date.now(), data: value }));
    } catch {
      /* storage full or disabled: the app still works online */
    }
  },
  token() {
    try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; }
  },
  saveToken(t) {
    try { localStorage.setItem(TOKEN_KEY, t); } catch { /* noop */ }
    if (t) remember(t);
  },
};

const ACCOUNTS_KEY = "zingo.accounts";
const idOf = (t) => { const i = String(t || "").lastIndexOf("."); return i > 0 ? t.slice(0, i) : ""; };

/** Remembers every account token seen on this device, so switching back stays possible. */
export function remember(t) {
  const id = idOf(t);
  if (!id) return;
  try {
    const raw = localStorage.getItem(ACCOUNTS_KEY);
    const map = raw ? JSON.parse(raw) : {};
    map[id] = t;
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(map));
  } catch { /* storage full or disabled */ }
}

/** The accounts saved here, newest first, without the one in use. */
export function otherAccounts() {
  try {
    const map = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || "{}");
    const cur = storedId();
    return Object.keys(map).filter((id) => id && id !== cur).map((id) => ({ id, token: map[id] }));
  } catch {
    return [];
  }
}

/** Switches to another account saved on this device. */
export function useAccount(token) {
  if (!idOf(token)) throw new ApiError("bad_recovery_code", 0);
  store.saveToken(token);
  sessionPromise = null;
  return idOf(token);
}

let sessionPromise = null;

/** The account id inside the saved session token ("web:<uuid>.signature"). */
export function storedId() {
  const t = store.token();
  const i = t.lastIndexOf(".");
  return i > 0 ? t.slice(0, i) : "";
}

/** Restores a saved account on this device (new phone / after a reinstall). */
export async function adoptToken(raw) {
  const t = String(raw || "").trim();
  const i = t.lastIndexOf(".");
  const id = i > 0 ? t.slice(0, i) : "";
  if (!id || !/^(?:[0-9]{3,20}|web:[A-Za-z0-9-]{8,64})$/.test(id)) throw new ApiError("bad_recovery_code", 0);
  let res = null;
  try {
    res = await fetch(API_BASE + "/api/auth/device", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: t }),
    }).then((r) => r.json());
  } catch {
    throw new ApiError("offline", 0);
  }
  if (!res || !res.ok || res.id !== id || !res.token) throw new ApiError("bad_recovery_code", 0);
  store.saveToken(t);
  sessionPromise = null;
  return id;
}

/** Creates (or resumes) the standalone account and keeps its token on the device. */
export function session() {
  if (sessionPromise) return sessionPromise;
  sessionPromise = (async () => {
    const token = store.token();
    const res = await fetch(API_BASE + "/api/auth/device", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(token ? { token } : {}),
    }).then((r) => r.json());
    if (!res || !res.ok || !res.token) throw new ApiError("session_failed", 0);
    store.saveToken(res.token);
    return res;
  })().catch((e) => {
    sessionPromise = null;
    throw e;
  });
  return sessionPromise;
}

async function request(path, { method = "GET", body, pass } = {}) {
  await session();
  const headers = { "X-Session-Token": store.token() };
  if (pass) headers["X-Admin-Pass"] = pass;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new ApiError("offline", 0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.ok === false) {
    // an expired or unknown session is simply renewed once
    if (res.status === 401 && !path.startsWith("/api/auth/")) {
      store.saveToken("");
      sessionPromise = null;
      await session();
      return request(path, { method, body, pass });
    }
    throw new ApiError((data && data.error) || "http_" + res.status, res.status, (data && data.detail) || "");
  }
  return data;
}

async function publicPost(path, body) {
  let res;
  try {
    res = await fetch(API_BASE + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
  } catch {
    throw new ApiError("offline", 0);
  }
  const data = await res.json().catch(() => null);
  if (!data) throw new ApiError("http_" + res.status, res.status);
  if (!res.ok || data.ok === false) throw new ApiError(data.error || "http_" + res.status, res.status);
  return data;
}

/** Asks the Worker to send a 6-digit code to the Telegram account of this phone. */
export const phoneStart = (phone) => publicPost("/api/auth/phone/start", { phone });

/** Signs in to the Telegram account behind the number and keeps its session here. */
export async function phoneLogin(phone, code) {
  const res = await publicPost("/api/auth/phone/check", { phone, code });
  if (!res.token || !idOf(res.token)) throw new ApiError("session_failed", 0);
  store.saveToken(res.token);
  sessionPromise = null;
  return res;
}

export const api = {
  me: () => request("/api/me"),
  poll: (opt) => request("/api/poll", { method: "POST", body: { opt } }),
  round: (tier, id) => request("/api/round?tier=" + encodeURIComponent(tier) + (id ? "&id=" + id : "")),
  predict: (body) => request("/api/predict", { method: "POST", body }),
  total: (roundId, guess) => request("/api/total", { method: "POST", body: { round_id: roundId, guess } }),
  ranking: (tier) => request("/api/ranking?tier=" + encodeURIComponent(tier)),
  champions: (limit = 8, tier) => request("/api/champions?limit=" + limit + (tier ? "&tier=" + encodeURIComponent(tier) : "")),
  wheel: (tier) => request("/api/wheel?tier=" + encodeURIComponent(tier || "free")),
  notifications: () => request("/api/notifications"),
  notifRead: () => request("/api/notifications/read", { method: "POST", body: {} }),
  wheelSpin: (tier) => request("/api/wheel/spin", { method: "POST", body: { tier: tier || "free" } }),
  claims: () => request("/api/claims"),
  claim: (roundId, wallet, walletNo, holder) => request("/api/claims/request", { method: "POST", body: { round_id: roundId, wallet, wallet_no: walletNo, holder } }),
  subMine: () => request("/api/sub/mine"),
  subStart: (tier, wallet) => request("/api/sub/start", { method: "POST", body: { tier, wallet } }),
  subConfirm: (id, txn) => request("/api/sub/confirm", { method: "POST", body: { id, txn } }),
  consent: (version) => request("/api/consent", { method: "POST", body: { version } }),
  settings: () => request("/api/settings"),
  saveSettings: (prefs) => request("/api/settings", { method: "POST", body: { prefs } }),
  reasons: (matchId) => request("/api/reasons?match_id=" + matchId),
  saveReason: (matchId, txt) => request("/api/reasons", { method: "POST", body: { match_id: matchId, txt } }),
  voteReason: (matchId, tg) => request("/api/reasons/vote", { method: "POST", body: { match_id: matchId, tg } }),
  leagues: () => request("/api/league"),
  createLeague: (name) => request("/api/league", { method: "POST", body: { name } }),
  joinLeague: (code) => request("/api/league/join", { method: "POST", body: { code } }),
  duels: () => request("/api/duel"),
  duel: (matchId, name) => request("/api/duel", { method: "POST", body: { match_id: matchId, name } }),
  revenge: (id) => request("/api/duel/revenge", { method: "POST", body: { id } }),
  // friend challenge (تحدي الصديق): one real match, 11 picks each, captain ×2
  challengeOptions: () => request("/api/challenge/options"),
  challengeList: () => request("/api/challenge/list"),
  challengeState: (id) => request("/api/challenge/state?id=" + encodeURIComponent(id)),
  challengeCreate: (matchId, src) => request("/api/challenge/create", { method: "POST", body: { match_id: Number(matchId), src: src || "match" } }),
  challengeJoin: (code) => request("/api/challenge/join", { method: "POST", body: { code } }),
  challengePick: (challengeId, playerId) => request("/api/challenge/pick", { method: "POST", body: { challenge_id: Number(challengeId), player_id: playerId } }),
  challengeCaptain: (challengeId, playerId) => request("/api/challenge/captain", { method: "POST", body: { challenge_id: Number(challengeId), player_id: playerId } }),
  challengeLock: (challengeId) => request("/api/challenge/lock", { method: "POST", body: { challenge_id: Number(challengeId) } }),
  challengeAbandon: (challengeId) => request("/api/challenge/abandon", { method: "POST", body: { challenge_id: Number(challengeId) } }),
  story: (tier) => request("/api/story?tier=" + encodeURIComponent(tier)),
  forms: (tier) => request("/api/forms?tier=" + encodeURIComponent(tier)),
  profile: (body) => request("/api/profile", { method: "POST", body }),
  player: (key) => request("/api/player?key=" + encodeURIComponent(key)),
  liveList: () => request("/live/list"),
  liveMatch: (id) => request("/live/" + encodeURIComponent(id)),
  todayMatches: () => request("/live/today"),
  liveSubs: () => request("/api/live/subs"),
  liveSubscribe: (type, id, events) => request("/api/live/subscribe", { method: "POST", body: { type, id, events } }),
  liveUnsubscribe: (type, id) => request("/api/live/unsubscribe", { method: "POST", body: { type, id } }),
  pushRegister: (token, platform = "android") => request("/api/push/register", { method: "POST", body: { token, platform } }),
  pushUnregister: (token) => request("/api/push/unregister", { method: "POST", body: { token } }),
  admin: {
    rounds: (pass) => request("/api/admin/rounds", { pass }),
    fixtures: (from, to, pass) => request("/api/admin/fixtures?from=" + from + "&to=" + to, { pass }),
    results: (roundId, pass) => request("/api/admin/results?round_id=" + roundId, { pass }),
    players: (q, pass) => request("/api/admin/players?q=" + encodeURIComponent(q || ""), { pass }),
    round: (body, pass) => request("/api/admin/round", { method: "POST", body, pass }),
    addMatch: (body, pass) => request("/api/admin/match/add", { method: "POST", body, pass }),
    result: (body, pass) => request("/api/admin/result", { method: "POST", body, pass }),
    settle: (body, pass) => request("/api/admin/settle", { method: "POST", body, pass }),
    grant: (body, pass) => request("/api/admin/grant", { method: "POST", body, pass }),
    deleteRound: (roundId, pass) => request("/api/admin/round/delete", { method: "POST", body: { round_id: roundId }, pass }),
    reset: (pass) => request("/api/admin/reset", { method: "POST", pass }),
    claims: (pass) => request("/api/admin/claims", { pass }),
    claimDone: (id, pass) => request("/api/admin/claims", { method: "POST", body: { id }, pass }),
    subReqs: (pass) => request("/api/admin/subreqs", { pass }),
    subReqAction: (body, pass) => request("/api/admin/subreqs", { method: "POST", body, pass }),
    payWallets: (pass) => request("/api/admin/paywallets", { pass }),
    savePayWallets: (body, pass) => request("/api/admin/paywallets", { method: "POST", body, pass }),
  },
};

/* The admin password is typed once on this device and only ever sent to the Worker. */
const PASS_KEY = "zingo.adminPass";
export const adminPass = {
  get() { try { return localStorage.getItem(PASS_KEY) || ""; } catch { return ""; } },
  set(v) { try { v ? localStorage.setItem(PASS_KEY, v) : localStorage.removeItem(PASS_KEY); } catch { /* storage disabled */ } },
};

/** Loads from the network and mirrors the last good answer on the device. */
export async function load(key, fetcher) {
  try {
    const data = await fetcher();
    store.set(key, data);
    return { data, stale: false, at: Date.now() };
  } catch (e) {
    const cached = store.get(key);
    if (cached && cached.data) return { data: cached.data, stale: true, at: cached.at, error: e };
    throw e;
  }
}

export const ERRORS = {
  offline: "ما في إنترنت — عم نعرض آخر بيانات محفوظة.",
  subscription_required: "هاد القسم بدو اشتراك PRO أو VIP.",
  profile_required: "كمّل اسمك من «حسابي» أول.",
  bad_recovery_code: "رمز الاستعادة غير صحيح.",
  bad_txn: "رقم العملية قصير أو غير صحيح.",
  bad_wallet: "اختار طريقة دفع صحيحة.",
  already_closed: "هاد الطلب مقفول، ابدأ طلب جديد.",
  bad_phone: "رقم الهاتف غير صحيح — اكتبه كامل (مثال: 0930123456).",
  too_soon: "بعتنا كود قبل شوي — استنى ثواني وجرّب.",
  too_many_attempts: "جرّبت الكود كتير مرات — اطلب كود جديد.",
  code_expired: "خلص وقت الكود (١٠ دقايق) — اطلب كود جديد.",
  bad_code: "الكود غير صحيح.",
  no_telegram_account: "هالرقم مش مربوط بتلغرام — افتح البوت وشارك رقمك مرة واحدة، وبعدها جرّب.",
  no_fixtures: "ما في مباريات بهالتواريخ — جرّب توسّع المدى.",
  admin_pass_unset: "لازم تحدد كلمة سر الإدارة بالـWorker (ADMIN_PASS).",
  round_locked: "قفل الوقت — ما عاد ينفع التوقع.",
  has_picks: "ما بتنحذف الجولة — فيها توقعات لاعبين.",
  empty_pick: "اختَر توقع واحد على الأقل.",
  boost_used: "استعملت البوست بهالجولة.",
  name_taken: "الاسم محجوز، جرّب اسم تاني.",
  name_locked: "غيّرت اسمك قريب — بتقدر تغيّره بعد فترة.",
  name_forbidden: "هالاسم غير مسموح.",
  name_too_short: "الاسم قصير كتير (٣ أحرف ع الأقل).",
  name_too_long: "الاسم طويل كتير (١٦ حرف كحد أقصى).",
  consent_required: "لازم توافق على الشروط أول.",
  no_spins: "ما عندك لفات هلق — بتوصلك لفة جديدة بكرا، واللفات بتتجمع إذا ما استعملتها.",
  vip_only: "هالخيار لـ VIP بس.",
  pro_only: "هالخيار لـ PRO أو VIP.",
  challenge_not_found: "ما لقينا هالتحدي.",
  own_challenge: "هاد التحدي إلك — ابعث الكود لصاحبك.",
  challenge_full: "التحدي صار فيه لاعبين.",
  not_your_turn: "دور الخصم هلق — استنى شوي.",
  wrong_position: "لازم تختار لاعب بالمركز المطلوب.",
  player_taken: "هاد اللاعب انختار — جرّب غيره.",
  not_started: "التحدي لسا ما بلّش.",
  challenge_closed: "التحدي مقفول.",
  challenge_started: "التحدي بلّش — ما بينلغى.",
  captain_required: "اختَر الكابتن أول.",
  picks_incomplete: "لازم تكمّل الـ11 اختيار.",
  not_in_squad: "هاد اللاعب مو بتشكيلتك.",
  match_closed: "هالمباراة ما بتقبل تحدي جديد.",
  match_started: "بلّشت المباراة — جرّب مباراة تانية.",
  already_complete: "اختياراتك كاملة.",
  not_starting: "هاد اللاعب مو بالأساسيين.",
  try_again: "صار تعارض بالكود — جرّب مرة تانية.",
  lineups_unavailable: "تشكيلة هالمباراة لسا مو متوفرة — جرّب مباراة تانية.",
  forbidden: "ما عندك صلاحية لهالتحدي.",
  round_closed: "الجولة مقفولة — ما عاد ينضاف عليها مباريات.",
  bad_match: "بيانات المباراة ناقصة (الفريقين والوقت).",
};
export const errorText = (e) => (e && e.detail) || ERRORS[e && e.code] || "صار خطأ، جرّب كمان مرة.";
