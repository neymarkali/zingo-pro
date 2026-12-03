// ZINGO API (rebuild). Cloudflare Worker + D1. Static design is served from ./public.
// Tiers: free | pro | vip. Points follow the agreed rules (see POINTS / settle()).
import { CHALLENGE_SCHEMA, handleChallenge } from "./challenges.js";
import { syncFixtures, diagnoseLineups } from "./highlightly.js";

const POINTS = { wdl: 2, btts: 1, cor: 1, car: 1, ex: 5, combo: 4 };
const TOTAL_POINTS = [3, 2, 1]; // exact, off by 1, off by 2
const NAME_COOLDOWN_DAYS = 30;
const TIERS = ["free", "pro", "vip"];
const EMBLEM_COUNT = 24;
const FRAMES = ["admin_crown", "free_blue", "free_dots", "free_green", "free_aurora", "bronze", "silver", "gold", "carbon", "ruby", "rope", "crystal", "crown", "star", "emerald", "halo", "kasi"];

// ---------- rules (mirrors zingo-rules.mjs) ----------
const XP = { save: 5, result1x2: 20, extraOption: 10, exact: 50, achievement: 100, weekly: 30 };
const MAX_LEVEL = 30;
const ACHIEVEMENTS = {
  first:     { name: "أول توقع", goal: 1, need: (s) => s.predictions >= 1, value: (s) => s.predictions },
  correct10: { name: "10 توقعات صحيحة", goal: 10, need: (s) => s.correct >= 10, value: (s) => s.correct },
  streak7:   { name: "سلسلة 7 فوز", goal: 7, need: (s) => s.bestStreak >= 7, value: (s) => s.bestStreak },
  fullWeek:  { name: "أسبوع كامل", goal: 1, need: (s) => s.fullWeekDone, value: (s) => (s.fullWeekDone ? 1 : 0) },
  rank1x2:   { name: "المركز الأول مرتين", goal: 2, need: (s) => s.rank1Count >= 2, value: (s) => s.rank1Count },
  exact3:    { name: "نتيجة دقيقة", goal: 3, need: (s) => s.exact >= 3, value: (s) => s.exact },
  weeks10:   { name: "10 أسابيع", goal: 10, need: (s) => s.consecutiveWeeks >= 10, value: (s) => s.consecutiveWeeks },
  legend:    { name: "أسطورة زينغو", goal: 3, need: (s) => s.rank1Count >= 3 || (s.points >= 500 && s.top5Count >= 4), value: (s) => s.rank1Count },
};
// frame id -> tier needed to have ever subscribed, and the achievement that unlocks it
const FRAME_RULES = {
  // FREE: unlocked by level only, open to everyone (no subscription needed)
  admin_crown: { tier: "admin", level: 0 }, // admins only, never shown or granted to players
  free_blue:  { tier: "free", level: 2 },
  free_dots:  { tier: "free", level: 4 },
  free_green: { tier: "free", level: 6 },
  free_aurora: { tier: "free", level: 29 },
  // PRO: unlocked by an achievement, or by reaching a level. Needs a PRO subscription ever.
  bronze:  { tier: "pro", achievement: "first" },
  silver:  { tier: "pro", achievement: "correct10" },
  gold:    { tier: "pro", achievement: "rank1x2" },
  carbon:  { tier: "pro", level: 5 },
  ruby:    { tier: "pro", level: 10 },
  rope:    { tier: "pro", level: 15 },
  // VIP: same rule, needs a VIP subscription ever.
  crystal: { tier: "vip", achievement: "exact3" },
  crown:   { tier: "vip", achievement: "streak7" },
  star:    { tier: "vip", level: 20 },
  emerald: { tier: "vip", level: 25 },
  halo:    { tier: "vip", level: 30 },
  kasi:    { tier: "vip", achievement: "legend" },
};

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS z_consent (tg TEXT PRIMARY KEY, version TEXT NOT NULL, accepted_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS z_xp (tg TEXT PRIMARY KEY, xp INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS z_ach (tg TEXT NOT NULL, ach TEXT NOT NULL, unlocked_at INTEGER, PRIMARY KEY (tg, ach))`,
  `CREATE TABLE IF NOT EXISTS z_players (
    tg TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
    name_changed_at INTEGER NOT NULL, emblem INTEGER NOT NULL DEFAULT 0,
    frame TEXT, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS z_subs (
    tg TEXT NOT NULL, tier TEXT NOT NULL, ends_at INTEGER NOT NULL, PRIMARY KEY (tg, tier))`,
  `CREATE TABLE IF NOT EXISTS z_awards (
    tg TEXT NOT NULL, frame TEXT NOT NULL, round_id INTEGER, PRIMARY KEY (tg, frame))`,
  `CREATE TABLE IF NOT EXISTS z_rounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT, tier TEXT NOT NULL, title TEXT NOT NULL,
    lock_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', total_goals INTEGER)`,
  `CREATE TABLE IF NOT EXISTS z_matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT, round_id INTEGER NOT NULL, home TEXT NOT NULL,
    away TEXT NOT NULL, kickoff INTEGER NOT NULL, cor_line REAL, car_line REAL,
    ph REAL, pd REAL, pa REAL, hg INTEGER, ag INTEGER, corners INTEGER, cards INTEGER)`,
  `CREATE TABLE IF NOT EXISTS z_picks (
    tg TEXT NOT NULL, match_id INTEGER NOT NULL, round_id INTEGER NOT NULL,
    wdl TEXT, btts TEXT, cor TEXT, car TEXT, dc TEXT, combo TEXT, ex_h INTEGER, ex_a INTEGER,
    boost INTEGER NOT NULL DEFAULT 0, saved_at INTEGER NOT NULL, points INTEGER,
    PRIMARY KEY (tg, match_id))`,
  `CREATE TABLE IF NOT EXISTS z_totals (
    tg TEXT NOT NULL, round_id INTEGER NOT NULL, guess INTEGER NOT NULL,
    saved_at INTEGER NOT NULL, points INTEGER, PRIMARY KEY (tg, round_id))`,
  `CREATE INDEX IF NOT EXISTS z_picks_round ON z_picks(round_id, tg)`,
  ...CHALLENGE_SCHEMA,
];

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
  try { await env.DB.prepare("ALTER TABLE z_matches ADD COLUMN ext_id INTEGER").run(); } catch (e) { /* column already exists */ }
  try { await env.DB.prepare("ALTER TABLE z_matches ADD COLUMN scored INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { /* column already exists */ }
  try { await env.DB.prepare("ALTER TABLE z_matches ADD COLUMN home_crest TEXT").run(); } catch (e) { /* column already exists */ }
  try { await env.DB.prepare("ALTER TABLE z_matches ADD COLUMN away_crest TEXT").run(); } catch (e) { /* column already exists */ }
  try { await env.DB.prepare("ALTER TABLE z_picks ADD COLUMN combo TEXT").run(); } catch (e) { /* column already exists */ }
  // friend challenge: real provider matches, photos and predicted lineups
  for (const sql of [
    "ALTER TABLE z_challenges ADD COLUMN src TEXT NOT NULL DEFAULT 'match'",
    "ALTER TABLE z_match_lineups ADD COLUMN team_id INTEGER",
    "ALTER TABLE z_match_lineups ADD COLUMN photo TEXT",
    "ALTER TABLE z_match_lineups ADD COLUMN predicted INTEGER NOT NULL DEFAULT 0",
  ]) { try { await env.DB.prepare(sql).run(); } catch (e) { /* column already exists */ } }
  schemaReady = true;
}

// ---------- helpers ----------
const now = () => Math.floor(Date.now() / 1000);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
const fail = (error, status = 400) => json({ ok: false, error }, status);
const adminIds = (env) => new Set(String(env.ADMIN_IDS || "994708968").split(",").map((s) => s.trim()));

// ---------- Telegram auth ----------
const hex = (b) => Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
// Bot tokens accepted for initData: the new bot (TELEGRAM_BOT_TOKEN_NEW) and the existing one (TELEGRAM_BOT_TOKEN).
const botTokens = (env) => [env.TELEGRAM_BOT_TOKEN_NEW, env.TELEGRAM_BOT_TOKEN].filter(Boolean).map(String);
async function authUser(request, env) {
  if (env.DEV_AUTH === "1") {
    const dev = request.headers.get("X-Dev-User");
    if (dev) return { id: String(dev) };
  }
  const initData = request.headers.get("X-Telegram-Init-Data") || "";
  if (!initData) return { reason: "no_init_data" };
  const tokens = botTokens(env);
  if (!tokens.length) return { reason: "no_token" };
  const params = new URLSearchParams(initData);
  const received = params.get("hash");
  if (!received) return { reason: "no_hash" };
  params.delete("hash");
  const check = [...params.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}=${v}`).join("\n");
  let ok = false;
  for (const tok of tokens) {
    const secret = await hmac(new TextEncoder().encode("WebAppData"), tok);
    if (safeEqual(hex(await hmac(secret, check)), received.toLowerCase())) { ok = true; break; }
  }
  if (!ok) return { reason: "bad_signature" };
  const age = now() - Number(params.get("auth_date") || 0);
  if (!(age >= -60 && age <= 86400)) return { reason: "expired" };
  try {
    const u = JSON.parse(params.get("user") || "null");
    return u && u.id ? { id: String(u.id) } : { reason: "no_user" };
  } catch {
    return { reason: "no_user" };
  }
}

// ---------- names ----------
function normName(v) {
  return String(v || "")
    .normalize("NFKC").replace(/[​-‍﻿]/g, "").toLowerCase().trim()
    .replace(/[ً-ٰٟۖ-ۭ]/g, "")
    .replace(/[إأآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ؤ/g, "و").replace(/ئ/g, "ي").replace(/ة/g, "ه")
    .replace(/[\s_\-.'`~!@#$%^&*()+={}[\]|\\:;"<>?,/،؛؟]+/g, "");
}
function forbiddenName(key) {
  if (!key) return true;
  if (/زين?[غجق]و|زنغو|ز[يى]نغ/.test(key)) return true;
  const latin = key.replace(/0/g, "o").replace(/[1|!l]/g, "i").replace(/3/g, "e").replace(/[4@]/g, "a").replace(/5/g, "s").replace(/7/g, "t");
  return /z[i]?ngo|zinqo|zingo/.test(latin);
}
function checkName(raw, allowReserved = false) {
  const name = String(raw || "").normalize("NFKC").trim();
  if (name.length < 3) return { error: "name_too_short" };
  if (name.length > 16) return { error: "name_too_long" };
  const key = normName(name);
  if (!allowReserved && forbiddenName(key)) return { error: "name_forbidden" };
  return { name, key };
}

// ---------- access ----------
async function access(env, tg) {
  if (adminIds(env).has(tg)) return { pro: true, vip: true, admin: true };
  const rows = await env.DB.prepare("SELECT tier FROM z_subs WHERE tg=? AND ends_at>?").bind(tg, now()).all();
  const t = new Set((rows.results || []).map((r) => r.tier));
  const vip = t.has("vip");
  return { pro: vip || t.has("pro"), vip, admin: false };
}
// Paid contests stay closed until PAID_OPEN=1 is set. Admins can always test them.
const canPlay = (acc, tier, env) => tier === "free" || (acc.admin && tier !== "free") || (env.PAID_OPEN === "1" && ((tier === "pro" && acc.pro) || (tier === "vip" && acc.vip)));

// ---------- points ----------
function dynPoints(m) {
  // VIP: harder outcomes pay more. Probabilities are fixed when the round is created.
  const p = { 1: m.ph, X: m.pd, 2: m.pa };
  const wdl = {};
  for (const k of ["1", "X", "2"]) wdl[k] = clamp(Math.round(1.2 / p[k]), 1, 6);
  return {
    wdl,
    dc: {
      "1X": clamp(Math.round(0.9 / (m.ph + m.pd)), 1, 4),
      "12": clamp(Math.round(0.9 / (m.ph + m.pa)), 1, 4),
      X2: clamp(Math.round(0.9 / (m.pd + m.pa)), 1, 4),
    },
  };
}
function scorePick(tier, m, p) {
  if (m.hg == null || m.ag == null) return null;
  let pts = 0;
  if (p.ex_h != null) {
    pts = p.ex_h === m.hg && p.ex_a === m.ag ? POINTS.ex : 0;
  } else {
    const res = m.hg > m.ag ? "1" : m.hg < m.ag ? "2" : "X";
    const dyn = tier === "vip" && m.ph ? dynPoints(m) : null;
    if (p.wdl && p.wdl === res) pts += dyn ? dyn.wdl[res] : POINTS.wdl;
    if (p.dc && dyn && p.dc.includes(res === "X" ? "X" : res)) pts += dyn.dc[p.dc];
    if (p.btts && (p.btts === "y") === (m.hg > 0 && m.ag > 0)) pts += POINTS.btts;
    if (p.combo && !p.wdl && !p.btts && tier === "free" && p.combo[0] === res && p.combo[1] === "Y" && m.hg > 0 && m.ag > 0) pts += POINTS.combo;
    if (p.cor && m.corners != null && m.cor_line != null && (p.cor === "o") === (m.corners > m.cor_line)) pts += POINTS.cor;
    if (p.car && m.cards != null && m.car_line != null && (p.car === "o") === (m.cards > m.car_line)) pts += POINTS.car;
  }
  return p.boost ? pts * 2 : pts;
}

// ---------- terms & consent ----------
const TERMS_VERSION = "2026-11-v1";
async function acceptConsent(env, user, body) {
  if (body.version !== TERMS_VERSION) return fail("bad_version");
  await env.DB.prepare("INSERT OR REPLACE INTO z_consent (tg,version,accepted_at) VALUES (?,?,?)").bind(user.id, TERMS_VERSION, now()).run();
  return json({ ok: true });
}

// ---------- rules helpers ----------
const xpForLevel = (n) => {
  if (n <= 1) return 0;
  let total = 0, step = 100;
  for (let i = 2; i <= n; i++) { total += Math.round(step); step *= 1.2; }
  return total;
};
// Admins are always shown at the maximum level.
function levelOf(xp, isAdmin) {
  return isAdmin ? { level: MAX_LEVEL, xp, progress: 1 } : levelFromXp(xp);
}
function levelFromXp(xp) {
  let lvl = 1;
  while (lvl < MAX_LEVEL && xp >= xpForLevel(lvl + 1)) lvl++;
  const cur = xpForLevel(lvl);
  const next = lvl >= MAX_LEVEL ? null : xpForLevel(lvl + 1);
  return { level: lvl, xp, progress: next === null ? 1 : (xp - cur) / (next - cur) };
}
function xpForPick(tier, m, p) {
  if (!m || m.hg == null || m.ag == null) return 0;
  if (p.ex_h != null) return p.ex_h === m.hg && p.ex_a === m.ag ? XP.exact : 0;
  let x = 0;
  const res = m.hg > m.ag ? "1" : m.hg < m.ag ? "2" : "X";
  if (p.wdl && p.wdl === res) x += XP.result1x2;
  if (p.btts && (p.btts === "y") === (m.hg > 0 && m.ag > 0)) x += XP.extraOption;
  if (p.cor && m.corners != null && m.cor_line != null && (p.cor === "o") === (m.corners > m.cor_line)) x += XP.extraOption;
  if (p.car && m.cards != null && m.car_line != null && (p.car === "o") === (m.cards > m.car_line)) x += XP.extraOption;
  if (p.dc && tier === "vip" && p.dc.includes(res)) x += XP.extraOption;
  if (p.combo && !p.wdl && !p.btts && tier === "free" && p.combo[0] === res && p.combo[1] === "Y" && m.hg > 0 && m.ag > 0) x += XP.extraOption;
  return x;
}
async function addXp(env, tg, n) {
  if (!n) return;
  await env.DB.prepare("INSERT INTO z_xp (tg,xp) VALUES (?,?) ON CONFLICT(tg) DO UPDATE SET xp=xp+excluded.xp").bind(tg, n).run();
}
// Everything the achievements need, computed from settled history only.
async function playerStats(env, tg) {
  const picks = (await env.DB.prepare("SELECT match_id, round_id, points, ex_h, ex_a, saved_at FROM z_picks WHERE tg=? ORDER BY saved_at").bind(tg).all()).results || [];
  const scored = picks.filter((p) => p.points != null);
  let bestStreak = 0, run = 0;
  for (const p of scored) { run = p.points > 0 ? run + 1 : 0; bestStreak = Math.max(bestStreak, run); }
  const rounds = (await env.DB.prepare(
    `SELECT r.id, r.tier, (SELECT COUNT(*) FROM z_matches m WHERE m.round_id=r.id) AS mc
       FROM z_rounds r WHERE r.status='settled' ORDER BY r.id`).all()).results || [];
  let fullWeekDone = false, rank1Count = 0, top5Count = 0, consecutiveWeeks = 0;
  const perRound = {};
  for (const pk of picks) (perRound[pk.round_id] ||= []).push(pk);
  for (const r of rounds) {
    const mine = perRound[r.id] || [];
    if (!mine.length) continue;
    const ok = mine.filter((p) => p.points > 0).length;
    if (mine.length === r.mc && ok / mine.length >= 0.8) fullWeekDone = true;
    const rk = await ranking(env, { id: tg }, r.tier, r.id).then((x) => x.json());
    const me = (rk.rows || []).find((x) => x.me);
    if (me && me.rank === 1) rank1Count++;
    if (me && me.rank <= 5) top5Count++;
  }
  // consecutive settled weeks per tier with at least one point, longest run
  for (const tier of TIERS) {
    let cur = 0;
    for (const r of rounds.filter((x) => x.tier === tier)) {
      const mine = perRound[r.id] || [];
      const pts = mine.reduce((a, p) => a + (p.points || 0), 0);
      cur = mine.length && pts > 0 ? cur + 1 : 0;
      consecutiveWeeks = Math.max(consecutiveWeeks, cur);
    }
  }
  const total = await env.DB.prepare("SELECT COALESCE(SUM(points),0) AS s FROM z_picks WHERE tg=?").bind(tg).first();
  const tot = await env.DB.prepare("SELECT COALESCE(SUM(points),0) AS s FROM z_totals WHERE tg=?").bind(tg).first();
  return {
    predictions: picks.length,
    correct: scored.filter((p) => p.points > 0).length,
    exact: scored.filter((p) => p.ex_h != null && p.points > 0).length,
    bestStreak, fullWeekDone, rank1Count, top5Count, consecutiveWeeks,
    points: (total ? total.s : 0) + (tot ? tot.s : 0),
  };
}
// Unlocks achievements (once each, +XP) and frames (once each, never removed).
async function checkAchievements(env, tg) {
  const stats = await playerStats(env, tg);
  const have = new Set(((await env.DB.prepare("SELECT ach FROM z_ach WHERE tg=?").bind(tg).all()).results || []).map((r) => r.ach));
  for (const [id, a] of Object.entries(ACHIEVEMENTS)) {
    if (have.has(id) || !a.need(stats)) continue;
    await env.DB.prepare("INSERT OR IGNORE INTO z_ach (tg,ach,unlocked_at) VALUES (?,?,?)").bind(tg, id, now()).run();
    await addXp(env, tg, XP.achievement);
  }
  const owned = new Set(((await env.DB.prepare("SELECT frame FROM z_awards WHERE tg=?").bind(tg).all()).results || []).map((r) => r.frame));
  const ever = new Set(((await env.DB.prepare("SELECT tier FROM z_subs WHERE tg=?").bind(tg).all()).results || []).map((r) => r.tier));
  const xpRow = await env.DB.prepare("SELECT xp FROM z_xp WHERE tg=?").bind(tg).first();
  const lvl = levelFromXp(xpRow ? xpRow.xp : 0).level;
  for (const [frame, rule] of Object.entries(FRAME_RULES)) {
    if (owned.has(frame)) continue;
    if (rule.tier === "admin") continue; // admin_crown is never earned by the engine
    const earned = rule.level != null ? lvl >= rule.level : ACHIEVEMENTS[rule.achievement].need(stats);
    if ((rule.tier === "free" || ever.has(rule.tier)) && earned) {
      await env.DB.prepare("INSERT OR IGNORE INTO z_awards (tg,frame,round_id) VALUES (?,?,NULL)").bind(tg, frame).run();
    }
  }
}

// ---------- handlers ----------
async function me(env, user) {
  const p = await env.DB.prepare("SELECT * FROM z_players WHERE tg=?").bind(user.id).first();
  const acc = await access(env, user.id);
  const awards = p ? ((await env.DB.prepare("SELECT frame FROM z_awards WHERE tg=?").bind(user.id).all()).results || []).map((r) => r.frame) : [];
  const days = p ? Math.max(0, Math.ceil((p.name_changed_at + NAME_COOLDOWN_DAYS * 86400 - now()) / 86400)) : 0;
  const xpRow = await env.DB.prepare("SELECT xp FROM z_xp WHERE tg=?").bind(user.id).first();
  const xp = xpRow ? xpRow.xp : 0;
  const got = new Set(((await env.DB.prepare("SELECT ach FROM z_ach WHERE tg=?").bind(user.id).all()).results || []).map((r) => r.ach));
  const stats = await playerStats(env, user.id);
  // legend has two routes; each one is a half of the ring on the locked frame
  const legend = {
    first: Math.min(1, stats.rank1Count / 3),
    points: Math.min(1, Math.min(stats.points / 500, stats.top5Count / 4)),
  };
  const achievements = Object.entries(ACHIEVEMENTS).map(([id, a]) => ({
    id, name: a.name, unlocked: got.has(id),
    progress: id === "legend" ? Math.max(legend.first, legend.points) : Math.min(1, a.value(stats) / a.goal),
  }));
  const consRow = await env.DB.prepare("SELECT version FROM z_consent WHERE tg=?").bind(user.id).first();
  const consent_ok = !!consRow && consRow.version === TERMS_VERSION;
  const allFrames = acc.admin ? [...FRAMES] : awards;
  return json({ ok: true, player: p && { name: p.name, emblem: p.emblem, frame: p.frame }, access: acc, name_locked_days: days, frames: allFrames, level: levelOf(xp, !!acc.admin), achievements, legend, paid_open: env.PAID_OPEN === "1", consent_ok });
}

async function saveProfile(env, user, body) {
  const cons = await env.DB.prepare("SELECT version FROM z_consent WHERE tg=?").bind(user.id).first();
  if (!cons || cons.version !== TERMS_VERSION) return fail("consent_required", 403);
  const acc = await access(env, user.id);
  const cur = await env.DB.prepare("SELECT * FROM z_players WHERE tg=?").bind(user.id).first();
  const t = now();
  let emblem = body.emblem != null ? Number(body.emblem) : cur ? cur.emblem : 0;
  if (!Number.isInteger(emblem) || emblem < 0 || emblem >= EMBLEM_COUNT) return fail("bad_emblem");
  let frame = body.frame !== undefined ? body.frame : cur ? cur.frame : null;
  if (frame) {
    if (!FRAMES.includes(frame)) return fail("bad_frame");
    const owned = acc.admin || !!(await env.DB.prepare("SELECT 1 x FROM z_awards WHERE tg=? AND frame=?").bind(user.id, frame).first());
    if (!owned) return fail("frame_locked", 403);
  }
  let name = cur && cur.name, key = cur && cur.name_key, changed = cur ? cur.name_changed_at : t;
  if (body.name !== undefined && (!cur || body.name !== cur.name)) {
    if (cur && t < cur.name_changed_at + NAME_COOLDOWN_DAYS * 86400) return fail("name_locked", 403);
    const v = checkName(body.name, adminIds(env).has(user.id));
    if (v.error) return fail(v.error);
    const dup = await env.DB.prepare("SELECT tg FROM z_players WHERE name_key=? AND tg<>?").bind(v.key, user.id).first();
    if (dup) return fail("name_taken", 409);
    name = v.name; key = v.key; changed = t;
  }
  if (!name) return fail("name_required");
  try {
    await env.DB.prepare(
      `INSERT INTO z_players (tg,name,name_key,name_changed_at,emblem,frame,created_at) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(tg) DO UPDATE SET name=excluded.name,name_key=excluded.name_key,name_changed_at=excluded.name_changed_at,emblem=excluded.emblem,frame=excluded.frame`
    ).bind(user.id, name, key, changed, emblem, frame || null, t).run();
  } catch (e) {
    if (String(e).includes("UNIQUE")) return fail("name_taken", 409);
    throw e;
  }
  return me(env, user);
}

async function getRound(env, user, tier, roundId) {
  if (!TIERS.includes(tier)) return fail("bad_tier");
  const acc = await access(env, user.id);
  if (!canPlay(acc, tier, env)) return fail("subscription_required", 403);
  const r = roundId
    ? await env.DB.prepare("SELECT * FROM z_rounds WHERE id=? AND tier=?").bind(roundId, tier).first()
    : await env.DB.prepare("SELECT * FROM z_rounds WHERE tier=? ORDER BY (status='open') DESC, id DESC LIMIT 1").bind(tier).first();
  if (!r) return json({ ok: true, round: null });
  const ms = (await env.DB.prepare("SELECT * FROM z_matches WHERE round_id=? ORDER BY kickoff,id").bind(r.id).all()).results || [];
  const picks = (await env.DB.prepare("SELECT * FROM z_picks WHERE tg=? AND round_id=?").bind(user.id, r.id).all()).results || [];
  const tot = await env.DB.prepare("SELECT guess,points FROM z_totals WHERE tg=? AND round_id=?").bind(user.id, r.id).first();
  const byMatch = Object.fromEntries(picks.map((p) => [p.match_id, p]));
  const settled = r.status === "settled";
  // share of players who picked each option (only counts saved picks)
  const shareOf = async (matchId) => {
    const rows = (await env.DB.prepare("SELECT wdl, btts, cor, car, combo FROM z_picks WHERE match_id=?").bind(matchId).all()).results || [];
    const n = rows.length || 0;
    const count = (k) => rows.reduce((o, x) => { if (x[k] != null && x[k] !== false) o[x[k]] = (o[x[k]] || 0) + 1; return o; }, {});
    const pct = (k) => { const c = count(k); return Object.fromEntries(Object.entries(c).map(([v, x]) => [v, Math.round((x * 100) / n)])); };
    return { n, wdl: pct("wdl"), btts: pct("btts"), cor: pct("cor"), car: pct("car"), combo: pct("combo") };
  };
  return json({
    ok: true,
    round: { id: r.id, tier: r.tier, title: r.title, lock_at: r.lock_at, status: r.status, locked: now() >= r.lock_at, total_goals: settled ? r.total_goals : null },
    matches: await Promise.all(ms.map(async (m) => ({
      id: m.id, home: m.home, away: m.away, home_crest: m.home_crest || null, away_crest: m.away_crest || null, kickoff: m.kickoff, cor_line: m.cor_line, car_line: m.car_line,
      share: await shareOf(m.id),
      points: tier === "vip" && m.ph ? dynPoints(m) : null,
      result: m.hg != null && m.ag != null ? { hg: m.hg, ag: m.ag, corners: m.corners, cards: m.cards, scored: !!m.scored } : null,
      pick: byMatch[m.id] ? pickOut(byMatch[m.id]) : null,
    }))),
    total: tot || null,
    boost_used: picks.some((p) => p.boost),
  });
}
function pickOut(p) {
  // combo is a single, self-contained pick: it always clears the old wdl/btts
  // options. Old rows that still carry both are read as normal picks only.
  const combo = p.combo && !p.wdl && !p.btts ? p.combo : null;
  return { wdl: combo ? null : p.wdl, btts: combo ? null : p.btts, cor: p.cor, car: p.car, dc: p.dc, combo, ex: p.ex_h != null ? { h: p.ex_h, a: p.ex_a } : null, boost: !!p.boost, points: p.points };
}

async function predict(env, user, b) {
  const m = await env.DB.prepare("SELECT m.*, r.tier, r.lock_at, r.status FROM z_matches m JOIN z_rounds r ON r.id=m.round_id WHERE m.id=?").bind(Number(b.match_id)).first();
  if (!m) return fail("match_not_found", 404);
  const acc = await access(env, user.id);
  if (!canPlay(acc, m.tier, env)) return fail("subscription_required", 403);
  if (!(await env.DB.prepare("SELECT 1 x FROM z_players WHERE tg=?").bind(user.id).first())) return fail("profile_required", 403);
  if (m.status !== "open" || now() >= m.lock_at) return fail("round_locked", 403);
  const oneOf = (v, set) => (v == null ? null : set.includes(v) ? v : false);
  let wdl = oneOf(b.wdl, ["1", "X", "2"]), btts = oneOf(b.btts, ["y", "n"]), cor = oneOf(b.cor, ["o", "u"]), car = oneOf(b.car, ["o", "u"]), dc = oneOf(b.dc, ["1X", "12", "X2"]), combo = oneOf(b.combo, ["1Y", "XY", "2Y"]);
  if ([wdl, btts, cor, car, dc, combo].includes(false)) return fail("bad_pick");
  let exh = null, exa = null;
  if (b.ex) {
    if (m.tier !== "vip") return fail("vip_only", 403);
    exh = Number(b.ex.h); exa = Number(b.ex.a);
    if (!Number.isInteger(exh) || !Number.isInteger(exa) || exh < 0 || exa < 0 || exh > 9 || exa > 9) return fail("bad_pick");
    wdl = btts = cor = car = dc = combo = null; // exact score locks the other options for this match only
  }
  if ((cor || car) && m.tier === "free") return fail("pro_only", 403);
  if (combo && m.tier !== "free") return fail("pro_only", 403);
  if (dc && m.tier !== "vip") return fail("vip_only", 403);
  // Combo is exclusive: choosing it drops the normal free options, and choosing
  // a normal option drops the combo. This also cleans picks saved before the rule.
  if (combo) { wdl = btts = cor = car = dc = null; }
  else if (wdl || btts) { combo = null; }
  const boost = b.boost ? 1 : 0;
  if (boost && m.tier === "free") return fail("pro_only", 403);
  if (!(wdl || btts || cor || car || dc || combo || exh != null)) return fail("empty_pick");
  if (boost) {
    const used = await env.DB.prepare("SELECT 1 x FROM z_picks WHERE tg=? AND round_id=? AND boost=1 AND match_id<>?").bind(user.id, m.round_id, m.id).first();
    if (used) return fail("boost_used", 409);
  }
  // Was there already a pick for this match? Only the first save earns the save XP.
  const existed = await env.DB.prepare("SELECT 1 x FROM z_picks WHERE tg=? AND match_id=?").bind(user.id, m.id).first();
  await env.DB.prepare(
    `INSERT INTO z_picks (tg,match_id,round_id,wdl,btts,cor,car,dc,combo,ex_h,ex_a,boost,saved_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(tg,match_id) DO UPDATE SET wdl=excluded.wdl,btts=excluded.btts,cor=excluded.cor,car=excluded.car,dc=excluded.dc,combo=excluded.combo,
       ex_h=excluded.ex_h,ex_a=excluded.ex_a,boost=excluded.boost,saved_at=excluded.saved_at`
  ).bind(user.id, m.id, m.round_id, wdl, btts, cor, car, dc, combo, exh, exa, boost, now()).run();
  if (!existed) await addXp(env, user.id, XP.save);
  return json({ ok: true });
}

async function saveTotal(env, user, b) {
  const r = await env.DB.prepare("SELECT * FROM z_rounds WHERE id=?").bind(Number(b.round_id)).first();
  if (!r) return fail("round_not_found", 404);
  const acc = await access(env, user.id);
  if (!canPlay(acc, r.tier, env)) return fail("subscription_required", 403);
  if (!(await env.DB.prepare("SELECT 1 x FROM z_players WHERE tg=?").bind(user.id).first())) return fail("profile_required", 403);
  const g = Number(b.guess);
  if (!Number.isInteger(g) || g < 0 || g > 99) return fail("bad_pick");
  if (r.status !== "open" || now() >= r.lock_at) return fail("round_locked", 403);
  await env.DB.prepare(
    `INSERT INTO z_totals (tg,round_id,guess,saved_at) VALUES (?,?,?,?)
     ON CONFLICT(tg,round_id) DO UPDATE SET guess=excluded.guess, saved_at=excluded.saved_at`
  ).bind(user.id, r.id, g, now()).run();
  return json({ ok: true });
}

// Public profile of another player (name, emblem, frame, level, achievements). No Telegram id is exposed.
async function publicPlayer(env, key) {
  const p = await env.DB.prepare("SELECT tg, name, emblem, frame FROM z_players WHERE name_key=?").bind(String(key || "")).first();
  if (!p) return fail("player_not_found", 404);
  const xpRow = await env.DB.prepare("SELECT xp FROM z_xp WHERE tg=?").bind(p.tg).first();
  const level = levelOf(xpRow ? xpRow.xp : 0, adminIds(env).has(p.tg));
  const got = new Set(((await env.DB.prepare("SELECT ach FROM z_ach WHERE tg=?").bind(p.tg).all()).results || []).map((r) => r.ach));
  const frames = ((await env.DB.prepare("SELECT frame FROM z_awards WHERE tg=?").bind(p.tg).all()).results || []).map((r) => r.frame);
  const achievements = Object.entries(ACHIEVEMENTS).map(([id, a]) => ({ id, name: a.name, unlocked: got.has(id) }));
  return json({ ok: true, name: p.name, emblem: p.emblem, frame: p.frame, level: level.level, xp: level.xp, achievements, frames });
}

async function ranking(env, user, tier, roundId) {
  if (!TIERS.includes(tier)) return fail("bad_tier");
  const r = roundId
    ? await env.DB.prepare("SELECT * FROM z_rounds WHERE id=? AND tier=?").bind(roundId, tier).first()
    : await env.DB.prepare("SELECT * FROM z_rounds WHERE tier=? ORDER BY id DESC LIMIT 1").bind(tier).first();
  if (!r) return json({ ok: true, round_id: null, rows: [] });
  const q = await env.DB.prepare(
    `SELECT p.tg, p.name, p.name_key, p.emblem, p.frame,
       COALESCE((SELECT xp FROM z_xp WHERE tg=p.tg),0) AS xp,
       COALESCE((SELECT SUM(points) FROM z_picks WHERE tg=p.tg AND round_id=?1),0) + COALESCE((SELECT points FROM z_totals WHERE tg=p.tg AND round_id=?1),0) AS pts
     FROM z_players p
     WHERE p.tg IN (SELECT tg FROM z_picks WHERE round_id=?1 UNION SELECT tg FROM z_totals WHERE round_id=?1)
     ORDER BY pts DESC, p.name LIMIT 100`
  ).bind(r.id).all();
  const admins = adminIds(env);
  const rows = (q.results || []).map((x, i) => ({ rank: i + 1, key: x.name_key, name: x.name, emblem: x.emblem, frame: x.frame, points: x.pts, me: x.tg === user.id, level: levelOf(x.xp, admins.has(x.tg)).level }));
  return json({ ok: true, round_id: r.id, status: r.status, rows });
}

// ---------- admin ----------
async function adminRound(env, b) {
  if (!TIERS.includes(b.tier) || !Array.isArray(b.matches) || !b.matches.length || !b.lock_at) return fail("bad_round");
  const rr = await env.DB.prepare("INSERT INTO z_rounds (tier,title,lock_at) VALUES (?,?,?)").bind(b.tier, String(b.title || "جولة"), Number(b.lock_at)).run();
  const id = rr.meta.last_row_id;
  const rnd = (a) => a.sort(() => Math.random() - 0.5); // matches are shown in random order
  const stmts = rnd([...b.matches]).map((m) => {
    // optional team strengths (0-100) fix the VIP odds at creation time
    const d = (Number(m.str_home ?? 80) - Number(m.str_away ?? 80)) + 3;
    const ph0 = 1 / (1 + Math.pow(10, -d / 12)), pd = Math.max(0.18, 0.3 - 0.012 * Math.abs(d)), r = 1 - pd;
    return env.DB.prepare("INSERT INTO z_matches (round_id,home,away,kickoff,cor_line,car_line,ph,pd,pa,ext_id,home_crest,away_crest) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(id, m.home, m.away, Number(m.kickoff), m.cor_line ?? 9.5, m.car_line ?? 4.5, r * ph0, pd, r * (1 - ph0), m.ext_id ? Number(m.ext_id) : null, m.home_crest || null, m.away_crest || null);
  });
  await env.DB.batch(stmts);
  return json({ ok: true, round_id: id });
}

const resultGoal = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= 99 ? n : null; };

// Scores every pick of one match as soon as its result is known. XP is granted once,
// the first time the match is scored; correcting a result only updates the points.
async function scoreMatch(env, tier, m) {
  if (m.hg == null || m.ag == null) return { picks: 0, first: false };
  const picks = (await env.DB.prepare("SELECT * FROM z_picks WHERE match_id=?").bind(m.id).all()).results || [];
  const first = !m.scored;
  const ups = picks.map((p) => env.DB.prepare("UPDATE z_picks SET points=? WHERE tg=? AND match_id=?")
    .bind(scorePick(tier, m, p), p.tg, m.id));
  if (ups.length) await env.DB.batch(ups);
  if (first) {
    for (const p of picks) {
      const xp = xpForPick(tier, m, p);
      if (xp) await addXp(env, p.tg, xp);
    }
  }
  await env.DB.prepare("UPDATE z_matches SET scored=1 WHERE id=?").bind(m.id).run();
  return { picks: picks.length, first };
}

// Save and score one match on its own, without waiting for the rest of the round.
async function adminResult(env, b) {
  const m = await env.DB.prepare("SELECT m.*, r.tier, r.status FROM z_matches m JOIN z_rounds r ON r.id=m.round_id WHERE m.id=?").bind(Number(b.match_id)).first();
  if (!m) return fail("match_not_found", 404);
  if (m.status === "settled") return fail("already_settled", 409);
  const hg = resultGoal(b.hg), ag = resultGoal(b.ag);
  if (hg == null || ag == null) return fail("bad_result");
  const corners = b.corners == null || b.corners === "" ? null : resultGoal(b.corners);
  const cards = b.cards == null || b.cards === "" ? null : resultGoal(b.cards);
  await env.DB.prepare("UPDATE z_matches SET hg=?, ag=?, corners=?, cards=? WHERE id=?")
    .bind(hg, ag, corners, cards, m.id).run();
  const out = await scoreMatch(env, m.tier, { ...m, hg, ag, corners, cards });
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM z_matches WHERE round_id=? AND (hg IS NULL OR ag IS NULL)").bind(m.round_id).first();
  return json({ ok: true, match_id: m.id, scored: out.picks, pending: left ? left.n : 0 });
}

async function adminSettle(env, b) {
  const r = await env.DB.prepare("SELECT * FROM z_rounds WHERE id=?").bind(Number(b.round_id)).first();
  if (!r) return fail("round_not_found", 404);
  if (r.status === "settled") return fail("already_settled", 409);
  // A result can be saved for any match on its own; the rest wait for their result.
  for (const x of b.results || []) {
    const hg = resultGoal(x.hg), ag = resultGoal(x.ag);
    if (hg == null || ag == null) continue;
    const corners = x.corners == null || x.corners === "" ? null : resultGoal(x.corners);
    const cards = x.cards == null || x.cards === "" ? null : resultGoal(x.cards);
    await env.DB.prepare("UPDATE z_matches SET hg=?, ag=?, corners=?, cards=? WHERE id=? AND round_id=?")
      .bind(hg, ag, corners, cards, x.match_id, r.id).run();
  }
  return json(await finalizeRound(env, r));
}

// Scores every match that already has a result and settles the round once none is missing.
// Shared by the admin save button and the automatic provider sync.
async function finalizeRound(env, r) {
  const ms = (await env.DB.prepare("SELECT * FROM z_matches WHERE round_id=?").bind(r.id).all()).results || [];
  let scored = 0;
  for (const m of ms) {
    if (m.hg == null || m.ag == null) continue;
    scored += (await scoreMatch(env, r.tier, m)).picks;
  }
  const pending = ms.filter((m) => m.hg == null || m.ag == null).length;
  if (pending) return { ok: true, settled: false, pending, scored, total_goals: null };
  // total goals: nearest guess wins 3/2/1 depending on distance (0/1/2); ties share the same points
  const total = ms.reduce((s, m) => s + m.hg + m.ag, 0);
  const tots = (await env.DB.prepare("SELECT * FROM z_totals WHERE round_id=?").bind(r.id).all()).results || [];
  const best = tots.length ? Math.min(...tots.map((t) => Math.abs(t.guess - total))) : 99;
  const ups = [];
  for (const t of tots) {
    const d = Math.abs(t.guess - total);
    ups.push(env.DB.prepare("UPDATE z_totals SET points=? WHERE tg=? AND round_id=?").bind(d === best && best <= 2 ? TOTAL_POINTS[best] : 0, t.tg, r.id));
  }
  ups.push(env.DB.prepare("UPDATE z_rounds SET status='settled', total_goals=? WHERE id=?").bind(total, r.id));
  if (ups.length) await env.DB.batch(ups);
  // XP for everyone who took part, then achievements and frames
  const picks = (await env.DB.prepare("SELECT * FROM z_picks WHERE round_id=?").bind(r.id).all()).results || [];
  const tgs = [...new Set(picks.map((p) => p.tg))];
  for (const tg of tgs) {
    const mine = picks.filter((p) => p.tg === tg);
    let gain = 0;
    if (mine.length === ms.length && ms.length > 0) gain += XP.weekly;
    await addXp(env, tg, gain);
  }
  for (const tg of tgs) await checkAchievements(env, tg);
  return { ok: true, settled: true, total_goals: total, scored };
}

async function adminGrant(env, b) {
  if (!["pro", "vip"].includes(b.tier) || !b.tg) return fail("bad_grant");
  const ends = now() + Math.max(1, Number(b.days || 30)) * 86400;
  await env.DB.prepare("INSERT INTO z_subs (tg,tier,ends_at) VALUES (?,?,?) ON CONFLICT(tg,tier) DO UPDATE SET ends_at=excluded.ends_at").bind(String(b.tg), b.tier, ends).run();
  return json({ ok: true, ends_at: ends });
}

async function adminRounds(env) {
  const rs = (await env.DB.prepare("SELECT * FROM z_rounds ORDER BY id DESC LIMIT 12").all()).results || [];
  const out = [];
  for (const r of rs) {
    const ms = (await env.DB.prepare("SELECT id,home,away,kickoff,hg,ag,corners,cards,scored FROM z_matches WHERE round_id=? ORDER BY kickoff,id").bind(r.id).all()).results || [];
    const c = await env.DB.prepare("SELECT COUNT(DISTINCT tg) n FROM (SELECT tg FROM z_picks WHERE round_id=?1 UNION SELECT tg FROM z_totals WHERE round_id=?1)").bind(r.id).first();
    out.push({ id: r.id, tier: r.tier, title: r.title, lock_at: r.lock_at, status: r.status, total_goals: r.total_goals, players: c ? c.n : 0, matches: ms });
  }
  return json({ ok: true, rounds: out });
}
async function adminPlayers(env, q) {
  const like = "%" + String(q || "").replace(/[%_]/g, "") + "%";
  const rows = (await env.DB.prepare("SELECT tg,name FROM z_players WHERE name LIKE ? OR tg LIKE ? ORDER BY created_at DESC LIMIT 20").bind(like, like).all()).results || [];
  const now_ = now();
  const out = [];
  for (const p of rows) {
    const subs = (await env.DB.prepare("SELECT tier,ends_at FROM z_subs WHERE tg=? AND ends_at>?").bind(p.tg, now_).all()).results || [];
    out.push({ tg: p.tg, name: p.name, subs });
  }
  return json({ ok: true, players: out });
}
async function adminDeleteRound(env, b) {
  const id = Number(b.round_id);
  const used = await env.DB.prepare("SELECT 1 x FROM z_picks WHERE round_id=?1 UNION SELECT 1 FROM z_totals WHERE round_id=?1").bind(id).first();
  if (used) return fail("has_picks", 409);
  await env.DB.batch([env.DB.prepare("DELETE FROM z_matches WHERE round_id=?").bind(id), env.DB.prepare("DELETE FROM z_rounds WHERE id=?").bind(id)]);
  return json({ ok: true });
}

// ---------- football-data.org (fixtures and final scores) ----------
// Key: FOOTBALL_DATA_ORG_TOKEN.
const FD_CODE = { PL: "PL", PD: "PD", SA: "SA" };
async function fdo(env, path) {
  const key = env.FOOTBALL_DATA_ORG_TOKEN;
  if (!key) return { error: "no_football_token", detail: "ما في توكن football-data.org بالـ Worker (FOOTBALL_DATA_ORG_TOKEN)." };
  const cache = caches.default;
  const cacheKey = new Request("https://zingo-cache.internal/fdo" + path);
  const hit = await cache.match(cacheKey);
  if (hit) return { data: await hit.json() };
  const r = await fetch("https://api.football-data.org/v4" + path, { headers: { "X-Auth-Token": key } });
  if (r.status === 429) return { error: "rate_limited", detail: "وصلنا حد الطلبات بالدقيقة (حوالي ١٠ طلبات). استنى دقيقة وجرّب." };
  if (r.status === 403) return { error: "plan_restricted", detail: "الخطة المجانية ما بتسمح بهالطلب (غالباً موسم قديم أو دوري غير مشمول)." };
  if (r.status === 401) return { error: "bad_token", detail: "التوكن غلط أو منتهي. تأكد من القيمة بـ Cloudflare." };
  if (!r.ok) return { error: "football_api_" + r.status };
  const j = await r.json().catch(() => null);
  if (!j) return { error: "football_api_bad_json" };
  await cache.put(cacheKey, new Response(JSON.stringify(j), { headers: { "Cache-Control": "max-age=600" } }));
  return { data: j };
}
async function adminFixtures(env, q) {
  const comps = String(q.get("comps") || "PL,PD,SA").split(",").filter((c) => FD_CODE[c]);
  if (!comps.length) return fail("bad_comps");
  const replay = q.get("mode") === "replay";
  const out = [];
  for (const c of comps) {
    let path;
    if (replay) {
      const season = Number(q.get("season")), round = Number(q.get("round"));
      if (!(season >= 2000 && season <= 2100) || !(round >= 1 && round <= 60)) return fail("bad_round");
      path = `/competitions/${FD_CODE[c]}/matches?season=${season}&matchday=${round}`;
    } else {
      const from = String(q.get("from") || ""), to = String(q.get("to") || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return fail("bad_dates");
      path = `/competitions/${FD_CODE[c]}/matches?dateFrom=${from}&dateTo=${to}`;
    }
    const r = await fdo(env, path);
    if (r.error) return json({ ok: false, error: r.error, detail: r.detail }, 502);
    for (const m of r.data.matches || []) {
      if (!replay && m.status !== "SCHEDULED" && m.status !== "TIMED") continue;
      out.push({ ext_id: m.id, home: m.homeTeam.shortName || m.homeTeam.name, away: m.awayTeam.shortName || m.awayTeam.name, home_crest: m.homeTeam.crest || null, away_crest: m.awayTeam.crest || null, kickoff: Math.floor(Date.parse(m.utcDate) / 1000), comp: c });
    }
  }
  return json({ ok: true, matches: out });
}
async function adminFetchResults(env, q) {
  const rows = (await env.DB.prepare("SELECT id,ext_id FROM z_matches WHERE round_id=? AND ext_id IS NOT NULL ORDER BY id").bind(Number(q.get("round_id"))).all()).results || [];
  if (!rows.length) return json({ ok: true, results: [] });
  const results = [];
  for (const x of rows) {
    const r = await fdo(env, `/matches/${x.ext_id}`);
    if (r.error) return json({ ok: false, error: r.error, detail: r.detail }, 502);
    const m = r.data;
    const done = m.status === "FINISHED" && m.score && m.score.fullTime && m.score.fullTime.home != null && m.score.fullTime.away != null;
    results.push({ match_id: x.id, status: m.status || "UNKNOWN", hg: done ? m.score.fullTime.home : null, ag: done ? m.score.fullTime.away : null });
  }
  // every finished match is scored now (its players' points show right away); the round is settled later as before
  const rnd = await env.DB.prepare("SELECT tier FROM z_rounds WHERE id=?").bind(Number(q.get("round_id"))).first();
  const mrows = (await env.DB.prepare("SELECT * FROM z_matches WHERE round_id=?").bind(Number(q.get("round_id"))).all()).results || [];
  const byId = Object.fromEntries(mrows.map((m) => [m.id, m]));
  for (const res of results) {
    const m = byId[res.match_id];
    if (!m || res.hg == null || res.ag == null || !rnd) continue;
    if (m.scored && m.hg === res.hg && m.ag === res.ag) continue; // already scored and unchanged
    await env.DB.prepare("UPDATE z_matches SET hg=?, ag=? WHERE id=?").bind(res.hg, res.ag, m.id).run();
    await scoreMatch(env, rnd.tier, { ...m, hg: res.hg, ag: res.ag });
  }
  return json({ ok: true, results });
}

// ---------- router ----------
// ---------- automatic results (no admin click) ----------
// A match is polled once it is past 90 minutes. As soon as the provider marks it
// FINISHED its score is saved, every pick is scored, and the round settles itself
// when no match is left waiting — so points reach the ranking before the round ends.
const FT_AFTER = 105 * 60;      // kickoff + 105 minutes
const AUTO_MIN_GAP = 120;       // at most one automatic pass every 2 minutes

const teamKey = (s) => String(s || "")
  .toLowerCase()
  .replace(/\b(fc|cf|sc|ac|afc|club|cd|ud|sv|the)\b/g, " ")
  .replace(/[^a-z0-9\u0600-\u06ff ]+/g, " ")
  .replace(/\s+/g, " ")
  .trim();
// true when two club names clearly mean the same club ("FC Barcelona" ~ "Barcelona")
function sameName(a, b) {
  const x = teamKey(a), y = teamKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [small, big] = x.length <= y.length ? [x, y] : [y, x];
  return small.length >= 4 && big.includes(small);
}
// A match created by hand has no provider id: find it in that day's fixtures.
async function providerIdFor(env, m) {
  if (m.ext_id) return Number(m.ext_id);
  const date = new Date(Number(m.kickoff) * 1000).toISOString().slice(0, 10);
  for (const comp of Object.keys(FD_CODE)) {
    const r = await fdo(env, `/competitions/${FD_CODE[comp]}/matches?dateFrom=${date}&dateTo=${date}`);
    if (r.error) continue;
    const hit = (r.data.matches || []).find((x) => {
      const hours = Math.abs(Date.parse(x.utcDate) / 1000 - Number(m.kickoff));
      const h = x.homeTeam || {}, a = x.awayTeam || {};
      return hours < 6 * 3600 && sameName(h.shortName || h.name, m.home) && sameName(a.shortName || a.name, m.away);
    });
    if (hit) {
      const h = hit.homeTeam || {}, a = hit.awayTeam || {};
      await env.DB.prepare("UPDATE z_matches SET ext_id=?, home_crest=COALESCE(home_crest,?), away_crest=COALESCE(away_crest,?) WHERE id=?").bind(Number(hit.id), h.crest || null, a.crest || null, m.id).run();
      return Number(hit.id);
    }
  }
  return null;
}

async function autoResults(env, { force = false, limit = 8 } = {}) {
  if (!env.FOOTBALL_DATA_ORG_TOKEN) return { error: "no_football_token" };
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS z_meta (k TEXT PRIMARY KEY, v TEXT)").run();
  const last = await env.DB.prepare("SELECT v FROM z_meta WHERE k='auto_results'").first().catch(() => null);
  const at = last && last.v ? Number(JSON.parse(last.v).at) || 0 : 0;
  if (!force && now() - at < AUTO_MIN_GAP) return { ok: true, cached: true };
  const due = (await env.DB.prepare(
    `SELECT m.*, r.tier AS round_tier FROM z_matches m JOIN z_rounds r ON r.id=m.round_id
      WHERE r.status='open' AND m.kickoff < ? AND (m.hg IS NULL OR m.ag IS NULL OR m.scored=0)
      ORDER BY m.kickoff LIMIT ?`
  ).bind(now() - FT_AFTER, limit).all()).results || [];
  const touched = new Set();
  let checked = 0, filled = 0, error = null;
  for (const m of due) {
    const extId = await providerIdFor(env, m);
    if (!extId) continue;
    const r = await fdo(env, "/matches/" + extId);
    if (r.error) { error = r.error; break; } // bad token / quota: stop this pass
    checked++;
    const g = r.data || {};
    const ft = g.score && g.score.fullTime;
    if (g.status !== "FINISHED" || !ft || ft.home == null || ft.away == null) continue;
    const hg = Number(ft.home), ag = Number(ft.away);
    if (m.scored && m.hg === hg && m.ag === ag) continue;
    await env.DB.prepare("UPDATE z_matches SET hg=?, ag=? WHERE id=?").bind(hg, ag, m.id).run();
    await scoreMatch(env, m.round_tier, { ...m, hg, ag });
    touched.add(m.round_id);
    filled++;
  }
  const settled = [];
  for (const rid of touched) {
    const r = await env.DB.prepare("SELECT * FROM z_rounds WHERE id=? AND status='open'").bind(rid).first();
    if (!r) continue;
    const out = await finalizeRound(env, r);
    if (out.settled) settled.push(rid);
  }
  await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES ('auto_results',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .bind(JSON.stringify({ at: now(), checked, filled, settled, error })).run().catch(() => {});
  return { ok: true, checked, filled, settled, error };
}

// ---------- Telegram bot chat: terms before /start ----------
const TG_TERMS_PARTS = ["شروط الاستخدام وإخلاء المسؤولية (١ من ٣)\n\n١. طبيعة الخدمة: ZINGO مسابقة توقعات كروية مجانية للترفيه فقط. ليست مراهنة ولا نشاطاً مالياً، ولا يُدفع فيها أي مبلغ مقابل الفوز.\n\n٢. النتائج والمصادر: تُحسب النقاط بناءً على بيانات من مصادر خارجية لمزوّدي بيانات المباريات. قد تحدث أخطاء أو تأخير أو انقطاع في هذه المصادر، والإدارة لا تضمن دقتها أو توفرها بشكل كامل.\n\n٣. الجوائز: أي جائزة تُعلن لاحقاً داخل التطبيق لها شروط منفصلة تُعرض قبل المشاركة فيها. لا يوجد أي وعد بالربح، ولا تلتزم الإدارة بأي جائزة غير معلنة رسمياً.\n\n٤. العمر: يجب أن يكون عمرك ١٨ سنة أو أكثر. إذا كنت دون ذلك، فالمشاركة تكون بموافقة ولي أمرك، وأنت مسؤول عن التأكد من ذلك.\n\n٥. مسؤولية الحساب: أنت مسؤول عن كل نشاط يتم عبر حسابك في تلغرام، وعن حماية جهازك وحسابك من الاستخدام غير المصرّح به.", "شروط الاستخدام وإخلاء المسؤولية (٢ من ٣)\n\n٦. الاسم والشعار: لا يُسمح بأسماء مسيئة أو تحريضية أو منتحلة لشخصيات أو جهات. تحتفظ الإدارة بحق تغيير أو حذف أي اسم أو شعار غير مناسب دون إشعار مسبق.\n\n٧. النزاهة: ممنوع فتح حسابات متعددة، أو استخدام برامج آلية، أو التلاعب بالنتائج، أو استغلال أي ثغرة. تحتفظ الإدارة بحق تعليق الحساب أو إغلاقه، وإلغاء النقاط والإنجازات والإطارات المكتسبة بطريقة مخالفة.\n\n٨. المحتوى: أنت مسؤول عن أي محتوى تكتبه أو تعرضه داخل التطبيق. يُمنع المحتوى المخالف للقانون أو الآداب، أو الذي يسيء لأفراد أو جهات.\n\n٩. البيانات: نحفظ اسمك وشعارك وتوقعاتك ونقاطك وإنجازاتك ومعرّف حسابك في تلغرام. لا نطلب رقم هاتفك ولا بيانات بطاقات أو حسابات بنكية داخل التطبيق، وتُستخدم البيانات لتشغيل الخدمة وتحسينها فقط.\n\n١٠. حذف البيانات: يحق لك طلب حذف حسابك وبياناتك بالتواصل مع الإدارة، وقد تبقى بعض السجلات بالقدر الذي يفرضه القانون أو لمنع الاحتيال.", "شروط الاستخدام وإخلاء المسؤولية (٣ من ٣)\n\n١١. تغيّر الخدمة: قد تُعدَّل المسابقة أو تُضاف أو تُحذف ميزات، أو تتوقف مؤقتاً للصيانة أو لأسباب فنية. وأي تغيير جوهري سيُعلن داخل التطبيق.\n\n١٢. حدود المسؤولية: تُقدَّم الخدمة \"كما هي\" و\"حسب التوفر\". إلى أقصى حد يسمح به القانون، لا تتحمل الإدارة أي مسؤولية عن أي خسارة أو ضرر مباشر أو غير مباشر ناتج عن استخدام الخدمة أو عدم القدرة على استخدامها، أو عن أخطاء في البيانات أو النتائج أو انقطاع الاتصال.\n\n١٣. التعويض: توافق على تعويض الإدارة عن أي مطالبة تنشأ عن مخالفتك لهذه الشروط أو إساءة استخدامك للخدمة.\n\n١٤. الملكية الفكرية: الشعارات والتصاميم والنصوص والكود داخل التطبيق ملك للإدارة، ولا يجوز نسخها أو إعادة استخدامها دون إذن.\n\n١٥. القانون والنزاعات: تخضع هذه الشروط للقوانين المعمول بها في الدولة التي تقيم فيها الإدارة، وتُحل النزاعات بالطرق الودية أولاً.\n\n١٦. التعديل: يحق للإدارة تعديل هذه الشروط، وسيُطلب منك الموافقة من جديد عند أي تغيير جوهري.\n\n١٧. الموافقة: بالضغط على زر \"أوافق\" تقر بأنك قرأت هذه الشروط بالكامل وفهمتها ووافقت عليها، وأنك تتحمل المسؤولية عن استخدامك للخدمة.\n\nالإصدار 2026-11-v1"];
const TG_SHORT_TEXT = "👋 أهلاً بك في ZINGO!\n\nقبل ما تبلّش، هالنقاط لازم تكون واضحة:\n\n✅ المسابقة مجانية وللترفيه فقط\n🚫 مش مراهنة، وما في وعد بربح\n⚽ النتايج معتمدة على مصادر خارجية، وممكن تصير أخطاء\n🎁 أي جائزة لها شروط منفصلة وتنعلن رسمياً\n🔞 العمر ١٨+ (أو بموافقة ولي الأمر)\n🔒 بياناتك: اسم، شعار، توقعات، ومعرّف تلغرام. ما بنطلب رقم هاتفك ولا بيانات دفع\n⚠️ ممنوع الحسابات المتعددة والغش، والإدارة بتقدر توقف أي حساب مخالف\n🛠 الخدمة \"كما هي\"، وما بنتحمل خسائر ناتجة عن استخدامها\n\nبالضغط على \"أوافق\" بتكون قرأت هالنقاط ووافقت عليها.\nالشروط الكاملة متاحة بالزر \"📄\".";
async function tgCall(env, method, payload) {
  const token = botTokens(env)[0];
  if (!token) return null;
  return fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  }).then((r) => r.json()).catch(() => null);
}
// Per-chat menu button: hide the app button until the player accepts the terms.
async function setMenuForChat(env, chatId, appUrl, accepted) {
  const menu = accepted
    ? { type: "web_app", text: "ZINGO", web_app: { url: appUrl } }
    : { type: "commands" };
  await tgCall(env, "setChatMenuButton", { chat_id: chatId, menu_button: menu });
}
async function handleTelegram(request, env) {
  if (request.method !== "POST") return new Response("ok");
  // Telegram must send the secret we registered with setWebhook; otherwise reject.
  if (!env.TG_WEBHOOK_SECRET || request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TG_WEBHOOK_SECRET) {
    return new Response("forbidden", { status: 403 });
  }
  await ensureSchema(env);
  const upd = await request.json().catch(() => null);
  if (!upd) return new Response("ok");
  const appUrl = new URL(request.url).origin + "/";
  if (upd.message && typeof upd.message.text === "string") {
    const chat = upd.message.chat.id;
    if (upd.message.text.startsWith("/start")) {
      await setMenuForChat(env, chat, appUrl, false);
      await tgCall(env, "sendMessage", {
        chat_id: chat,
        text: TG_SHORT_TEXT,
        reply_markup: { inline_keyboard: [[{ text: "✅ أوافق", callback_data: "accept_terms" }, { text: "📄 الشروط الكاملة", callback_data: "show_terms" }]] },
      });
    } else {
      await tgCall(env, "sendMessage", { chat_id: chat, text: "اكتب /start عشان تبلّش 👋" });
    }
  }
  if (upd.callback_query && upd.callback_query.data === "show_terms") {
    const cq = upd.callback_query;
    await tgCall(env, "answerCallbackQuery", { callback_query_id: cq.id });
    for (let i = 0; i < TG_TERMS_PARTS.length; i++) {
      const last = i === TG_TERMS_PARTS.length - 1;
      await tgCall(env, "sendMessage", {
        chat_id: cq.message.chat.id,
        text: TG_TERMS_PARTS[i],
        ...(last ? { reply_markup: { inline_keyboard: [[{ text: "✅ أوافق", callback_data: "accept_terms" }]] } } : {}),
      });
    }
  }
  if (upd.callback_query && upd.callback_query.data === "accept_terms") {
    const cq = upd.callback_query;
    await env.DB.prepare("INSERT OR REPLACE INTO z_consent (tg,version,accepted_at) VALUES (?,?,?)")
      .bind(String(cq.from.id), TERMS_VERSION, now()).run();
    await setMenuForChat(env, cq.message.chat.id, appUrl, true);
    await tgCall(env, "answerCallbackQuery", { callback_query_id: cq.id, text: "تمام ✅" });
    await tgCall(env, "editMessageText", {
      chat_id: cq.message.chat.id,
      message_id: cq.message.message_id,
      text: "✅ تمام، وافقت. افتح التطبيق من الزر تحت 👇",
      reply_markup: { inline_keyboard: [[{ text: "افتح ZINGO", web_app: { url: appUrl } }]] },
    });
  }
  return new Response("ok");
}

export default {
  // Cron Trigger: pulls finished results and scores the matches on its own.
  async scheduled(event, env, ctx) {
    await ensureSchema(env);
    const run = autoResults(env, { force: true, limit: 10 }).catch((e) => console.error("auto results", e));
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(run);
    await run;
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/tg-webhook") return handleTelegram(request, env);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (url.pathname === "/api/health") {
      // bot ids (digits before ":") are public; they let you compare with the bot you open the app from
      const ids = botTokens(env).map((t) => t.split(":")[0]);
      let sync = null;
      if (url.searchParams.get("sync") === "1" && env.HIGHLIGHTLY_KEY) {
        try { sync = await syncFixtures(env, 2); } catch (e) { sync = { error: "sync_failed" }; }
      }
      let fixtures = null, lastSync = null;
      try {
        const f = await env.DB.prepare("SELECT COUNT(*) AS n, MAX(updated_at) AS t FROM z_cmatches").first();
        fixtures = { count: Number(f.n) || 0, synced_at: Number(f.t) || null };
      } catch (e) { /* tables not created yet */ }
      try {
        const m = await env.DB.prepare("SELECT v FROM z_meta WHERE k='hl_sync'").first();
        lastSync = m && m.v ? JSON.parse(m.v) : null;
      } catch (e) { /* table not created yet */ }
      let lineup = null;
      if (url.searchParams.get("lineup") && env.HIGHLIGHTLY_KEY) {
        try { lineup = await diagnoseLineups(env, Number(url.searchParams.get("match")) || 0); }
        catch (e) { lineup = { error: "diag_failed" }; }
      }
      return json({
        ok: true, auth: ids.length > 0, football: Boolean(env.FOOTBALL_DATA_ORG_TOKEN),
        highlightly: Boolean(env.HIGHLIGHTLY_KEY), fixtures, last_sync: lastSync, sync, lineup, bot_ids: ids,
      });
    }
    try {
      await ensureSchema(env);
      const user = await authUser(request, env);
      if (!user || user.reason) return json({ ok: false, error: "unauthorized", reason: user && user.reason }, 401);
      const post = request.method === "POST";
      const body = post ? await request.json().catch(() => ({})) : {};
      const q = url.searchParams;
      // Opening the round or the ranking also refreshes finished matches in the
      // background, so a score shows up even if the cron has not run yet (throttled).
      if (!post && ctx && typeof ctx.waitUntil === "function" && (url.pathname === "/api/round" || url.pathname === "/api/ranking")) {
        ctx.waitUntil(autoResults(env, { limit: 6 }).catch(() => {}));
      }
      if (url.pathname.startsWith("/api/challenge")) return handleChallenge(request, env, user, url.pathname, q, body);
      switch (url.pathname) {
        case "/api/me": return me(env, user);
        case "/api/profile": return post ? saveProfile(env, user, body) : fail("method", 405);
        case "/api/consent": return post ? acceptConsent(env, user, body) : fail("method", 405);
        case "/api/round": return getRound(env, user, q.get("tier") || "free", Number(q.get("id")) || 0);
        case "/api/predict": return post ? predict(env, user, body) : fail("method", 405);
        case "/api/total": return post ? saveTotal(env, user, body) : fail("method", 405);
        case "/api/ranking": return ranking(env, user, q.get("tier") || "free", Number(q.get("id")) || 0);
        case "/api/player": return publicPlayer(env, q.get("key"));
      }
      if (url.pathname.startsWith("/api/admin/")) {
        if (!adminIds(env).has(user.id)) return fail("forbidden", 403);
        if (url.pathname === "/api/admin/rounds") return adminRounds(env);
        if (url.pathname === "/api/admin/fixtures") return adminFixtures(env, q);
        if (url.pathname === "/api/admin/results") return adminFetchResults(env, q);
        if (url.pathname === "/api/admin/players") return adminPlayers(env, q.get("q"));
        if (url.pathname === "/api/admin/lineup") return handleChallenge(request, env, user, url.pathname, q, body);
        if (url.pathname === "/api/admin/sync") return handleChallenge(request, env, user, url.pathname, q, body);
        if (!post) return fail("method", 405);
        if (url.pathname === "/api/admin/round/delete") return adminDeleteRound(env, body);
        if (url.pathname === "/api/admin/round") return adminRound(env, body);
        if (url.pathname === "/api/admin/result") return adminResult(env, body);
        if (url.pathname === "/api/admin/settle") return adminSettle(env, body);
        if (url.pathname === "/api/admin/grant") return adminGrant(env, body);
      }
      return fail("not_found", 404);
    } catch (e) {
      console.error("api error", e);
      return fail("server_error", 500);
    }
  },
};
