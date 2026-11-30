// Run: node --experimental-sqlite test/api.test.mjs  (Node 22+). D1 is emulated with node:sqlite.
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import worker from "../worker.js";

const sql = new DatabaseSync(":memory:");
const wrap = (s, args = []) => ({
  bind: (...a) => wrap(s, a),
  run: async () => { const r = sql.prepare(s).run(...args); return { meta: { last_row_id: Number(r.lastInsertRowid) } }; },
  first: async () => sql.prepare(s).get(...args) || null,
  all: async () => ({ results: sql.prepare(s).all(...args) }),
});
const DB = { prepare: (s) => wrap(s), batch: async (st) => { for (const x of st) await x.run(); return []; } };
const env = { DB, ASSETS: { fetch: async () => new Response("asset") }, TELEGRAM_BOT_TOKEN: "123:TEST", DEV_AUTH: "1", ADMIN_IDS: "1" };
// the Workers Cache API does not exist in Node; fdo() only uses it to save quota
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const call = async (path, { user = "1", body, init } = {}) => {
  const h = { "X-Dev-User": user };
  if (init) { delete h["X-Dev-User"]; h["X-Telegram-Init-Data"] = init; }
  const r = await worker.fetch(new Request("https://x" + path, { method: body ? "POST" : "GET", headers: h, body: body && JSON.stringify(body) }), env);
  return { s: r.status, ...(await r.json().catch(() => ({}))) };
};
const t0 = Math.floor(Date.now() / 1000), lock = t0 + 3600;

// real Telegram initData signature
const mk = (id, tok = env.TELEGRAM_BOT_TOKEN) => {
  const p = new URLSearchParams({ auth_date: String(t0), user: JSON.stringify({ id, first_name: "A" }) });
  const chk = [...p.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}=${v}`).join("\n");
  const sec = createHmac("sha256", "WebAppData").update(tok).digest();
  p.set("hash", createHmac("sha256", sec).update(chk).digest("hex"));
  return p.toString();
};
assert.equal((await call("/api/me", { init: mk(7) })).s, 200, "valid initData");
env.TELEGRAM_BOT_TOKEN_NEW = "555:NEWBOT";
assert.equal((await call("/api/me", { init: mk(7, "555:NEWBOT") })).s, 200, "second (new) bot accepted");
assert.equal((await call("/api/me", { init: mk(7) })).s, 200, "old bot still accepted");
delete env.TELEGRAM_BOT_TOKEN_NEW;
assert.equal((await call("/api/me", { init: mk(7, "9:OTHER") })).reason, "bad_signature", "bad signature");
assert.equal((await call("/api/me", { init: "garbage" })).s, 401);
env.DEV_AUTH = "0"; assert.equal((await call("/api/me")).s, 401, "dev header ignored when off"); env.DEV_AUTH = "1";

// terms: nothing is saved before consent
assert.equal((await call("/api/profile", { user: "9", body: { name: "بلا موافقة" } })).error, "consent_required", "consent gates the profile");
assert.equal((await call("/api/consent", { user: "9", body: { version: "old" } })).error, "bad_version");
for (const u of ["1", "2", "3", "4", "5"]) assert.equal((await call("/api/consent", { user: u, body: { version: "2026-11-v1" } })).ok, true, "consent " + u);

// profile + names
assert.equal((await call("/api/profile", { user: "2", body: { name: "Zingo" } })).error, "name_forbidden");
assert.equal((await call("/api/profile", { user: "2", body: { name: "زينغو" } })).error, "name_forbidden");
assert.equal((await call("/api/profile", { user: "2", body: { name: "ab" } })).error, "name_too_short");
assert.equal((await call("/api/profile", { user: "2", body: { name: "سلطان", emblem: 3 } })).ok, true);
assert.equal((await call("/api/profile", { user: "3", body: { name: "سلطان" } })).error, "name_taken");
assert.equal((await call("/api/profile", { user: "2", body: { name: "رعد" } })).error, "name_locked", "30-day lock");
assert.equal((await call("/api/profile", { user: "2", body: { frame: "crystal" } })).error, "frame_locked", "vip frame needs its achievement");
assert.equal((await call("/api/profile", { user: "2", body: { frame: "nope" } })).error, "bad_frame");
for (const [u, n] of [["3", "نجم"], ["4", "الصقر"], ["5", "بدر"]]) await call("/api/profile", { user: u, body: { name: n } });

// admin round (free) + access control
assert.equal((await call("/api/admin/round", { user: "2", body: {} })).s, 403);
const ms = [["BAR", "RMA"], ["INT", "MIL"], ["ARS", "CHE"]].map(([home, away], i) => ({ home, away, kickoff: lock + i * 60 }));
const rd = await call("/api/admin/round", { body: { tier: "free", title: "الجولة 1", lock_at: lock, matches: ms } });
assert.equal(rd.ok, true);
const R = await call("/api/round?tier=free", { user: "2" });
assert.equal(R.matches.length, 3);
const [a, b, c] = R.matches.map((m) => m.id);
assert.equal((await call("/api/round?tier=pro", { user: "2" })).s, 403, "pro needs subscription");

// predictions: editable before lock, tier gating, boost
assert.equal((await call("/api/predict", { user: "2", body: { match_id: a, wdl: "1", btts: "y" } })).ok, true);
// a saved pick stays editable until the round locks (the UI shows "تقدر تعدّله قبل الإقفال")
assert.equal((await call("/api/predict", { user: "2", body: { match_id: a, wdl: "1", btts: "y" } })).ok, true, "re-saving a pick is allowed before lock");
assert.equal((await call("/api/predict", { user: "2", body: { match_id: b, cor: "o" } })).error, "pro_only");
assert.equal((await call("/api/predict", { user: "2", body: { match_id: b, wdl: "X", boost: true } })).error, "pro_only");
assert.equal((await call("/api/total", { user: "2", body: { round_id: R.round.id, guess: 9 } })).ok, true);
assert.equal((await call("/api/total", { user: "2", body: { round_id: R.round.id, guess: 9 } })).ok, true, "total guess is editable before lock");
await call("/api/predict", { user: "3", body: { match_id: a, wdl: "2", btts: "n" } });
await call("/api/total", { user: "3", body: { round_id: R.round.id, guess: 10 } });
await call("/api/total", { user: "4", body: { round_id: R.round.id, guess: 4 } });
await call("/api/predict", { user: "4", body: { match_id: a, wdl: "1" } });

// paid contests stay closed until PAID_OPEN=1, even for subscribers
await call("/api/admin/grant", { body: { tg: "2", tier: "vip", days: 30 } });
await call("/api/admin/grant", { body: { tg: "5", tier: "pro", days: 30 } });
assert.equal((await call("/api/round?tier=pro", { user: "5" })).s, 403, "paid closed by default");
env.PAID_OPEN = "1";
const pr = await call("/api/admin/round", { body: { tier: "pro", title: "برو", lock_at: lock, matches: ms } });
const vr = await call("/api/admin/round", { body: { tier: "vip", title: "VIP", lock_at: lock, matches: [{ home: "RMA", away: "BAR", kickoff: lock, str_home: 90, str_away: 70 }, ...ms] } });
const P = await call("/api/round?tier=pro", { user: "5" }), V = await call("/api/round?tier=vip", { user: "2" });
const [p1, p2] = P.matches.map((m) => m.id);
assert.equal((await call("/api/predict", { user: "5", body: { match_id: p1, wdl: "1", cor: "o", car: "u", boost: true } })).ok, true);
assert.equal((await call("/api/predict", { user: "5", body: { match_id: p2, wdl: "1", boost: true } })).error, "boost_used", "one boost per round");
assert.equal((await call("/api/predict", { user: "5", body: { match_id: p2, dc: "1X" } })).error, "vip_only");
assert.equal((await call("/api/round?tier=vip", { user: "5" })).s, 403);
const big = V.matches.find((m) => m.home === "RMA");
assert.ok(big.points.wdl["1"] < big.points.wdl["2"], "favourite pays less in VIP");
assert.equal((await call("/api/predict", { user: "2", body: { match_id: big.id, ex: { h: 2, a: 1 }, wdl: "1" } })).ok, true);
assert.equal((await call("/api/round?tier=vip", { user: "2" })).matches.find((m) => m.id === big.id).pick.wdl, null, "exact score drops other options");
assert.equal((await call("/api/profile", { user: "2", body: { frame: "admin_crown" } })).error, "frame_locked", "admin frame is never granted to players");

// settle free round: a 2-1 (3 goals), b 1-1 (2), c 0-0 (0) => total 5 ... user4 guessed 4 (off by 1), user2 9, user3 10
const st = await call("/api/admin/settle", { body: { round_id: rd.round_id, results: [{ match_id: a, hg: 2, ag: 1 }, { match_id: b, hg: 1, ag: 1 }, { match_id: c, hg: 0, ag: 0 }] } });
assert.equal(st.total_goals, 5);
const rk = await call("/api/ranking?tier=free", { user: "2" });
const pts = Object.fromEntries(rk.rows.map((r) => [r.name, r.points]));
assert.equal(pts["سلطان"], 2 + 1, "user2: wdl 2 + btts 1, total guess off by 4 -> 0");
assert.equal(pts["الصقر"], 2 + 2, "user4: wdl 2 + total off by 1 -> 2");
assert.equal(pts["نجم"], 0, "user3 wrong picks, total off by 5");
assert.equal(rk.rows[0].name, "الصقر");
assert.deepEqual((await call("/api/me", { user: "4" })).frames, ["free_blue"], "first achievement XP reaches level 2 -> free_blue; gold needs two 1st places, not one round");
assert.equal((await call("/api/predict", { user: "3", body: { match_id: b, wdl: "1" } })).error, "round_locked", "settled round closed");

// admin lists
const ar = await call("/api/admin/rounds");
assert.equal(ar.rounds.length, 3); assert.equal(ar.rounds.find((r) => r.id === rd.round_id).players, 3);
assert.equal((await call("/api/admin/rounds", { user: "2" })).s, 403);
assert.equal((await call("/api/admin/players?q=%D8%B3%D9%84")).players[0].name, "سلطان");
assert.equal((await call("/api/admin/round/delete", { body: { round_id: rd.round_id } })).error, "has_picks");
const empty = await call("/api/admin/round", { body: { tier: "free", title: "x", lock_at: lock, matches: ms } });
assert.equal((await call("/api/admin/round/delete", { body: { round_id: empty.round_id } })).ok, true);

// football-data.org (stubbed)
globalThis.fetch = async (u, o) => {
  u = String(u);
  assert.ok(u.startsWith("https://api.football-data.org/v4"), "only football-data.org is called");
  assert.equal(o.headers["X-Auth-Token"], "FDO_KEY");
  if (env.FDO_FAIL) return new Response("nope", { status: 403 });
  const m = (id, status, home, away, utc, g) => ({
    id, status, utcDate: utc,
    homeTeam: { shortName: home, name: home }, awayTeam: { shortName: away, name: away },
    score: { fullTime: { home: g ? g[0] : null, away: g ? g[1] : null } },
  });
  if (u.includes("/matches/501")) return new Response(JSON.stringify(m(501, "FINISHED", "Barcelona", "Real Madrid", "2026-11-29T20:00:00Z", [3, 1])));
  if (u.includes("/matches/")) return new Response(JSON.stringify(m(502, "SCHEDULED", "X", "Y", "2026-12-01T20:00:00Z", null)));
  const code = (u.match(/competitions\/([A-Z]{2})\//) || [])[1];
  const byComp = {
    PL: [m(501, "TIMED", "Barcelona", "Real Madrid", "2026-11-29T20:00:00Z", null), m(9, "FINISHED", "A", "B", "2026-11-22T20:00:00Z", [1, 0])],
    PD: [m(777, "SCHEDULED", "Sevilla", "Betis", "2026-11-30T20:00:00Z", null)],
  };
  return new Response(JSON.stringify({ matches: byComp[code] || [] }));
};
assert.equal((await call("/api/admin/fixtures?from=2026-11-29&to=2026-12-03")).error, "no_football_token");
env.FOOTBALL_DATA_ORG_TOKEN = "FDO_KEY";
assert.equal((await call("/api/admin/fixtures?from=bad&to=x")).error, "bad_dates");
const fx = await call("/api/admin/fixtures?from=2026-11-29&to=2026-12-03");
assert.deepEqual(fx.matches.map((m) => [m.ext_id, m.home, m.away, m.comp]), [[501, "Barcelona", "Real Madrid", "PL"], [777, "Sevilla", "Betis", "PD"]], "only upcoming (SCHEDULED/TIMED) matches");
const rp = await call("/api/admin/fixtures?mode=replay&season=2024&round=10");
assert.equal(rp.matches.length, 3, "replay mode keeps finished matches too");
assert.equal((await call("/api/admin/fixtures?mode=replay&season=2024&round=0")).error, "bad_round");
env.FDO_FAIL = true;
const bad = await call("/api/admin/fixtures?from=2026-11-29&to=2026-12-03");
assert.equal(bad.error, "plan_restricted"); assert.match(bad.detail, /الخطة المجانية/);
delete env.FDO_FAIL;
const er = await call("/api/admin/round", { body: { tier: "free", title: "auto", lock_at: lock, matches: [{ home: "Barcelona", away: "Real Madrid", kickoff: lock, ext_id: 501 }, { home: "X", away: "Y", kickoff: lock, ext_id: 502 }] } });
const fr = await call("/api/admin/results?round_id=" + er.round_id);
assert.deepEqual(fr.results.map((x) => `${x.hg},${x.ag}`).sort(), ["3,1", "null,null"], "finished match gets score, pending stays empty");
assert.equal((await call("/api/admin/fixtures?from=2026-11-29&to=2026-12-03", { user: "2" })).s, 403);

// not found / assets
assert.equal((await call("/api/nope")).s, 404);
assert.equal(await (await worker.fetch(new Request("https://x/"), env)).text(), "asset");
console.log("ALL API TESTS PASSED");
