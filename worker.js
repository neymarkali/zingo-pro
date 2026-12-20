// ZINGO API (rebuild). Cloudflare Worker + D1. Static design is served from ./public.
// Tiers: free | pro | vip. Points follow the agreed rules (see POINTS / settle()).
import { CHALLENGE_SCHEMA, handleChallenge } from "./challenges.js";
import { hl, syncFixtures, syncWeekStep, syncLiveDay, diagnoseLineups } from "./highlightly.js";
import { ssList, ssDetail, ssTeam, ssStatus, ssMinute } from "./sportscore.js";
import { emitWebhook } from "./webhooks.js";
import { agentmailEnabled, agentInbox, sendAgentMail, handleAgentmailWebhook } from "./agentmail.js";
import { emitLogmoth, logmothRequestId } from "./logmoth.js";

const POINTS = { wdl: 2, btts: 1, cor: 1, car: 1, ex: 5, combo: 4 };
const TOTAL_POINTS = [3, 2, 1]; // exact, off by 1, off by 2
// Paid round economics: 250 SYP per subscriber, 40/25/15% to the top three,
// the remaining 20% covers running the competition.
const ENTRY_FEE = 250;
const PRIZE_SPLIT = [0.4, 0.25, 0.15];
// Each match closes on its own: no picking or editing 30 minutes before its kickoff.
const MATCH_LOCK_SECONDS = 30 * 60;
// A round is over about two hours after its last kickoff.
const ROUND_END_AFTER = 2 * 3600;
// Automatic weekly rounds: one round opens every Saturday at ROUND_START_HOUR (Damascus time)
// and lasts one full week. The next round opens on the next Saturday at midnight.
const ROUND_TZ = 3 * 3600;
const ROUND_START_HOUR = 0;
const ROUND_WEEKDAY = 6; // 0 = Sunday, 6 = Saturday
const ROUND_WEEK = 7 * 86400;
const AUTO_ROUND_OPEN_WINDOW = 24 * 3600; // retry after the slot for one day, then wait for next Saturday
const AUTO_ROUND_MIN = 15;
const AUTO_ROUND_MAX = 20;
// PRO plays a bigger round: more matches than FREE, across more days when possible.
const PRO_ROUND_MIN = 22;
const PRO_ROUND_MAX = 28;
const NAME_COOLDOWN_DAYS = 30;
// PRO and VIP are granted for a week, not a month.
const SUB_DAYS = 7;
const TIERS = ["free", "pro", "vip"];
// ---------- ranking / classes (تصنيف و كلسي) ----------
// Season id = ISO week (YYYY-Www). RP resets each season.
function seasonId(ts = Date.now()) {
  const d = new Date(ts);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const w = Math.ceil(((t - y) / 86400000 + 1) / 7);
  return t.getUTCFullYear() + "-W" + String(w).padStart(2, "0");
}
// tier thresholds (cumulative RP) — 6 tiers x 3 divisions
const RANK_TIERS = [
  { key: "bronze", name: "برونز", div: 3, min: 0 },
  { key: "bronze", name: "برونز", div: 2, min: 100 },
  { key: "bronze", name: "برونز", div: 1, min: 250 },
  { key: "silver", name: "فضة", div: 3, min: 500 },
  { key: "silver", name: "فضة", div: 2, min: 900 },
  { key: "silver", name: "فضة", div: 1, min: 1400 },
  { key: "gold", name: "ذهب", div: 3, min: 2000 },
  { key: "gold", name: "ذهب", div: 2, min: 2800 },
  { key: "gold", name: "ذهب", div: 1, min: 3800 },
  { key: "platinum", name: "بلاتين", div: 3, min: 5000 },
  { key: "platinum", name: "بلاتين", div: 2, min: 6500 },
  { key: "platinum", name: "بلاتين", div: 1, min: 8200 },
  { key: "diamond", name: "ماس", div: 3, min: 10000 },
  { key: "diamond", name: "ماس", div: 2, min: 12500 },
  { key: "diamond", name: "ماس", div: 1, min: 15500 },
  { key: "legend", name: "أسطورة", div: 1, min: 19000 },
];
function rankForRp(rp) {
  let cur = RANK_TIERS[0];
  for (const t of RANK_TIERS) if (rp >= t.min) cur = t; else break;
  const idx = RANK_TIERS.indexOf(cur);
  const next = RANK_TIERS[idx + 1] || null;
  return { tier: cur.key, name: cur.name, division: cur.div, rp, next_min: next ? next.min : null, progress: next ? Math.min(1, (rp - cur.min) / (next.min - cur.min)) : 1 };
}
async function addRp(env, tg, amount) {
  if (!amount) return;
  const s = seasonId();
  const t = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare("SELECT rp FROM z_ranks WHERE tg=? AND season=?").bind(tg, s).first();
  const cur = row ? Number(row.rp) : 0;
  await env.DB.prepare(
    "INSERT INTO z_ranks (tg,season,rp,updated_at) VALUES (?,?,?,?) ON CONFLICT(tg,season) DO UPDATE SET rp=excluded.rp, updated_at=excluded.updated_at"
  ).bind(tg, s, cur + amount, t).run();
}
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

// Level frames of the standalone app: one band per range, and the last band is level 30 only.
// A player may wear any frame their own level has opened; nothing higher ever unlocks early.
const LEVEL_FRAMES = [
  { id: "frame-blue", from: 1, to: 6 },
  { id: "frame-bronze", from: 7, to: 12 },
  { id: "frame-gold", from: 13, to: 18 },
  { id: "frame-crystal", from: 19, to: 23 },
  { id: "frame-crown", from: 24, to: 29 },
  { id: "frame-kasi", from: 30, to: 30 },
];
const levelFrameAt = (lvl) => LEVEL_FRAMES.find((f) => lvl >= f.from && lvl <= f.to) || LEVEL_FRAMES[LEVEL_FRAMES.length - 1];
// the frame a player wears: their own pick when the level has opened it, else their band's frame
function levelFrameFor(lvl, want) {
  return LEVEL_FRAMES.find((f) => f.id === want && f.from <= lvl) || levelFrameAt(lvl);
}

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
  `CREATE TABLE IF NOT EXISTS z_notifs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, tg TEXT NOT NULL, kind TEXT NOT NULL,
    title TEXT NOT NULL, body TEXT, at INTEGER NOT NULL, read_at INTEGER, ref TEXT)`,
  `CREATE INDEX IF NOT EXISTS z_notifs_tg ON z_notifs(tg, id DESC)`,
  `CREATE TABLE IF NOT EXISTS z_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT, tg TEXT NOT NULL, tier TEXT NOT NULL,
    round_id INTEGER NOT NULL, rank INTEGER NOT NULL, prize TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', at INTEGER NOT NULL, done_at INTEGER,
    wallet TEXT, wallet_no TEXT, holder TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS z_claims_u ON z_claims(tg, round_id)`,
  `CREATE TABLE IF NOT EXISTS z_sub_reqs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, tg TEXT NOT NULL, tier TEXT NOT NULL,
    price INTEGER NOT NULL, wallet TEXT NOT NULL, code TEXT NOT NULL UNIQUE,
    txn TEXT, status TEXT NOT NULL DEFAULT 'awaiting', at INTEGER NOT NULL,
    done_at INTEGER, days INTEGER)`,
  `CREATE INDEX IF NOT EXISTS z_sub_reqs_tg ON z_sub_reqs(tg, id DESC)`,
  `CREATE TABLE IF NOT EXISTS z_wheel (
    tg TEXT PRIMARY KEY, spins INTEGER NOT NULL DEFAULT 0, day INTEGER NOT NULL DEFAULT 0,
    last_prize TEXT, last_won_at INTEGER, updated_at INTEGER NOT NULL DEFAULT 0)`,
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
  `CREATE TABLE IF NOT EXISTS z_ranks (
    tg TEXT NOT NULL, season TEXT NOT NULL, rp INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL, PRIMARY KEY (tg, season))`,
  `CREATE INDEX IF NOT EXISTS z_ranks_season ON z_ranks(season, rp DESC)`,
  `CREATE TABLE IF NOT EXISTS z_push_tokens (
    token TEXT PRIMARY KEY,
    tg TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT 'android',
    updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS z_push_tokens_tg ON z_push_tokens(tg)`,
  `CREATE TABLE IF NOT EXISTS z_live_subs (
    tg TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    events TEXT NOT NULL DEFAULT '["goal"]',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (tg, target_type, target_id))`,
  `CREATE INDEX IF NOT EXISTS z_live_subs_target ON z_live_subs(target_type, target_id)`,
  `CREATE TABLE IF NOT EXISTS z_live_events (
    k TEXT PRIMARY KEY,
    sent_at INTEGER NOT NULL)`,
  // phone -> account, verified by a code sent on Telegram (standalone app login)
  `CREATE TABLE IF NOT EXISTS z_meta (k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS z_contacts (
    tg TEXT PRIMARY KEY, phone TEXT NOT NULL, linked_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS z_contacts_phone ON z_contacts(phone)`,
  `CREATE TABLE IF NOT EXISTS z_phone_auth (
    phone TEXT PRIMARY KEY, code_hash TEXT NOT NULL, tg TEXT, sent_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0)`,
  // social layer: reasons, leagues, duels, the double match, badges and notification settings
  `CREATE TABLE IF NOT EXISTS z_reasons (
    match_id INTEGER NOT NULL, tg TEXT NOT NULL, txt TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (match_id, tg))`,
  `CREATE TABLE IF NOT EXISTS z_reason_votes (
    match_id INTEGER NOT NULL, voter TEXT NOT NULL, reason_tg TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (match_id, voter))`,
  `CREATE TABLE IF NOT EXISTS z_leagues (
    id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    owner TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS z_league_members (
    league_id INTEGER NOT NULL, tg TEXT NOT NULL, joined_at INTEGER NOT NULL, PRIMARY KEY (league_id, tg))`,
  `CREATE TABLE IF NOT EXISTS z_duels (
    id INTEGER PRIMARY KEY AUTOINCREMENT, round_id INTEGER NOT NULL, match_id INTEGER NOT NULL,
    a TEXT NOT NULL, b TEXT NOT NULL, created_at INTEGER NOT NULL, parent INTEGER)`,
  `CREATE TABLE IF NOT EXISTS z_double (
    round_id INTEGER PRIMARY KEY, match_id INTEGER NOT NULL, announced_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS z_badges (tg TEXT NOT NULL, badge TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (tg, badge))`,
  `CREATE TABLE IF NOT EXISTS z_notif_prefs (tg TEXT PRIMARY KEY, prefs TEXT NOT NULL DEFAULT '{}')`,
  `CREATE TABLE IF NOT EXISTS z_notif_once (tg TEXT NOT NULL, k TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (tg, k))`,
  `CREATE TABLE IF NOT EXISTS z_polls (poll_id TEXT PRIMARY KEY, poll_key TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS z_poll_votes (poll_key TEXT NOT NULL, tg TEXT NOT NULL, opt INTEGER NOT NULL, poll_id TEXT, at INTEGER NOT NULL, PRIMARY KEY (poll_key, tg))`,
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
  try { await env.DB.prepare("ALTER TABLE z_players ADD COLUMN lframe TEXT").run(); } catch (e) { /* column already exists */ }
  try { await env.DB.prepare("ALTER TABLE z_players ADD COLUMN boost_credits INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { /* column already exists */ }
  try { await env.DB.prepare("ALTER TABLE z_rounds ADD COLUMN created_at INTEGER").run(); } catch (e) { /* column already exists */ }
  try { await env.DB.prepare("ALTER TABLE z_rounds ADD COLUMN ends_at INTEGER").run(); } catch (e) { /* column already exists */ }
  try { await env.DB.prepare("ALTER TABLE z_notifs ADD COLUMN ref TEXT").run(); } catch (e) { /* column already exists */ }
  try { await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS z_notifs_ref ON z_notifs(tg, ref) WHERE ref IS NOT NULL").run(); } catch (e) { /* index already exists */ }
  for (const sql of [
    "ALTER TABLE z_cmatches ADD COLUMN league_id INTEGER",
    "ALTER TABLE z_cmatches ADD COLUMN country_code TEXT",
    "ALTER TABLE z_cmatches ADD COLUMN country_name TEXT",
    "ALTER TABLE z_cmatches ADD COLUMN clock INTEGER",
  ]) { try { await env.DB.prepare(sql).run(); } catch (e) { /* column already exists */ } }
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
// The standalone Android app runs on its own local origin and sends its session in a header,
// so the API answers CORS. The Telegram Mini App is same-origin: these headers change nothing there.
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Session-Token, X-Telegram-Init-Data, X-Dev-User, X-Admin-Pass",
  "Access-Control-Max-Age": "86400",
};
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS_HEADERS },
  });
}
const fail = (error, status = 400) => json({ ok: false, error }, status);
const adminIds = (env) => new Set(String(env.ADMIN_IDS || "994708968").split(",").map((s) => s.trim()));
// The admin panel of the standalone app: ADMIN_PASS is a Worker secret the owner sets;
// it only ever travels in the X-Admin-Pass header over HTTPS and is compared in constant time.
function adminPassOk(env, given) {
  const want = String(env.ADMIN_PASS || "");
  if (!want || !given || want.length !== given.length) return false;
  let d = 0;
  for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ given.charCodeAt(i);
  return d === 0;
}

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
// Signed session for the standalone app (Android / PWA), where Telegram initData is not available.
const sessionSecret = (env) => String(env.SESSION_SECRET || botTokens(env)[0] || "zingo-local-dev-secret");
async function signSession(id, env) {
  const sig = hex(await hmac(new TextEncoder().encode(sessionSecret(env)), "session:" + id));
  return id + "." + sig;
}
// A session id is either a Telegram user id ("123456789") or a device account ("web:<uuid>").
const SESSION_ID_RE = /^(?:[0-9]{3,20}|web:[A-Za-z0-9-]{8,64})$/;
async function verifySession(token, env) {
  const t = String(token || "");
  const i = t.lastIndexOf(".");
  if (i <= 0) return null;
  const id = t.slice(0, i), sig = t.slice(i + 1);
  if (!SESSION_ID_RE.test(id)) return null;
  const want = hex(await hmac(new TextEncoder().encode(sessionSecret(env)), "session:" + id));
  return safeEqual(sig, want) ? id : null;
}
// ---------- phone login: the code arrives on Telegram ----------
// Digits only, and the last 9 digits are the key, so 0930… , +963 930… and 00963 930… match.
const normPhone = (v) => String(v || "").replace(/[^0-9]/g, "").replace(/^00/, "");
const phoneKey = (digits) => digits.slice(-9);
const hashCode = async (env, key, code) =>
  hex(await hmac(new TextEncoder().encode(sessionSecret(env)), "code:" + key + ":" + code));
async function tgCallWith(env, token, method, payload) {
  return fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  }).then((r) => r.json()).catch(() => null);
}
// Sends to one chat, trying every bot token until one can reach it.
async function tgSendTo(env, chatId, text) {
  for (const token of botTokens(env)) {
    const r = await tgCallWith(env, token, "sendMessage", { chat_id: chatId, text });
    if (r && r.ok) return true;
  }
  return false;
}
// The bot's @username, cached in z_meta, for the "open Telegram" button in the app.
async function botUsername(env) {
  const row = await env.DB.prepare("SELECT v FROM z_meta WHERE k='bot_username'").first().catch(() => null);
  if (row && row.v) return row.v;
  for (const token of botTokens(env)) {
    const r = await tgCallWith(env, token, "getMe", {});
    const u = r && r.ok && r.result && r.result.username;
    if (u) {
      await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES ('bot_username',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
        .bind(u).run().catch(() => {});
      return u;
    }
  }
  return "";
}
async function botLink(env) {
  const u = await botUsername(env);
  return u ? "https://t.me/" + u : "";
}
// APK download link: stored in z_meta so the owner can change it without redeploying.
// Falls back to the APK_URL Worker secret/env var when nothing is stored yet.
async function getApkUrl(env) {
  const row = await env.DB.prepare("SELECT v FROM z_meta WHERE k='apk_url'").first().catch(() => null);
  if (row && row.v) return String(row.v);
  return String(env.APK_URL || "").trim();
}
async function setApkUrl(env, url) {
  await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES ('apk_url',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .bind(String(url || "").trim()).run();
}
// Small key/value helpers on the same table (app version, notes, last size).
async function getMeta(env, key, fallback = "") {
  const row = await env.DB.prepare("SELECT v FROM z_meta WHERE k=?").bind(key).first().catch(() => null);
  return row && row.v != null ? String(row.v) : fallback;
}
async function setMeta(env, key, value) {
  await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .bind(key, String(value == null ? "" : value)).run();
}
// What an installed app compares itself with: newest version code, what changed and the
// download size. The size is read from the APK host (HEAD + Content-Length), so nobody
// has to type megabytes by hand. A new URL drops the stored size.
async function appVersionInfo(env) {
  const rows = (await env.DB.prepare(
    "SELECT k,v FROM z_meta WHERE k IN ('apk_code','apk_name','apk_notes','apk_min','apk_size')"
  ).all().catch(() => ({ results: [] }))).results || [];
  const meta = Object.fromEntries(rows.map((r) => [r.k, r.v]));
  const url = await getApkUrl(env);
  let size = Number(meta.apk_size) || 0;
  if (url && !size) {
    const head = await fetch(url, { method: "HEAD" }).catch(() => null);
    const len = head && head.ok ? Number(head.headers.get("content-length") || 0) : 0;
    if (len > 0) { size = len; await setMeta(env, "apk_size", String(len)).catch(() => {}); }
  }
  return {
    ok: true,
    code: Number(meta.apk_code) || 0,
    name: meta.apk_name || "",
    notes: meta.apk_notes || "",
    min: Number(meta.apk_min) || 0,
    url,
    size,
    size_mb: size ? Math.round((size / 1048576) * 10) / 10 : 0,
    web: await getMeta(env, "web_version", ""),
  };
}
// Accumulated bet codes: stored in z_meta so the owner can update them without redeploying.
const DEFAULT_BET_CODES = "1️⃣ 9315612   →   ريت 6x\n2️⃣ 9317157   →   ريت 14x\n3️⃣ 9313113   →   ريت 100x\n4️⃣ 9324625   →   ريت 165x";
async function getBetCodes(env) {
  const row = await env.DB.prepare("SELECT v FROM z_meta WHERE k='bet_codes'").first().catch(() => null);
  if (row && row.v) return String(row.v);
  return DEFAULT_BET_CODES;
}
async function setBetCodes(env, text) {
  await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES ('bet_codes',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .bind(String(text || "").trim()).run();
}
function formatBetCodes(text) {
  // Wrap every code (5+ digits) in <code> so tapping it copies instantly in Telegram.
  const body = String(text || "").trim().replace(/(\d{5,})/g, "<code>$1</code>");
  return "🎯 أكواد المراهنات المتراكمة — ZINGO\n━━━━━━━━━━━━━━━━━━\n" + body + "\n━━━━━━━━━━━━━━━━━━\n⚠️ للترفيه فقط • accumulator\n📲 افتح ZINGO وسجّل توقعاتك";
}
// The Telegram account behind a phone number. The number reaches us only when the
// player shares their contact with the bot (the keyboard button in /start).
async function accountForPhone(env, key) {
  const linked = await env.DB.prepare("SELECT tg FROM z_contacts WHERE phone=?").bind(key).first();
  return linked && linked.tg ? { tg: String(linked.tg) } : null;
}
// Creates a 6-digit code for a number and delivers it in the Telegram chat.
async function phoneStart(env, body) {
  const digits = normPhone(body && body.phone);
  if (digits.length < 8 || digits.length > 15) return fail("bad_phone");
  const key = phoneKey(digits);
  const prev = await env.DB.prepare("SELECT sent_at FROM z_phone_auth WHERE phone=?").bind(key).first();
  if (prev && now() - Number(prev.sent_at) < 20) return fail("too_soon", 429);
  const acc = await accountForPhone(env, key);
  if (!acc) return json({ ok: true, telegram: false, link: await botLink(env) });
  const link = await botLink(env);
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const sent = await tgSendTo(env, acc.tg,
    "🔐 رمز الدخول لتطبيق ZINGO: " + code + "\nصالح ١٠ دقايق. إذا ما طلبته إنت، تجاهل الرسالة ولا تشارك الرمز مع حدا.");
  if (!sent) return json({ ok: true, telegram: false, link });
  await env.DB.prepare(
    `INSERT INTO z_phone_auth (phone,code_hash,tg,sent_at,attempts) VALUES (?,?,?,?,0)
     ON CONFLICT(phone) DO UPDATE SET code_hash=excluded.code_hash,tg=excluded.tg,sent_at=excluded.sent_at,attempts=0`
  ).bind(key, await hashCode(env, key, code), acc.tg, now()).run();
  return json({ ok: true, telegram: true });
}
// Checks the code once; returns the Telegram id it was sent to, or an error code.
async function phoneVerify(env, body) {
  const digits = normPhone(body && body.phone);
  if (digits.length < 8 || digits.length > 15) return { error: "bad_phone" };
  const key = phoneKey(digits);
  const row = await env.DB.prepare("SELECT * FROM z_phone_auth WHERE phone=?").bind(key).first();
  if (!row) return { error: "bad_code" };
  if (now() - Number(row.sent_at) > 600) {
    await env.DB.prepare("DELETE FROM z_phone_auth WHERE phone=?").bind(key).run();
    return { error: "code_expired" };
  }
  if (Number(row.attempts) >= 5) {
    await env.DB.prepare("DELETE FROM z_phone_auth WHERE phone=?").bind(key).run();
    return { error: "too_many_attempts" };
  }
  const want = await hashCode(env, key, String((body && body.code) || "").replace(/[^0-9]/g, ""));
  if (!safeEqual(want, String(row.code_hash))) {
    await env.DB.prepare("UPDATE z_phone_auth SET attempts=attempts+1 WHERE phone=?").bind(key).run();
    return { error: "bad_code" };
  }
  await env.DB.prepare("DELETE FROM z_phone_auth WHERE phone=?").bind(key).run();
  return { tg: String(row.tg || ""), key };
}
// Signs in to the Telegram account that owns the number (same D1 rows, same name/points).
async function phoneLogin(env, body) {
  const v = await phoneVerify(env, body);
  if (v.error) return fail(v.error, v.error === "bad_code" ? 401 : 400);
  if (!/^[0-9]{3,20}$/.test(v.tg)) return fail("no_telegram_account", 403);
  return json({ ok: true, id: v.tg, token: await signSession(v.tg, env) });
}
async function authUser(request, env) {
  if (env.DEV_AUTH === "1") {
    const dev = request.headers.get("X-Dev-User");
    if (dev) return { id: String(dev) };
  }
  const session = request.headers.get("X-Session-Token") || "";
  if (session) {
    const id = await verifySession(session, env);
    return id ? { id } : { reason: "bad_session" };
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
    // a combo is verdict + BTTS verdict: "1Y" home win with both scoring, "1N"
    // home win without both scoring, and so on for X and 2.
    if (p.combo && !p.wdl && !p.btts && (tier === "free" || tier === "pro") && p.combo[0] === res && (p.combo[1] === "Y") === (m.hg > 0 && m.ag > 0)) pts += POINTS.combo;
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
  if (p.combo && !p.wdl && !p.btts && tier === "free" && p.combo[0] === res && (p.combo[1] === "Y") === (m.hg > 0 && m.ag > 0)) x += XP.extraOption;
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
  const titles = await titleStats(env, user.id);
  const titleFrame = titleFrameOn(titles) ? TITLE_FRAME : null;
  const awardsAll = titleFrame ? [...new Set([...awards, titleFrame])] : awards;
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
  const allFrames = acc.admin ? [...FRAMES] : awardsAll;
  const lvl = levelOf(xp, !!acc.admin);
  const rRow = await env.DB.prepare("SELECT rp FROM z_ranks WHERE tg=? AND season=?").bind(user.id, seasonId()).first();
  const rank = rankForRp(rRow ? Number(rRow.rp) : 0);
  const contact = await env.DB.prepare("SELECT phone FROM z_contacts WHERE tg=?").bind(user.id).first();
  const badges = await badgesOf(env, user.id);
  const streak = await streakOf(env, user.id);
  // PRO interest poll: the app gate stays locked until the player answers once
  const pollRow = await env.DB.prepare("SELECT 1 x FROM z_poll_votes WHERE poll_key=? AND tg=? AND opt>=0").bind(PRO_POLL_KEY, user.id).first().catch(() => null);
  const poll_voted = !!pollRow;
  return json({ ok: true, badges, streak, poll_voted, contact: { phone: (contact && contact.phone) || null, telegram: /^[0-9]{3,20}$/.test(user.id) }, player: p && { name: p.name, emblem: p.emblem, frame: p.frame || titleFrame, lframe: levelFrameFor(lvl.level, p.lframe).id, level_frames: LEVEL_FRAMES.filter((f) => f.from <= lvl.level).map((f) => f.id) }, titles, access: acc, name_locked_days: days, frames: allFrames, level: levelOf(xp, !!acc.admin), achievements, legend, rank, paid_open: env.PAID_OPEN === "1", consent_ok, terms_version: TERMS_VERSION });
}

// One mandatory answer to the PRO interest poll (the app / Mini App calls this).
async function savePollVote(env, user, body) {
  const opt = Number(body && body.opt);
  if (!Number.isInteger(opt) || opt < 0 || opt >= PRO_POLL_OPTIONS.length) return fail("bad_option");
  await env.DB.prepare(
    "INSERT INTO z_poll_votes (poll_key, tg, opt, poll_id, at) VALUES (?,?,?,?,?) ON CONFLICT(poll_key, tg) DO UPDATE SET opt=excluded.opt, poll_id=excluded.poll_id, at=excluded.at"
  ).bind(PRO_POLL_KEY, user.id, opt, "app", now()).run();
  return json({ ok: true, voted: true });
}

async function saveProfile(env, user, body) {
  const cons = await env.DB.prepare("SELECT version FROM z_consent WHERE tg=?").bind(user.id).first();
  if (!cons || cons.version !== TERMS_VERSION) return fail("consent_required", 403);
  const acc = await access(env, user.id);
  const cur = await env.DB.prepare("SELECT * FROM z_players WHERE tg=?").bind(user.id).first();
  const t = now();
  let emblem = body.emblem != null ? Number(body.emblem) : cur ? cur.emblem : 0;
  if (!Number.isInteger(emblem) || emblem < 0 || emblem >= EMBLEM_COUNT) return fail("bad_emblem");
  const xpRow = await env.DB.prepare("SELECT xp FROM z_xp WHERE tg=?").bind(user.id).first();
  const lvl = levelOf(xpRow ? xpRow.xp : 0, !!acc.admin).level;
  let lframe = body.level_frame !== undefined ? (body.level_frame ? String(body.level_frame) : null) : cur ? cur.lframe : null;
  if (lframe) {
    const pick = LEVEL_FRAMES.find((f) => f.id === lframe);
    if (!pick) return fail("bad_frame");
    if (pick.from > lvl) return fail("frame_locked", 403);
  }
  let frame = body.frame !== undefined ? body.frame : cur ? cur.frame : null;
  if (frame) {
    if (!FRAMES.includes(frame)) return fail("bad_frame");
    let owned = acc.admin || !!(await env.DB.prepare("SELECT 1 x FROM z_awards WHERE tg=? AND frame=?").bind(user.id, frame).first());
    // the golden title frame is computed from the settled rounds, never written to z_awards
    if (!owned && frame === TITLE_FRAME) owned = titleFrameOn(await titleStats(env, user.id));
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
      `INSERT INTO z_players (tg,name,name_key,name_changed_at,emblem,frame,lframe,created_at) VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(tg) DO UPDATE SET name=excluded.name,name_key=excluded.name_key,name_changed_at=excluded.name_changed_at,emblem=excluded.emblem,frame=excluded.frame,lframe=excluded.lframe`
    ).bind(user.id, name, key, changed, emblem, frame || null, lframe || null, t).run();
  } catch (e) {
    if (String(e).includes("UNIQUE")) return fail("name_taken", 409);
    throw e;
  }
  return me(env, user);
}

// ---------- push tokens (FCM) for the standalone Android app ----------
async function registerPush(env, user, body) {
  const token = String((body && body.token) || "").trim();
  if (!token || token.length < 20 || token.length > 4096) return fail("bad_token");
  const platform = String((body && body.platform) || "android").slice(0, 16);
  await env.DB.prepare(
    `INSERT INTO z_push_tokens (token, tg, platform, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(token) DO UPDATE SET tg=excluded.tg, platform=excluded.platform, updated_at=excluded.updated_at`
  ).bind(token, user.id, platform, now()).run();
  return json({ ok: true });
}
async function unregisterPush(env, user, body) {
  const token = String((body && body.token) || "").trim();
  if (!token) return fail("bad_token");
  await env.DB.prepare("DELETE FROM z_push_tokens WHERE token=? AND tg=?").bind(token, user.id).run();
  return json({ ok: true });
}

// ---------- live match/league notification subscriptions ----------
const LIVE_EVENTS = ["goal", "card", "corner"];
async function getLiveSubs(env, user) {
  const rows = await env.DB.prepare("SELECT target_type,target_id,events FROM z_live_subs WHERE tg=?").bind(user.id).all().catch(() => null);
  const out = [];
  for (const r of (rows && rows.results) || []) {
    let evs = [];
    try { evs = JSON.parse(r.events || "[]"); } catch (e) { evs = ["goal"]; }
    out.push({ type: r.target_type, id: r.target_id, events: evs });
  }
  return json({ ok: true, subs: out });
}
async function saveLiveSub(env, user, body) {
  const type = String((body && body.type) || "").trim();
  const id = String((body && body.id) || "").trim();
  if (type !== "match" && type !== "league") return fail("bad_type");
  if (!id) return fail("bad_id");
  const evs = Array.isArray(body && body.events) ? body.events.filter((x) => LIVE_EVENTS.includes(x)) : ["goal"];
  const events = evs.length ? evs : ["goal"];
  await env.DB.prepare("INSERT INTO z_live_subs (tg,target_type,target_id,events,created_at) VALUES (?,?,?,?,?) ON CONFLICT(tg,target_type,target_id) DO UPDATE SET events=excluded.events").bind(user.id, type, id, JSON.stringify(events), now()).run();
  return json({ ok: true, type, id, events });
}
async function deleteLiveSub(env, user, body) {
  const type = String((body && body.type) || "").trim();
  const id = String((body && body.id) || "").trim();
  if (!type || !id) return fail("bad_params");
  await env.DB.prepare("DELETE FROM z_live_subs WHERE tg=? AND target_type=? AND target_id=?").bind(user.id, type, id).run();
  return json({ ok: true });
}

// ---------- telling the phone while the app is closed ----------
// addNotif only writes a row that the app reads when it opens. These two channels send
// the same line out: a Telegram message for a Telegram account, and an FCM push for the
// installed Android app. Only personal events are sent out. A finished round notifies
// many players at once, so it stays on the bell inside the app.
const PUSH_KINDS = new Set(["duel", "claim", "sub", "wheel", "league", "double", "lock"]);
const PUSH_SCREEN = { duel: "matches", double: "matches", lock: "matches", claim: "me", sub: "me", wheel: "me", league: "me" };
const b64u = (bytes) => {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const pemBytes = (pem) => {
  const raw = atob(String(pem).replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
};
let fcmAuth = { token: "", until: 0, project: "" };
// FCM_SA_JSON is the service account JSON from Firebase (Project settings → Service accounts).
async function fcmAccess(env) {
  const raw = String(env.FCM_SA_JSON || "").trim();
  if (!raw) return null;
  if (fcmAuth.token && fcmAuth.until > now()) return fcmAuth;
  try {
    const sa = JSON.parse(raw);
    const key = await crypto.subtle.importKey("pkcs8", pemBytes(sa.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const iat = now();
    const head = b64u(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
    const claim = b64u(new TextEncoder().encode(JSON.stringify({
      iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3500,
    })));
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head + "." + claim));
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: head + "." + claim + "." + b64u(sig) }),
    });
    const j = await r.json().catch(() => null);
    if (!j || !j.access_token) return null;
    fcmAuth = { token: j.access_token, until: now() + Math.max(120, Number(j.expires_in) || 3000) - 120, project: sa.project_id };
    return fcmAuth;
  } catch (e) { return null; }
}
async function fcmPush(env, tg, title, body, screen, opts = {}) {
  if (!env.FCM_SA_JSON) return;
  const rows = await env.DB.prepare("SELECT token FROM z_push_tokens WHERE tg=?").bind(String(tg)).all().catch(() => null);
  const tokens = ((rows && rows.results) || []).map((x) => x.token).filter(Boolean).slice(0, 6);
  if (!tokens.length) return;
  const auth = await fcmAccess(env);
  if (!auth || !auth.project) return;
  const url = "https://fcm.googleapis.com/v1/projects/" + auth.project + "/messages:send";
  const notif = {
    icon: opts.icon || "ic_stat_icon", color: "#E6BF4D", sound: opts.sound || "default",
    visibility: "PUBLIC", notification_priority: "PRIORITY_MAX",
    ...(opts.channel ? { channel_id: opts.channel } : {}),
  };
  const data = { screen, ...(opts.data || {}) };
  const dead = [];
  for (const token of tokens) {
    const r = await fetch(url, {
      method: "POST",
      headers: { authorization: "Bearer " + auth.token, "content-type": "application/json" },
      body: JSON.stringify({ message: { token, notification: { title, body }, data, android: { priority: "high", notification: notif } } }),
    }).catch(() => null);
    if (!r) continue;
    if (r.ok) continue;
    if (r.status === 401) fcmAuth = { token: "", until: 0, project: "" };
    const j = await r.json().catch(() => null);
    const code = j && j.error && j.error.status;
    if (r.status === 404 || code === "NOT_FOUND" || code === "INVALID_ARGUMENT") dead.push(token);
  }
  if (dead.length) {
    await env.DB.prepare("DELETE FROM z_push_tokens WHERE token IN (" + dead.map(() => "?").join(",") + ")").bind(...dead).run().catch(() => {});
  }
}
async function pushOut(env, tg, kind, title, body) {
  if (!PUSH_KINDS.has(kind)) return;
  const screen = PUSH_SCREEN[kind] || "me";
  const id = String(tg);
  const jobs = [fcmPush(env, id, title, body, screen).catch(() => {})];
  // The bot can only message a chat that started it. A failed send is ignored.
  if (env.TG_PUSH !== "0" && /^\d{3,}$/.test(id)) jobs.push(tgSendTo(env, id, "🔔 " + title + "\n" + body).catch(() => {}));
  await Promise.all(jobs);
}

// ---------- live pitch: English Premier League via Highlightly (key stays a Worker secret) ----------
// Upstream refreshes once a minute. We keep a 20s snapshot cache and never call the
// provider more than once per 55s for the same match, so opening the screen is cheap.
const EPL_LEAGUE_ID = 33973;
const LIVE_CACHE_MS = 20000;
const LIVE_UPSTREAM_MS = 120000;
const liveSnap = new Map();   // matchId -> { t, data }
const liveRaw = new Map();    // matchId -> { t, raw }
let liveListCache = { t: 0, data: null };
const TEAM_AR = {
  "arsenal": "أرسنال", "aston villa": "أستون فيلا", "bournemouth": "بورنموث", "brentford": "برينتفورد",
  "brighton": "برايتون", "brighton & hove albion": "برايتون", "burnley": "بيرنلي", "chelsea": "تشيلسي",
  "crystal palace": "كريستال بالاس", "everton": "إيفرتون", "fulham": "فولهام", "leeds": "ليدز",
  "leeds united": "ليدز", "liverpool": "ليفربول", "manchester city": "مانشستر سيتي", "man city": "مانشستر سيتي",
  "manchester united": "مانشستر يونايتد", "man united": "مانشستر يونايتد", "newcastle": "نيوكاسل",
  "newcastle united": "نيوكاسل", "nottingham forest": "نوتينغهام فورست", "sunderland": "ساندرلاند",
  "tottenham": "توتنهام", "tottenham hotspur": "توتنهام", "west ham": "وست هام", "west ham united": "وست هام",
  "wolves": "وولفرهامبتون", "wolverhampton": "وولفرهامبتون", "wolverhampton wanderers": "وولفرهامبتون",
};
const arTeam = (name) => {
  const raw = String(name || "").trim();
  if (!raw) return "فريق";
  const key = raw.toLowerCase();
  if (TEAM_AR[key]) return TEAM_AR[key];
  for (const [en, ar] of Object.entries(TEAM_AR)) if (key.includes(en)) return ar;
  return raw;
};
const parseMinute = (t) => {
  const m = String(t == null ? "" : t).match(/(\d+)/);
  return m ? Number(m[1]) : 0;
};
const liveState = (desc) => {
  const d = String(desc || "").trim(), s = d.toLowerCase();
  // Old rows stored the Arabic text we show. Read those too, so a finished
  // match is never marked live again.
  if (/half.?time|بين الشوطين/.test(s)) return { status: "ht", text: "نهاية الشوط الأول" };
  if (/finished|full.?time|awarded|انتهت|نهاية المباراة/.test(s)) return { status: "ft", text: "انتهت المباراة" };
  if (/not started|to be announced|لم تبدأ/.test(s)) return { status: "upcoming", text: "لم تبدأ" };
  if (/postponed|مؤجلة/.test(s)) return { status: "off", text: "مؤجلة" };
  if (/cancelled|abandoned|suspended|interrupted|متوقفة|ملغاة/.test(s)) return { status: "off", text: "متوقفة" };
  if (/first half|الشوط الأول/.test(s)) return { status: "live", text: "الشوط الأول" };
  if (/second half|الشوط الثاني/.test(s)) return { status: "live", text: "الشوط الثاني" };
  if (/extra time|وقت إضافي/.test(s)) return { status: "live", text: "وقت إضافي" };
  if (/penalt|ركلات جزاء|ركلات ترجيح/.test(s)) return { status: "live", text: "ركلات جزاء" };
  if (/break time|استراحة/.test(s)) return { status: "live", text: "استراحة" };
  if (/in progress|live|مباشر/.test(s)) return { status: "live", text: "مباشر" };
  return { status: d ? "live" : "upcoming", text: d || "لم تبدأ" };
};
const inferLive = (st, kickoff, nowSec) => {
  const s = (st && st.status) || "upcoming";
  if (s !== "upcoming") return st || { status: s, text: (st && st.text) || "" };
  const k = Number(kickoff) || 0;
  if (!k) return st || { status: "upcoming", text: "لم تبدأ" };
  const diff = (Number(nowSec) || now()) - k;
  if (diff >= 0 && diff < 115 * 60) return { status: "live", text: "مباشر" };
  if (diff >= 115 * 60) return { status: "ft", text: "انتهت المباراة" };
  return st || { status: "upcoming", text: "لم تبدأ" };
};
const scorePair = (state) => {
  const raw = state && state.score && state.score.current;
  const m = String(raw || "").match(/(\d+)\s*-\s*(\d+)/);
  return m ? { hg: Number(m[1]), ag: Number(m[2]) } : { hg: null, ag: null };
};
const hashKey = (s) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};
function liveEvents(raw, home, away) {
  const H = arTeam(home && home.name), A = arTeam(away && away.name);
  const sideOf = (t) => {
    if (t && t.id != null && home && home.id != null && Number(t.id) === Number(home.id)) return "home";
    if (t && t.id != null && away && away.id != null && Number(t.id) === Number(away.id)) return "away";
    const n = String((t && t.name) || "").toLowerCase();
    if (n && n === String((home && home.name) || "").toLowerCase()) return "home";
    return "away";
  };
  const out = [];
  let ord = 0;
  for (const ev of raw || []) {
    const rawType = String(ev.type || "");
    const lt = rawType.toLowerCase();
    const minute = parseMinute(ev.time);
    let side = sideOf(ev.team);
    let type = "info", text = "";
    const player = String(ev.player || "").trim();
    const name = () => (side === "home" ? H : A);
    if (lt === "goal" || lt === "penalty") {
      type = "goal"; text = "هدف لـ " + name() + (player ? " — " + player : "");
    } else if (lt === "own goal") {
      side = side === "home" ? "away" : "home";
      type = "goal"; text = "هدف عكسي لـ " + name() + (player ? " — " + player : "");
    } else if (lt === "missed penalty") {
      type = "shot"; text = "ركلة جزاء لـ " + name() + (player ? " — " + player : "") + " (مهدرة)";
    } else if (lt.includes("yellow")) {
      type = "card"; text = "بطاقة صفراء لـ " + name() + (player ? " — " + player : "");
    } else if (lt.includes("red")) {
      type = "card"; text = "بطاقة حمراء لـ " + name() + (player ? " — " + player : "");
    } else if (lt.includes("corner")) {
      type = "corner"; text = "ركنية لـ " + name();
    } else if (lt === "var goal confirmed") {
      type = "var"; text = "فار: تأكيد الهدف";
    } else if (lt.startsWith("var goal cancelled")) {
      type = "var"; text = "فار: إلغاء الهدف";
    } else if (lt === "var penalty") {
      type = "var"; text = "فار: مراجعة ركلة جزاء";
    } else if (lt === "var penalty cancelled") {
      type = "var"; text = "فار: إلغاء ركلة جزاء";
    } else if (lt === "substitution") {
      type = "info"; text = "تبديل لـ " + name();
    } else {
      type = "info"; text = rawType || "حدث";
    }
    if (!type || ev.time == null) continue;
    out.push({ id: "e" + hashKey([rawType, ev.time, ev.team && ev.team.id, ev.playerId || player, side].join("|")), minute, type, side, team: side === "home" ? H : A, player, text, _ord: ord++, _shot: false });
  }
  // provider shots become "shot" events so the ball moves to the goal
  for (const [sd, tm] of [["home", home], ["away", away]]) {
    for (const sh of ((tm && tm.shots) || []).slice(-12)) {
      const tstr = String((sh && sh.time) || "").replace(/'/g, "");
      const minute = parseMinute(tstr);
      const player = String((sh && sh.playerName) || "").trim();
      const name = arTeam(tm && tm.name);
      out.push({ id: "s" + hashKey(["shot", tstr, tm && tm.id, player, sh && sh.outcome, sd].join("|")), minute, type: "shot", side: sd, team: name, player, text: "تسديدة لـ " + name + (player ? " — " + player : ""), _ord: ord++, _shot: true });
    }
  }
  out.sort((a, b) => (a.minute - b.minute) || (a._ord - b._ord));
  // a shot on the same minute as a goal is the goal itself: keep only the goal
  const goals = out.filter((e) => e.type === "goal");
  return out
    .filter((e) => !(e._shot && goals.some((g) => g.side === e.side && Math.abs(g.minute - e.minute) <= 1)))
    .map(({ _ord, _shot, ...e }) => e);
}
function liveSnapshot(raw) {
  const state = raw.state || {};
  const st = liveState(state.description);
  const sc = scorePair(state);
  const home = raw.homeTeam || {}, away = raw.awayTeam || {};
  const events = liveEvents(raw.events || [], home, away);
  const lastMin = events.length ? events[events.length - 1].minute : 0;
  const clock = state.clock != null && Number.isFinite(Number(state.clock)) ? Number(state.clock) : lastMin;
  return {
    ok: true, match_id: Number(raw.id), league: (raw.league && raw.league.name) || "Premier League",
    home: { name: arTeam(home.name), logo: home.logo || null, score: sc.hg != null ? sc.hg : 0 },
    away: { name: arTeam(away.name), logo: away.logo || null, score: sc.ag != null ? sc.ag : 0 },
    minute: clock, status: st.status, status_text: st.text, events, updated_at: now(),
    kickoff: Math.floor(Date.parse(raw.date) / 1000) || null,
  };
}
async function liveUpstream(env, id) {
  const c = liveRaw.get(id);
  if (c && Date.now() - c.t < LIVE_UPSTREAM_MS) return c.raw;
  const r = await hl(env, "/matches/" + encodeURIComponent(id), { cacheMin: 1 });
  if (r.error) return { error: r.error };
  const d = r.data && r.data.data;
  const raw = Array.isArray(r.data) ? r.data[0] : (Array.isArray(d) ? d[0] : (d && d.id ? d : (r.data && r.data.id ? r.data : null)));
  if (!raw || !raw.id) return { error: "bad_match" };
  liveRaw.set(id, { t: Date.now(), raw });
  return raw;
}
// Notify subscribers (match/league) and pick owners about new live events.
async function liveEventAlerts(env, snap) {
  const matchId = Number(snap.match_id);
  const events = (snap.events || []).filter((e) => ["goal", "card", "corner"].includes(e.type));
  if (!events.length) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS z_live_events (k TEXT PRIMARY KEY, sent_at INTEGER)").run().catch(() => {});
  // recipients from match + league subscriptions
  const subsRows = await env.DB.prepare(
    "SELECT tg,events,target_type FROM z_live_subs WHERE (target_type='match' AND target_id=?) OR (target_type='league' AND target_id=?)"
  ).bind(String(matchId), String(snap.league || "")).all().catch(() => null);
  const subMap = new Map();
  for (const r of (subsRows && subsRows.results) || []) {
    let evs = [];
    try { evs = JSON.parse(r.events || "[]"); } catch (e) { evs = ["goal"]; }
    subMap.set(String(r.tg), evs);
  }
  // pick owners (goal notifications, backward compat)
  const pickRows = await env.DB.prepare(
    "SELECT DISTINCT p.tg FROM z_picks p JOIN z_matches m ON m.id=p.match_id WHERE m.ext_id=?"
  ).bind(matchId).all().catch(() => null);
  const pickTgs = ((pickRows && pickRows.results) || []).map((x) => String(x.tg)).filter(Boolean);
  for (const ev of events) {
    const key = ev.type + ":" + matchId + ":" + ev.id;
    const res = await env.DB.prepare("INSERT OR IGNORE INTO z_live_events (k,sent_at) VALUES (?,?)").bind(key, now()).run().catch(() => null);
    if (!res || Number(res.meta && res.meta.changes) === 0) continue;
    const scoreLine = snap.home.name + " " + snap.home.score + " - " + snap.away.score + " " + snap.away.name;
    const who = (ev.player ? ev.player + " • " : "") + (ev.team || "");
    const minuteLine = ev.minute != null ? "الدقيقة " + ev.minute + "'" : "";
    const detail = [who, minuteLine].filter(Boolean).join(" • ");
    let title = "", body = detail, channel = "zingo_goal_v1", sound = "goal", icon = "ic_stat_goal";
    if (ev.type === "goal") {
      title = "⚽ هدف! " + scoreLine;
      if (/عكسي/.test(ev.text || "")) body = "هدف عكسي • " + detail;
      else if (/ركلة جزاء|penalty/i.test(ev.text || "")) body = "ركلة جزاء • " + detail;
    } else if (ev.type === "card") {
      const red = /حمراء|red/i.test(ev.text || "");
      title = (red ? "🟥 بطاقة حمراء — " : "🟨 بطاقة صفراء — ") + scoreLine;
      channel = "zingo_card_v1"; sound = "card"; icon = "ic_stat_card";
    } else {
      title = "🚩 ركنية — " + scoreLine;
      channel = "zingo_corner_v1"; sound = "corner"; icon = "ic_stat_corner";
    }
    const opts = { channel, sound, icon, data: { event: ev.type, match_id: String(matchId) } };
    const recipients = new Set();
    for (const [tg, evs] of subMap) if (evs.includes(ev.type)) recipients.add(tg);
    if (ev.type === "goal") for (const tg of pickTgs) recipients.add(tg);
    for (const tg of recipients) await fcmPush(env, tg, title, body, "live", opts).catch(() => {});
  }
}
// ---------- SportScore: live scores, goals and cards (free, no key) ----------
const ssMap = new Map(); // z_cmatches id -> { t, id } (its SportScore short match id)

// Team name -> SportScore slug candidates ("Sevilla FC" -> "sevilla-fc", "sevilla").
function ssSlugs(name) {
  const base = String(name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const out = [];
  const add = (s) => { if (s && !out.includes(s)) out.push(s); };
  add(base);
  const drop = new Set(["fc", "cf", "sc", "ac", "afc", "club", "cd", "ud", "sv", "the"]);
  const words = base.split("-").filter(Boolean);
  const keep = words.filter((w) => !drop.has(w));
  if (keep.length && keep.length < words.length) add(keep.join("-"));
  return out;
}

// Find the SportScore match id of one of our matches (z_cmatches row) by teams + kickoff.
async function ssIdFor(env, row) {
  const key = Number(row.id);
  const c = ssMap.get(key);
  if (c && Date.now() - c.t < (c.id ? 300000 : 90000)) return c.id;
  const ko = Number(row.kickoff) || 0;
  const near = (x) => Math.abs(Math.floor(Date.parse(x.time) / 1000) - ko) < 6 * 3600;
  const sameTeams = (x) => (sameName(x.home, row.home) && sameName(x.away, row.away)) || (sameName(x.home, row.away) && sameName(x.away, row.home));
  const ok = (x) => near(x) && sameTeams(x);
  let id = null;
  const list = await ssList().catch(() => null);
  if (list && !list.error) {
    const hit = (list.matches || []).find(ok);
    if (hit && hit._id) id = hit._id;
  }
  // not in the live/next page: look at the team pages (home team, then away team)
  if (!id) {
    for (const name of [row.home, row.away]) {
      for (const slug of ssSlugs(name).slice(0, 2)) {
        const r = await ssTeam(slug, 20).catch(() => null);
        if (!r || r.error || !r.team) continue;
        const hit = (r.matches || []).find(ok);
        if (hit && hit._id) id = hit._id;
        break; // this slug is a real team page, so the other spellings are not needed
      }
      if (id) break;
    }
  }
  ssMap.set(key, { t: Date.now(), id });
  return id;
}

// Build the live snapshot the app expects from a SportScore match detail.
function ssSnapshot(m, ourId) {
  const st = ssStatus(m);
  const H = arTeam(m.home), A = arTeam(m.away);
  const minute = st.status === "upcoming" ? null : ssMinute(m);
  const events = [];
  for (const x of m.incidents || []) {
    const t = String(x.type || ""), tl = t.toLowerCase();
    const side = x.side === "away" ? "away" : "home";
    const team = side === "home" ? H : A;
    const player = String(x.player || "").trim();
    let type = null, text = "";
    if (x.is_goal || /\bgoal\b/.test(tl)) {
      type = "goal";
      if (/own/.test(tl)) text = "هدف عكسي لـ " + team;
      else if (/penalt/.test(tl)) text = "هدف لـ " + team + " (ركلة جزاء)";
      else text = "هدف لـ " + team;
      if (player && !/own/.test(tl)) text += " — " + player;
    } else if (x.is_card || /card/.test(tl)) {
      type = "card";
      text = (/red/.test(tl) ? "بطاقة حمراء" : "بطاقة صفراء") + " — " + team + (player ? " — " + player : "");
    } else if (/corner/.test(tl)) {
      type = "corner";
      text = "ركنية لـ " + team;
    }
    if (!type) continue;
    events.push({ id: "s" + hashKey(["ss", m.id, x.time, t, side, player].join("|")), minute: x.time != null ? Number(x.time) : 0, type, side, team, player, text });
  }
  events.sort((a, b) => a.minute - b.minute);
  const num = (v) => (v === "" || v == null ? 0 : Number(v) || 0);
  return {
    ok: true, match_id: ourId, league: m.competition || "",
    home: { name: H, logo: m.home_logo || null, score: num(m.home_score) },
    away: { name: A, logo: m.away_logo || null, score: num(m.away_score) },
    minute, status: st.status, status_text: st.text, events,
    kickoff: Math.floor(Date.parse(m.time) / 1000) || null, updated_at: now(), source: "sportscore",
  };
}

// Save a snapshot (cache + z_cmatches row) and send goal/card alerts for new events.
async function persistLive(env, data, raw) {
  // keep the full snapshot (with events) so the pitch still shows cards and corners
  // when the provider is busy or out of quota
  try {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS z_live_cache (match_id INTEGER PRIMARY KEY, data TEXT, updated_at INTEGER)").run();
    await env.DB.prepare("INSERT INTO z_live_cache (match_id,data,updated_at) VALUES (?,?,?) ON CONFLICT(match_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at")
      .bind(Number(data.match_id), JSON.stringify(data), now()).run();
  } catch (e) { /* best effort */ }
  // persist the live score/state so the matches list (which reads z_cmatches) stays current
  try {
    const src = String((raw && raw.state && raw.state.description) || "").trim();
    const canon = { ft: "Finished", ht: "Half Time", upcoming: "Not started", off: "Postponed", live: "Live" };
    await env.DB.prepare("UPDATE z_cmatches SET hg=?,ag=?,state=?,clock=?,updated_at=? WHERE id=?")
      .bind(data.home.score, data.away.score, src || canon[data.status] || data.status, data.minute != null ? Number(data.minute) : null, now(), Number(data.match_id)).run();
  } catch (e) { /* best effort */ }
  if (data.status === "live" || data.status === "ht") await liveEventAlerts(env, data).catch(() => {});
}

async function liveMatchSS(env, id) {
  // SportScore: free, no daily quota — score, minute, goals and cards (no corners/shots).
  try {
    const row = await env.DB.prepare("SELECT id,league,home,away,kickoff FROM z_cmatches WHERE id=?").bind(Number(id)).first().catch(() => null);
    if (row && row.kickoff) {
      const ssId = await ssIdFor(env, row);
      if (ssId) {
        const det = await ssDetail(ssId);
        if (!det.error) {
          const data = ssSnapshot(det.match, Number(id));
          liveSnap.set(id, { t: Date.now(), data });
          await persistLive(env, data, null);
          return { data };
        }
      }
    }
  } catch (e) { /* fall through */ }
  return null;
}
async function liveMatch(env, id) {
  const c = liveSnap.get(id);
  if (c && Date.now() - c.t < LIVE_CACHE_MS) return { data: c.data };
  // Highlightly first: richer data (goals, cards, shots, corners) when quota allows.
  if (hasProvider(env)) {
    try {
      const raw = await liveUpstream(env, id);
      if (raw && !raw.error) {
        const data = liveSnapshot(raw);
        liveSnap.set(id, { t: Date.now(), data });
        await persistLive(env, data, raw);
        return { data };
      }
    } catch (e) { /* fall through to SportScore */ }
  }
  // SportScore fallback (free, no quota): score, minute, goals and cards.
  const ss = await liveMatchSS(env, id);
  if (ss) return ss;
  // fallback to the last good snapshot so cards, corners and events stay on the pitch
  try {
    const s = await env.DB.prepare("SELECT data FROM z_live_cache WHERE match_id=?").bind(Number(id)).first();
    if (s && s.data) {
      const data = JSON.parse(s.data);
      const k = Number(data.kickoff) || 0;
      if (k && ["live", "ht"].includes(data.status) && now() - k > 115 * 60) { data.status = "ft"; data.status_text = "انتهت المباراة"; }
      else if (k && data.status === "upcoming" && now() >= k) { data.status = "live"; data.status_text = "مباشر"; }
      data.updated_at = now();
      liveSnap.set(id, { t: Date.now(), data });
      return { data };
    }
  } catch (e) { /* ignore */ }
  // fallback to the cached DB row so the pitch never says "no connection"
  try {
    const r = await env.DB.prepare("SELECT id,league,home,away,home_logo,away_logo,kickoff,state,hg,ag,clock FROM z_cmatches WHERE id=?").bind(id).first();
    if (r) {
      const st = inferLive(liveState(r.state), r.kickoff, now());
      const data = {
        ok: true, match_id: Number(r.id), league: (r.league || ""),
        home: { name: arTeam(r.home), logo: r.home_logo || null, score: r.hg != null ? Number(r.hg) : 0 },
        away: { name: arTeam(r.away), logo: r.away_logo || null, score: r.ag != null ? Number(r.ag) : 0 },
        minute: r.clock != null ? Number(r.clock) : (["live", "ht"].includes(st.status) ? Math.max(0, Math.floor((now() - Number(r.kickoff)) / 60)) : null),
        status: st.status, status_text: st.text, events: [], updated_at: now(),
      };
      liveSnap.set(id, { t: Date.now(), data });
      return { data };
    }
  } catch (e) { /* ignore */ }
  return { error: "provider", http: 502 };
}
async function liveList(env) {
  if (liveListCache.data && Date.now() - liveListCache.t < LIVE_CACHE_MS) return liveListCache.data;
  const date = new Date().toISOString().slice(0, 10);
  const r = await hl(env, "/matches", { params: { leagueId: EPL_LEAGUE_ID, date, timezone: "UTC", limit: 50 }, cacheMin: 1 });
  if (r.error) {
    // fallback: build from cached DB rows so the screen does not say "no connection"
    try {
      const dayStart = Math.floor(Date.parse(date + "T00:00:00Z") / 1000);
      const rr = await env.DB.prepare("SELECT id,home,away,home_logo,away_logo,kickoff,state,hg,ag,clock FROM z_cmatches WHERE league_id=? AND kickoff BETWEEN ? AND ?")
        .bind(EPL_LEAGUE_ID, dayStart, dayStart + 24 * 3600).all();
      const matches = [];
      for (const row of (rr && rr.results) || []) {
        const st = inferLive(liveState(row.state), row.kickoff, now());
        if (st.status !== "live" && st.status !== "ht") continue;
        matches.push({
          id: Number(row.id), home: arTeam(row.home), away: arTeam(row.away),
          home_logo: row.home_logo || null, away_logo: row.away_logo || null,
          score: { hg: row.hg != null ? Number(row.hg) : 0, ag: row.ag != null ? Number(row.ag) : 0 },
          minute: row.clock != null ? Number(row.clock) : (["live", "ht"].includes(st.status) ? Math.max(0, Math.floor((now() - Number(row.kickoff)) / 60)) : null),
          status: st.status, status_text: st.text,
        });
      }
      const out = { ok: true, matches, updated_at: now() };
      liveListCache = { t: Date.now(), data: out };
      return out;
    } catch (e) { return { error: r.error }; }
  }
  const matches = [];
  for (const m of (r.data && r.data.data) || []) {
    const st = inferLive(liveState(m.state && m.state.description), Math.floor(Date.parse(m.date) / 1000), now());
    if (st.status !== "live" && st.status !== "ht") continue;
    const sc = scorePair(m.state || {});
    const minute = m.state && m.state.clock != null ? Number(m.state.clock) : 0;
    matches.push({
      id: Number(m.id), home: arTeam(m.homeTeam && m.homeTeam.name), away: arTeam(m.awayTeam && m.awayTeam.name),
      home_logo: (m.homeTeam && m.homeTeam.logo) || null, away_logo: (m.awayTeam && m.awayTeam.logo) || null,
      score: { hg: sc.hg != null ? sc.hg : 0, ag: sc.ag != null ? sc.ag : 0 }, minute, status: st.status, status_text: st.text,
    });
  }
  const out = { ok: true, matches, updated_at: now() };
  liveListCache = { t: Date.now(), data: out };
  return out;
}
const TOP_TODAY_LEAGUE_IDS = [33973, 119924, 115669, 67162, 52695];
const TOP_TODAY_LEAGUE_META = {
  33973: { name: "Premier League", ar: "الدوري الإنكليزي" },
  119924: { name: "La Liga", ar: "الدوري الإسباني" },
  115669: { name: "Serie A", ar: "الدوري الإيطالي" },
  67162: { name: "Bundesliga", ar: "الدوري الألماني" },
  52695: { name: "Ligue 1", ar: "الدوري الفرنسي" },
};
async function liveToday(env) {
  if (!env.HIGHLIGHTLY_KEY) return { error: "no_provider" };
  // refresh today's fixtures/scores at most every 5 minutes to stay inside the free quota
  try {
    const last = await env.DB.prepare("SELECT v FROM z_meta WHERE k='live_today_sync'").first().catch(() => null);
    const at = last && last.v ? Number(last.v) : 0;
    if (!at || now() - at > 1800) {
      await syncLiveDay(env).catch(() => {});
      await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES ('live_today_sync',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
        .bind(String(now())).run().catch(() => {});
    }
  } catch (e) { /* ignore */ }
  const dayStart = Math.floor(Date.parse(new Date().toISOString().slice(0, 10) + "T00:00:00Z") / 1000);
  const from = dayStart;
  const to = dayStart + 24 * 3600;
  const EU = new Set(["GB", "GB-ENG", "FR", "DE", "IT", "ES", "NL", "BE", "PT", "TR", "PL", "NO", "SE", "DK", "AT", "CH", "GR", "CZ", "HR", "RS", "UA", "RO", "HU", "BG", "SK", "SI", "BA", "AL", "MK", "ME", "XK", "IS", "FI", "IE", "LU", "MT", "CY", "LT", "LV", "EE", "MD", "BY", "RU", "GE", "AM", "AZ", "KZ", "SA"]);
  const LEAGUE_AR = {
    "Premier League": "الدوري الإنكليزي", "La Liga": "الدوري الإسباني", "Serie A": "الدوري الإيطالي",
    "Bundesliga": "الدوري الألماني", "Ligue 1": "الدوري الفرنسي", "Eredivisie": "الدوري الهولندي",
    "Primeira Liga": "الدوري البرتغالي", "Liga Portugal": "الدوري البرتغالي",
    "UEFA Champions League": "دوري أبطال أوروبا", "UEFA Europa League": "الدوري الأوروبي",
    "UEFA Europa Conference League": "دوري المؤتمرات", "UEFA Conference League": "دوري المؤتمرات",
    "FA Cup": "كأس إنكلترا", "Copa del Rey": "كأس إسبانيا", "Coppa Italia": "كأس إيطاليا",
    "League Cup": "كأس الرابطة", "Taça de Portugal": "كأس البرتغال", "Eliteserien": "الدوري النرويجي", "Ekstraklasa": "الدوري البولندي",
    "DFB-Pokal": "كأس ألمانيا", "Coupe de France": "كأس فرنسا", "KNVB Beker": "كأس هولندا",
  };
  let rows = [];
  try {
    const r = await env.DB.prepare(
      "SELECT id,league,league_id,country_code,country_name,home,away,home_logo,away_logo,kickoff,state,hg,ag,clock FROM z_cmatches WHERE kickoff BETWEEN ? AND ? ORDER BY kickoff"
    ).bind(from, to).all();
    rows = (r && r.results) || [];
  } catch (e) { rows = []; }
  const groups = new Map();
  for (const r of rows) {
    const cc = String(r.country_code || "").toUpperCase();
    const league = String(r.league || "").trim();
    const isEu = EU.has(cc);
    const isUefa = /champions|europa|conference/i.test(league);
    const isCup = /cup|copa|coupe|pokal|coppa|beker|trophy/i.test(league);
    const blockedLeague = /(women|feminine|feminino|frauen|friendl|reserve|youth|\bu\d|second|division|international cup|league (one|two)|birinci|dəstə|super cup|asean|liga \d|\d\. ?lig)/i;
    if (blockedLeague.test(league)) continue;
    // Show every real league (European, Arab, Gulf, African, Asian, ...). The EU-only
    // filter used to hide the matches the Arabic audience cares about (Saudi Pro League,
    // AFC Champions League, Iraqi/Qatari/Gulf leagues, ...), so drop it and rely on
    // blockedLeague + the match's own status to keep the list clean.
    const key = r.league_id != null ? String(r.league_id) : league;
    if (!groups.has(key)) groups.set(key, { id: key, name: league, name_ar: LEAGUE_AR[league] || league, matches: [], first: Number(r.kickoff) });
    const g = groups.get(key);
    if (Number(r.kickoff) < g.first) g.first = Number(r.kickoff);
    const st = inferLive(liveState(r.state), r.kickoff, now());
    g.matches.push({
      id: Number(r.id),
      home: arTeam(r.home),
      away: arTeam(r.away),
      home_logo: r.home_logo || null,
      away_logo: r.away_logo || null,
      kickoff: Number(r.kickoff),
      status: st.status,
      status_text: st.text,
      score: { hg: r.hg != null ? Number(r.hg) : null, ag: r.ag != null ? Number(r.ag) : null },
      minute: r.clock != null ? Number(r.clock) : null,
    });
  }
  // Merge groups that share the same display name (e.g. a league whose provider
  // returned several ids) so the same competition does not appear twice.
  const merged = new Map();
  for (const g of groups.values()) {
    const key = g.name_ar || g.name;
    if (merged.has(key)) {
      const m = merged.get(key);
      m.matches = m.matches.concat(g.matches);
      if (g.first < m.first) m.first = g.first;
    } else {
      merged.set(key, { ...g, matches: [...g.matches] });
    }
  }
  const leagues = [...merged.values()].sort((a, b) => a.first - b.first);
  return { ok: true, leagues, updated_at: now() };
}
// Bulk refresh of today's rows from the SportScore list (one cached call): state, minute, score.
async function ssSyncRows(env, matches) {
  const live = (matches || []).filter((m) => ["live", "ht"].includes(ssStatus(m).status));
  if (!live.length) return;
  const times = live.map((m) => Math.floor(Date.parse(m.time) / 1000) || 0).filter(Boolean);
  if (!times.length) return;
  const a = Math.min(...times) - 3600, b = Math.max(...times) + 3600;
  const rows = (await env.DB.prepare("SELECT id,home,away,kickoff FROM z_cmatches WHERE kickoff BETWEEN ? AND ?").bind(a, b).all().catch(() => ({ results: [] }))).results || [];
  for (const m of live) {
    const ko = Math.floor(Date.parse(m.time) / 1000) || 0;
    const row = rows.find((r) => Math.abs(Number(r.kickoff) - ko) < 6 * 3600 && sameName(r.home, m.home) && sameName(r.away, m.away));
    if (!row) continue;
    const st = ssStatus(m);
    const num = (v) => (v === "" || v == null ? null : Number(v));
    await env.DB.prepare("UPDATE z_cmatches SET hg=COALESCE(?,hg), ag=COALESCE(?,ag), state=?, clock=?, updated_at=? WHERE id=?")
      .bind(num(m.home_score), num(m.away_score), st.status === "ht" ? "Half Time" : "Live", ssMinute(m), now(), row.id).run().catch(() => {});
  }
}

// Cron: refresh every match in play (open rounds, kickoff in the last ~2.5h) through
// liveMatch (SportScore first, then Highlightly) so goal and card alerts go out even
// when nobody has the live screen open. Costs a few SportScore calls, no Highlightly quota.
async function liveTick(env) {
  const t = now();
  const rows = (await env.DB.prepare(
    `SELECT DISTINCT m.ext_id AS id FROM z_matches m JOIN z_rounds r ON r.id=m.round_id
      WHERE r.status='open' AND m.ext_id IS NOT NULL AND m.kickoff BETWEEN ? AND ?`
  ).bind(t - 150 * 60, t + 5 * 60).all().catch(() => ({ results: [] }))).results || [];
  for (const r of rows.slice(0, 8)) await liveMatchSS(env, Number(r.id)).catch(() => {});
  const list = await ssList().catch(() => null);
  if (list && !list.error) await ssSyncRows(env, list.matches || []).catch(() => {});
}
function liveJson(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": status >= 400 ? "no-store" : "public, max-age=15", ...CORS_HEADERS },
  });
}
async function handleLive(env, url) {
  if (!env.HIGHLIGHTLY_KEY) return liveJson({ ok: false, error: "no_provider" }, 503);
  if (url.pathname === "/live/list") {
    const r = await liveList(env);
    if (r.error) return liveJson({ ok: false, error: "provider_unavailable", reason: r.error }, 502);
    return liveJson(r);
  }
  if (url.pathname === "/live/today") {
    const r = await liveToday(env);
    if (r.error) return liveJson({ ok: false, error: "provider_unavailable", reason: r.error }, 502);
    return liveJson(r);
  }
  const m = url.pathname.match(/^\/live\/(\d+)$/);
  if (!m) return liveJson({ ok: false, error: "bad_match" }, 400);
  const r = await liveMatch(env, Number(m[1]));
  if (r.error) return liveJson({ ok: false, error: "provider_unavailable", reason: r.error }, 502);
  return liveJson(r.data);
}

// One clock for the whole round: it closes 30 minutes before the earliest kickoff.
function roundLockAt(round, matches) {
  const kick = (matches || []).map((m) => Number(m.kickoff)).filter((k) => Number.isFinite(k));
  const first = kick.length ? Math.min(...kick) : null;
  const stored = Number(round.lock_at);
  return Math.min(stored, first == null ? stored : first - MATCH_LOCK_SECONDS);
}
async function roundLockOf(env, round) {
  const f = await env.DB.prepare("SELECT MIN(kickoff) AS k FROM z_matches WHERE round_id=?").bind(round.id).first();
  return Math.min(Number(round.lock_at), f && f.k != null ? Number(f.k) - MATCH_LOCK_SECONDS : Number(round.lock_at));
}
async function roundLockByRoundId(env, roundId, lockAt) {
  const f = await env.DB.prepare("SELECT MIN(kickoff) AS k FROM z_matches WHERE round_id=?").bind(Number(roundId)).first();
  return Math.min(Number(lockAt), f && f.k != null ? Number(f.k) - MATCH_LOCK_SECONDS : Number(lockAt));
}

async function getRound(env, user, tier, roundId) {
  if (!TIERS.includes(tier)) return fail("bad_tier");
  const acc = await access(env, user.id);
  if (!canPlay(acc, tier, env)) return fail("subscription_required", 403);
  const r = roundId
    ? await env.DB.prepare("SELECT * FROM z_rounds WHERE id=? AND tier=?").bind(roundId, tier).first()
    : await env.DB.prepare("SELECT * FROM z_rounds WHERE tier=? ORDER BY (status='open') DESC, id DESC LIMIT 1").bind(tier).first();
  if (!r) return json({ ok: true, round: null, next_start: nextRoundSlot(now()) });
  // matches without a result first (earliest kickoff on top); a scored match sinks to the bottom
  const ms = (await env.DB.prepare("SELECT * FROM z_matches WHERE round_id=? ORDER BY (hg IS NOT NULL AND ag IS NOT NULL), kickoff, id").bind(r.id).all()).results || [];
  const endsAt = Number(r.ends_at) || ((ms.length ? Math.max(...ms.map((m) => Number(m.kickoff))) : Number(r.lock_at)) + ROUND_END_AFTER);
  // Total-goals guess locks for the whole round from the FIRST match kickoff.
  const roundLock = roundLockAt(r, ms);
  const picks = (await env.DB.prepare("SELECT * FROM z_picks WHERE tg=? AND round_id=?").bind(user.id, r.id).all()).results || [];
  const tot = await env.DB.prepare("SELECT guess,points FROM z_totals WHERE tg=? AND round_id=?").bind(user.id, r.id).first();
  const byMatch = Object.fromEntries(picks.map((p) => [p.match_id, p]));
  // live state of the provider fixtures (minute clock, half time, current score)
  const extIds = [...new Set(ms.map((m) => Number(m.ext_id)).filter(Boolean))];
  const cmMap = new Map();
  if (extIds.length) {
    try {
      const ph = extIds.map(() => "?").join(",");
      const cr = (await env.DB.prepare("SELECT id,state,clock,hg,ag,updated_at FROM z_cmatches WHERE id IN (" + ph + ")").bind(...extIds).all()).results || [];
      for (const x of cr) cmMap.set(Number(x.id), x);
    } catch (e) { /* live state is optional */ }
  }
  const settled = r.status === "settled";
  // After a match finishes, every player can see the other players' picks for it,
  // but only the options that won. Lost picks stay private.
  const finished = ms.filter((m) => m.hg != null && m.ag != null);
  const winMap = new Map();
  if (finished.length) {
    const admins = adminIds(env);
    const ids = finished.map((m) => Number(m.id));
    const ph = ids.map(() => "?").join(",");
    const rows = (await env.DB.prepare(
      "SELECT p.match_id, p.tg, p.wdl, p.btts, p.cor, p.car, p.dc, p.combo, p.ex_h, p.ex_a, pl.name, pl.emblem FROM z_picks p LEFT JOIN z_players pl ON pl.tg=p.tg WHERE p.match_id IN (" + ph + ") ORDER BY COALESCE(p.points,0) DESC, p.saved_at"
    ).bind(...ids).all()).results || [];
    const byId = new Map(finished.map((m) => [Number(m.id), m]));
    for (const p of rows) {
      if (String(p.tg) === String(user.id) || admins.has(String(p.tg))) continue;
      const m = byId.get(Number(p.match_id));
      const opts = winningOpts(m, p);
      if (!opts.length) continue;
      const arr = winMap.get(Number(m.id)) || [];
      arr.push({ name: p.name || "لاعب", emblem: p.emblem == null ? 0 : Number(p.emblem), opts });
      winMap.set(Number(m.id), arr);
    }
  }
  // share of players who picked each option (only counts saved picks)
  const shareOf = async (matchId) => {
    const rows = (await env.DB.prepare("SELECT wdl, btts, cor, car, combo FROM z_picks WHERE match_id=?").bind(matchId).all()).results || [];
    const n = rows.length || 0;
    const count = (k) => rows.reduce((o, x) => { if (x[k] != null && x[k] !== false) o[x[k]] = (o[x[k]] || 0) + 1; return o; }, {});
    const pct = (k) => { const c = count(k); return Object.fromEntries(Object.entries(c).map(([v, x]) => [v, Math.round((x * 100) / n)])); };
    // pct is the short board the app draws; the per-option maps stay for older clients
    return { n, pct: pct("wdl"), wdl: pct("wdl"), btts: pct("btts"), cor: pct("cor"), car: pct("car"), combo: pct("combo") };
  };
  const dbl = await doubleOf(env, r.id);
  // the double match is announced to everyone who plays this round, once
  const hadPicks = picks.length > 0;
  if (dbl && !settled && hadPicks) {
    const dm = ms.find((m) => Number(m.id) === Number(dbl.match_id));
    if (dm) await notifOnce(env, user.id, "dbl:" + r.id, "double", "مباراة مضاعفة ⚡", dm.home + " - " + dm.away + " — نقاط هالمباراة ×2");
  }
  // one hour before the lock, a reminder for whoever did not fill the round yet
  const left = Number(roundLock) - now();
  if (!settled && left > 0 && left <= 3600 && hadPicks) {
    await notifOnce(env, user.id, "lock:" + r.id, "lock", "بعد ساعة يقفل التوقع", r.title + " — كمّل توقعاتك ⚽");
  }
  let champion = null;
  if (settled) {
    const top = await env.DB.prepare(
      `SELECT pl.name, COALESCE(SUM(p.points),0) + COALESCE((SELECT points FROM z_totals WHERE tg=p.tg AND round_id=?1),0) AS pts
         FROM z_picks p JOIN z_players pl ON pl.tg=p.tg WHERE p.round_id=?1 GROUP BY p.tg ORDER BY pts DESC LIMIT 1`
    ).bind(r.id).first();
    if (top) champion = { name: top.name || "لاعب", points: Number(top.pts) || 0 };
  }
  // number of real participants in this round (excludes admins); shown on the round panel
  const partRows = (await env.DB.prepare("SELECT tg FROM z_picks WHERE round_id=?1 UNION SELECT tg FROM z_totals WHERE round_id=?1").bind(r.id).all()).results || [];
  const admins2 = adminIds(env);
  const playersCount = partRows.filter((x) => !admins2.has(String(x.tg))).length;
  return json({
    ok: true,
    round: { id: r.id, tier: r.tier, title: r.title, lock_at: roundLock, ends_at: endsAt, status: r.status, locked: now() >= roundLock, total_goals: settled ? r.total_goals : null, next_start: settled ? nextRoundSlot(now()) : null, champion, players: playersCount },
    double: dbl ? { match_id: dbl.match_id, announced_at: dbl.announced_at } : null,
    matches: await Promise.all(ms.map(async (m) => {
      const closed = settled || matchLocked(m);
      return {
        id: m.id, live_id: m.ext_id ? Number(m.ext_id) : null, home: m.home, away: m.away, home_crest: m.home_crest || null, away_crest: m.away_crest || null, kickoff: m.kickoff, cor_line: m.cor_line, car_line: m.car_line,
        closes_at: Number(m.kickoff) - MATCH_LOCK_SECONDS, locked: settled || now() >= Number(m.kickoff) - MATCH_LOCK_SECONDS,
        double: !!dbl && Number(dbl.match_id) === Number(m.id),
        // the crowd is shown only after your own pick is saved, and frozen once the match closes
        share: closed || byMatch[m.id] ? await shareOf(m.id) : null,
        // winning picks of the other players, only once the match has a final result
        winners: m.hg != null && m.ag != null ? (winMap.get(Number(m.id)) || []) : null,
        top_reason: closed ? await topReason(env, m.id) : null,
        points: tier === "vip" && m.ph ? dynPoints(m) : null,
        result: m.hg != null && m.ag != null ? { hg: m.hg, ag: m.ag, corners: m.corners, cards: m.cards, scored: !!m.scored } : null,
        live: (() => {
          const cm = cmMap.get(Number(m.ext_id));
          if (!cm) return null;
          return { state: cm.state || null, clock: cm.clock != null ? Number(cm.clock) : null, hg: cm.hg != null ? Number(cm.hg) : null, ag: cm.ag != null ? Number(cm.ag) : null, updated_at: Number(cm.updated_at) || null };
        })(),
        pick: byMatch[m.id] ? pickOut(byMatch[m.id]) : null,
      };
    })),
    total: tot || null,
    boost_used: picks.some((p) => p.boost),
  });
}
// The options of one saved pick that were correct for a finished match.
// Only winning options are returned: a lost pick stays private.
function winningOpts(m, p) {
  if (!m || m.hg == null || m.ag == null) return [];
  const hg = Number(m.hg), ag = Number(m.ag);
  const res = hg > ag ? "1" : hg < ag ? "2" : "X";
  const both = hg > 0 && ag > 0;
  const opts = [];
  if (p.ex_h != null) {
    if (Number(p.ex_h) === hg && Number(p.ex_a) === ag) opts.push({ k: "ex", v: hg + "-" + ag });
    return opts;
  }
  if (p.wdl && p.wdl === res) opts.push({ k: "wdl", v: p.wdl });
  if (p.dc && String(p.dc).includes(res)) opts.push({ k: "dc", v: p.dc });
  if (p.btts && (p.btts === "y") === both) opts.push({ k: "btts", v: p.btts });
  if (p.combo && !p.wdl && !p.btts && p.combo[0] === res && (p.combo[1] === "Y") === both) opts.push({ k: "combo", v: p.combo });
  if (p.cor && m.corners != null && m.cor_line != null && (p.cor === "o") === (Number(m.corners) > Number(m.cor_line))) opts.push({ k: "cor", v: p.cor });
  if (p.car && m.cards != null && m.car_line != null && (p.car === "o") === (Number(m.cards) > Number(m.car_line))) opts.push({ k: "car", v: p.car });
  return opts;
}
function pickOut(p) {
  // combo is a single, self-contained pick: it always clears the old wdl/btts
  // options. Old rows that still carry both are read as normal picks only.
  const combo = p.combo && !p.wdl && !p.btts ? p.combo : null;
  return { wdl: combo ? null : p.wdl, btts: combo ? null : p.btts, cor: p.cor, car: p.car, dc: p.dc, combo, ex: p.ex_h != null ? { h: p.ex_h, a: p.ex_a } : null, boost: !!p.boost, points: p.points };
}

async function predict(env, user, b, ctx) {
  const m = await env.DB.prepare("SELECT m.*, r.tier, r.lock_at, r.status FROM z_matches m JOIN z_rounds r ON r.id=m.round_id WHERE m.id=?").bind(Number(b.match_id)).first();
  if (!m) return fail("match_not_found", 404);
  const acc = await access(env, user.id);
  if (!canPlay(acc, m.tier, env)) return fail("subscription_required", 403);
  const prof = await env.DB.prepare("SELECT name FROM z_players WHERE tg=?").bind(user.id).first();
  if (!prof) return fail("profile_required", 403);
  if (m.status !== "open" || now() >= Number(m.kickoff) - MATCH_LOCK_SECONDS) return fail("round_locked", 403);
  const oneOf = (v, set) => (v == null ? null : set.includes(v) ? v : false);
  let wdl = oneOf(b.wdl, ["1", "X", "2"]), btts = oneOf(b.btts, ["y", "n"]), cor = oneOf(b.cor, ["o", "u"]), car = oneOf(b.car, ["o", "u"]), dc = oneOf(b.dc, ["1X", "12", "X2"]), combo = oneOf(b.combo, ["1Y", "1N", "XY", "XN", "2Y", "2N"]);
  if ([wdl, btts, cor, car, dc, combo].includes(false)) return fail("bad_pick");
  let exh = null, exa = null;
  if (b.ex) {
    if (m.tier !== "vip") return fail("vip_only", 403);
    exh = Number(b.ex.h); exa = Number(b.ex.a);
    if (!Number.isInteger(exh) || !Number.isInteger(exa) || exh < 0 || exa < 0 || exh > 9 || exa > 9) return fail("bad_pick");
    wdl = btts = cor = car = dc = combo = null; // exact score locks the other options for this match only
  }
  if ((cor || car) && m.tier === "free") return fail("pro_only", 403);
  // The combo is a FREE and PRO option. Corners and cards are separate add-ons
  // for PRO, so a combo never clears them.
  if (combo && m.tier === "vip") return fail("vip_only", 403);
  if (dc && m.tier !== "vip") return fail("vip_only", 403);
  // Combo is exclusive with the normal result options: choosing it drops them,
  // and choosing a normal option drops the combo. This also cleans old picks.
  if (combo) { wdl = btts = dc = null; }
  else if (wdl || btts) { combo = null; }
  const boost = b.boost ? 1 : 0;
  if (boost && m.tier === "free") return fail("pro_only", 403);
  if (!(wdl || btts || cor || car || dc || combo || exh != null)) return fail("empty_pick");
  if (boost) {
    const used = await env.DB.prepare("SELECT 1 x FROM z_picks WHERE tg=? AND round_id=? AND boost=1 AND match_id<>?").bind(user.id, m.round_id, m.id).first();
    if (used) {
      const pc = await env.DB.prepare("SELECT boost_credits FROM z_players WHERE tg=?").bind(user.id).first();
      if (!pc || (Number(pc.boost_credits) || 0) < 1) return fail("boost_used", 409);
      await env.DB.prepare("UPDATE z_players SET boost_credits = boost_credits - 1 WHERE tg=?").bind(user.id).run();
    }
  }
  // Was there already a pick for this match? Only the first save earns the save XP.
  const existed = await env.DB.prepare("SELECT 1 x FROM z_picks WHERE tg=? AND match_id=?").bind(user.id, m.id).first();
  await env.DB.prepare(
    `INSERT INTO z_picks (tg,match_id,round_id,wdl,btts,cor,car,dc,combo,ex_h,ex_a,boost,saved_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(tg,match_id) DO UPDATE SET wdl=excluded.wdl,btts=excluded.btts,cor=excluded.cor,car=excluded.car,dc=excluded.dc,combo=excluded.combo,
       ex_h=excluded.ex_h,ex_a=excluded.ex_a,boost=excluded.boost,saved_at=excluded.saved_at`
  ).bind(user.id, m.id, m.round_id, wdl, btts, cor, car, dc, combo, exh, exa, boost, now()).run();
  if (!existed) await addXp(env, user.id, XP.save);
  emitWebhook(env, ctx, "pick.saved", {
    player: { tg: String(user.id), name: prof.name },
    round: { id: m.round_id, tier: m.tier },
    match: { id: m.id, home: m.home, away: m.away, kickoff: m.kickoff },
    pick: { wdl, btts, cor, car, dc, combo, exact: exh != null ? { home: exh, away: exa } : null, boost: !!boost },
  }, { channels: ["player:" + user.id] });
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
  if (r.status !== "open" || now() >= (await roundLockByRoundId(env, r.id, r.lock_at))) return fail("round_locked", 403);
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
  // عدّاد الألقاب + الإطار الذهبي، محسوبين من الجولات المعتمدة (لا يُخزّنان)
  const titles = await titleStats(env, p.tg);
  const titleFrame = titleFrameOn(titles) ? TITLE_FRAME : null;
  const allFrames = titleFrame ? [...new Set([...frames, titleFrame])] : frames;
  const history = await playerRoundHistory(env, p.tg);
  return json({ ok: true, name: p.name, emblem: p.emblem, frame: p.frame || titleFrame, level: level.level, xp: level.xp, achievements, frames: allFrames, titles, history });
}

// What the top three win at the end of the week, shown under the ranking.
// FREE pays fixed prizes. PRO pays a share of the round pool (250 SYP from each player),
// so the numbers move with the number of participants.
// Where the money can go. The claim carries the number, the owner sends by hand.
const WALLETS = { syriatel: "سيرياتل كاش", sham: "شام كاش" };
// The double match is announced 6 hours before the round locks, and it is the
// first match of the round by kickoff. Points only, never money.
const DOUBLE_LEAD = 6 * 3600;
const NOTIF_KINDS = ["round", "sub", "wheel", "claim", "lock", "double", "overtake", "duel", "league"];
const FREE_PRIZES = ["🥇 ٢٥ ألف ليرة سورية + اشتراك PRO لأسبوع", "🥈 ٢٥ ألف ليرة سورية", "🥉 اشتراك PRO"];
function prizeLines(tier, prizes, players) {
  const money = (p) => (players && Number.isFinite(Number(p)) ? Math.round(Number(p)) : 0);
  const withMoney = (label, p) => (players ? label + " · " + money(p) + " ليرة سورية" : label);
  if (tier === "pro") {
    return [
      withMoney("🥇 ٤٠٪ من الجمع", prizes[0]) + " + VIP أسبوع",
      withMoney("🥈 ٢٥٪ من الجمع", prizes[1]),
      withMoney("🥉 ١٥٪ من الجمع", prizes[2]),
    ];
  }
  if (tier === "vip") return ["جوايز الدياموند بتتحدد قريباً"];
  return FREE_PRIZES;
}

// ---------- prize claims (طالب بجائزتي) ----------
// Only the top three of a settled round can ask for the prize. One claim per player per round.
async function roundTop3(env, roundId) {
  const q = await env.DB.prepare(
    `SELECT p.tg, p.name FROM z_players p
     WHERE p.tg IN (SELECT tg FROM z_picks WHERE round_id=?1 UNION SELECT tg FROM z_totals WHERE round_id=?1)
     ORDER BY COALESCE((SELECT SUM(points) FROM z_picks WHERE tg=p.tg AND round_id=?1),0) + COALESCE((SELECT points FROM z_totals WHERE tg=p.tg AND round_id=?1),0) DESC, p.name
     LIMIT 3`
  ).bind(roundId).all();
  return (q.results || []).map((x, i) => ({ rank: i + 1, tg: x.tg, name: x.name }));
}
async function roundPrizeLines(env, r) {
  const cnt = await env.DB.prepare("SELECT COUNT(*) AS n FROM (SELECT tg FROM z_picks WHERE round_id=?1 UNION SELECT tg FROM z_totals WHERE round_id=?1)").bind(r.id).first();
  const players = cnt ? Number(cnt.n) : 0;
  const prizes = PRIZE_SPLIT.map((p) => Math.round(players * ENTRY_FEE * p));
  return prizeLines(r.tier, prizes, players);
}
async function claimRequest(env, user, b) {
  const id = Number(b && b.round_id) || 0;
  const r = await env.DB.prepare("SELECT * FROM z_rounds WHERE id=?").bind(id).first();
  if (!r) return fail("round_not_found", 404);
  if (r.status !== "settled") return fail("round_open", 403);
  const top = await roundTop3(env, r.id);
  const mine = top.find((x) => String(x.tg) === String(user.id));
  if (!mine) return fail("not_top3", 403);
  const old = await env.DB.prepare("SELECT * FROM z_claims WHERE tg=? AND round_id=?").bind(user.id, r.id).first();
  if (old) return json({ ok: true, already: true, claim: old });
  // the money needs a destination: wallet, number and the name on it
  const wallet = String((b && b.wallet) || "").trim();
  if (!WALLETS[wallet]) return fail("bad_wallet");
  const walletNo = String((b && b.wallet_no) || "").replace(/[^0-9]/g, "");
  if (walletNo.length < 6 || walletNo.length > 15) return fail("bad_wallet_no");
  const holder = String((b && b.holder) || "").trim().slice(0, 40);
  if (holder.length < 2) return fail("bad_holder");
  const lines = await roundPrizeLines(env, r);
  const prize = lines[mine.rank - 1] || "جائزة";
  const ins = await env.DB.prepare("INSERT INTO z_claims (tg,tier,round_id,rank,prize,status,at,wallet,wallet_no,holder) VALUES (?,?,?,?,?,'open',?,?,?,?)").bind(user.id, r.tier, r.id, mine.rank, prize, now(), wallet, walletNo, holder).run();
  await addNotif(env, user.id, "claim", "وصل طلب جائزتك", "المركز " + mine.rank + " · " + prize + " على " + WALLETS[wallet] + ". بنبعتلك قريباً.");
  return json({ ok: true, id: ins.meta ? ins.meta.last_row_id : null, claim: { round_id: r.id, rank: mine.rank, prize, status: "open", at: now(), wallet, wallet_no: walletNo, holder } });
}
async function claimsMine(env, user) {
  const rows = (await env.DB.prepare("SELECT c.id,c.round_id,c.tier,c.rank,c.prize,c.status,c.at,c.done_at,c.wallet,c.wallet_no,c.holder,r.title FROM z_claims c LEFT JOIN z_rounds r ON r.id=c.round_id WHERE c.tg=? ORDER BY c.id DESC LIMIT 20").bind(user.id).all()).results || [];
  return json({ ok: true, claims: rows });
}
async function adminClaims(env) {
  const rows = (await env.DB.prepare("SELECT c.*, r.title, p.name FROM z_claims c LEFT JOIN z_rounds r ON r.id=c.round_id LEFT JOIN z_players p ON p.tg=c.tg ORDER BY (c.status='open') DESC, c.id DESC LIMIT 60").all()).results || [];
  return json({ ok: true, claims: rows });
}
async function adminClaimDone(env, b) {
  const id = Number(b && b.id) || 0;
  const c = await env.DB.prepare("SELECT * FROM z_claims WHERE id=?").bind(id).first();
  if (!c) return fail("not_found", 404);
  if (c.status !== "done") {
    await env.DB.prepare("UPDATE z_claims SET status='done', done_at=? WHERE id=?").bind(now(), id).run();
    await addNotif(env, c.tg, "claim", "تم تسليم جائزتك 🎉", c.prize + " — مبروك!");
  }
  return json({ ok: true, id });
}

// ---------- subscription requests (طلب اشتراك PRO/VIP) ----------
// The player picks a wallet, gets a personal code, transfers the price and sends the
// transaction number. The admins get a notification on the phone and on the bot, and
// approve or reject the request by hand from the admin panel.
const SUB_PRICE = { pro: 250, vip: 250 };
const PAY_WALLETS = { syriatel: "سيرياتل كاش", sham: "شام كاش" };
async function payWalletNumbers(env) {
  return { syriatel: await getMeta(env, "pay_syriatel", ""), sham: await getMeta(env, "pay_sham", "") };
}
function subReqCode(wallet) {
  let n = "";
  for (let i = 0; i < 5; i++) n += Math.floor(Math.random() * 10);
  return "ZNG-" + (wallet === "sham" ? "SH" : "SY") + n;
}
function subReqOut(r, walletNo) {
  const tier = r.tier === "vip" ? "vip" : "pro";
  return {
    id: r.id, tier, price: Number(r.price) || SUB_PRICE[tier], wallet: r.wallet,
    wallet_label: PAY_WALLETS[r.wallet] || r.wallet, wallet_no: walletNo != null ? walletNo : "",
    code: r.code, txn: r.txn || "", status: r.status, at: r.at, done_at: r.done_at || null, days: r.days || null,
  };
}
async function subStart(env, user, b) {
  const tier = b && b.tier === "vip" ? "vip" : "pro";
  const wallet = String((b && b.wallet) || "").trim();
  if (!PAY_WALLETS[wallet]) return fail("bad_wallet");
  const numbers = await payWalletNumbers(env);
  const old = await env.DB.prepare(
    "SELECT * FROM z_sub_reqs WHERE tg=? AND tier=? AND status IN ('awaiting','open') ORDER BY id DESC LIMIT 1"
  ).bind(String(user.id), tier).first();
  if (old && old.status === "open") return json({ ok: true, submitted: true, req: subReqOut(old, numbers[old.wallet] || "") });
  if (old && old.wallet === wallet) return json({ ok: true, req: subReqOut(old, numbers[old.wallet] || "") });
  if (old) {
    let code = subReqCode(wallet);
    for (let i = 0; i < 5; i++) {
      const clash = await env.DB.prepare("SELECT id FROM z_sub_reqs WHERE code=?").bind(code).first();
      if (!clash) break;
      code = subReqCode(wallet);
    }
    await env.DB.prepare("UPDATE z_sub_reqs SET wallet=?, code=?, at=? WHERE id=?").bind(wallet, code, now(), old.id).run();
    const row = await env.DB.prepare("SELECT * FROM z_sub_reqs WHERE id=?").bind(old.id).first();
    return json({ ok: true, req: subReqOut(row, numbers[wallet] || "") });
  }
  let code = subReqCode(wallet);
  for (let i = 0; i < 5; i++) {
    const clash = await env.DB.prepare("SELECT id FROM z_sub_reqs WHERE code=?").bind(code).first();
    if (!clash) break;
    code = subReqCode(wallet);
  }
  const ins = await env.DB.prepare(
    "INSERT INTO z_sub_reqs (tg,tier,price,wallet,code,status,at) VALUES (?,?,?,?,?,'awaiting',?)"
  ).bind(String(user.id), tier, SUB_PRICE[tier], wallet, code, now()).run();
  const row = await env.DB.prepare("SELECT * FROM z_sub_reqs WHERE id=?").bind(ins.meta.last_row_id).first();
  return json({ ok: true, req: subReqOut(row, numbers[wallet] || "") });
}
async function subConfirm(env, user, b) {
  const id = Number(b && b.id) || 0;
  const txn = String((b && b.txn) || "").trim().replace(/\s+/g, " ");
  if (!id) return fail("bad_request");
  if (txn.length < 4 || txn.length > 40) return fail("bad_txn");
  const r = await env.DB.prepare("SELECT * FROM z_sub_reqs WHERE id=? AND tg=?").bind(id, String(user.id)).first();
  if (!r) return fail("not_found", 404);
  if (r.status === "open" || r.status === "approved") return json({ ok: true, already: true, req: subReqOut(r, "") });
  if (r.status !== "awaiting") return fail("already_closed", 409);
  const t = now();
  await env.DB.prepare("UPDATE z_sub_reqs SET txn=?, status='open', at=? WHERE id=?").bind(txn, t, id).run();
  const player = await env.DB.prepare("SELECT name FROM z_players WHERE tg=?").bind(String(user.id)).first();
  const name = (player && player.name) || String(user.id);
  const label = PAY_WALLETS[r.wallet] || r.wallet;
  await addNotif(env, user.id, "sub", "وصل طلب اشتراكك ✅", "طلب " + String(r.tier).toUpperCase() + " وصل للإدارة. بعد التحقق من الحوالة بينفعّل اشتراكك.");
  for (const admin of adminIds(env)) {
    if (!/^\d{3,}$/.test(admin)) continue;
    await addNotif(
      env, admin, "sub", "طلب اشتراك " + String(r.tier).toUpperCase() + " جديد",
      name + " (" + user.id + ")\n" + label + " · " + r.price + " ليرة جديدة\nرقم العملية: " + txn + "\nالكود: " + r.code
    );
  }
  const row = await env.DB.prepare("SELECT * FROM z_sub_reqs WHERE id=?").bind(id).first();
  return json({ ok: true, req: subReqOut(row, "") });
}
async function subMine(env, user) {
  const rows = (await env.DB.prepare(
    "SELECT * FROM z_sub_reqs WHERE tg=? ORDER BY id DESC LIMIT 10"
  ).bind(String(user.id)).all()).results || [];
  const numbers = await payWalletNumbers(env);
  return json({ ok: true, price: SUB_PRICE, requests: rows.map((r) => subReqOut(r, numbers[r.wallet] || "")) });
}
async function adminPayWalletsGet(env) {
  return json({ ok: true, wallets: PAY_WALLETS, numbers: await payWalletNumbers(env), price: SUB_PRICE });
}
async function adminPayWalletsSet(env, b) {
  const syr = String((b && b.syriatel) || "").trim().slice(0, 40);
  const sham = String((b && b.sham) || "").trim().slice(0, 40);
  await setMeta(env, "pay_syriatel", syr);
  await setMeta(env, "pay_sham", sham);
  return adminPayWalletsGet(env);
}
async function adminSubReqs(env) {
  const rows = (await env.DB.prepare(
    "SELECT r.*, p.name FROM z_sub_reqs r LEFT JOIN z_players p ON p.tg=r.tg ORDER BY (r.status='open') DESC, r.id DESC LIMIT 80"
  ).all()).results || [];
  const numbers = await payWalletNumbers(env);
  return json({ ok: true, requests: rows.map((r) => ({ ...subReqOut(r, numbers[r.wallet] || ""), name: r.name || String(r.tg), tg: r.tg })) });
}
async function adminSubReqAction(env, b) {
  const id = Number(b && b.id) || 0;
  const action = String((b && b.action) || "");
  const r = await env.DB.prepare("SELECT * FROM z_sub_reqs WHERE id=?").bind(id).first();
  if (!r) return fail("not_found", 404);
  if (r.status !== "open") return fail("not_open", 409);
  const t = now();
  if (action === "approve") {
    const days = Math.max(1, Number(b && b.days) || SUB_DAYS);
    const tier = r.tier === "vip" ? "vip" : "pro";
    const ends = t + days * 86400;
    await env.DB.prepare("INSERT INTO z_subs (tg,tier,ends_at) VALUES (?,?,?) ON CONFLICT(tg,tier) DO UPDATE SET ends_at=excluded.ends_at").bind(String(r.tg), tier, ends).run();
    await env.DB.prepare("UPDATE z_sub_reqs SET status='approved', done_at=?, days=? WHERE id=?").bind(t, days, id).run();
    await addNotif(env, r.tg, "sub", "تم تفعيل اشتراك " + tier.toUpperCase() + " 🎉", "اشتراكك صار فعّال لمدة " + days + " يوم. يلا العب!");
  } else if (action === "reject") {
    await env.DB.prepare("UPDATE z_sub_reqs SET status='rejected', done_at=? WHERE id=?").bind(t, id).run();
    await addNotif(env, r.tg, "sub", "طلب الاشتراك ما انقبل", "ما قدرنا نأكد الحوالة. تواصل مع الإدارة أو البوت لمزيد من التفاصيل.");
  } else return fail("bad_action");
  return json({ ok: true, id, status: action === "approve" ? "approved" : "rejected" });
}

async function ranking(env, user, tier, roundId) {
  if (!TIERS.includes(tier)) return fail("bad_tier");
  const r = roundId
    ? await env.DB.prepare("SELECT * FROM z_rounds WHERE id=? AND tier=?").bind(roundId, tier).first()
    : await env.DB.prepare("SELECT * FROM z_rounds WHERE tier=? ORDER BY id DESC LIMIT 1").bind(tier).first();
  if (!r) return json({ ok: true, round_id: null, players: 0, entry_fee: ENTRY_FEE, pool: 0, prizes: PRIZE_SPLIT.map(() => 0), prize_lines: prizeLines(tier, PRIZE_SPLIT.map(() => 0), 0), rows: [] });
  const q = await env.DB.prepare(
    `SELECT p.tg, p.name, p.name_key, p.emblem, p.frame, p.lframe,
       COALESCE((SELECT xp FROM z_xp WHERE tg=p.tg),0) AS xp,
       COALESCE((SELECT SUM(points) FROM z_picks WHERE tg=p.tg AND round_id=?1),0) + COALESCE((SELECT points FROM z_totals WHERE tg=p.tg AND round_id=?1),0) AS pts
     FROM z_players p
     WHERE p.tg IN (SELECT tg FROM z_picks WHERE round_id=?1 UNION SELECT tg FROM z_totals WHERE round_id=?1)
     ORDER BY pts DESC, p.name LIMIT 100`
  ).bind(r.id).all();
  const admins = adminIds(env);
  // the owner tests rounds and plays along, but is never a player: he is not ranked
  // and he never adds to the number of participants or the prize pool.
  const real = (q.results || []).filter((x) => !admins.has(String(x.tg)));
  // Paid tiers: a player is ranked while his subscription runs. When it has less than
  // a day left he wears «مؤقت» with the time left, and when it ends he leaves the ranking.
  const subs = new Map();
  if (tier !== "free" && real.length) {
    const tgs = real.slice(0, 90).map((x) => String(x.tg));
    const ph = tgs.map(() => "?").join(",");
    const sr = (await env.DB.prepare("SELECT tg, MAX(ends_at) AS ends_at FROM z_subs WHERE tg IN (" + ph + ") GROUP BY tg").bind(...tgs).all()).results || [];
    for (const s of sr) subs.set(String(s.tg), Number(s.ends_at));
  }
  const t0 = now();
  const ranked = tier === "free" ? real : real.filter((x) => (subs.get(String(x.tg)) || 0) > t0);
  const tstats = await titleStatsMany(env, ranked.map((x) => x.tg));
  const rows = ranked.map((x, i) => ({ rank: i + 1, key: x.name_key, name: x.name, emblem: x.emblem, frame: x.frame || (titleFrameOn(tstats.get(String(x.tg))) ? TITLE_FRAME : null),     lframe: x.lframe || null, points: x.pts, me: x.tg === user.id, level: levelOf(x.xp, admins.has(x.tg)).level,
    temp: tier === "free" ? null : ((subs.get(String(x.tg)) || t0) - t0 < 86400 ? Math.max(0, (subs.get(String(x.tg)) || t0) - t0) : null) }));
  // prize pool follows the real number of participants in this round: 250 SYP each,
  // 40% / 25% / 15% to the top three, the remaining 20% stays with the competition.
  const part = (await env.DB.prepare("SELECT tg FROM z_picks WHERE round_id=?1 UNION SELECT tg FROM z_totals WHERE round_id=?1").bind(r.id).all()).results || [];
  const players = tier === "free" ? part.filter((x) => !admins.has(String(x.tg))).length : ranked.length;
  const pool = players * ENTRY_FEE;
  const prizes = PRIZE_SPLIT.map((p) => Math.round(pool * p));
  return json({ ok: true, round_id: r.id, status: r.status, players, entry_fee: ENTRY_FEE, pool, prizes, prize_lines: prizeLines(tier, prizes, players), rows });
}

// ---------- hall of champions ----------
// One row per settled round with its top three, so the app keeps a permanent history of winners.
async function champions(env, user, limit, tier) {
  const lim = Math.min(24, Math.max(1, Number(limit) || 12));
  // every competition keeps its own hall of fame: FREE champions never show in PRO or VIP
  const t = ["free", "pro", "vip"].includes(tier) ? tier : null;
  const admins = adminIds(env);
  const rs = (await env.DB.prepare("SELECT id, tier, title, total_goals FROM z_rounds WHERE status='settled'" + (t ? " AND tier=?2" : "") + " ORDER BY id DESC LIMIT ?1").bind(lim, ...(t ? [t] : [])).all()).results || [];
  const rounds = [];
  for (const r of rs) {
    const top = ((await env.DB.prepare(
      `SELECT pl.tg, pl.name, pl.name_key, pl.emblem, pl.frame, pl.lframe,
         COALESCE((SELECT xp FROM z_xp WHERE tg=pl.tg),0) AS xp,
         COALESCE((SELECT SUM(points) FROM z_picks WHERE tg=pl.tg AND round_id=?1),0)
         + COALESCE((SELECT points FROM z_totals WHERE tg=pl.tg AND round_id=?1),0) AS pts
       FROM z_players pl
       WHERE pl.tg IN (SELECT tg FROM z_picks WHERE round_id=?1 UNION SELECT tg FROM z_totals WHERE round_id=?1)
       ORDER BY pts DESC, pl.name LIMIT 3`
    ).bind(r.id).all()).results || [])
      .filter((x) => !admins.has(String(x.tg))) // the owner is never a champion
      .map((x, i) => ({
      rank: i + 1, name: x.name || "لاعب", key: x.name_key || null, emblem: x.emblem, frame: x.frame || null,
      lframe: x.lframe || null, level: levelOf(x.xp, admins.has(x.tg)).level, points: Number(x.pts) || 0, me: x.tg === user.id,
    }));
    if (!top.length) continue;
    const c = (await env.DB.prepare("SELECT tg FROM z_picks WHERE round_id=?1 UNION SELECT tg FROM z_totals WHERE round_id=?1").bind(r.id).all()).results || [];
    const players = c.filter((x) => !admins.has(String(x.tg))).length;
    const pool = players * ENTRY_FEE;
    rounds.push({ id: r.id, tier: r.tier, title: r.title, total_goals: r.total_goals, players, pool, prizes: PRIZE_SPLIT.map((p) => Math.round(pool * p)), top });
  }
  return json({ ok: true, rounds });
}

// ---------- title counter (عدّاد الألقاب) ----------
// Titles, podium finishes and settled rounds played, computed from the same standings the hall of
// champions uses (picks + total-goals bonus, ties broken by name). Open rounds are never counted
// and nothing is stored: the numbers and the golden frame follow the data on every request.
const TITLE_FRAME = "gold";
const TITLE_FRAME_TITLES = 3;
const titleFrameOn = (s) => !!s && (Number(s.titles) || 0) >= TITLE_FRAME_TITLES;
async function titleStatsMany(env, tgs) {
  const out = new Map();
  for (const tg of tgs || []) out.set(String(tg), { titles: 0, podiums: 0, played: 0 });
  if (!out.size) return out;
  const rows = (await env.DB.prepare(
    `SELECT p.round_id AS rid, p.tg AS tg,
       COALESCE((SELECT SUM(points) FROM z_picks WHERE tg=p.tg AND round_id=p.round_id),0)
       + COALESCE((SELECT points FROM z_totals WHERE tg=p.tg AND round_id=p.round_id),0) AS pts,
       COALESCE(pl.name,'') AS pname
     FROM (SELECT DISTINCT round_id, tg FROM z_picks UNION SELECT DISTINCT round_id, tg FROM z_totals) p
     JOIN z_rounds r ON r.id=p.round_id AND r.status='settled'
     LEFT JOIN z_players pl ON pl.tg=p.tg
     ORDER BY p.round_id, pts DESC, pname`
  ).all()).results || [];
  const admins = adminIds(env);
  let rid = null, pos = 0;
  for (const x of rows) {
    if (x.rid !== rid) { rid = x.rid; pos = 0; }
    if (admins.has(String(x.tg))) continue; // the owner is not ranked, so he takes no place
    pos++;
    const s = out.get(String(x.tg));
    if (!s) continue; // only players that took part in this round are ranked here
    s.played++;
    if (pos <= 3) s.podiums++;
    if (pos === 1) s.titles++;
  }
  return out;
}
async function titleStats(env, tg) {
  return (await titleStatsMany(env, [tg])).get(String(tg)) || { titles: 0, podiums: 0, played: 0 };
}

async function playerRoundHistory(env, tg) {
  const rounds = (await env.DB.prepare("SELECT id, title, tier, lock_at FROM z_rounds WHERE status='settled' ORDER BY id DESC").all()).results || [];
  const roundMap = new Map(rounds.map((r) => [Number(r.id), r]));
  const rows = (await env.DB.prepare(
    `SELECT p.round_id AS rid, p.tg AS tg,
       COALESCE((SELECT SUM(points) FROM z_picks WHERE tg=p.tg AND round_id=p.round_id),0)
       + COALESCE((SELECT points FROM z_totals WHERE tg=p.tg AND round_id=p.round_id),0) AS pts,
       COALESCE(pl.name,'') AS pname
     FROM (SELECT DISTINCT round_id, tg FROM z_picks UNION SELECT DISTINCT round_id, tg FROM z_totals) p
     JOIN z_rounds r ON r.id=p.round_id AND r.status='settled'
     LEFT JOIN z_players pl ON pl.tg=p.tg
     ORDER BY p.round_id, pts DESC, pname`
  ).all()).results || [];
  const admins = adminIds(env);
  const out = [];
  let rid = null, pos = 0;
  for (const x of rows) {
    if (Number(x.rid) !== rid) { rid = Number(x.rid); pos = 0; }
    if (admins.has(String(x.tg))) continue;
    pos++;
    if (String(x.tg) !== String(tg)) continue;
    const r = roundMap.get(Number(x.rid));
    if (!r) continue;
    out.push({ round_id: Number(x.rid), title: r.title || ("جولة " + r.id), tier: r.tier, rank: pos, points: Number(x.pts) || 0, lock_at: r.lock_at || null });
  }
  return out.slice(0, 30);
}

// ---------- rank / classes ----------
async function rankMe(env, user) {
  const s = seasonId();
  const row = await env.DB.prepare("SELECT rp FROM z_ranks WHERE tg=? AND season=?").bind(user.id, s).first();
  const rp = row ? Number(row.rp) : 0;
  const info = rankForRp(rp);
  // position in season leaderboard
  const pos = await env.DB.prepare("SELECT COUNT(*) AS n FROM z_ranks WHERE season=? AND rp > ?").bind(s, rp).first();
  const rankPosition = (pos ? Number(pos.n) : 0) + 1;
  return json({ ok: true, season: s, rank: info, position: rankPosition });
}
async function rankLeaderboard(env, user, limit) {
  const s = seasonId();
  const lim = Math.min(100, Math.max(1, Number(limit) || 50));
  const rows = (await env.DB.prepare(
    `SELECT r.tg, r.rp, p.name, p.emblem, p.frame, p.lframe FROM z_ranks r LEFT JOIN z_players p ON p.tg=r.tg WHERE r.season=? ORDER BY r.rp DESC, r.updated_at ASC LIMIT ?`
  ).bind(s, lim).all()).results || [];
  const admins = adminIds(env);
  const xpRows = await env.DB.prepare("SELECT tg,xp FROM z_xp").all();
  const xpMap = Object.fromEntries((xpRows.results || []).map((x) => [x.tg, x.xp]));
  const out = rows.filter((x) => !admins.has(String(x.tg))).map((x, i) => ({
    rank: i + 1, key: x.name ? x.name : x.tg, name: x.name || "لاعب", emblem: x.emblem, frame: x.frame, lframe: x.lframe || null,
    rp: Number(x.rp), tier: rankForRp(Number(x.rp)).name, me: x.tg === user.id,
    level: levelOf(xpMap[x.tg] || 0, admins.has(x.tg)).level,
  }));
  return json({ ok: true, season: s, rows: out });
}

// ---------- admin ----------
async function adminRound(env, b) {
  if (!TIERS.includes(b.tier) || !Array.isArray(b.matches) || !b.matches.length || !b.lock_at) return fail("bad_round");
  const rr = await env.DB.prepare("INSERT INTO z_rounds (tier,title,lock_at,created_at) VALUES (?,?,?,?)").bind(b.tier, String(b.title || "جولة"), Number(b.lock_at), now()).run();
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

// Admin: add one match to an open round (the automatic picker fills the rest).
async function adminAddMatch(env, b) {
  const r = await env.DB.prepare("SELECT * FROM z_rounds WHERE id=?").bind(Number(b && b.round_id)).first();
  if (!r) return fail("round_not_found", 404);
  if (r.status !== "open") return fail("round_closed", 409);
  const home = String((b && b.home) || "").trim(), away = String((b && b.away) || "").trim();
  const kickoff = Number(b && b.kickoff);
  if (!home || !away || !Number.isFinite(kickoff) || kickoff <= 0) return fail("bad_match");
  const d = 3; // equal teams: VIP odds start balanced, as with the manual round form
  const ph0 = 1 / (1 + Math.pow(10, -d / 12)), pd = 0.3, rr = 1 - pd;
  const ins = await env.DB.prepare("INSERT INTO z_matches (round_id,home,away,kickoff,cor_line,car_line,ph,pd,pa,ext_id,home_crest,away_crest) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(r.id, home, away, kickoff, b.cor_line ?? 9.5, b.car_line ?? 4.5, rr * ph0, pd, rr * (1 - ph0), b.ext_id ? Number(b.ext_id) : null, b.home_crest || null, b.away_crest || null).run();
  return json({ ok: true, round_id: r.id, match_id: ins.meta.last_row_id });
}

const resultGoal = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= 99 ? n : null; };

// Scores every pick of one match as soon as its result is known. XP is granted once,
// the first time the match is scored; correcting a result only updates the points.
async function scoreMatch(env, tier, m) {
  if (m.hg == null || m.ag == null) return { picks: 0, first: false };
  const picks = (await env.DB.prepare("SELECT * FROM z_picks WHERE match_id=?").bind(m.id).all()).results || [];
  const first = !m.scored;
  const dbl = await doubleOf(env, m.round_id);
  const mult = dbl && Number(dbl.match_id) === Number(m.id) ? 2 : 1;
  const ups = picks.map((p) => env.DB.prepare("UPDATE z_picks SET points=? WHERE tg=? AND match_id=?")
    .bind(scorePick(tier, m, p) * mult, p.tg, m.id));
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
async function adminResult(env, b, ctx) {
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
  const pending = left ? left.n : 0;
  // the last missing result closes the round right here, so the total-goals
  // points go out without waiting for the cron or the settle button
  let fin = null;
  if (!pending) {
    const r = await env.DB.prepare("SELECT * FROM z_rounds WHERE id=? AND status='open'").bind(m.round_id).first();
    if (r) fin = await finalizeRound(env, r, ctx);
  }
  return json({ ok: true, match_id: m.id, scored: out.picks, pending, ...(fin && fin.settled ? { settled: true, total_goals: fin.total_goals } : {}) });
}

async function adminSettle(env, b, ctx) {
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
  return json(await finalizeRound(env, r, ctx));
}

// Scores every match that already has a result and settles the round once none is missing.
// Shared by the admin save button and the automatic provider sync.
async function finalizeRound(env, r, ctx) {
  if (r.status === "settled") return { ok: true, settled: false, already: true };
  // A cron run, a round page refresh and the admin button can arrive together.
  // Only one settlement runs; the others stop here, so notifications and the
  // channel post go out once.
  const lockKey = "settle_lock:" + r.id;
  const lock = await env.DB.prepare("INSERT OR IGNORE INTO z_meta (k,v) VALUES (?,?)").bind(lockKey, String(now())).run().catch(() => null);
  if (lock && lock.meta && Number(lock.meta.changes) === 0) {
    const cur = await env.DB.prepare("SELECT v FROM z_meta WHERE k=?").bind(lockKey).first().catch(() => null);
    if (cur && now() - Number(cur.v) < 120) return { ok: true, settled: false, busy: true };
    await env.DB.prepare("UPDATE z_meta SET v=? WHERE k=?").bind(String(now()), lockKey).run().catch(() => {});
  }
  const fresh = await env.DB.prepare("SELECT status FROM z_rounds WHERE id=?").bind(r.id).first().catch(() => null);
  if (fresh && fresh.status === "settled") return { ok: true, settled: false, already: true };
  const ms = (await env.DB.prepare("SELECT * FROM z_matches WHERE round_id=?").bind(r.id).all()).results || [];
  let scored = 0;
  for (const m of ms) {
    if (m.hg == null || m.ag == null) continue;
    scored += (await scoreMatch(env, r.tier, m)).picks;
  }
  const pending = ms.filter((m) => m.hg == null || m.ag == null).length;
  if (pending) return { ok: true, settled: false, pending, scored, total_goals: null };
  // The round settles as soon as the last match has a result: the champion, titles
  // and prizes go out right then. The next round still opens on the next Saturday.
  // total goals: nearest guess wins 3/2/1 depending on distance (0/1/2); ties share the same points
  const total = ms.reduce((s, m) => s + m.hg + m.ag, 0);
  const tots = (await env.DB.prepare("SELECT * FROM z_totals WHERE round_id=?").bind(r.id).all()).results || [];
  const best = tots.length ? Math.min(...tots.map((t) => Math.abs(t.guess - total))) : 99;
  const ups = [];
  for (const t of tots) {
    const d = Math.abs(t.guess - total);
    // the nearest guess always wins something: exact 3, off by one 2, anything else 1.
    const pts = d === best ? TOTAL_POINTS[Math.min(d, 2)] : 0;
    ups.push(env.DB.prepare("UPDATE z_totals SET points=? WHERE tg=? AND round_id=?").bind(pts, t.tg, r.id));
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
  // leaderboard (used for webhook + rank points)
  const board = (await env.DB.prepare(
    `SELECT p.tg, pl.name, COALESCE(SUM(p.points),0) + COALESCE((SELECT points FROM z_totals WHERE tg=p.tg AND round_id=?1),0) AS points
       FROM z_picks p LEFT JOIN z_players pl ON pl.tg=p.tg WHERE p.round_id=?1 GROUP BY p.tg ORDER BY points DESC`
  ).bind(r.id).all()).results || [];
  // Rank points: participation + top-3 placement (does not touch weekly ranking)
  try {
    for (const tg of tgs) await addRp(env, tg, 5);
    if (board.length) { await addRp(env, String(board[0].tg), 30); if (board[1]) await addRp(env, String(board[1].tg), 20); if (board[2]) await addRp(env, String(board[2].tg), 10); }
  } catch (e) { /* rank is best-effort */ }
  // the bell: one alert per player of this round, with their points
  const top = board.length ? String(board[0].tg) : "";
  for (const tg of tgs) {
    const mine = board.find((x) => String(x.tg) === String(tg));
    await addNotif(env, tg, "round", "خلصت " + r.title + " · " + String(r.tier).toUpperCase(), "نقاطك " + (mine ? Number(mine.points) || 0 : 0) + (String(tg) === top ? " · مركزك الأول 🏆" : ""), "round:" + r.id);
  }
  // the crowd blamed the analysts: the most voted reason of the round earns a badge
  try {
    const best = await env.DB.prepare(
      `SELECT r.tg, COUNT(v.voter) AS votes FROM z_reasons r
         JOIN z_matches m ON m.id=r.match_id
         LEFT JOIN z_reason_votes v ON v.match_id=r.match_id AND v.reason_tg=r.tg
        WHERE m.round_id=? GROUP BY r.match_id, r.tg ORDER BY votes DESC LIMIT 1`
    ).bind(r.id).first();
    if (best && Number(best.votes) > 0) {
      await env.DB.prepare("INSERT OR IGNORE INTO z_badges (tg,badge,at) VALUES (?,?,?)").bind(String(best.tg), "analyst", now()).run();
      await addNotif(env, best.tg, "round", "صار عندك شارة المحلل 🎙", "أعلى سبب تصويتاً بجولة " + r.title);
    }
  } catch (e) { /* badge is best-effort */ }
  // who overtook whom, so the bell can say it: same players, higher place than last round
  try {
    const prev = await env.DB.prepare("SELECT id,title FROM z_rounds WHERE status='settled' AND id<? ORDER BY id DESC LIMIT 1").bind(r.id).first();
    if (prev) {
      const prevRows = (await env.DB.prepare(
        `SELECT p.tg, COALESCE(SUM(points),0) + COALESCE((SELECT points FROM z_totals WHERE tg=p.tg AND round_id=?1),0) AS pts
           FROM z_picks p WHERE p.round_id=?1 GROUP BY p.tg ORDER BY pts DESC`
      ).bind(prev.id).all()).results || [];
      const before = new Map(prevRows.map((x, i) => [String(x.tg), i + 1]));
      const after = new Map(board.map((x, i) => [String(x.tg), i + 1]));
      for (const x of board) {
        const myTg = String(x.tg);
        const myNow = after.get(myTg) || 99, myWas = before.get(myTg);
        if (myWas == null) continue;
        const passers = board.filter((y) => {
          const o = String(y.tg);
          return o !== myTg && (after.get(o) || 99) < myNow && (before.get(o) || 99) > myWas;
        });
        if (passers.length) await addNotif(env, myTg, "overtake", "تجاوزوك بالترتيب ⬆️", passers.map((p) => p.name).slice(0, 2).join(" و ") + " صاروا فوقك بجولة " + r.title);
      }
    }
  } catch (e) { /* the bell is best-effort */ }
  // best player of the week gets a badge, computed from the settled rounds of this ISO week
  try {
    const weekStart = Math.floor(Date.now() / 1000) - 6 * 86400;
    const top = await env.DB.prepare(
      `SELECT p.tg, SUM(p.points) AS pts FROM z_picks p JOIN z_rounds rr ON rr.id=p.round_id
        WHERE rr.status='settled' AND rr.lock_at>=? GROUP BY p.tg ORDER BY pts DESC LIMIT 1`
    ).bind(weekStart).first();
    if (top && Number(top.pts) > 0) {
      await env.DB.prepare("INSERT OR IGNORE INTO z_badges (tg,badge,at) VALUES (?,?,?)").bind(String(top.tg), "week", now()).run();
    }
  } catch (e) { /* badge is best-effort */ }
  // the bot posts the ranking and the results with links back into the app
  try { await postRoundToChannel(env, r); } catch (e) { /* channel is optional */ }
  // One settlement event per round: eventId makes a repeated settle a no-op in Svix.
  await emitWebhook(env, ctx, "round.settled", {
    round: { id: r.id, tier: r.tier, title: r.title, total_goals: total },
    matches: ms.length,
    players: tgs.length,
    results: board.map((x) => ({ tg: String(x.tg), name: x.name, points: x.points })),
  }, { eventId: "zingo-round-" + r.id + "-settled", channels: ["round:" + r.id] });
  return { ok: true, settled: true, total_goals: total, scored };
}

// ---------- social layer: reasons, leagues, duels, double match, story ----------
// Everything here is a game layer: it never pays money, never adds random prizes and
// never changes a pick's points except the announced double match.
const APP_BASE = (env) => String(env.APP_URL || "https://patient-frost-753bzingo-pro.leithhasan1999.workers.dev").replace(/\/$/, "");
const appLink = (env, q) => APP_BASE(env) + "/app/?" + new URLSearchParams(q).toString();
const appOpenLink = (env, q) => APP_BASE(env) + "/open?" + new URLSearchParams(q).toString();
const shareFor = async (env, matchId) => {
  const rows = (await env.DB.prepare("SELECT wdl FROM z_picks WHERE match_id=? AND wdl IS NOT NULL").bind(matchId).all()).results || [];
  const n = rows.length;
  const c = {};
  for (const x of rows) c[x.wdl] = (c[x.wdl] || 0) + 1;
  const pct = {};
  for (const k of ["1", "X", "2"]) pct[k] = n ? Math.round(((c[k] || 0) * 100) / n) : 0;
  return { n, pct: pct };
};
// The double match: first match of the round by kickoff, announced 6 hours before the lock.
// The row is stored once, so the announcement never moves.
async function doubleOf(env, roundId) {
  const id = Number(roundId) || 0;
  if (!id) return null;
  const row = await env.DB.prepare("SELECT * FROM z_double WHERE round_id=?").bind(id).first();
  if (row) return { round_id: id, match_id: Number(row.match_id), announced_at: Number(row.announced_at) };
  const r = await env.DB.prepare("SELECT * FROM z_rounds WHERE id=?").bind(id).first();
  if (!r) return null;
  const lock = await roundLockOf(env, r);
  // The announcement needs a real window: a round created less than six hours before
  // its lock has no announcement, so it never doubles quietly.
  const windowFrom = Number(lock) - DOUBLE_LEAD;
  if (r.status === "open" && r.created_at != null && Number(r.created_at) > windowFrom) return null;
  if (r.status === "open" && now() < windowFrom) return null;
  const m = await env.DB.prepare("SELECT id FROM z_matches WHERE round_id=? ORDER BY kickoff, id LIMIT 1").bind(id).first();
  if (!m) return null;
  const at = now();
  await env.DB.prepare("INSERT OR IGNORE INTO z_double (round_id,match_id,announced_at) VALUES (?,?,?)").bind(id, m.id, at).run();
  const got = await env.DB.prepare("SELECT * FROM z_double WHERE round_id=?").bind(id).first();
  return { round_id: id, match_id: Number(got.match_id), announced_at: Number(got.announced_at) };
}
async function topReason(env, matchId) {
  const row = await env.DB.prepare(
    `SELECT r.tg, r.txt, p.name, (SELECT COUNT(*) FROM z_reason_votes v WHERE v.match_id=r.match_id AND v.reason_tg=r.tg) AS votes
       FROM z_reasons r LEFT JOIN z_players p ON p.tg=r.tg
      WHERE r.match_id=? ORDER BY votes DESC, r.at ASC LIMIT 1`
  ).bind(matchId).first();
  return row && Number(row.votes) > 0 ? { name: row.name || "لاعب", txt: row.txt, votes: Number(row.votes) } : null;
}
const matchLocked = (m) => now() >= Number(m.kickoff) - MATCH_LOCK_SECONDS;
async function reasonSave(env, user, b) {
  const m = await env.DB.prepare("SELECT m.*, r.status FROM z_matches m JOIN z_rounds r ON r.id=m.round_id WHERE m.id=?").bind(Number(b && b.match_id)).first();
  if (!m) return fail("match_not_found", 404);
  if (m.status !== "open" || matchLocked(m)) return fail("round_locked", 403);
  const mine = await env.DB.prepare("SELECT 1 x FROM z_picks WHERE tg=? AND match_id=?").bind(user.id, m.id).first();
  if (!mine) return fail("pick_required", 403);
  const txt = String((b && b.txt) || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (txt.length < 3) return fail("reason_too_short");
  await env.DB.prepare(
    "INSERT INTO z_reasons (match_id,tg,txt,at) VALUES (?,?,?,?) ON CONFLICT(match_id,tg) DO UPDATE SET txt=excluded.txt, at=excluded.at"
  ).bind(m.id, user.id, txt, now()).run();
  // a changed reason loses the old votes, so the board stays honest
  await env.DB.prepare("DELETE FROM z_reason_votes WHERE match_id=? AND reason_tg=?").bind(m.id, user.id).run();
  return json({ ok: true, match_id: m.id, txt });
}
async function reasonsFor(env, user, matchId) {
  const m = await env.DB.prepare("SELECT * FROM z_matches WHERE id=?").bind(matchId).first();
  if (!m) return fail("match_not_found", 404);
  const open = m.hg == null || m.ag == null;
  const locked = !open || matchLocked(m);
  if (!locked) return json({ ok: true, hidden: true, items: [], mine: null, voted: null });
  const rows = (await env.DB.prepare(
    `SELECT r.tg, r.txt, p.name, (SELECT COUNT(*) FROM z_reason_votes v WHERE v.match_id=r.match_id AND v.reason_tg=r.tg) AS votes
       FROM z_reasons r LEFT JOIN z_players p ON p.tg=r.tg WHERE r.match_id=? ORDER BY votes DESC, r.at ASC LIMIT 20`
  ).bind(m.id).all()).results || [];
  const vote = await env.DB.prepare("SELECT reason_tg FROM z_reason_votes WHERE match_id=? AND voter=?").bind(m.id, user.id).first();
  return json({
    ok: true, hidden: false,
    items: rows.map((x) => ({ tg: String(x.tg), name: x.name || "لاعب", txt: x.txt, votes: Number(x.votes), me: String(x.tg) === String(user.id) })),
    mine: (rows.find((x) => String(x.tg) === String(user.id)) || {}).txt || null,
    voted: vote ? vote.reason_tg : null,
  });
}
async function reasonVote(env, user, b) {
  const m = await env.DB.prepare("SELECT * FROM z_matches WHERE id=?").bind(Number(b && b.match_id)).first();
  if (!m) return fail("match_not_found", 404);
  if (m.hg == null || m.ag == null) return fail("round_open", 403);
  const target = String((b && b.tg) || "");
  if (target === String(user.id)) return fail("self_vote", 403);
  const reason = await env.DB.prepare("SELECT 1 x FROM z_reasons WHERE match_id=? AND tg=?").bind(m.id, target).first();
  if (!reason) return fail("reason_not_found", 404);
  await env.DB.prepare(
    "INSERT INTO z_reason_votes (match_id,voter,reason_tg,at) VALUES (?,?,?,?) ON CONFLICT(match_id,voter) DO UPDATE SET reason_tg=excluded.reason_tg, at=excluded.at"
  ).bind(m.id, user.id, target, now()).run();
  return json({ ok: true, voted: target });
}

const LEAGUE_CODE = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
async function leagueCreate(env, user, b) {
  const prof = await env.DB.prepare("SELECT name FROM z_players WHERE tg=?").bind(user.id).first();
  if (!prof) return fail("profile_required", 403);
  const name = String((b && b.name) || "").trim().slice(0, 24);
  if (name.length < 2) return fail("bad_name");
  let code = "";
  for (let i = 0; i < 8 && !code; i++) {
    let c = "";
    for (let j = 0; j < 6; j++) c += LEAGUE_CODE[Math.floor(Math.random() * LEAGUE_CODE.length)];
    const dup = await env.DB.prepare("SELECT 1 x FROM z_leagues WHERE code=?").bind(c).first();
    if (!dup) code = c;
  }
  if (!code) return fail("try_again", 500);
  const ins = await env.DB.prepare("INSERT INTO z_leagues (code,name,owner,created_at) VALUES (?,?,?,?)").bind(code, name, user.id, now()).run();
  const id = ins.meta ? ins.meta.last_row_id : null;
  await env.DB.prepare("INSERT INTO z_league_members (league_id,tg,joined_at) VALUES (?,?,?)").bind(id, user.id, now()).run();
  return json({ ok: true, id, code, name });
}
async function leagueJoin(env, user, b) {
  const prof = await env.DB.prepare("SELECT name FROM z_players WHERE tg=?").bind(user.id).first();
  if (!prof) return fail("profile_required", 403);
  const raw = String((b && b.code) || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (raw.length < 4) return fail("bad_code");
  const l = await env.DB.prepare("SELECT * FROM z_leagues WHERE code=?").bind(raw).first();
  if (!l) return fail("league_not_found", 404);
  await env.DB.prepare("INSERT OR IGNORE INTO z_league_members (league_id,tg,joined_at) VALUES (?,?,?)").bind(l.id, user.id, now()).run();
  await addNotif(env, l.owner, "league", "صاحب جديد بالليغ", "انضم " + prof.name + " إلى " + l.name);
  return json({ ok: true, id: l.id, code: l.code, name: l.name });
}
async function leagueMine(env, user) {
  const ls = (await env.DB.prepare("SELECT * FROM z_leagues WHERE id IN (SELECT league_id FROM z_league_members WHERE tg=?) ORDER BY id DESC LIMIT 10").bind(user.id).all()).results || [];
  const out = [];
  for (const l of ls) {
    const r = await env.DB.prepare("SELECT * FROM z_rounds ORDER BY (status='open') DESC, id DESC LIMIT 1").first();
    let rows = [];
    if (r) {
      rows = (await env.DB.prepare(
        `SELECT p.tg, p.name, COALESCE((SELECT SUM(points) FROM z_picks WHERE tg=p.tg AND round_id=?1),0)
           + COALESCE((SELECT points FROM z_totals WHERE tg=p.tg AND round_id=?1),0) AS pts
           FROM z_league_members m JOIN z_players p ON p.tg=m.tg
          WHERE m.league_id=?2 ORDER BY pts DESC, p.name LIMIT 50`
      ).bind(r.id, l.id).all()).results || [];
    }
    const members = (await env.DB.prepare("SELECT COUNT(*) n FROM z_league_members WHERE league_id=?").bind(l.id).first());
    out.push({
      id: l.id, code: l.code, name: l.name, owner: String(l.owner) === String(user.id), members: members ? Number(members.n) : 0,
      round: r ? { id: r.id, title: r.title, status: r.status } : null,
      rows: rows.map((x, i) => ({ rank: i + 1, name: x.name, points: Number(x.pts) || 0, me: String(x.tg) === String(user.id) })),
    });
  }
  return json({ ok: true, leagues: out });
}

async function duelCreate(env, user, b) {
  const m = await env.DB.prepare("SELECT m.*, r.status FROM z_matches m JOIN z_rounds r ON r.id=m.round_id WHERE m.id=?").bind(Number(b && b.match_id)).first();
  if (!m) return fail("match_not_found", 404);
  if (m.status !== "open" || matchLocked(m)) return fail("round_locked", 403);
  const me = await env.DB.prepare("SELECT name FROM z_players WHERE tg=?").bind(user.id).first();
  if (!me) return fail("profile_required", 403);
  const name = String((b && b.name) || "").trim();
  const other = await env.DB.prepare("SELECT tg,name FROM z_players WHERE name_key=?").bind(normName(name)).first();
  if (!other) return fail("player_not_found", 404);
  if (String(other.tg) === String(user.id)) return fail("self_duel", 403);
  const old = await env.DB.prepare("SELECT id FROM z_duels WHERE match_id=? AND ((a=? AND b=?) OR (a=? AND b=?))").bind(m.id, user.id, other.tg, other.tg, user.id).first();
  if (old) return json({ ok: true, already: true, id: old.id });
  const ins = await env.DB.prepare("INSERT INTO z_duels (round_id,match_id,a,b,created_at) VALUES (?,?,?,?,?)").bind(m.round_id, m.id, user.id, other.tg, now()).run();
  await addNotif(env, other.tg, "duel", "تحداك " + me.name + " ⚔️", m.home + " - " + m.away + " — حط توقعك قبل القفل");
  return json({ ok: true, id: ins.meta ? ins.meta.last_row_id : null });
}
async function duelMine(env, user) {
  const rows = (await env.DB.prepare(
    `SELECT d.*, m.home, m.away, m.kickoff, m.hg, m.ag, pa.name AS a_name, pb.name AS b_name
       FROM z_duels d JOIN z_matches m ON m.id=d.match_id
       LEFT JOIN z_players pa ON pa.tg=d.a LEFT JOIN z_players pb ON pb.tg=d.b
      WHERE d.a=? OR d.b=? ORDER BY d.id DESC LIMIT 20`
  ).bind(user.id, user.id).all()).results || [];
  const out = [];
  for (const d of rows) {
    const pa = await env.DB.prepare("SELECT points FROM z_picks WHERE tg=? AND match_id=?").bind(d.a, d.match_id).first();
    const pb = await env.DB.prepare("SELECT points FROM z_picks WHERE tg=? AND match_id=?").bind(d.b, d.match_id).first();
    const done = d.hg != null && d.ag != null;
    const ap = pa && pa.points != null ? Number(pa.points) : null;
    const bp = pb && pb.points != null ? Number(pb.points) : null;
    const mine = String(d.a) === String(user.id) ? ap : bp;
    const theirs = String(d.a) === String(user.id) ? bp : ap;
    out.push({
      id: d.id, match: { id: d.match_id, home: d.home, away: d.away, kickoff: d.kickoff, result: done ? { hg: d.hg, ag: d.ag } : null },
      me: { name: String(d.a) === String(user.id) ? d.a_name : d.b_name, points: mine },
      them: { name: String(d.a) === String(user.id) ? d.b_name : d.a_name, points: theirs },
      done, win: done && ap != null && bp != null ? (mine > theirs ? true : mine < theirs ? false : null) : null,
    });
  }
  return json({ ok: true, duels: out });
}
async function duelRevenge(env, user, b) {
  const d = await env.DB.prepare("SELECT * FROM z_duels WHERE id=?").bind(Number(b && b.id)).first();
  if (!d) return fail("duel_not_found", 404);
  if (String(d.a) !== String(user.id) && String(d.b) !== String(user.id)) return fail("forbidden", 403);
  const other = String(d.a) === String(user.id) ? d.b : d.a;
  // same position in the next open round of the same competition
  const oldMatch = await env.DB.prepare("SELECT * FROM z_matches WHERE id=?").bind(d.match_id).first();
  const oldRound = await env.DB.prepare("SELECT * FROM z_rounds WHERE id=?").bind(d.round_id).first();
  const next = await env.DB.prepare("SELECT * FROM z_rounds WHERE tier=? AND status='open' AND id>? ORDER BY id LIMIT 1").bind(oldRound ? oldRound.tier : "free", d.round_id).first();
  if (!next) return fail("no_open_round", 404);
  const list = (await env.DB.prepare("SELECT id FROM z_matches WHERE round_id=? ORDER BY kickoff, id").bind(next.id).all()).results || [];
  const idx = (await env.DB.prepare("SELECT id FROM z_matches WHERE round_id=? ORDER BY kickoff, id").bind(d.round_id).all()).results || [];
  const pos = idx.findIndex((x) => Number(x.id) === Number(d.match_id));
  const target = list[pos >= 0 && pos < list.length ? pos : 0];
  if (!target) return fail("no_match", 404);
  const ins = await env.DB.prepare("INSERT INTO z_duels (round_id,match_id,a,b,created_at,parent) VALUES (?,?,?,?,?,?)").bind(next.id, target.id, user.id, other, now(), d.id).run();
  await addNotif(env, other, "duel", "تحدي انتقام ⚔️", "طلب منك تحدي جديد على مباراة الجولة الجاية");
  return json({ ok: true, id: ins.meta ? ins.meta.last_row_id : null, round_id: next.id, match_id: target.id });
}

// One card per settled round: best pick, the luckiest correct pick, the biggest surprise.
async function storyOf(env, user, tier) {
  const t = TIERS.includes(tier) ? tier : "free";
  const r = await env.DB.prepare("SELECT * FROM z_rounds WHERE tier=? AND status='settled' ORDER BY id DESC LIMIT 1").bind(t).first();
  if (!r) return json({ ok: true, story: null });
  const rows = (await env.DB.prepare(
    `SELECT p.tg, p.points, p.wdl, m.id AS match_id, m.home, m.away, m.hg, m.ag, pl.name
       FROM z_picks p JOIN z_matches m ON m.id=p.match_id LEFT JOIN z_players pl ON pl.tg=p.tg
      WHERE p.round_id=? AND p.points IS NOT NULL`
  ).bind(r.id).all()).results || [];
  if (!rows.length) return json({ ok: true, story: null });
  let best = null, luckiest = null;
  for (const x of rows) {
    if (!best || Number(x.points) > Number(best.points)) best = x;
    const correct = x.wdl && ((x.wdl === "1" && x.hg > x.ag) || (x.wdl === "2" && x.hg < x.ag) || (x.wdl === "X" && x.hg === x.ag));
    if (correct) {
      const s = await shareFor(env, x.match_id);
      const p = s.n ? (s.pct[x.wdl] || 0) : 0;
      if (!luckiest || p < luckiest.pct) luckiest = { ...x, pct: p };
    }
  }
  // surprise: the outcome the fewest players picked in a decided match
  const ms = (await env.DB.prepare("SELECT * FROM z_matches WHERE round_id=? AND hg IS NOT NULL AND ag IS NOT NULL").bind(r.id).all()).results || [];
  let surprise = null;
  for (const m of ms) {
    const s = await shareFor(env, m.id);
    if (!s.n) continue;
    const out = m.hg > m.ag ? "1" : m.hg < m.ag ? "2" : "X";
    const p = s.pct[out] || 0;
    if (!surprise || p < surprise.pct) surprise = { home: m.home, away: m.away, result: { hg: m.hg, ag: m.ag }, outcome: out, pct: p };
  }
  return json({
    ok: true,
    story: {
      round: { id: r.id, tier: r.tier, title: r.title, total_goals: r.total_goals },
      best: best && { name: best.name || "لاعب", points: Number(best.points), home: best.home, away: best.away, result: { hg: best.hg, ag: best.ag } },
      luckiest: luckiest && { name: luckiest.name || "لاعب", pct: luckiest.pct, home: luckiest.home, away: luckiest.away, result: { hg: luckiest.hg, ag: luckiest.ag } },
      surprise,
    },
  });
}

// Last five results per team, built from the stored ZINGO fixtures. No data, no card.
async function buildForm(env, m) {
  const last5 = async (team) => {
    const rows = (await env.DB.prepare(
      `SELECT home, away, hg, ag FROM z_matches
        WHERE hg IS NOT NULL AND ag IS NOT NULL AND (home=? OR away=?) AND id<>? ORDER BY kickoff DESC, id DESC LIMIT 5`
    ).bind(team, team, m.id).all()).results || [];
    return rows.map((x) => {
      const isHome = x.home === team;
      const gf = isHome ? x.hg : x.ag, ga = isHome ? x.ag : x.hg;
      return { gf, ga, r: gf > ga ? "W" : gf < ga ? "L" : "D", vs: isHome ? x.away : x.home, home: isHome };
    });
  };
  const [h, a] = [await last5(m.home), await last5(m.away)];
  // not enough history: the card stays away instead of showing a guess
  if (h.length < 3 && a.length < 3) return null;
  return { home: { team: m.home, last: h }, away: { team: m.away, last: a }, crests: { home: m.home_crest || null, away: m.away_crest || null } };
}
async function formOf(env, user, matchId) {
  const m = await env.DB.prepare("SELECT * FROM z_matches WHERE id=?").bind(matchId).first();
  if (!m) return fail("match_not_found", 404);
  return json({ ok: true, form: await buildForm(env, m) });
}
async function formsForRound(env, user, tier) {
  const t = TIERS.includes(tier) ? tier : "free";
  const r = await env.DB.prepare("SELECT * FROM z_rounds WHERE tier=? ORDER BY (status='open') DESC, id DESC LIMIT 1").bind(t).first();
  if (!r) return json({ ok: true, forms: {} });
  const ms = (await env.DB.prepare("SELECT * FROM z_matches WHERE round_id=?").bind(r.id).all()).results || [];
  const teams = [...new Set(ms.flatMap((m) => [m.home, m.away]))];
  // one query for the whole round: the same list feeds every card, so a weak
  // connection pays for a single round trip instead of one per match
  let played = [];
  if (teams.length) {
    const ph = teams.map(() => "?").join(",");
    played = (await env.DB.prepare(
      `SELECT home, away, hg, ag FROM z_matches WHERE hg IS NOT NULL AND ag IS NOT NULL
        AND (home IN (${ph}) OR away IN (${ph})) ORDER BY kickoff DESC, id DESC LIMIT 300`
    ).bind(...teams, ...teams).all()).results || [];
  }
  const last5 = (team) => played.filter((x) => x.home === team || x.away === team).slice(0, 5).map((x) => {
    const isHome = x.home === team;
    const gf = isHome ? x.hg : x.ag, ga = isHome ? x.ag : x.hg;
    return { gf, ga, r: gf > ga ? "W" : gf < ga ? "L" : "D", vs: isHome ? x.away : x.home, home: isHome };
  });
  const forms = {};
  for (const m of ms) {
    const h = last5(m.home), a = last5(m.away);
    forms[m.id] = h.length < 3 && a.length < 3 ? null : {
      home: { team: m.home, last: h }, away: { team: m.away, last: a },
      crests: { home: m.home_crest || null, away: m.away_crest || null },
    };
  }
  return json({ ok: true, round_id: r.id, forms });
}

// ---------- notification settings + one-shot alerts ----------
const DEFAULT_PREFS = Object.fromEntries(NOTIF_KINDS.map((k) => [k, true]));
async function notifPrefs(env, tg) {
  const row = await env.DB.prepare("SELECT prefs FROM z_notif_prefs WHERE tg=?").bind(tg).first();
  if (!row) return { ...DEFAULT_PREFS };
  try { return { ...DEFAULT_PREFS, ...(JSON.parse(row.prefs) || {}) }; } catch (e) { return { ...DEFAULT_PREFS }; }
}
async function notifPrefOn(env, tg, kind) {
  if (!NOTIF_KINDS.includes(kind)) return true;
  const p = await notifPrefs(env, tg);
  return p[kind] !== false;
}
async function getSettings(env, user) {
  return json({ ok: true, kinds: NOTIF_KINDS, prefs: await notifPrefs(env, user.id) });
}
async function saveNotifPrefs(env, user, b) {
  const cur = await notifPrefs(env, user.id);
  const want = (b && b.prefs) || {};
  for (const k of NOTIF_KINDS) if (want[k] !== undefined) cur[k] = !!want[k];
  await env.DB.prepare("INSERT INTO z_notif_prefs (tg,prefs) VALUES (?,?) ON CONFLICT(tg) DO UPDATE SET prefs=excluded.prefs").bind(user.id, JSON.stringify(cur)).run();
  return json({ ok: true, prefs: cur });
}
// Inserts a notification at most once per key (lock reminder, double announcement).
async function notifOnce(env, tg, key, kind, title, body) {
  const got = await env.DB.prepare("SELECT 1 x FROM z_notif_once WHERE tg=? AND k=?").bind(String(tg), key).first();
  if (got) return false;
  await env.DB.prepare("INSERT OR IGNORE INTO z_notif_once (tg,k,at) VALUES (?,?,?)").bind(String(tg), key, now()).run();
  await addNotif(env, tg, kind, title, body);
  return true;
}
async function streakOf(env, tg) {
  const rows = (await env.DB.prepare(
    `SELECT p.round_id, SUM(COALESCE(p.points,0)) AS pts FROM z_picks p JOIN z_rounds r ON r.id=p.round_id
      WHERE p.tg=? AND r.status='settled' GROUP BY p.round_id ORDER BY p.round_id DESC`
  ).bind(tg).all()).results || [];
  let n = 0;
  for (const x of rows) { if (Number(x.pts) > 0) n++; else break; }
  return n;
}
async function badgesOf(env, tg) {
  return ((await env.DB.prepare("SELECT badge FROM z_badges WHERE tg=?").bind(tg).all()).results || []).map((x) => x.badge);
}

// ---------- Telegram: channel (few high-value posts) + bot broadcast (routine posts) ----------
// Channel: only the posts worth enabling notifications for (round results).
async function channelChatId(env) {
  if (env && env.TG_CHANNEL_ID) return String(env.TG_CHANNEL_ID).trim();
  try { return (await getMeta(env, "tg_channel_id", "")).trim(); } catch (e) { return ""; }
}
async function postToChannel(env, text, buttons) {
  const chat = await channelChatId(env);
  if (!chat) return false;
  const payload = { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true };
  if (buttons && buttons.length) payload.reply_markup = { inline_keyboard: buttons };
  for (const token of botTokens(env)) {
    const r = await tgCallWith(env, token, "sendMessage", payload);
    if (r && r.ok) return true;
  }
  return false;
}
// Bot broadcast: routine posts go directly to users via the bot (DM).
async function botRecipients(env) {
  const ids = new Set();
  try {
    const rows = await env.DB.prepare("SELECT tg FROM z_contacts").all();
    for (const r of (rows && rows.results) || []) if (r && r.tg) ids.add(String(r.tg));
  } catch (e) { /* ignore */ }
  try {
    const rows = await env.DB.prepare("SELECT tg FROM z_players").all();
    for (const r of (rows && rows.results) || []) if (r && r.tg) ids.add(String(r.tg));
  } catch (e) { /* ignore */ }
  return [...ids];
}
async function postToBot(env, text, buttons) {
  const ids = await botRecipients(env);
  if (!ids.length) return false;
  const payload = { text, parse_mode: "HTML", disable_web_page_preview: true };
  if (buttons && buttons.length) payload.reply_markup = { inline_keyboard: buttons };
  let sent = 0;
  for (const id of ids) {
    for (const token of botTokens(env)) {
      const r = await tgCallWith(env, token, "sendMessage", { ...payload, chat_id: id });
      if (r && r.ok) { sent++; break; }
    }
  }
  return sent > 0;
}
async function postRoundToChannel(env, r) {
  const q = await env.DB.prepare(
    `SELECT pl.name, COALESCE(SUM(p.points),0) + COALESCE((SELECT points FROM z_totals WHERE tg=p.tg AND round_id=?1),0) AS pts
       FROM z_picks p JOIN z_players pl ON pl.tg=p.tg WHERE p.round_id=?1 GROUP BY p.tg ORDER BY pts DESC LIMIT 5`
  ).bind(r.id).all();
  const rows = q.results || [];
  if (!rows.length) return false;
  const medals = ["🥇", "🥈", "🥉", "4.", "5."];
  const body = rows.map((x, i) => medals[i] + " " + x.name + " — " + (Number(x.pts) || 0) + " نقطة").join("\n");
  const text = "<b>نتيجة " + r.title + " · " + r.tier.toUpperCase() + "</b>\nمجموع الأهداف: " + (r.total_goals == null ? "—" : r.total_goals) + "\n\n" + body;
  const apk = await getApkUrl(env);
  const btns = [[{ text: "🏆 الترتيب الكامل", url: appLink(env, { s: "ranking", tier: r.tier }) }], [{ text: "⚽ الجولة الجاية", url: appLink(env, { s: "matches", tier: r.tier }) }]];
  if (apk) btns.push([{ text: "📱 تحميل التطبيق", url: apk }]);
  return postToChannel(env, text, btns);
}
async function postAudienceToChannel(env, r) {
  const ms = (await env.DB.prepare("SELECT * FROM z_matches WHERE round_id=? ORDER BY kickoff, id").bind(r.id).all()).results || [];
  if (!ms.length) return false;
  const lines = [];
  for (const m of ms.slice(0, 8)) {
    const s = await shareFor(env, m.id);
    if (!s.n) continue;
    const top = ["1", "X", "2"].sort((a, b) => s.pct[b] - s.pct[a])[0];
    const tag = top === "1" ? m.home : top === "2" ? m.away : "تعادل";
    lines.push(m.home + " - " + m.away + ": " + s.pct["1"] + "% / " + s.pct.X + "% / " + s.pct["2"] + "% · الأغلبية " + tag);
  }
  if (!lines.length) return false;
  const text = "<b>توقعات الجمهور · " + r.title + "</b>\nالقفل صار، والنسب تجمدت:\n\n" + lines.join("\n");
  const apk = await getApkUrl(env);
  const btns = [[{ text: "👥 شوف النسب بالتطبيق", url: appLink(env, { s: "matches", tier: r.tier }) }]];
  if (apk) btns.push([{ text: "📱 تحميل التطبيق", url: apk }]);
  return postToBot(env, text, btns);
}

// A new day's round opened: tell the players through the bot (one message, FREE round).
async function postRoundOpen(env, r) {
  const ms = (await env.DB.prepare("SELECT * FROM z_matches WHERE round_id=? ORDER BY kickoff, id").bind(r.id).all()).results || [];
  if (!ms.length) return false;
  const lines = ms.slice(0, 8).map((m) => "⚽ " + m.home + " vs " + m.away + " — " + new Date(Number(m.kickoff) * 1000).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Baghdad" }));
  const text = "<b>🚀 جولة جديدة · " + r.title + "</b>\nالتوقعات فتحت:\n\n" + lines.join("\n") + "\n\nتوقّع النتائج ونافس 👇";
  const apk = await getApkUrl(env);
  const btns = [[{ text: "⚽ توقع الآن", url: appLink(env, { s: "matches", tier: r.tier }) }]];
  if (apk) btns.push([{ text: "📱 تحميل التطبيق", url: apk }]);
  return postToBot(env, text, btns);
}

// ---------- channel engagement: daily digest + weekly recap ----------
// Daily digest: every day (Damascus time) posts today's matches with an invite to predict.
async function postDailyDigest(env) {
  const TZ = 3 * 3600;
  const dayStart = Math.floor((now() + TZ) / 86400) * 86400 - TZ;
  const dayEnd = dayStart + 86400;
  const ms = (await env.DB.prepare("SELECT * FROM z_matches WHERE kickoff >= ? AND kickoff < ? ORDER BY kickoff, id").bind(dayStart, dayEnd).all()).results || [];
  if (!ms.length) return false;
  const lines = ms.slice(0, 14).map((m) => "⚽ " + m.home + " vs " + m.away + " — " + new Date(Number(m.kickoff) * 1000).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Baghdad" }));
  const text = "<b>مباريات اليوم</b>\n" + lines.join("\n") + "\n\nتوقع النتائج بالتطبيق ونافس الأصدقاء 👇";
  const apk = await getApkUrl(env);
  const btns = [[{ text: "⚽ توقع الآن", url: appLink(env, { s: "matches" }) }]];
  if (apk) btns.push([{ text: "📱 تحميل التطبيق", url: apk }]);
  return postToBot(env, text, btns);
}

// Weekly recap: every Monday (Damascus time) posts last week's top 5 players.
async function postWeeklyRecap(env) {
  const weekStart = now() - 7 * 86400;
  const q = await env.DB.prepare(
    `SELECT pl.name, COALESCE(SUM(p.points),0) AS pts FROM z_picks p JOIN z_players pl ON pl.tg=p.tg JOIN z_rounds rr ON rr.id=p.round_id WHERE rr.status='settled' AND rr.lock_at>=? GROUP BY p.tg ORDER BY pts DESC LIMIT 5`
  ).bind(weekStart).all();
  const rows = (q && q.results) || [];
  if (!rows.length) return false;
  const medals = ["🥇", "🥈", "🥉", "4.", "5."];
  const body = rows.map((x, i) => medals[i] + " " + x.name + " — " + (Number(x.pts) || 0) + " نقطة").join("\n");
  const text = "<b>🏆 أبطال الأسبوع</b>\n\n" + body + "\n\nنافسهم هذا الأسبوع 👇";
  const apk = await getApkUrl(env);
  const btns = [[{ text: "🏆 الترتيب", url: appLink(env, { s: "ranking" }) }]];
  if (apk) btns.push([{ text: "📱 تحميل", url: apk }]);
  return postToBot(env, text, btns);
}

// ---------- notifications (جرس التنبيهات) ----------
// One row per player: the bell shows how many are still unread.
async function addNotif(env, tg, kind, title, body, ref) {
  try {
    // every type can be switched off from the app settings
    if (!(await notifPrefOn(env, tg, kind))) return;
    const res = await env.DB.prepare("INSERT OR IGNORE INTO z_notifs (tg,kind,title,body,at,ref) VALUES (?,?,?,?,?,?)").bind(String(tg), kind, title, String(body || ""), now(), ref || null).run();
    if (res && res.meta && Number(res.meta.changes) === 0) return; // same event already delivered
    await pushOut(env, tg, kind, title, String(body || ""));
  } catch (e) { /* a notification must never break the action it reports */ }
}
async function notifList(env, user) {
  const rows = (await env.DB.prepare("SELECT id,kind,title,body,at,read_at FROM z_notifs WHERE tg=? ORDER BY id DESC LIMIT 30").bind(user.id).all()).results || [];
  const un = await env.DB.prepare("SELECT COUNT(*) n FROM z_notifs WHERE tg=? AND read_at IS NULL").bind(user.id).first();
  return json({ ok: true, unread: un ? Number(un.n) || 0 : 0, items: rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, at: r.at, read: r.read_at != null })) });
}
async function notifRead(env, user) {
  await env.DB.prepare("UPDATE z_notifs SET read_at=? WHERE tg=? AND read_at IS NULL").bind(now(), user.id).run();
  return json({ ok: true });
}

// ---------- daily wheel (عجلة الحظ) ----------
// One free spin every day; spins that were not used pile up. Damascus time (UTC+3, no DST).
// Prizes are PRO/VIP days, a free name change or nothing. They never add points and
// never touch the ranking or the weekly board.
const WHEEL_DAY = 86400;
const WHEEL_TZ = 3 * 3600;
const WHEEL_PRIZES_FREE = [
  { key: "pro1", label: "برو ٢٤ ساعة", w: 20 },
  { key: "name", label: "تغيير الاسم", w: 13 },
  { key: "vip1", label: "VIP ٢٤ ساعة", w: 10 },
  { key: "pro3", label: "برو ٣ أيام", w: 5 },
  { key: "none", label: "حظ أوفر", w: 52 },
];
const WHEEL_PRIZES_PRO = [
  { key: "vip1", label: "VIP ٢٤ ساعة", w: 20 },
  { key: "name", label: "تغيير الاسم", w: 13 },
  { key: "vip3", label: "VIP ٣ أيام", w: 10 },
  { key: "boost", label: "تعزيز ×2", w: 5 },
  { key: "none", label: "حظ أوفر", w: 52 },
];
const WHEEL_PRIZES_VIP = [
  { key: "vip7", label: "VIP ٧ أيام", w: 20 },
  { key: "name", label: "تغيير الاسم", w: 13 },
  { key: "boost", label: "تعزيز ×2", w: 10 },
  { key: "vip3", label: "VIP ٣ أيام", w: 5 },
  { key: "vip1", label: "VIP ٢٤ ساعة", w: 2 },
  { key: "none", label: "حظ أوفر", w: 50 },
];
function wheelPrizes(tier) {
  if (tier === "pro") return WHEEL_PRIZES_PRO;
  if (tier === "vip") return WHEEL_PRIZES_VIP;
  return WHEEL_PRIZES_FREE;
}
const WHEEL_PRIZES = WHEEL_PRIZES_FREE;
const wheelDay = (ts) => Math.floor(((ts == null ? now() : ts) + WHEEL_TZ) / WHEEL_DAY);
const wheelNextAt = () => (wheelDay() + 1) * WHEEL_DAY - WHEEL_TZ;

// Adds the spins of every day since the last visit (the first visit opens one spin).
async function wheelState(env, tg) {
  const row = await env.DB.prepare("SELECT spins,day FROM z_wheel WHERE tg=?").bind(tg).first();
  const today = wheelDay();
  if (!row) {
    await env.DB.prepare("INSERT INTO z_wheel (tg,spins,day,updated_at) VALUES (?,1,?,?) ON CONFLICT(tg) DO NOTHING").bind(tg, today, now()).run();
    return { spins: 1 };
  }
  let spins = Number(row.spins) || 0;
  const day = Number(row.day) || 0;
  if (day < today) {
    spins += today - day;
    await env.DB.prepare("UPDATE z_wheel SET spins=?, day=?, updated_at=? WHERE tg=?").bind(spins, today, now(), tg).run();
  }
  return { spins };
}

// Admin switch: the z_meta row wheel_off=1 closes the wheel (GET and spin both fail,
// so the icon hides on every client, old APKs included). Delete the row to open it again.
async function wheelLocked(env) {
  try {
    const r = await env.DB.prepare("SELECT v FROM z_meta WHERE k='wheel_off'").first();
    return !!(r && r.v && String(r.v) !== "0");
  } catch (e) { return false; }
}

async function wheelGet(env, user, tier) {
  if (await wheelLocked(env)) return fail("wheel_off", 403);
  const t = tier === "pro" || tier === "vip" ? tier : "free";
  const prizes = wheelPrizes(t);
  const st = await wheelState(env, user.id);
  const row = await env.DB.prepare("SELECT last_prize,last_won_at FROM z_wheel WHERE tg=?").bind(user.id).first();
  const last = row && row.last_prize ? { key: row.last_prize, label: (prizes.find((p) => p.key === row.last_prize) || WHEEL_PRIZES_FREE.find((p) => p.key === row.last_prize) || {}).label || "", at: Number(row.last_won_at) || 0 } : null;
  return json({ ok: true, spins: st.spins, next_at: st.spins > 0 ? now() : wheelNextAt(), prizes: prizes.map((p) => ({ key: p.key, label: p.label, w: p.w })), last });
}

async function wheelPrize(env, tg, key) {
  const add = { pro1: ["pro", 1], pro3: ["pro", 3], vip1: ["vip", 1], vip3: ["vip", 3], vip7: ["vip", 7] }[key];
  if (add) {
    const [tier, days] = add;
    const cur = await env.DB.prepare("SELECT ends_at FROM z_subs WHERE tg=? AND tier=?").bind(tg, tier).first();
    const base = cur && Number(cur.ends_at) > now() ? Number(cur.ends_at) : now();
    await env.DB.prepare("INSERT INTO z_subs (tg,tier,ends_at) VALUES (?,?,?) ON CONFLICT(tg,tier) DO UPDATE SET ends_at=excluded.ends_at").bind(tg, tier, base + days * 86400).run();
    return;
  }
  if (key === "name") await env.DB.prepare("UPDATE z_players SET name_changed_at=0 WHERE tg=?").bind(tg).run();
  if (key === "boost") await env.DB.prepare("UPDATE z_players SET boost_credits = COALESCE(boost_credits,0) + 1 WHERE tg=?").bind(tg).run();
}

async function wheelSpin(env, user, tier) {
  if (await wheelLocked(env)) return fail("wheel_off", 403);
  const t = tier === "pro" || tier === "vip" ? tier : "free";
  const prizes = wheelPrizes(t);
  const st = await wheelState(env, user.id);
  if (st.spins < 1) return fail("no_spins", 403);
  const total = prizes.reduce((s, p) => s + p.w, 0);
  let r = Math.random() * total;
  let prize = prizes[prizes.length - 1];
  for (const p of prizes) { if (r < p.w) { prize = p; break; } r -= p.w; }
  const nowt = now();
  await env.DB.prepare("UPDATE z_wheel SET spins=?, last_prize=?, last_won_at=?, updated_at=? WHERE tg=?").bind(st.spins - 1, prize.key, nowt, nowt, user.id).run();
  await wheelPrize(env, user.id, prize.key);
  if (prize.key !== "none") await addNotif(env, user.id, "wheel", "عجلة الحظ · مبروك!", prize.label + " — صار عندك هالجائزة.");
  return json({ ok: true, prize: { key: prize.key, label: prize.label }, spins: st.spins - 1, next_at: st.spins - 1 > 0 ? nowt : wheelNextAt(), prizes: prizes.map((p) => ({ key: p.key, label: p.label, w: p.w })) });
}

async function adminGrant(env, b) {
  if (!["pro", "vip"].includes(b.tier) || !b.tg) return fail("bad_grant");
  const ends = now() + Math.max(1, Number(b.days || SUB_DAYS)) * 86400;
  await env.DB.prepare("INSERT INTO z_subs (tg,tier,ends_at) VALUES (?,?,?) ON CONFLICT(tg,tier) DO UPDATE SET ends_at=excluded.ends_at").bind(String(b.tg), b.tier, ends).run();
  await addNotif(env, b.tg, "sub", "صار عندك " + b.tier.toUpperCase(), "الاشتراك فعّال لمدة " + Math.max(1, Number(b.days || SUB_DAYS)) + " يوم");
  return json({ ok: true, ends_at: ends });
}

async function adminRounds(env) {
  const rs = (await env.DB.prepare("SELECT * FROM z_rounds ORDER BY id DESC LIMIT 12").all()).results || [];
  const admins = adminIds(env);
  const out = [];
  for (const r of rs) {
    const ms = (await env.DB.prepare("SELECT id,home,away,kickoff,hg,ag,corners,cards,scored FROM z_matches WHERE round_id=? ORDER BY (hg IS NOT NULL AND ag IS NOT NULL), kickoff, id").bind(r.id).all()).results || [];
    const players = (await env.DB.prepare("SELECT tg FROM z_picks WHERE round_id=?1 UNION SELECT tg FROM z_totals WHERE round_id=?1").bind(r.id).all()).results || [];
    const nPlayers = players.filter((x) => !admins.has(String(x.tg))).length;
    const pool = nPlayers * ENTRY_FEE;
    const prizes = PRIZE_SPLIT.map((p) => Math.round(pool * p));
    // winners of a settled round (the owner is never ranked)
    let top = [];
    if (r.status === "settled") {
      const rows = (await env.DB.prepare(
        `SELECT pl.tg, pl.name, COALESCE((SELECT SUM(points) FROM z_picks WHERE tg=pl.tg AND round_id=?1),0)
           + COALESCE((SELECT points FROM z_totals WHERE tg=pl.tg AND round_id=?1),0) AS pts
           FROM z_players pl
          WHERE pl.tg IN (SELECT tg FROM z_picks WHERE round_id=?1 UNION SELECT tg FROM z_totals WHERE round_id=?1)
          ORDER BY pts DESC, pl.name LIMIT 6`
      ).bind(r.id).all()).results || [];
      top = rows.filter((x) => !admins.has(String(x.tg))).slice(0, 3).map((x, i) => ({ rank: i + 1, name: x.name || "لاعب", points: Number(x.pts) || 0 }));
    }
    // prize requests of this round, with the wallet number that the transfer goes to
    const claims = (await env.DB.prepare(
      "SELECT c.*, p.name FROM z_claims c LEFT JOIN z_players p ON p.tg=c.tg WHERE c.round_id=? ORDER BY c.id DESC"
    ).bind(r.id).all()).results || [];
    out.push({
      id: r.id, tier: r.tier, title: r.title, lock_at: r.lock_at, ends_at: r.ends_at, status: r.status, total_goals: r.total_goals,
      players: nPlayers, pool, prizes, prize_lines: prizeLines(r.tier, prizes, nPlayers), top, claims, matches: ms,
    });
  }
  return json({ ok: true, rounds: out });
}
// Admin search for a player to grant a subscription.
// "_" and "%" are ordinary characters here: a name like Mo_hilal must find
// Mo_hilal, not Mohilal. Spaces, underscores, dots and dashes are ignored on
// both sides, so "mo hilal", "MoHilal" and "Mo_hilal" all hit the same player.
async function adminPlayers(env, q) {
  const raw = String(q || "").trim();
  let rows = [];
  if (!raw) {
    rows = (await env.DB.prepare("SELECT tg,name,created_at FROM z_players ORDER BY created_at DESC LIMIT 30").all()).results || [];
  } else {
    const like = "%" + raw.replace(/[\\%_]/g, (m) => "\\" + m) + "%";
    rows = (await env.DB.prepare(
      "SELECT tg,name,created_at FROM z_players WHERE name LIKE ?1 ESCAPE '\\' OR tg LIKE ?1 ESCAPE '\\' ORDER BY created_at DESC LIMIT 30"
    ).bind(like).all()).results || [];
    const have = new Set(rows.map((r) => String(r.tg)));
    const key = normName(raw);
    if (key) {
      const all = (await env.DB.prepare("SELECT tg,name,created_at FROM z_players ORDER BY created_at DESC LIMIT 3000").all()).results || [];
      for (const p of all) {
        if (have.has(String(p.tg))) continue;
        if (!normName(p.name).includes(key) && !String(p.tg).includes(raw)) continue;
        rows.push(p); have.add(String(p.tg));
        if (rows.length >= 30) break;
      }
    }
    // A phone number finds the account linked to it.
    const digits = raw.replace(/\D/g, "");
    if (digits.length >= 6 && rows.length < 30) {
      const linked = (await env.DB.prepare(
        "SELECT p.tg,p.name,p.created_at FROM z_contacts c JOIN z_players p ON p.tg=c.tg WHERE c.phone LIKE ? ORDER BY p.created_at DESC LIMIT 10"
      ).bind("%" + digits + "%").all()).results || [];
      for (const p of linked) {
        if (have.has(String(p.tg))) continue;
        rows.push(p); have.add(String(p.tg));
      }
    }
  }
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

// Wipe the whole competition (rounds, matches, picks, totals, ranks, XP, achievements,
// awards) so a new season/launch starts clean. Player profiles, subscriptions, contacts,
// consent and push tokens are kept.
async function adminReset(env) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM z_picks"),
    env.DB.prepare("DELETE FROM z_totals"),
    env.DB.prepare("DELETE FROM z_matches"),
    env.DB.prepare("DELETE FROM z_rounds"),
    env.DB.prepare("DELETE FROM z_ranks"),
    env.DB.prepare("DELETE FROM z_xp"),
    env.DB.prepare("DELETE FROM z_ach"),
    env.DB.prepare("DELETE FROM z_awards"),
    env.DB.prepare("DELETE FROM z_challenge_picks"),
    env.DB.prepare("DELETE FROM z_challenge_captain"),
    env.DB.prepare("DELETE FROM z_challenges"),
  ]);
  // keep z_meta (apk_url) intact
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
// The provider fixtures already stored in D1 (the cron keeps them fresh), used when the
// league feed is rate limited or does not cover the requested window.
async function storedFixtures(env, from, to) {
  try { await syncFixtures(env, 3); } catch (e) { /* keep whatever is already stored */ }
  const a = Math.floor(Date.parse(from + "T00:00:00Z") / 1000);
  const b = Math.floor(Date.parse(to + "T23:59:59Z") / 1000);
  if (!(a > 0 && b > a)) return [];
  const rows = (await env.DB.prepare(
    "SELECT id,league,home,away,home_logo,away_logo,kickoff FROM z_cmatches WHERE kickoff BETWEEN ? AND ? ORDER BY kickoff"
  ).bind(a, b).all()).results || [];
  return rows.map((r) => ({
    ext_id: null, home: r.home, away: r.away,
    home_crest: r.home_logo || null, away_crest: r.away_logo || null,
    kickoff: r.kickoff, comp: r.league, provider: "highlightly", source_id: r.id,
  }));
}
async function adminFixtures(env, q) {
  const comps = String(q.get("comps") || "PL,PD,SA").split(",").filter((c) => FD_CODE[c]);
  if (!comps.length) return fail("bad_comps");
  const replay = q.get("mode") === "replay";
  const from = String(q.get("from") || "");
  const to = String(q.get("to") || "");
  if (!replay && (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to))) return fail("bad_dates");
  const out = [];
  const problems = [];
  // One failing competition must never hide the other two.
  for (const c of comps) {
    let path;
    if (replay) {
      const season = Number(q.get("season")), round = Number(q.get("round"));
      if (!(season >= 2000 && season <= 2100) || !(round >= 1 && round <= 60)) return fail("bad_round");
      path = `/competitions/${FD_CODE[c]}/matches?season=${season}&matchday=${round}`;
    } else {
      path = `/competitions/${FD_CODE[c]}/matches?dateFrom=${from}&dateTo=${to}`;
    }
    const r = await fdo(env, path);
    if (r.error) { problems.push({ code: r.error, msg: r.detail || r.error }); continue; }
    for (const m of r.data.matches || []) {
      if (!replay && m.status !== "SCHEDULED" && m.status !== "TIMED") continue;
      out.push({ ext_id: m.id, home: m.homeTeam.shortName || m.homeTeam.name, away: m.awayTeam.shortName || m.awayTeam.name, home_crest: m.homeTeam.crest || null, away_crest: m.awayTeam.crest || null, kickoff: Math.floor(Date.parse(m.utcDate) / 1000), comp: c, provider: "football-data" });
    }
  }
  if (out.length) return json({ ok: true, matches: out, source: "football-data", detail: problems.length ? problems[0].msg : null });
  if (!replay) {
    const rows = await storedFixtures(env, from, to);
    if (rows.length) return json({ ok: true, matches: rows, source: "highlightly", detail: problems.length ? problems[0].msg : null });
  }
  // the league feed itself failed: report that reason, it is the useful one
  if (problems.length) return json({ ok: false, error: problems[0].code, detail: problems[0].msg }, 502);
  return json({ ok: false, error: "no_fixtures", detail: "ما في مباريات بهالتواريخ — جرّب توسّع المدى يوم أو يومين." }, 200);
}
async function adminFetchResults(env, q, ctx) {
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
  // a round whose last result just arrived is settled now (total-goals points included)
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM z_matches WHERE round_id=? AND (hg IS NULL OR ag IS NULL)").bind(Number(q.get("round_id"))).first();
  let fin = null;
  if (left && left.n === 0) {
    const r = await env.DB.prepare("SELECT * FROM z_rounds WHERE id=? AND status='open'").bind(Number(q.get("round_id"))).first();
    if (r) fin = await finalizeRound(env, r, ctx);
  }
  return json({ ok: true, results, ...(fin && fin.settled ? { settled: true, total_goals: fin.total_goals } : {}) });
}

// ---------- router ----------
// ---------- automatic weekly rounds ----------
// Most recent Saturday start slot <= t (ROUND_START_HOUR, Damascus time).
const roundSlotFloor = (t) => {
  const local = t + ROUND_TZ;
  const dayNum = Math.floor(local / 86400);
  const weekday = (((dayNum + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday (4)
  const back = (weekday - ROUND_WEEKDAY + 7) % 7;
  let slot = (dayNum - back) * 86400 + ROUND_START_HOUR * 3600 - ROUND_TZ;
  if (slot > t) slot -= ROUND_WEEK;
  return slot;
};
const nextRoundSlot = (t) => roundSlotFloor(t) + ROUND_WEEK;

const AUTO_BLOCKED = /(women|feminine|u1[5-9]|u2[0-3]|reserve|youth|friendly|qualification|\bcup\b)/i;
// The best leagues, in order. "Premier League" is the name of many leagues, so the
// stored country and the provider league id are part of the check.
const AUTO_LEAGUES = [
  { name: /^premier league$/i, cc: ["GB-ENG", "GB"], cn: ["england"], ids: [33973] },
  { name: /^(la liga|laliga)$/i, cc: ["ES"], cn: ["spain"], ids: [119924] },
  { name: /^serie a$/i, cc: ["IT"], cn: ["italy"], ids: [115669] },
  { name: /^bundesliga$/i, cc: ["DE"], cn: ["germany"], ids: [67162] },
  { name: /^ligue 1$/i, cc: ["FR"], cn: ["france"], ids: [52695] },
];
function autoLeagueRank(r) {
  const id = Number(r.league_id) || 0;
  const nm = String(r.league || "").trim();
  const cc = String(r.country_code || "").trim().toUpperCase();
  const cn = String(r.country_name || "").trim().toLowerCase();
  for (let i = 0; i < AUTO_LEAGUES.length; i++) {
    const lg = AUTO_LEAGUES[i];
    if (id && lg.ids.includes(id)) return i;
    if (!lg.name.test(nm)) continue;
    if (!cc && !cn) return i; // old row saved before the country was stored
    if (lg.cc.includes(cc) || lg.cn.includes(cn)) return i;
  }
  return 99;
}
// Pick the week's fixtures from the stored Highlightly feed: 15 to 20 matches from the
// best three leagues that have games. Matches are taken from every day of the week in
// turn, so the round never ends in the first two days when later games exist. If the
// best three have fewer than 15 matches, the next leagues top the round up.
async function autoPickFixtures(env, from, to) {
  const nowSec = now();
  const rows = (await env.DB.prepare(
    "SELECT id,league,league_id,country_code,country_name,home,away,home_logo,away_logo,kickoff,state FROM z_cmatches WHERE kickoff BETWEEN ? AND ? ORDER BY kickoff"
  ).bind(from, to).all()).results || [];
  const usable = rows.filter((r) => {
    const k = Number(r.kickoff);
    if (!Number.isFinite(k) || k < nowSec + MATCH_LOCK_SECONDS) return false;
    const st = String(r.state || "").toLowerCase();
    if (st && !st.startsWith("not started") && !st.startsWith("scheduled") && !st.startsWith("pre-match")) return false;
    if (AUTO_BLOCKED.test(String(r.league || ""))) return false;
    return true;
  });
  const pref = AUTO_LEAGUES.map(() => []);
  const rest = [];
  for (const r of usable) {
    const rank = autoLeagueRank(r);
    if (rank < AUTO_LEAGUES.length) pref[rank].push(r); else rest.push(r);
  }
  const byKick = (a, b) => Number(a.kickoff) - Number(b.kickoff);
  for (const arr of pref) arr.sort(byKick);
  rest.sort(byKick);
  const present = pref.filter((a) => a.length);
  // best three leagues first; too few matches: the next leagues join in
  let candidates = present.slice(0, 3).flat();
  for (const arr of [...present.slice(3), ...(rest.length ? [rest] : [])]) {
    if (candidates.length >= AUTO_ROUND_MIN) break;
    candidates = candidates.concat(arr);
  }
  // group by Damascus day and take one from each day in turn
  const startDay = Math.floor((Number(from) + ROUND_TZ) / 86400);
  const dayOf = (r) => Math.floor((Number(r.kickoff) + ROUND_TZ) / 86400) - startDay;
  const ranked = (a, b) => autoLeagueRank(a) - autoLeagueRank(b) || Number(a.kickoff) - Number(b.kickoff);
  const byDay = new Map();
  for (const r of candidates) {
    const d = dayOf(r);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(r);
  }
  const dayKeys = [...byDay.keys()].sort((a, b) => a - b);
  for (const k of dayKeys) byDay.get(k).sort(ranked);
  const picked = [];
  const seen = new Set();
  let moved = true;
  while (picked.length < AUTO_ROUND_MAX && moved) {
    moved = false;
    for (const k of dayKeys) {
      if (picked.length >= AUTO_ROUND_MAX) break;
      const arr = byDay.get(k);
      if (!arr.length) continue;
      const r = arr.shift();
      seen.add(r.id);
      picked.push(r);
      moved = true;
    }
  }
  // if every pick still sits inside the first two days, swap early picks for up to
  // three matches on day 3 or later from the rest of the fixtures
  const lastDay = picked.length ? Math.max(...picked.map(dayOf)) : -1;
  if (lastDay < 2) {
    const late = usable
      .filter((r) => !seen.has(r.id) && dayOf(r) >= 2)
      .sort((a, b) => dayOf(a) - dayOf(b) || ranked(a, b))
      .slice(0, 3);
    for (const r of late) {
      if (picked.length >= AUTO_ROUND_MAX) {
        const at = picked.findIndex((x) => dayOf(x) < 2);
        if (at === -1) break;
        seen.delete(picked[at].id);
        picked.splice(at, 1);
      }
      seen.add(r.id);
      picked.push(r);
    }
  }
  picked.sort(byKick);
  return { list: picked.map((r) => ({
    ext_id: r.id, home: r.home, away: r.away, home_crest: r.home_logo || null, away_crest: r.away_logo || null,
    kickoff: Number(r.kickoff), comp: r.league,
  })), error: null };
}

// PRO picker: more matches than FREE (22-28) from the best five leagues, spread over the
// days of the week and stretched to a fourth day when fixtures exist. It shares only a
// minority of FREE's matches (some of the strong weekend games), so the two rounds differ.
async function autoPickPro(env, from, to, freeList) {
  const nowSec = now();
  const rows = (await env.DB.prepare(
    "SELECT id,league,league_id,country_code,country_name,home,away,home_logo,away_logo,kickoff,state FROM z_cmatches WHERE kickoff BETWEEN ? AND ? ORDER BY kickoff"
  ).bind(from, to).all()).results || [];
  const usable = rows.filter((r) => {
    const k = Number(r.kickoff);
    if (!Number.isFinite(k) || k < nowSec + MATCH_LOCK_SECONDS) return false;
    const st = String(r.state || "").toLowerCase();
    if (st && !st.startsWith("not started") && !st.startsWith("scheduled") && !st.startsWith("pre-match")) return false;
    if (AUTO_BLOCKED.test(String(r.league || ""))) return false;
    return true;
  });
  const freeN = (freeList || []).length;
  const targetMin = Math.max(PRO_ROUND_MIN, Math.min(PRO_ROUND_MAX, freeN + 4));
  const targetMax = PRO_ROUND_MAX;
  const byKick = (a, b) => Number(a.kickoff) - Number(b.kickoff);
  // PRO also uses two good extra leagues (Eredivisie, Primeira Liga) and, on later days
  // only, the remaining top-division leagues, so the round reaches a fourth day.
  const extraOk = (r) => [75672, 80778].includes(Number(r.league_id)) || /^(eredivisie|primeira liga)$/i.test(String(r.league || ""));
  const lateOk = (r) => extraOk(r) || /(ligue 1|pro league)/i.test(String(r.league || ""));
  const proRank = (r) => { const k = autoLeagueRank(r); return k < AUTO_LEAGUES.length ? k : 5; };
  const ranked = (a, b) => proRank(a) - proRank(b) || byKick(a, b);
  const startDay = Math.floor((Number(from) + ROUND_TZ) / 86400);
  const dayOf = (r) => Math.floor((Number(r.kickoff) + ROUND_TZ) / 86400) - startDay;
  const freeIds = new Set((freeList || []).map((m) => Number(m.ext_id)).filter(Boolean));
  const main = usable.filter((r) => autoLeagueRank(r) < AUTO_LEAGUES.length || extraOk(r));
  const rest = usable.filter((r) => autoLeagueRank(r) >= AUTO_LEAGUES.length && !extraOk(r));
  let pool = main.slice();
  if (pool.length < targetMin) pool = pool.concat(rest.slice().sort(ranked));
  const usableById = new Map(usable.map((r) => [Number(r.id), r]));
  const freeRows = (freeList || []).map((m) => usableById.get(Number(m.ext_id))).filter(Boolean).sort(byKick);
  // keep a minority of FREE's matches (about 40%, at most 8): the strong weekend picks stay,
  // the rest are different
  const keepN = Math.min(8, Math.max(1, Math.round(freeRows.length * 0.4)));
  const keepIds = new Set();
  for (let i = 1; i < freeRows.length && keepIds.size < keepN; i += 2) keepIds.add(Number(freeRows[i].id));
  for (let i = 0; i < freeRows.length && keepIds.size < keepN; i++) keepIds.add(Number(freeRows[i].id));
  const picked = [];
  const seen = new Set();
  const add = (r) => { if (r && !seen.has(r.id)) { seen.add(r.id); picked.push(r); } };
  for (const r of freeRows) if (keepIds.has(Number(r.id))) add(r);
  // non-FREE matches only: the two rounds differ
  const remaining = pool.filter((r) => !seen.has(Number(r.id)) && !freeIds.has(Number(r.id))).sort(ranked);
  const byDay = new Map();
  for (const r of remaining) {
    const d = dayOf(r);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(r);
  }
  const dayKeys = [...byDay.keys()].sort((a, b) => a - b);
  for (const k of dayKeys) byDay.get(k).sort(ranked);
  let moved = true;
  while (picked.length < targetMax && moved) {
    moved = false;
    for (const k of dayKeys) {
      if (picked.length >= targetMax) break;
      const arr = byDay.get(k);
      if (!arr.length) continue;
      add(arr.shift());
      moved = true;
    }
  }
  if (picked.length < targetMin) for (const r of remaining) { if (picked.length >= targetMin) break; add(r); }
  // stretch to a fourth day when fixtures exist: swap up to 3 early picks for matches on day 3+
  const lastDay = picked.length ? Math.max(...picked.map(dayOf)) : -1;
  if (lastDay < 3) {
    const late = usable
      .filter((r) => !seen.has(Number(r.id)) && !freeIds.has(Number(r.id)) && dayOf(r) >= 3 && dayOf(r) <= 6 && (lateOk(r) || autoLeagueRank(r) < AUTO_LEAGUES.length))
      .sort((a, b) => dayOf(a) - dayOf(b) || ranked(a, b))
      .slice(0, 3);
    for (const r of late) {
      const at = picked.findIndex((x) => dayOf(x) <= 1 && !keepIds.has(Number(x.id)));
      if (at === -1) { if (picked.length < targetMax) add(r); continue; }
      seen.delete(picked[at].id);
      picked.splice(at, 1);
      add(r);
    }
  }
  picked.sort(byKick);
  return { list: picked.map((r) => ({
    ext_id: r.id, home: r.home, away: r.away, home_crest: r.home_logo || null, away_crest: r.away_logo || null,
    kickoff: Number(r.kickoff), comp: r.league,
  })), error: null };
}

async function createAutoRound(env, tier, list, slot) {
  const lk = Math.min(...list.map((m) => Number(m.kickoff))) - MATCH_LOCK_SECONDS;
  const ends = slot + ROUND_WEEK;
  const cnt = await env.DB.prepare("SELECT COUNT(*) n FROM z_rounds WHERE tier=?").bind(tier).first();
  const title = "الجولة " + ((cnt ? Number(cnt.n) : 0) + 1);
  const rr = await env.DB.prepare("INSERT INTO z_rounds (tier,title,lock_at,ends_at,created_at) VALUES (?,?,?,?,?)").bind(tier, title, lk, ends, now()).run();
  const id = rr.meta.last_row_id;
  const rnd = (a) => a.sort(() => Math.random() - 0.5);
  const d = 3; // equal teams: balanced VIP odds
  const ph0 = 1 / (1 + Math.pow(10, -d / 12)), pd = 0.3, r = 1 - pd;
  const stmts = rnd([...list]).map((m) => env.DB.prepare("INSERT INTO z_matches (round_id,home,away,kickoff,cor_line,car_line,ph,pd,pa,ext_id,home_crest,away_crest) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(id, m.home, m.away, Number(m.kickoff), 9.5, 4.5, r * ph0, pd, r * (1 - ph0), m.ext_id ? Number(m.ext_id) : null, m.home_crest || null, m.away_crest || null));
  await env.DB.batch(stmts);
  return { id, tier, title, lock_at: lk, ends_at: ends, matches: list.length };
}

async function autoOpenRounds(env) {
  if (!env.FOOTBALL_DATA_ORG_TOKEN && !env.HIGHLIGHTLY_KEY) return { skipped: "no_provider" };
  try { await env.DB.prepare("CREATE TABLE IF NOT EXISTS z_meta (k TEXT PRIMARY KEY, v TEXT)").run(); } catch (e) { /* exists */ }
  const t = now();
  const slot = roundSlotFloor(t);
  const opened = [];
  let freeList = [];
  // VIP is paused: no VIP rounds open or publish for now.
  for (const tier of ["free", "pro"]) {
    const open = await env.DB.prepare("SELECT id FROM z_rounds WHERE tier=? AND status='open' LIMIT 1").bind(tier).first();
    if (open) {
      if (tier === "free") {
        const ms = (await env.DB.prepare("SELECT ext_id,kickoff FROM z_matches WHERE round_id=? AND ext_id IS NOT NULL").bind(open.id).all()).results || [];
        freeList = ms.map((m) => ({ ext_id: m.ext_id, kickoff: Number(m.kickoff) }));
      }
      continue; // one open round per tier at a time
    }
    const key = "auto_round_slot:" + tier;
    const seen = await env.DB.prepare("SELECT v FROM z_meta WHERE k=?").bind(key).first().catch(() => null);
    if (seen && Number(seen.v) >= slot) continue; // this Saturday slot was already handled
    if (t > slot + AUTO_ROUND_OPEN_WINDOW) {
      // the slot passed with no round: skip this week and wait for next Saturday
      await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(key, String(slot)).run();
      continue;
    }
    const from = Math.max(t, slot) + MATCH_LOCK_SECONDS, to = slot + ROUND_WEEK;
    let pick;
    if (tier === "pro") {
      if (!freeList.length) {
        const fr = await env.DB.prepare("SELECT id FROM z_rounds WHERE tier='free' ORDER BY id DESC LIMIT 1").first();
        if (fr) {
          const ms = (await env.DB.prepare("SELECT ext_id,kickoff FROM z_matches WHERE round_id=? AND ext_id IS NOT NULL").bind(fr.id).all()).results || [];
          freeList = ms.map((m) => ({ ext_id: m.ext_id, kickoff: Number(m.kickoff) }));
        }
      }
      pick = await autoPickPro(env, from, to, freeList);
    } else {
      pick = await autoPickFixtures(env, from, to);
    }
    if (!pick.list.length) continue; // no fixtures yet: retry on the next cron run
    await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(key, String(slot)).run();
    const r = await createAutoRound(env, tier, pick.list, slot);
    opened.push(r);
    if (tier === "free") {
      freeList = pick.list;
      try { await postRoundOpen(env, r); } catch (e) { /* posting is best-effort */ }
    }
  }
  return { opened };
}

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

// Highlightly result for a ZINGO match: by ext_id (= z_cmatches.id) or by teams + kickoff.
// Returns found=true even while the match is not finished yet, so we never fall through
// to football-data for a Highlightly match.
async function hlResultOf(env, m) {
  let cm = null;
  if (m.ext_id) cm = await env.DB.prepare("SELECT * FROM z_cmatches WHERE id=?").bind(Number(m.ext_id)).first().catch(() => null);
  if (!cm) {
    const day = new Date(Number(m.kickoff) * 1000).toISOString().slice(0, 10);
    const a = Math.floor(Date.parse(day + "T00:00:00Z") / 1000) - 86400;
    const b = a + 3 * 86400;
    const rows = (await env.DB.prepare("SELECT * FROM z_cmatches WHERE kickoff BETWEEN ? AND ?").bind(a, b).all().catch(() => ({ results: [] }))).results || [];
    cm = rows.find((x) => Math.abs(Number(x.kickoff) - Number(m.kickoff)) < 6 * 3600 && sameName(x.home, m.home) && sameName(x.away, m.away)) || null;
    if (cm) await env.DB.prepare("UPDATE z_matches SET ext_id=? WHERE id=?").bind(cm.id, m.id).run().catch(() => {});
  }
  if (!cm) return { found: false };
  const st = String(cm.state || "").toLowerCase();
  const done = st.startsWith("finished") && cm.hg != null && cm.ag != null;
  return { found: true, hg: done ? Number(cm.hg) : null, ag: done ? Number(cm.ag) : null };
}

// football-data.org final score for a ZINGO match when Highlightly has none yet
// (match not over, or its daily limit is used up). Matched by teams + kickoff,
// because a stored ext_id is a Highlightly id, not a football-data id.
async function fdoResultOf(env, m) {
  if (!env.FOOTBALL_DATA_ORG_TOKEN) return null;
  const ko = Number(m.kickoff) || 0;
  if (!ko) return null;
  const day = new Date(ko * 1000).toISOString().slice(0, 10);
  for (const comp of Object.keys(FD_CODE)) {
    const r = await fdo(env, `/competitions/${FD_CODE[comp]}/matches?dateFrom=${day}&dateTo=${day}`);
    if (r.error) continue;
    const hit = (r.data.matches || []).find((x) => {
      const h = x.homeTeam || {}, a = x.awayTeam || {};
      return Math.abs(Date.parse(x.utcDate) / 1000 - ko) < 6 * 3600 && sameName(h.shortName || h.name, m.home) && sameName(a.shortName || a.name, m.away);
    });
    if (!hit) continue;
    const ft = hit.score && hit.score.fullTime;
    if (hit.status === "FINISHED" && ft && ft.home != null && ft.away != null) return { hg: Number(ft.home), ag: Number(ft.away) };
    return null; // found the match, still not finished
  }
  return null;
}

async function autoResults(env, { force = false, limit = 8 } = {}) {
  if (!env.FOOTBALL_DATA_ORG_TOKEN && !env.HIGHLIGHTLY_KEY) return { error: "no_provider" };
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
    let hg = null, ag = null;
    const hl = await hlResultOf(env, m);
    if (hl && hl.found && hl.hg != null) {
      hg = hl.hg; ag = hl.ag;
    } else if (hl && hl.found) {
      // Highlightly knows the match but has no final score yet (not over, or its
      // daily limit is used up): ask football-data.org before giving up.
      const f = await fdoResultOf(env, m);
      if (!f) continue;
      hg = f.hg; ag = f.ag;
    } else {
      const extId = await providerIdFor(env, m);
      if (!extId) continue;
      const r = await fdo(env, "/matches/" + extId);
      if (r.error) { error = r.error; continue; } // keep going for the other matches
      checked++;
      const g = r.data || {};
      const ft = g.score && g.score.fullTime;
      if (g.status !== "FINISHED" || !ft || ft.home == null || ft.away == null) continue;
      hg = Number(ft.home); ag = Number(ft.away);
    }
    if (m.scored && m.hg === hg && m.ag === ag) continue;
    await env.DB.prepare("UPDATE z_matches SET hg=?, ag=? WHERE id=?").bind(hg, ag, m.id).run();
    await scoreMatch(env, m.round_tier, { ...m, hg, ag });
    touched.add(m.round_id);
    filled++;
  }
  const settled = [];
  // every open round with all its results, even one filled from another path,
  // gets its total-goals points here
  const ready = (await env.DB.prepare(
    `SELECT r.* FROM z_rounds r WHERE r.status='open'
       AND (SELECT COUNT(*) FROM z_matches m WHERE m.round_id=r.id) > 0
       AND NOT EXISTS (SELECT 1 FROM z_matches m WHERE m.round_id=r.id AND (m.hg IS NULL OR m.ag IS NULL))
       LIMIT 5`
  ).all()).results || [];
  for (const r of ready) {
    const out = await finalizeRound(env, r);
    if (out.settled && !settled.includes(r.id)) settled.push(r.id);
  }
  await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES ('auto_results',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .bind(JSON.stringify({ at: now(), checked, filled, settled, error })).run().catch(() => {});
  return { ok: true, checked, filled, settled, error };
}

// ---------- Telegram bot chat: terms before /start ----------
const TG_TERMS_PARTS = ["شروط الاستخدام وإخلاء المسؤولية (١ من ٣)\n\n١. طبيعة الخدمة: ZINGO مسابقة توقعات كروية مجانية للترفيه فقط. ليست مراهنة ولا نشاطاً مالياً، ولا يُدفع فيها أي مبلغ مقابل الفوز.\n\n٢. النتائج والمصادر: تُحسب النقاط بناءً على بيانات من مصادر خارجية لمزوّدي بيانات المباريات. قد تحدث أخطاء أو تأخير أو انقطاع في هذه المصادر، والإدارة لا تضمن دقتها أو توفرها بشكل كامل.\n\n٣. الجوائز: أي جائزة تُعلن لاحقاً داخل التطبيق لها شروط منفصلة تُعرض قبل المشاركة فيها. لا يوجد أي وعد بالربح، ولا تلتزم الإدارة بأي جائزة غير معلنة رسمياً.\n\n٤. العمر: يجب أن يكون عمرك ١٨ سنة أو أكثر. إذا كنت دون ذلك، فالمشاركة تكون بموافقة ولي أمرك، وأنت مسؤول عن التأكد من ذلك.\n\n٥. مسؤولية الحساب: أنت مسؤول عن كل نشاط يتم عبر حسابك في تلغرام، وعن حماية جهازك وحسابك من الاستخدام غير المصرّح به.", "شروط الاستخدام وإخلاء المسؤولية (٢ من ٣)\n\n٦. الاسم والشعار: لا يُسمح بأسماء مسيئة أو تحريضية أو منتحلة لشخصيات أو جهات. تحتفظ الإدارة بحق تغيير أو حذف أي اسم أو شعار غير مناسب دون إشعار مسبق.\n\n٧. النزاهة: ممنوع فتح حسابات متعددة، أو استخدام برامج آلية، أو التلاعب بالنتائج، أو استغلال أي ثغرة. تحتفظ الإدارة بحق تعليق الحساب أو إغلاقه، وإلغاء النقاط والإنجازات والإطارات المكتسبة بطريقة مخالفة.\n\n٨. المحتوى: أنت مسؤول عن أي محتوى تكتبه أو تعرضه داخل التطبيق. يُمنع المحتوى المخالف للقانون أو الآداب، أو الذي يسيء لأفراد أو جهات.\n\n٩. البيانات: نحفظ اسمك وشعارك وتوقعاتك ونقاطك وإنجازاتك ومعرّف حسابك في تلغرام. لا نطلب رقم هاتفك ولا بيانات بطاقات أو حسابات بنكية داخل التطبيق، وتُستخدم البيانات لتشغيل الخدمة وتحسينها فقط.\n\n١٠. حذف البيانات: يحق لك طلب حذف حسابك وبياناتك بالتواصل مع الإدارة، وقد تبقى بعض السجلات بالقدر الذي يفرضه القانون أو لمنع الاحتيال.", "شروط الاستخدام وإخلاء المسؤولية (٣ من ٣)\n\n١١. تغيّر الخدمة: قد تُعدَّل المسابقة أو تُضاف أو تُحذف ميزات، أو تتوقف مؤقتاً للصيانة أو لأسباب فنية. وأي تغيير جوهري سيُعلن داخل التطبيق.\n\n١٢. حدود المسؤولية: تُقدَّم الخدمة \"كما هي\" و\"حسب التوفر\". إلى أقصى حد يسمح به القانون، لا تتحمل الإدارة أي مسؤولية عن أي خسارة أو ضرر مباشر أو غير مباشر ناتج عن استخدام الخدمة أو عدم القدرة على استخدامها، أو عن أخطاء في البيانات أو النتائج أو انقطاع الاتصال.\n\n١٣. التعويض: توافق على تعويض الإدارة عن أي مطالبة تنشأ عن مخالفتك لهذه الشروط أو إساءة استخدامك للخدمة.\n\n١٤. الملكية الفكرية: الشعارات والتصاميم والنصوص والكود داخل التطبيق ملك للإدارة، ولا يجوز نسخها أو إعادة استخدامها دون إذن.\n\n١٥. القانون والنزاعات: تخضع هذه الشروط للقوانين المعمول بها في الدولة التي تقيم فيها الإدارة، وتُحل النزاعات بالطرق الودية أولاً.\n\n١٦. التعديل: يحق للإدارة تعديل هذه الشروط، وسيُطلب منك الموافقة من جديد عند أي تغيير جوهري.\n\n١٧. الموافقة: بالضغط على زر \"أوافق\" تقر بأنك قرأت هذه الشروط بالكامل وفهمتها ووافقت عليها، وأنك تتحمل المسؤولية عن استخدامك للخدمة.\n\nالإصدار 2026-11-v1"];
// The bot asks for the number with a keyboard button; only a shared contact gives us
// the phone of a Telegram account, and that is what phone login in the app sends the code to.
const PHONE_ASK_TEXT = "📱 اضغط الزر تحت وشارك رقمك مع البوت — بعدها بتقدر تدخل تطبيق ZINGO برقم هاتفك، ورمز الدخول بيوصلك هون على تلغرام (بدون رسائل SMS).";
const PHONE_ASK_KB = { keyboard: [[{ text: "📱 مشاركة رقمي", request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };
const TG_SHORT_TEXT = "👋 أهلاً بك في ZINGO!\n\nقبل ما تبلّش، هالنقاط لازم تكون واضحة:\n\n✅ المسابقة مجانية وللترفيه فقط\n🚫 مش مراهنة، وما في وعد بربح\n⚽ النتايج معتمدة على مصادر خارجية، وممكن تصير أخطاء\n🎁 أي جائزة لها شروط منفصلة وتنعلن رسمياً\n🔞 العمر ١٨+ (أو بموافقة ولي الأمر)\n🔒 بياناتك: اسم، شعار، توقعات، ومعرّف تلغرام. ما بنطلب رقم هاتفك ولا بيانات دفع\n⚠️ ممنوع الحسابات المتعددة والغش، والإدارة بتقدر توقف أي حساب مخالف\n🛠 الخدمة \"كما هي\"، وما بنتحمل خسائر ناتجة عن استخدامها\n\nبالضغط على \"أوافق\" بتكون قرأت هالنقاط ووافقت عليها.\nالشروط الكاملة متاحة بالزر \"📄\".";
async function tgCall(env, method, payload) {
  const token = botTokens(env)[0];
  if (!token) return null;
  return fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  }).then((r) => r.json()).catch(() => null);
}
// PRO interest poll: question + options kept in one place.
const PRO_POLL_KEY = "pro";
const PRO_POLL_QUESTION = "مين رح يشارك بمسابقة PRO؟";
const PRO_POLL_OPTIONS = ["✅ رح شارك", "❌ ما رح شارك", "🤔 مش متأكد"];
// Sends a poll to one chat, trying every bot token until one can reach it.
async function tgSendPollTo(env, chatId, pollKey, question, options) {
  const payload = {
    chat_id: chatId, question, options: options.map((t) => ({ text: t })),
    is_anonymous: false, allows_multiple_answers: false,
  };
  for (const token of botTokens(env)) {
    const r = await tgCallWith(env, token, "sendPoll", payload);
    if (r && r.ok && r.result) {
      const pid = r.result.poll_id;
      if (pid) {
        await env.DB.prepare("INSERT OR REPLACE INTO z_polls (poll_id, poll_key, created_at) VALUES (?,?,?)")
          .bind(String(pid), pollKey, now()).run().catch(() => {});
      }
      return r.result;
    }
  }
  return null;
}
async function sendProPoll(env) {
  await env.DB.prepare("DELETE FROM z_poll_votes WHERE poll_key=?").bind(PRO_POLL_KEY).run().catch(() => {});
  await env.DB.prepare("DELETE FROM z_polls WHERE poll_key=?").bind(PRO_POLL_KEY).run().catch(() => {});
  const ids = new Set(await botRecipients(env));
  let sent = 0;
  for (const id of ids) {
    const r = await tgSendPollTo(env, id, PRO_POLL_KEY, PRO_POLL_QUESTION, PRO_POLL_OPTIONS);
    if (r) sent++;
  }
  const ch = await channelChatId(env);
  let inChannel = false;
  if (ch) inChannel = !!(await tgSendPollTo(env, ch, PRO_POLL_KEY, PRO_POLL_QUESTION, PRO_POLL_OPTIONS));
  return { sent, inChannel };
}
async function proPollResults(env) {
  const rows = (await env.DB.prepare("SELECT opt, COUNT(*) n FROM z_poll_votes WHERE poll_key=? GROUP BY opt").bind(PRO_POLL_KEY).all().catch(() => ({ results: [] }))).results || [];
  const counts = [0, 0, 0];
  for (const r of rows) { const i = Number(r.opt); if (i >= 0 && i < counts.length) counts[i] = Number(r.n) || 0; }
  const total = counts.reduce((a, b) => a + b, 0);
  return { counts, total };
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
  // Auto-capture the channel id the first time the bot (admin) sees a post there.
  if (upd.channel_post && upd.channel_post.chat && upd.channel_post.chat.id != null) {
    const c = upd.channel_post.chat;
    await setMeta(env, "tg_channel_id", String(c.id)).catch(() => {});
    if (c.username) await setMeta(env, "tg_channel_username", String(c.username)).catch(() => {});
    if (c.title) await setMeta(env, "tg_channel_title", String(c.title)).catch(() => {});
  }
  const appUrl = new URL(request.url).origin + "/";
  // Capture a channel id if an admin forwards a message from it to the bot.
  if (upd.message && upd.message.forward_from_chat && upd.message.forward_from_chat.id != null) {
    const c = upd.message.forward_from_chat;
    await setMeta(env, "tg_channel_id", String(c.id)).catch(() => {});
    if (c.username) await setMeta(env, "tg_channel_username", String(c.username)).catch(() => {});
    if (c.title) await setMeta(env, "tg_channel_title", String(c.title)).catch(() => {});
  }
  if (upd.message && typeof upd.message.text === "string") {
    const chat = upd.message.chat.id;
    const fromId = String((upd.message.from && upd.message.from.id) || chat);
    const text = upd.message.text.trim();
    if (text.startsWith("/reset")) {
      if (!adminIds(env).has(fromId)) {
        await tgCall(env, "sendMessage", { chat_id: chat, text: "⛔ هذا الأمر مخصص للإدارة فقط." });
      } else {
        await ensureSchema(env);
        await adminReset(env);
        await tgCall(env, "sendMessage", { chat_id: chat, text: "✅ تم تصفير كل النقاط والجولات. انطلاقة جديدة." });
      }
    } else if (text.startsWith("/setapk")) {
      if (!adminIds(env).has(fromId)) {
        await tgCall(env, "sendMessage", { chat_id: chat, text: "⛔ هذا الأمر مخصص للإدارة فقط." });
      } else {
        const url = text.replace(/^\/setapk\s*/i, "").trim();
        if (!/^https?:\/\//i.test(url)) {
          await tgCall(env, "sendMessage", { chat_id: chat, text: "❌ أرسل الرابط بعد الأمر، مثال:\n/setapk https://example.com/app.apk" });
        } else {
          await setApkUrl(env, url);
          await tgCall(env, "sendMessage", { chat_id: chat, text: "✅ تم حفظ رابط APK.\n" + url });
        }
      }
    } else if (text.startsWith("/setapp")) {
      if (!adminIds(env).has(fromId)) {
        await tgCall(env, "sendMessage", { chat_id: chat, text: "⛔ هذا الأمر مخصص للإدارة فقط." });
      } else {
        // /setapp 134 | إصلاحات وإضافات  — رقم النسخة ثم شرح التغييرات
        const args = text.replace(/^\/setapp\s*/i, "").trim();
        const cut = args.indexOf("|");
        const code = (cut === -1 ? args : args.slice(0, cut)).replace(/[^0-9]/g, "");
        const notes = cut === -1 ? "" : args.slice(cut + 1).trim();
        if (!code) {
          await tgCall(env, "sendMessage", { chat_id: chat, text: "❌ أرسل رقم النسخة بعد الأمر، مثال:\n/setapp 134 | أسرع وأخف" });
        } else {
          await setMeta(env, "apk_code", code);
          if (notes) await setMeta(env, "apk_notes", notes);
          const info = await appVersionInfo(env);
          await tgCall(env, "sendMessage", {
            chat_id: chat,
            text: "✅ أحدث نسخة: " + code + (info.size_mb ? " — " + info.size_mb + " ميغا" : "") + "\n" +
              (info.notes || "") + "\n" + (info.url ? info.url : "⚠️ ما في رابط APK — استخدم /setapk"),
          });
        }
      }
    } else if (text.startsWith("/setcodes") || text.startsWith("/setbets")) {
      if (!adminIds(env).has(fromId)) {
        await tgCall(env, "sendMessage", { chat_id: chat, text: "⛔ هذا الأمر مخصص للإدارة فقط." });
      } else {
        const body = text.replace(/^\/(setcodes|setbets)\s*/i, "").trim();
        if (!body) {
          await tgCall(env, "sendMessage", { chat_id: chat, text: "❌ أرسل الأكواد بعد الأمر، مثال:\n/setcodes 9315612 - ريت 6\n9317157 - ريت 14" });
        } else {
          await setBetCodes(env, body);
          await tgCall(env, "sendMessage", { chat_id: chat, text: "✅ تم حفظ الأكواد.\n" + formatBetCodes(body), parse_mode: "HTML" });
        }
      }
    } else if (text.startsWith("/broadcastcodes") || text.startsWith("/broadcastbets")) {
      if (!adminIds(env).has(fromId)) {
        await tgCall(env, "sendMessage", { chat_id: chat, text: "⛔ هذا الأمر مخصص للإدارة فقط." });
      } else {
        const msg = formatBetCodes(await getBetCodes(env));
        const ids = new Set();
        try {
          const rows = await env.DB.prepare("SELECT tg FROM z_contacts").all();
          for (const r of (rows && rows.results) || []) if (r && r.tg) ids.add(String(r.tg));
        } catch (e) { /* ignore */ }
        try {
          const rows = await env.DB.prepare("SELECT tg FROM z_players").all();
          for (const r of (rows && rows.results) || []) if (r && r.tg) ids.add(String(r.tg));
        } catch (e) { /* ignore */ }
        let sent = 0;
        for (const id of ids) {
          const r = await tgCall(env, "sendMessage", { chat_id: id, text: msg, parse_mode: "HTML" });
          if (r && r.ok) sent++;
        }
        await tgCall(env, "sendMessage", { chat_id: chat, text: "✅ تم إرسال الأكواد إلى " + sent + " مستخدم." });
      }
    } else if (text.startsWith("/broadcastapk") || text.startsWith("/broadcastapp")) {
      if (!adminIds(env).has(fromId)) {
        await tgCall(env, "sendMessage", { chat_id: chat, text: "⛔ هذا الأمر مخصص للإدارة فقط." });
      } else {
        const info = await appVersionInfo(env);
        const url = info.url;
        if (!url) {
          await tgCall(env, "sendMessage", { chat_id: chat, text: "❌ ما في رابط APK. استخدم /setapk أولاً." });
        } else {
          const line = info.code ? ("\nالنسخة " + info.code + (info.size_mb ? " — " + info.size_mb + " ميغا" : "")) : "";
          const msg = "📱 تحميل تطبيق ZINGO (APK):" + line + "\n<code>" + url + "</code>\n\n⚠️ لازم تحدّث التطبيق للنسخة الأخيرة.\nيثبّت فوق النسخة القديمة — بدون حذف وبدون ما تخسر حسابك.";
          const ids = new Set();
          try { const rows = await env.DB.prepare("SELECT tg FROM z_contacts").all(); for (const r of (rows && rows.results) || []) if (r && r.tg) ids.add(String(r.tg)); } catch (e) {}
          try { const rows = await env.DB.prepare("SELECT tg FROM z_players").all(); for (const r of (rows && rows.results) || []) if (r && r.tg) ids.add(String(r.tg)); } catch (e) {}
          let sent = 0;
          for (const id of ids) {
            const r = await tgCall(env, "sendMessage", { chat_id: id, text: msg, parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "⬇️ تحميل APK", url: url }]] } });
            if (r && r.ok) sent++;
          }
          await tgCall(env, "sendMessage", { chat_id: chat, text: "✅ تم إرسال رابط APK إلى " + sent + " مستخدم." });
        }
      }
    } else if (/^\/(codes|bets|tips)\b/i.test(text)) {
      const msg = formatBetCodes(await getBetCodes(env));
      await tgCall(env, "sendMessage", { chat_id: chat, text: msg, parse_mode: "HTML" });
    } else if (/^\/(apk|download|app|install)\b/i.test(text)) {
      const url = await getApkUrl(env);
      if (!url) {
        await tgCall(env, "sendMessage", { chat_id: chat, text: "📱 رابط APK غير متوفر حالياً. تواصل مع الإدارة." });
      } else {
        const info = await appVersionInfo(env);
        const line = info.code ? "\nالنسخة " + info.code + (info.size_mb ? " — " + info.size_mb + " ميغا" : "") : "";
        await tgCall(env, "sendMessage", {
          chat_id: chat,
          text: "📱 تحميل تطبيق ZINGO (APK):" + line + "\n<code>" + url + "</code>\n\n⚠️ لازم تحدّث التطبيق للنسخة الأخيرة.\nيثبّت فوق النسخة القديمة — بدون حذف وبدون ما تخسر حسابك.",
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[{ text: "⬇️ تحميل APK", url: url }]] },
        });
      }
    } else if (text.startsWith("/pollpro")) {
      if (!adminIds(env).has(fromId)) {
        await tgCall(env, "sendMessage", { chat_id: chat, text: "⛔ هذا الأمر مخصص للإدارة فقط." });
      } else {
        const res = await sendProPoll(env);
        await tgCall(env, "sendMessage", { chat_id: chat, text: "✅ تم إرسال التصويت إلى " + res.sent + " مستخدم" + (res.inChannel ? " + القناة." : ".") + "\nاعرض النتائج بـ /pollresults" });
      }
    } else if (text.startsWith("/pollresults")) {
      if (!adminIds(env).has(fromId)) {
        await tgCall(env, "sendMessage", { chat_id: chat, text: "⛔ هذا الأمر مخصص للإدارة فقط." });
      } else {
        const r = await proPollResults(env);
        const lines = PRO_POLL_OPTIONS.map((o, i) => o + ": " + r.counts[i]).join("\n");
        await tgCall(env, "sendMessage", { chat_id: chat, text: "🗳 " + PRO_POLL_QUESTION + "\n" + lines + "\nالمجموع: " + r.total });
      }
    } else if (text.startsWith("/broadcastapk")) {
      if (!adminIds(env).has(fromId)) {
        await tgCall(env, "sendMessage", { chat_id: chat, text: "⛔ هذا الأمر مخصص للإدارة فقط." });
      } else {
        const url = await getApkUrl(env);
        if (!url) {
          await tgCall(env, "sendMessage", { chat_id: chat, text: "❌ لم يتم تعيين رابط APK. استخدم /setapk أولاً." });
        } else {
          const ids = new Set();
          try { const rows = await env.DB.prepare("SELECT tg FROM z_contacts").all(); for (const r of (rows && rows.results) || []) if (r && r.tg) ids.add(String(r.tg)); } catch (e) {}
          try { const rows = await env.DB.prepare("SELECT tg FROM z_players").all(); for (const r of (rows && rows.results) || []) if (r && r.tg) ids.add(String(r.tg)); } catch (e) {}
          const msg = "📱 تحميل تطبيق ZINGO (APK):\n<code>" + url + "</code>";
          let sent = 0;
          for (const id of ids) {
            const r = await tgCall(env, "sendMessage", { chat_id: id, text: msg, parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "⬇️ تحميل APK", url: url }] ] } });
            if (r && r.ok) sent++;
          }
          await tgCall(env, "sendMessage", { chat_id: chat, text: "✅ تم إرسال رابط APK إلى " + sent + " مستخدم." });
        }
      }
    } else if (text.startsWith("/start")) {
      await setMenuForChat(env, chat, appUrl, false);
      await tgCall(env, "sendMessage", {
        chat_id: chat,
        text: TG_SHORT_TEXT,
        reply_markup: { inline_keyboard: [[{ text: "✅ أوافق", callback_data: "accept_terms" }, { text: "📄 الشروط الكاملة", callback_data: "show_terms" }]] },
      });
      await tgCall(env, "sendMessage", { chat_id: chat, text: PHONE_ASK_TEXT, reply_markup: PHONE_ASK_KB });
    } else if (/^\/phone\b/.test(text)) {
      await tgCall(env, "sendMessage", { chat_id: chat, text: PHONE_ASK_TEXT, reply_markup: PHONE_ASK_KB });
    } else {
      await tgCall(env, "sendMessage", { chat_id: chat, text: "اكتب /start عشان تبلّش 👋\n/apk لتحميل التطبيق\n/codes للأكواد" });
    }
  }
  // the shared contact: the only way to know which Telegram account owns the number
  if (upd.message && upd.message.contact) {
    const chat = upd.message.chat.id;
    const from = String((upd.message.from && upd.message.from.id) || chat);
    const c = upd.message.contact || {};
    const own = String(c.user_id || "") === from;
    const key = phoneKey(normPhone(c.phone_number));
    let text = "";
    if (!own) text = "لازم تشارك رقمك إنت، مش رقم شخص تاني.";
    else if (key.length < 8) text = "ما قدرنا نقرا الرقم — جرّب مرة تانية.";
    else {
      const taken = await env.DB.prepare("SELECT tg FROM z_contacts WHERE phone=? AND tg<>?").bind(key, from).first();
      if (taken) text = "هالرقم مربوط بحساب تلغرام تاني — استعمل رقمك إنت.";
      else {
        await env.DB.prepare("INSERT OR REPLACE INTO z_contacts (tg,phone,linked_at) VALUES (?,?,?)").bind(from, key, now()).run();
        text = "✅ ربطنا رقمك. من هلأ افتح تطبيق ZINGO واكتب رقمك، وبيوصلك كود الدخول هون على تلغرام.";
      }
    }
    await tgCall(env, "sendMessage", { chat_id: chat, text, reply_markup: { remove_keyboard: true } });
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
  // non-anonymous poll answers: one vote per user per poll key (last answer wins)
  if (upd.poll_answer && upd.poll_answer.poll_id) {
    const pa = upd.poll_answer;
    const tg = String((pa.user && pa.user.id) || "");
    const pollId = String(pa.poll_id || "");
    const opt = pa.option_ids && pa.option_ids.length ? Number(pa.option_ids[0]) : -1;
    if (tg) {
      const row = await env.DB.prepare("SELECT poll_key FROM z_polls WHERE poll_id=?").bind(pollId).first().catch(() => null);
      const key = row && row.poll_key ? String(row.poll_key) : PRO_POLL_KEY;
      await env.DB.prepare(
        "INSERT INTO z_poll_votes (poll_key, tg, opt, poll_id, at) VALUES (?,?,?,?,?) ON CONFLICT(poll_key, tg) DO UPDATE SET opt=excluded.opt, poll_id=excluded.poll_id, at=excluded.at"
      ).bind(key, tg, opt, pollId, now()).run().catch(() => {});
    }
  }
  return new Response("ok");
}

export default {
  // Cron Trigger: pulls finished results and scores the matches on its own.
  async scheduled(event, env, ctx) {
    await ensureSchema(env);
    if (env.HIGHLIGHTLY_KEY) {
      // Once a week, in the 30 hours before the Saturday slot, pull the whole week of the
      // top leagues so the picker has real fixtures for the round.
      try {
        const next = nextRoundSlot(now());
        if (next - now() < 30 * 3600) {
          await syncWeekStep(env, new Date(next * 1000).toISOString().slice(0, 10), 12);
        }
      } catch (e) { console.error("week sync", e); }
      // Refresh Highlightly fixtures (yesterday + today + tomorrow) every 6 hours for results.
      try {
        const lastSync = await env.DB.prepare("SELECT v FROM z_meta WHERE k='hl_sync'").first().catch(() => null);
        const at = lastSync && lastSync.v ? Number(JSON.parse(lastSync.v).at) || 0 : 0;
        if (now() - at > 12 * 3600) await syncFixtures(env, 3, 1);
      } catch (e) { console.error("fixtures sync", e); }
      // Live matches: while an open round has a match in play (or just kicked off and
      // not finished), refresh today's fixtures once per cron run for state, minute and score.
      try {
        const t = now();
        const live = await env.DB.prepare(
          "SELECT COUNT(*) n FROM z_matches m JOIN z_rounds r ON r.id=m.round_id WHERE r.status='open' AND m.kickoff BETWEEN ? AND ? AND (m.hg IS NULL OR m.ag IS NULL)"
        ).bind(t - 3 * 3600, t + 300).first();
        if (live && Number(live.n) > 0) {
          const last = await env.DB.prepare("SELECT v FROM z_meta WHERE k='live_sync'").first().catch(() => null);
          if (!last || t - Number(last.v) >= 540) {
            await syncLiveDay(env);
            await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES ('live_sync',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(String(t)).run();
          }
        }
      } catch (e) { console.error("live sync", e); }
    }
    // live: SportScore snapshots + goal/card alerts for matches in play (no key needed)
    try { await liveTick(env); } catch (e) { console.error("live tick", e); }
    const run = autoResults(env, { force: true, limit: 10 }).catch((e) => console.error("auto results", e));
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(run);
    await run;
    // open today's automatic round when the daily slot is due (and no round is open)
    try { await autoOpenRounds(env); } catch (e) { console.error("auto round", e); }
    // after a lock the audience percentages are frozen, so the bot posts them once per round
    try {
      const open = (await env.DB.prepare("SELECT * FROM z_rounds WHERE status='open' ORDER BY id DESC LIMIT 6").all()).results || [];
      for (const r of open) {
        const lock = await roundLockOf(env, r);
        if (now() < Number(lock)) continue;
        const key = "pred_post:" + r.id;
        const seen = await env.DB.prepare("SELECT v FROM z_meta WHERE k=?").bind(key).first();
        if (seen) continue;
        await postAudienceToChannel(env, r);
        await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(key, String(now())).run();
      }
    } catch (e) { /* posting is best-effort */ }
    // daily digest (once per Damascus day)
    try {
      const TZ = 3 * 3600;
      const dayKey = "digest_day:" + Math.floor((now() + TZ) / 86400);
      const seen = await env.DB.prepare("SELECT v FROM z_meta WHERE k=?").bind(dayKey).first();
      if (!seen) {
        await postDailyDigest(env);
        await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(dayKey, String(now())).run();
      }
    } catch (e) { /* best-effort */ }
    // weekly recap (every Monday, Damascus time)
    try {
      const TZ = 3 * 3600;
      const d = new Date((now() + TZ) * 1000);
      if (d.getUTCDay() === 1) {
        const weekKey = "recap_week:" + Math.floor((now() + TZ) / (7 * 86400));
        const seen = await env.DB.prepare("SELECT v FROM z_meta WHERE k=?").bind(weekKey).first();
        if (!seen) {
          await postWeeklyRecap(env);
          await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(weekKey, String(now())).run();
        }
      }
    } catch (e) { /* best-effort */ }
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/tg-webhook") return handleTelegram(request, env);
    // AgentMail posts the agent's replies here. The Svix signature is the
    // authentication, so this route needs no session.
    if (url.pathname === "/api/agentmail/webhook") {
      if (request.method !== "POST") return fail("method", 405);
      const r = await handleAgentmailWebhook(request, env);
      return json(r.body, r.status);
    }
    // Preflight for the standalone app (session header + JSON body); the bot and the Mini App never send it.
    if (request.method === "OPTIONS" && (url.pathname.startsWith("/api/") || url.pathname.startsWith("/live/"))) {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    // The live pitch: one small JSON per match, cached 15s, provider key never leaves the Worker.
    if (url.pathname === "/live/list" || url.pathname === "/live/today" || /^\/live\/\d+$/.test(url.pathname)) return handleLive(env, url);
    // The live interface of the installed app. Every deploy of ./public/app reaches every
    // phone without a new APK, so only a real native change needs a download.
    if (url.pathname === "/app") return Response.redirect(url.origin + "/app/", 301);
    if (url.pathname.startsWith("/app/")) {
      const res = await env.ASSETS.fetch(request);
      const h = new Headers(res.headers);
      h.set("Access-Control-Allow-Origin", "*");
      h.set("Cross-Origin-Resource-Policy", "cross-origin");
      const fresh = url.pathname.endsWith("/") || /\.(html|json|css|js)$/.test(url.pathname);
      if (fresh) {
        h.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
        h.set("Pragma", "no-cache");
        h.set("CDN-Cache-Control", "no-store");
        h.set("Cloudflare-CDN-Cache-Control", "no-store");
      } else {
        h.set("Cache-Control", "public, max-age=300");
      }
      return new Response(res.body, { status: res.status, headers: h });
    }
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
      // weekly fixtures for the next Saturday round; pick=1 also previews the auto pick
      let week = null;
      const wantWeek = url.searchParams.get("week") === "1", wantPick = url.searchParams.get("pick") === "1";
      if ((wantWeek || wantPick) && env.HIGHLIGHTLY_KEY) {
        try {
          await ensureSchema(env);
          const next = nextRoundSlot(now());
          week = wantWeek ? await syncWeekStep(env, new Date(next * 1000).toISOString().slice(0, 10), 12) : { skipped: "preview" };
          if (wantPick) {
            const from = next + MATCH_LOCK_SECONDS, to = next + ROUND_WEEK;
            const pick = await autoPickFixtures(env, from, to);
            const pro = await autoPickPro(env, from, to, pick.list);
            const freeIds = new Set(pick.list.map((m) => Number(m.ext_id)));
            const overlap = pro.list.filter((m) => freeIds.has(Number(m.ext_id))).length;
            week = {
              ...week, slot: next, count: pick.list.length,
              pick: pick.list.map((m) => ({ home: m.home, away: m.away, comp: m.comp, kickoff: m.kickoff })),
              pro_count: pro.list.length, pro_overlap: overlap,
              pro: pro.list.map((m) => ({ home: m.home, away: m.away, comp: m.comp, kickoff: m.kickoff })),
            };
          }
        } catch (e) { week = { error: "week_failed", detail: String((e && e.message) || e) }; }
      }
      return json({
        ok: true, auth: ids.length > 0, football: Boolean(env.FOOTBALL_DATA_ORG_TOKEN),
        highlightly: Boolean(env.HIGHLIGHTLY_KEY), webhooks: Boolean(env.SVIX_API_KEY), agentmail: agentmailEnabled(env), fixtures, last_sync: lastSync, sync, lineup, week, bot_ids: ids,
      });
    }
    try {
      await ensureSchema(env);
      // Standalone app session: create (or resume) a device account. No Telegram needed.
      if (url.pathname === "/api/auth/device") {
        if (request.method !== "POST") return fail("method", 405);
        const b = await request.json().catch(() => ({}));
        const resumed = b && b.token ? await verifySession(b.token, env) : null;
        const id = resumed || ("web:" + crypto.randomUUID());
        return json({ ok: true, id, token: await signSession(id, env) });
      }
      // Phone login for the standalone app: the code is delivered on Telegram.
      if (url.pathname === "/api/auth/phone/start") {
        if (request.method !== "POST") return fail("method", 405);
        return phoneStart(env, await request.json().catch(() => ({})));
      }
      if (url.pathname === "/api/auth/phone/check") {
        if (request.method !== "POST") return fail("method", 405);
        return phoneLogin(env, await request.json().catch(() => ({})));
      }
      // Public: an installed app asks this without a session to know if it needs an update.
      if (url.pathname === "/api/app/version") return json(await appVersionInfo(env));
      // Shows whether the bot has captured the channel id (used for round results).
      if (url.pathname === "/api/channel") {
        const id = await channelChatId(env);
        return json({ ok: true, id, source: env.TG_CHANNEL_ID ? "env" : (id ? "db" : "none"), username: await getMeta(env, "tg_channel_username", ""), title: await getMeta(env, "tg_channel_title", "") });
      }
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
        case "/api/settings": return post ? saveNotifPrefs(env, user, body) : getSettings(env, user);
        case "/api/reasons": return post ? reasonSave(env, user, body) : reasonsFor(env, user, Number(q.get("match_id")) || 0);
        case "/api/reasons/vote": return post ? reasonVote(env, user, body) : fail("method", 405);
        case "/api/league": return post ? leagueCreate(env, user, body) : leagueMine(env, user);
        case "/api/league/join": return post ? leagueJoin(env, user, body) : fail("method", 405);
        case "/api/duel": return post ? duelCreate(env, user, body) : duelMine(env, user);
        case "/api/duel/revenge": return post ? duelRevenge(env, user, body) : fail("method", 405);
        case "/api/story": return storyOf(env, user, q.get("tier") || "free");
        case "/api/form": return formOf(env, user, Number(q.get("match_id")) || 0);
        case "/api/forms": return formsForRound(env, user, q.get("tier") || "free");
        case "/api/apk": return json({ ok: true, url: await getApkUrl(env) });
        case "/api/me": return me(env, user);
        case "/api/poll": return post ? savePollVote(env, user, body) : fail("method", 405);
        case "/api/profile": return post ? saveProfile(env, user, body) : fail("method", 405);
        case "/api/consent": return post ? acceptConsent(env, user, body) : fail("method", 405);
        case "/api/round": return getRound(env, user, q.get("tier") || "free", Number(q.get("id")) || 0);
        case "/api/predict": return post ? predict(env, user, body, ctx) : fail("method", 405);
        case "/api/total": return post ? saveTotal(env, user, body) : fail("method", 405);
        case "/api/ranking": return ranking(env, user, q.get("tier") || "free", Number(q.get("id")) || 0);
        case "/api/champions": return champions(env, user, q.get("limit"), q.get("tier"));
        case "/api/rank": return rankMe(env, user);
        case "/api/wheel": return wheelGet(env, user, q.get("tier") || (body && body.tier) || "free");
        case "/api/wheel/spin": return post ? wheelSpin(env, user, (body && body.tier) || q.get("tier") || "free") : fail("method", 405);
        case "/api/notifications": return notifList(env, user);
        case "/api/notifications/read": return post ? notifRead(env, user) : fail("method", 405);
        case "/api/claims": return claimsMine(env, user);
        case "/api/claims/request": return post ? claimRequest(env, user, body) : fail("method", 405);
        case "/api/sub/mine": return subMine(env, user);
        case "/api/sub/start": return post ? subStart(env, user, body) : fail("method", 405);
        case "/api/sub/confirm": return post ? subConfirm(env, user, body) : fail("method", 405);
        case "/api/rank/leaderboard": return rankLeaderboard(env, user, q.get("limit"));
        case "/api/player": return publicPlayer(env, q.get("key"));
        case "/api/push/register": return post ? registerPush(env, user, body) : fail("method", 405);
        case "/api/push/unregister": return post ? unregisterPush(env, user, body) : fail("method", 405);
        case "/api/live/subs": return getLiveSubs(env, user);
        case "/api/live/subscribe": return post ? saveLiveSub(env, user, body) : fail("method", 405);
        case "/api/live/unsubscribe": return post ? deleteLiveSub(env, user, body) : fail("method", 405);
      }
      if (url.pathname.startsWith("/api/admin/")) {
        const pass = request.headers.get("X-Admin-Pass") || "";
        if (pass && !env.ADMIN_PASS) return fail("admin_pass_unset", 503);
        if (!adminIds(env).has(user.id) && !adminPassOk(env, pass)) return fail("forbidden", 403);
        if (url.pathname === "/api/admin/rounds") return adminRounds(env);
        if (url.pathname === "/api/admin/fixtures") return adminFixtures(env, q);
        if (url.pathname === "/api/admin/results") return adminFetchResults(env, q, ctx);
        if (url.pathname === "/api/admin/players") return adminPlayers(env, q.get("q"));
        if (url.pathname === "/api/admin/lineup") return handleChallenge(request, env, user, url.pathname, q, body);
        if (url.pathname === "/api/admin/sync") return handleChallenge(request, env, user, url.pathname, q, body);
        if (url.pathname === "/api/admin/appversion") {
          if (request.method === "GET") return json(await appVersionInfo(env));
          if (!post) return fail("method", 405);
          if (body.code != null) await setMeta(env, "apk_code", String(Number(body.code) || 0));
          if (body.name != null) await setMeta(env, "apk_name", String(body.name));
          if (body.notes != null) await setMeta(env, "apk_notes", String(body.notes));
          if (body.min != null) await setMeta(env, "apk_min", String(Number(body.min) || 0));
          if (body.size != null) await setMeta(env, "apk_size", String(Number(body.size) || 0));
          if (body.url != null) {
            const u = String(body.url).trim();
            if (u && !/^https?:\/\//i.test(u)) return fail("bad_url");
            await setApkUrl(env, u);
            await setMeta(env, "apk_size", "0"); // a new file has a new size
          }
          return json(await appVersionInfo(env));
        }
        // Sends one notification to the caller's own devices, so "did it arrive while
        // the app was closed?" has an answer without waiting for a real event.
        if (url.pathname === "/api/admin/push-test") {
          if (!post) return fail("method", 405);
          const n = await env.DB.prepare("SELECT COUNT(*) n FROM z_push_tokens WHERE tg=?").bind(user.id).first();
          await pushOut(env, user.id, "sub", "إشعار تجريبي 🔔", "إذا وصلتك هالرسالة والتطبيق مسكّر، الإشعارات شغالة.");
          return json({ ok: true, tokens: n ? Number(n.n) : 0, fcm: !!env.FCM_SA_JSON, telegram: env.TG_PUSH !== "0" });
        }
        if (url.pathname === "/api/admin/apk") {
          if (request.method === "GET") { const u = await getApkUrl(env); return json({ ok: true, url: u }); }
          if (!post) return fail("method", 405);
          const u = String((body && (body.url || body.apk_url)) || "").trim();
          if (!/^https?:\/\//i.test(u)) return fail("bad_url");
          await setApkUrl(env, u);
          return json({ ok: true, url: u });
        }
        if (url.pathname === "/api/admin/claims") { return post ? adminClaimDone(env, body) : adminClaims(env); }
        if (url.pathname === "/api/admin/subreqs") { return post ? adminSubReqAction(env, body) : adminSubReqs(env); }
        if (url.pathname === "/api/admin/paywallets") { return post ? adminPayWalletsSet(env, body) : adminPayWalletsGet(env); }
        if (url.pathname === "/api/admin/agentmail") {
          // The agent's inbox address, and one email sent through it.
          if (!agentmailEnabled(env)) return fail("agentmail_off", 503);
          if (!post) return json({ ok: true, inbox: await agentInbox(env), last: await getMeta(env, "agentmail_last", "") });
          const to = String((body && body.to) || "").trim();
          if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return fail("bad_email");
          const res = await sendAgentMail(env, { to, subject: String((body && body.subject) || "ZINGO"), text: String((body && body.text) || "") });
          return json({ ok: true, id: res && res.messageId });
        }
        if (url.pathname === "/api/admin/webhook") {
          if (!post) return fail("method", 405);
          const secret = String(env.TG_WEBHOOK_SECRET || "");
          const hookUrl = new URL(request.url).origin + "/tg-webhook";
          const res = await tgCall(env, "setWebhook", { url: hookUrl, secret_token: secret, allowed_updates: ["message", "edited_message", "channel_post", "edited_channel_post", "callback_query"], drop_pending_updates: false });
          return json({ ok: !!(res && res.ok), result: res });
        }
        if (url.pathname === "/api/admin/channel") {
          if (request.method === "GET") {
            const id = await channelChatId(env);
            return json({ ok: true, id, source: env.TG_CHANNEL_ID ? "env" : (id ? "db" : "none"), username: await getMeta(env, "tg_channel_username", ""), title: await getMeta(env, "tg_channel_title", "") });
          }
          if (!post) return fail("method", 405);
          const v = String((body && (body.id || body.chat_id)) || "").trim();
          if (!v) return fail("bad_id");
          await setMeta(env, "tg_channel_id", v);
          if (body.username) await setMeta(env, "tg_channel_username", String(body.username).trim());
          if (body.title) await setMeta(env, "tg_channel_title", String(body.title).trim());
          return json({ ok: true, id: v });
        }
        if (!post) return fail("method", 405);
        if (url.pathname === "/api/admin/round/delete") return adminDeleteRound(env, body);
        if (url.pathname === "/api/admin/match/add") return adminAddMatch(env, body);
        // Run the daily automatic round check now (the cron does the same every 10 minutes).
        if (url.pathname === "/api/admin/auto-round") return post ? json(await autoOpenRounds(env)) : fail("method", 405);
        if (url.pathname === "/api/admin/round") return adminRound(env, body);
        if (url.pathname === "/api/admin/result") return adminResult(env, body, ctx);
        if (url.pathname === "/api/admin/settle") return adminSettle(env, body, ctx);
        if (url.pathname === "/api/admin/grant") return adminGrant(env, body);
        if (url.pathname === "/api/admin/reset") return adminReset(env);
      }
      return fail("not_found", 404);
    } catch (e) {
      console.error("api error", e);
      // Logmoth is opt-in and server-only; the summary rides on ctx.waitUntil().
      emitLogmoth(env, ctx, {
        request_id: logmothRequestId(request),
        level: "error",
        status: 500,
        error: "server_error",
      });
      return fail("server_error", 500);
    }
  },
};
