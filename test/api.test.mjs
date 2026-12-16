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
// TG_PUSH="0": the tests never call api.telegram.org to deliver a notification
const env = { DB, ASSETS: { fetch: async () => new Response("asset") }, TELEGRAM_BOT_TOKEN: "123:TEST", DEV_AUTH: "1", ADMIN_IDS: "1", TG_PUSH: "0" };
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

// standalone app: signed device session reads the same database
const callTok = async (path, token, body) => {
  const r = await worker.fetch(new Request("https://x" + path, { method: body ? "POST" : "GET", headers: { "X-Session-Token": token, "Content-Type": "application/json" }, body: body && JSON.stringify(body) }), env);
  return { s: r.status, ...(await r.json().catch(() => ({}))) };
};
const dev = await call("/api/auth/device", { body: {} });
assert.equal(dev.ok, true, "device session created");
assert.match(dev.id, /^web:/, "device id is a web account");
assert.equal((await callTok("/api/me", dev.token)).s, 200, "device token authenticates");
assert.equal((await call("/api/auth/device", { body: { token: dev.token } })).id, dev.id, "token resumes the same account");
assert.equal((await callTok("/api/me", dev.token.slice(0, -1) + (dev.token.endsWith("0") ? "1" : "0"))).s, 401, "tampered device token rejected");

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
assert.equal((await call("/api/predict", { user: "2", body: { match_id: a, wdl: "1", btts: "y", combo: "1Y" } })).ok, true, "combo save drops normal options");
const comboPick = () => call("/api/round?tier=free", { user: "2" }).then((r) => r.matches.find((m) => m.id === a).pick);
assert.deepEqual((await comboPick()), { wdl: null, btts: null, cor: null, car: null, dc: null, combo: "1Y", ex: null, boost: false, points: null }, "combo locks wdl/btts");
assert.equal((await call("/api/predict", { user: "2", body: { match_id: a, wdl: "1" } })).ok, true, "normal pick drops combo");
assert.equal((await comboPick()).combo, null, "normal pick clears combo");
assert.equal((await call("/api/predict", { user: "2", body: { match_id: a, combo: "1Y" } })).ok, true, "combo restored");
assert.equal((await comboPick()).wdl, null, "combo still clears normal options");
// a saved pick stays editable until the round locks (the UI shows "تقدر تعدّله قبل الإقفال")
assert.equal((await call("/api/predict", { user: "2", body: { match_id: a, wdl: "1", btts: "y", combo: "1Y" } })).ok, true, "re-saving a pick is allowed before lock");
assert.equal((await call("/api/predict", { user: "2", body: { match_id: b, combo: "1Y" } })).ok, true, "combo alone is a valid free pick");
assert.equal((await call("/api/predict", { user: "2", body: { match_id: b, combo: "9Y" } })).error, "bad_pick", "unknown combo rejected");
assert.equal((await call("/api/predict", { user: "2", body: { match_id: b, combo: "2N" } })).ok, true, "combo with BTTS-no is a valid pick");
assert.equal((await call("/api/predict", { user: "2", body: { match_id: b, combo: "1Y" } })).ok, true, "combo can go back to BTTS-yes");
assert.equal((await call("/api/predict", { user: "3", body: { match_id: c, combo: "XN" } })).ok, true, "draw + BTTS-no accepted");
assert.equal((await call("/api/predict", { user: "2", body: { match_id: b, cor: "o" } })).error, "pro_only");
assert.equal((await call("/api/predict", { user: "2", body: { match_id: b, wdl: "X", boost: true } })).error, "pro_only");
assert.equal((await call("/api/total", { user: "2", body: { round_id: R.round.id, guess: 9 } })).ok, true);
assert.equal((await call("/api/total", { user: "2", body: { round_id: R.round.id, guess: 9 } })).ok, true, "total guess is editable before lock");
await call("/api/predict", { user: "3", body: { match_id: a, wdl: "2", btts: "n" } });
await call("/api/total", { user: "3", body: { round_id: R.round.id, guess: 10 } });
await call("/api/total", { user: "4", body: { round_id: R.round.id, guess: 5 } });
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
assert.equal(pts["سلطان"], 4, "user2: combo-only correct is worth 4");
assert.equal(pts["الصقر"], 2 + 3, "user4: wdl 2 + exact total 3");
assert.equal(pts["نجم"], 4, "user3: draw + BTTS-no combo on a 0-0 is worth 4");
assert.equal(rk.rows[0].name, "الصقر");
assert.deepEqual((await call("/api/me", { user: "4" })).frames, ["free_blue"], "first achievement XP reaches level 2 -> free_blue; gold needs two 1st places, not one round");
assert.equal((await call("/api/predict", { user: "3", body: { match_id: b, wdl: "1" } })).error, "round_locked", "settled round closed");

// hall of champions: every settled round keeps its top three
const ch = await call("/api/champions?limit=5", { user: "2" });
assert.equal(ch.rounds.length, 1, "only settled rounds are listed");
assert.deepEqual(ch.rounds[0].top.map((x) => x.name), ["الصقر", "سلطان", "نجم"], "champions ordered by round points");
assert.deepEqual(ch.rounds[0].top.map((x) => x.points), [5, 4, 4]);
assert.equal(ch.rounds[0].total_goals, 5, "the champion card carries the round total");
assert.equal(ch.rounds[0].players, 3);
assert.deepEqual(ch.rounds[0].prizes, [300, 188, 113], "3 participants -> 750 pool split 40/25/15");
assert.equal(ch.rounds[0].top[0].me, false);
assert.equal((await call("/api/champions", { user: "4" })).rounds[0].top[0].me, true, "the viewer's own name is flagged");

// prize claims: only the top three of a settled round, once each
assert.equal((await call("/api/claims/request", { user: "4", body: { round_id: rd.round_id + 9999 } })).error, "round_not_found");
assert.equal((await call("/api/claims/request", { user: "1", body: { round_id: rd.round_id } })).error, "not_top3", "a player outside the top three cannot claim");
assert.equal((await call("/api/claims/request", { user: "4", body: { round_id: rd.round_id } })).error, "bad_wallet", "no wallet, no claim");
assert.equal((await call("/api/claims/request", { user: "4", body: { round_id: rd.round_id, wallet: "paypal", wallet_no: "123456", holder: "سامر" } })).error, "bad_wallet");
assert.equal((await call("/api/claims/request", { user: "4", body: { round_id: rd.round_id, wallet: "sham", wallet_no: "123", holder: "سامر" } })).error, "bad_wallet_no");
assert.equal((await call("/api/claims/request", { user: "4", body: { round_id: rd.round_id, wallet: "sham", wallet_no: "0930123456" } })).error, "bad_holder");
const cl = await call("/api/claims/request", { user: "4", body: { round_id: rd.round_id, wallet: "syriatel", wallet_no: "0930 123 456", holder: "سامر" } });
assert.equal(cl.ok, true); assert.equal(cl.claim.rank, 1);
assert.deepEqual([cl.claim.wallet, cl.claim.wallet_no, cl.claim.holder], ["syriatel", "0930123456", "سامر"], "the wallet reaches the owner clean");
assert.equal(cl.claim.prize, "🥇 اشتراك VIP إضافي + ٢٥٠ ليرة سورية", "the claim carries the FREE prize text");
assert.equal((await call("/api/claims/request", { user: "4", body: { round_id: rd.round_id } })).already, true, "one claim per player per round");
const mineC = await call("/api/claims", { user: "4" });
assert.equal(mineC.claims.length, 1); assert.equal(mineC.claims[0].status, "open");
assert.equal(mineC.claims[0].wallet_no, "0930123456", "the player sees the wallet he sent");
assert.equal(mineC.claims[0].title, "الجولة 1", "the claim shows its round");
assert.equal((await call("/api/claims", { user: "2" })).claims.length, 0);
const ac = await call("/api/admin/claims");
assert.equal(ac.claims.length, 1); assert.equal(ac.claims[0].name, "الصقر");
assert.deepEqual([ac.claims[0].wallet, ac.claims[0].wallet_no, ac.claims[0].holder], ["syriatel", "0930123456", "سامر"], "the admin list shows where to send the money");
assert.equal((await call("/api/admin/claims", { user: "2" })).s, 403, "players never see other claims");
assert.equal((await call("/api/admin/claims", { body: { id: ac.claims[0].id } })).ok, true);
assert.equal((await call("/api/claims", { user: "4" })).claims[0].status, "done", "the owner marks the prize as delivered");
const n4 = await call("/api/notifications", { user: "4" });
assert.ok(n4.unread >= 2, "claim sent + prize delivered both ring the bell");
assert.equal((await call("/api/notifications", { user: "4" })).items[0].title, "تم تسليم جائزتك 🎉");

// admin lists
const ar = await call("/api/admin/rounds");
assert.equal(ar.rounds.length, 3); assert.equal(ar.rounds.find((r) => r.id === rd.round_id).players, 3);
assert.equal((await call("/api/admin/rounds", { user: "2" })).s, 403);
assert.equal((await call("/api/admin/players?q=%D8%B3%D9%84")).players[0].name, "سلطان");
assert.equal((await call("/api/admin/round/delete", { body: { round_id: rd.round_id } })).error, "has_picks");
const empty = await call("/api/admin/round", { body: { tier: "free", title: "x", lock_at: lock, matches: ms } });
assert.equal((await call("/api/admin/round/delete", { body: { round_id: empty.round_id } })).ok, true);

// the whole round closes together: 30 minutes before the FIRST kickoff
const sl = await call("/api/admin/round", { body: { tier: "free", title: "إقفال الجولة", lock_at: lock, matches: [
  { home: "AAA", away: "BBB", kickoff: t0 + 7200 },
  { home: "CCC", away: "DDD", kickoff: t0 + 600 },
] } });
const svRound = await call("/api/round?tier=free&id=" + sl.round_id, { user: "2" });
const early = svRound.matches.find((m) => m.kickoff === t0 + 600), late = svRound.matches.find((m) => m.kickoff === t0 + 7200);
assert.equal(svRound.round.lock_at, t0 + 600 - 1800, "the round closes 30 minutes before its first kickoff");
assert.equal(early.locked, true, "a match closes 30 minutes before kickoff");
assert.equal(late.locked, false, "a later match stays open");
assert.equal(early.closes_at, t0 + 600 - 1800, "close time is kickoff - 30 minutes");
assert.equal(late.closes_at, t0 + 7200 - 1800);
assert.equal((await call("/api/predict", { user: "2", body: { match_id: late.id, wdl: "1" } })).ok, true, "later match still accepts picks");
assert.equal(svRound.round.ends_at, t0 + 7200 + 7200, "round ends two hours after the last kickoff");
// a round whose first match is still ahead stays open for every match
const so = await call("/api/admin/round", { body: { tier: "free", title: "مفتوحة", lock_at: t0 + 100000, matches: [
  { home: "EEE", away: "FFF", kickoff: t0 + 10800 },
  { home: "GGG", away: "HHH", kickoff: t0 + 14400 },
] } });
const sov = await call("/api/round?tier=free&id=" + so.round_id, { user: "2" });
const o1 = sov.matches.find((m) => m.kickoff === t0 + 10800), o2 = sov.matches.find((m) => m.kickoff === t0 + 14400);
assert.equal(sov.round.lock_at, t0 + 10800 - 1800);
assert.equal(o1.locked, false); assert.equal(o2.locked, false);
assert.equal((await call("/api/predict", { user: "2", body: { match_id: o2.id, wdl: "1" } })).ok, true, "a later match is open while the round is open");

// prize pool: 250 SYP per participant, 40/25/15% to the top three
const prRank = await call("/api/ranking?tier=pro", { user: "5" });
assert.equal(prRank.players, 1, "participants are counted from real picks");
assert.equal(prRank.entry_fee, 250);
assert.equal(prRank.pool, 250, "pool = participants * 250");
assert.deepEqual(prRank.prizes, [100, 63, 38], "40/25/15% of the pool");
assert.equal(prRank.rows[0].me, true);


// ---------- real fixtures provider (Highlightly, mocked) ----------
const realFetch = globalThis.fetch;
env.HIGHLIGHTLY_KEY = "HL_KEY";
const CMID = 900001, HOME_ID = 7001, AWAY_ID = 7002;
const squad = (side, teamId) => {
  const pos = ["Goalkeeper", "Defender", "Defender", "Defender", "Defender", "Defender", "Midfielder", "Midfielder", "Midfielder", "Midfielder", "Forward", "Forward", "Forward", "Forward"];
  return pos.map((p, i) => ({ id: teamId * 100 + i, name: `${side} player ${i + 1}`, position: p, shirtNumber: i + 1, logo: `https://img/${side}${i}.png` }));
};
const HOME_SQ = squad("home", HOME_ID), AWAY_SQ = squad("away", AWAY_ID);
const cmatch = {
  id: CMID, round: "Regular Season", date: new Date(Date.now() + 3600e3).toISOString(),
  league: { id: 133, season: 2026, name: "Premier League", logo: "https://img/league.png" },
  homeTeam: { id: HOME_ID, name: "Home FC", logo: "https://img/home.png" },
  awayTeam: { id: AWAY_ID, name: "Away FC", logo: "https://img/away.png" },
  state: { description: "Not started", score: { current: null } },
};
globalThis.fetch = async (u, o) => {
  const url = new URL(String(u));
  assert.equal(url.origin, "https://soccer.highlightly.net", "only the football provider is called");
  assert.equal(o.headers["x-rapidapi-key"], "HL_KEY");
  const p = url.pathname;
  if (p === "/matches") return new Response(JSON.stringify({ data: [cmatch], pagination: {} }), { status: 200 });
  if (p === `/matches/${CMID}`) return new Response(JSON.stringify({ data: { ...cmatch, state: { description: "Finished", score: { current: "2 - 1" } } } }), { status: 200 });
  if (p === `/lineups/${CMID}`) {
    const empty = { id: HOME_ID, name: "Home FC", logo: "https://img/home.png", formation: "", initialLineup: [], substitutes: [] };
    return new Response(JSON.stringify({ homeTeam: empty, awayTeam: { ...empty, id: AWAY_ID } }), { status: 200 });
  }
  if (p === "/last-five-games") {
    const teamId = Number(url.searchParams.get("teamId"));
    return new Response(JSON.stringify([{
      id: 880000 + teamId, round: "Regular Season - 10", date: new Date(Date.now() - 5 * 86400e3).toISOString(),
      league: { id: 133, season: 2026, name: "Premier League", logo: "https://img/league.png" },
      homeTeam: { id: HOME_ID, name: "Home FC", logo: "https://img/home.png" },
      awayTeam: { id: AWAY_ID, name: "Away FC", logo: "https://img/away.png" },
      state: { description: "Finished", clock: 90, score: { current: "1 - 0" } },
    }]), { status: 200 });
  }
  if (p.startsWith("/lineups/887")) {
    const team = (id, name, logo, list) => {
      const rows = [
        list.filter((x) => x.position === "Goalkeeper").slice(0, 1),
        list.filter((x) => x.position === "Defender").slice(0, 4),
        list.filter((x) => x.position === "Midfielder").slice(0, 3),
        list.filter((x) => x.position === "Forward").slice(0, 3),
      ];
      const starters = new Set(rows.flat().map((x) => x.id));
      return { id, name, logo, formation: "4-3-3", initialLineup: rows, substitutes: list.filter((x) => !starters.has(x.id)) };
    };
    return new Response(JSON.stringify({
      homeTeam: team(HOME_ID, "Home FC", "https://img/home.png", HOME_SQ),
      awayTeam: team(AWAY_ID, "Away FC", "https://img/away.png", AWAY_SQ),
    }), { status: 200 });
  }
  if (p === `/box-score/${CMID}`) {
    const mk = (list, ratingOf) => list.map((x) => ({
      id: x.id, name: x.name, position: x.position, shirtNumber: x.shirtNumber, logo: x.logo,
      matchRating: ratingOf(x), isSubstitute: false, minutesPlayed: 90,
      statistics: [{ goalsScored: 0, assists: 0, cardsYellow: 0, cardsRed: 0 }],
    }));
    return new Response(JSON.stringify([
      { team: { id: HOME_ID, name: "Home FC" }, players: mk(HOME_SQ, (x) => (x.name === "home player 2" ? null : x.position === "Forward" ? 9 : x.name === "home player 6" ? 7 : 8)) },
      { team: { id: AWAY_ID, name: "Away FC" }, players: mk(AWAY_SQ, (x) => (x.position === "Forward" ? 9 : 8)) },
    ]), { status: 200 });
  }
  throw new Error("unexpected provider path " + p);
};

const hopts = await call("/api/challenge/options", { user: "2" });
assert.equal(hopts.provider, true);
const hcm = hopts.matches.find((m) => m.id === CMID);
assert.ok(hcm && hcm.src === "cmatch", "real fixture listed");
assert.equal(hcm.home, "Home FC");
const hch = await call("/api/challenge/create", { user: "2", body: { match_id: CMID, src: "cmatch" } });
assert.equal(hch.ok, true);
const hjoin = await call("/api/challenge/join", { user: "4", body: { code: hch.code } });
assert.equal(hjoin.challenge.status, "drafting");
assert.equal(hjoin.lineups.home.filter((p) => p.starter).length, 11, "predicted XI for the home team");
assert.equal(hjoin.lineups.away.filter((p) => p.starter).length, 11, "predicted XI for the away team");
assert.equal(hjoin.challenge.match.predicted, true, "lineup marked as predicted");
assert.ok(hjoin.lineups.home[0].photo, "player photo carried from the provider");
const hpicks = (u, id) => call("/api/challenge/pick", { user: u, body: { challenge_id: hch.id, player_id: id } });
const hstate = async () => (await call("/api/challenge/state?id=" + hch.id, { user: "2" })).challenge;
const CHPOS = ["GK", "DEF", "DEF", "DEF", "DEF", "MID", "MID", "MID", "FWD", "FWD", "FWD"];
const taken = new Set();
for (let i = 0; i < 22; i++) {
  const full = await call("/api/challenge/state?id=" + hch.id, { user: "2" });
  const s2 = full.challenge;
  if (s2.me.count >= 11 && s2.opp.count >= 11) break;
  const u = s2.turn === "a" ? "2" : "4";
  const need = CHPOS[s2.turn === "a" ? s2.me.count : s2.opp.count];
  const next = [...full.lineups.home, ...full.lineups.away].find((x) => x.starter && x.position === need && !taken.has(x.player_id));
  assert.ok(next, "a free " + need + " is available");
  taken.add(next.player_id);
  const rr = await hpicks(u, next.player_id);
  assert.equal(rr.ok, true, "provider draft pick " + next.player_id + " -> " + JSON.stringify(rr).slice(0,120));
}
const hfull = await hstate();
assert.equal(hfull.me.count, 11); assert.equal(hfull.opp.count, 11);
const hA = hfull.me.picks.map((p) => p.player_id), hB = hfull.opp.picks.map((p) => p.player_id);
const hNulled = hA[1]; // a defender of the home team
assert.equal((await call("/api/challenge/captain", { user: "2", body: { challenge_id: hch.id, player_id: hA[0] } })).ok, true);
assert.equal((await call("/api/challenge/captain", { user: "4", body: { challenge_id: hch.id, player_id: hB[8] } })).ok, true);
await call("/api/challenge/lock", { user: "2", body: { challenge_id: hch.id } });
assert.equal((await call("/api/challenge/lock", { user: "4", body: { challenge_id: hch.id } })).challenge.status, "locked");
sql.prepare("UPDATE z_cmatches SET kickoff=? WHERE id=?").run(t0 - 120, CMID);
assert.equal((await call("/api/admin/sync", { user: "2", body: {} })).s, 403, "sync is admin only");
const hs = await call("/api/admin/sync", { body: {} });
assert.equal(hs.ok, true);
const hres = (await call("/api/challenge/state?id=" + hch.id, { user: "2" })).challenge;
assert.equal(hres.status, "settled", "settled from the provider ratings");
assert.equal(hres.result.mine, 98, "A: the missing defender is replaced by a 7, forwards 9, the 8 captain counted twice");
assert.equal(hres.result.opp, 100, "B: forwards 9, the 9 captain counted twice");
assert.equal(hres.result.winner, "b");
assert.equal(hres.me.picks[1].rating, 7, "the missing defender is replaced by the substitute in his position");
assert.ok(hres.me.picks[0].photo, "rating sync keeps the player photo");
delete env.HIGHLIGHTLY_KEY;
globalThis.fetch = realFetch;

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
const erView = await call("/api/round?tier=free&id=" + er.round_id, { user: "2" });
const m501 = erView.matches.find((m) => m.home === "Barcelona");
const mPending = erView.matches.find((m) => m.home === "X");
assert.equal((await call("/api/predict", { user: "2", body: { match_id: m501.id, wdl: "1" } })).ok, true);
const fr = await call("/api/admin/results?round_id=" + er.round_id);
assert.deepEqual(fr.results.map((x) => `${x.hg},${x.ag}`).sort(), ["3,1", "null,null"], "finished match gets score, pending stays empty");
const erAfter = await call("/api/round?tier=free&id=" + er.round_id, { user: "2" });
const mAfter = erAfter.matches.find((m) => m.id === m501.id);
assert.deepEqual(mAfter.result, { hg: 3, ag: 1, corners: null, cards: null, scored: true }, "the finished match shows its result right away");
assert.equal(mAfter.pick.points, 2, "the pick is scored as soon as its match ends");
assert.equal(erAfter.round.status, "open", "one finished match does not settle the whole round");
const erRk = await call("/api/ranking?tier=free&id=" + er.round_id, { user: "2" });
assert.equal(erRk.rows.find((x) => x.rank === 1).points, 2, "the ranking counts a finished match before the round ends");
const partial = await call("/api/admin/settle", { body: { round_id: er.round_id, results: [] } });
assert.deepEqual([partial.settled, partial.pending], [false, 1], "saving partial results does not wait for the whole round");
assert.equal((await call("/api/total", { user: "2", body: { round_id: er.round_id, guess: 5 } })).ok, true, "total guess saved before the round's last result");
const one = await call("/api/admin/result", { body: { match_id: mPending.id, hg: 0, ag: 0 } });
assert.deepEqual([one.ok, one.pending], [true, 0], "a match with no provider id is saved and scored on its own");
assert.equal(one.settled, true, "the last result settles the round by itself");
assert.equal(one.total_goals, 4, "total goals computed when the last result arrives");
const erDone = await call("/api/round?tier=free&id=" + er.round_id, { user: "2" });
assert.equal(erDone.round.status, "settled", "the round is settled without the settle button");
assert.equal(erDone.matches.find((m) => m.id === mPending.id).result.hg, 0);
assert.equal((await call("/api/ranking?tier=free&id=" + er.round_id, { user: "2" })).rows.find((x) => x.rank === 1).points, 4, "ranking counts the pick (2) plus the total-goals bonus (2)");
assert.equal((await call("/api/admin/fixtures?from=2026-11-29&to=2026-12-03", { user: "2" })).s, 403);

// automatic results: the scheduled sync scores a finished match without any admin click
const ar2 = await call("/api/admin/round", { body: { tier: "free", title: "auto", lock_at: lock, matches: [{ home: "Barcelona", away: "Real Madrid", kickoff: t0 + 7200, ext_id: 501 }] } });
const av0 = await call("/api/round?tier=free&id=" + ar2.round_id, { user: "2" });
assert.equal(av0.matches[0].result, null, "no result before the sync runs");
await call("/api/predict", { user: "2", body: { match_id: av0.matches[0].id, wdl: "1" } });
// the match has now been played: the scheduled sync must find and score it
sql.prepare("UPDATE z_matches SET kickoff=? WHERE round_id=?").run(t0 - 7200, ar2.round_id);
await worker.scheduled({}, env, { waitUntil: () => {} });
const av1 = await call("/api/round?tier=free&id=" + ar2.round_id, { user: "2" });
assert.deepEqual(av1.matches[0].result, { hg: 3, ag: 1, corners: null, cards: null, scored: true }, "the sync saved the provider score");
assert.equal(av1.matches[0].pick.points, 2, "the pick is scored as soon as the match finishes");
assert.equal(av1.round.status, "settled", "the round settles itself once no result is missing");
assert.equal(av1.round.total_goals, 4);
assert.equal((await call("/api/ranking?tier=free&id=" + ar2.round_id, { user: "2" })).rows.find((x) => x.rank === 1).points, 2, "the ranking shows the points before the admin settles anything");
// settling is idempotent: a settled round is refused and a re-run adds nothing twice
const beforeDup = (await call("/api/ranking?tier=free&id=" + ar2.round_id, { user: "2" })).rows.find((x) => x.rank === 1).points;
assert.equal((await call("/api/admin/settle", { body: { round_id: ar2.round_id, results: [] } })).error, "already_settled", "a settled round is not settled again");
assert.equal((await call("/api/admin/result", { body: { match_id: av0.matches[0].id, hg: 3, ag: 1 } })).error, "already_settled", "a result cannot be re-scored after settlement");
await worker.scheduled({}, env, { waitUntil: () => {} });
const afterDup = (await call("/api/ranking?tier=free&id=" + ar2.round_id, { user: "2" })).rows.find((x) => x.rank === 1).points;
assert.equal(afterDup, beforeDup, "re-running the sync never adds points twice");

// ---------- friend challenge ----------
const ck = Math.floor(Date.now() / 1000) + 6 * 3600;
const crd = await call("/api/admin/round", { body: { tier: "free", title: "تحدي", lock_at: ck, matches: [{ home: "HOM", away: "AWY", kickoff: ck }] } });
const cr = await call("/api/round?tier=free", { user: "2" });
assert.equal(cr.round.id, crd.round_id);
const CM = cr.matches[0].id;
const POS = ["GK", "DEF", "DEF", "DEF", "DEF", "MID", "MID", "MID", "FWD", "FWD", "FWD"];
const mkLine = (team, rating) => POS.map((p, i) => ({ id: `${team}_${i}`, name: `${team} ${i + 1}`, position: p, shirt: i + 1, starter: 1, rating }));
const mkBench = (team, rating) => [
  { id: `${team}_b1`, name: `${team} b1`, position: "DEF", shirt: 12, starter: 0, rating },
  { id: `${team}_b2`, name: `${team} b2`, position: "GK", shirt: 13, starter: 0, rating },
];
for (const team of ["home", "away"]) assert.equal((await call("/api/admin/lineup", { body: { match_id: CM, team, players: [...mkLine(team), ...mkBench(team)] } })).ok, true, "lineup " + team);
assert.equal((await call("/api/admin/lineup", { body: { match_id: CM, team: "home", players: [{ id: "x1", name: "x", position: "GK" }] } })).error, "need_eleven_starters");
assert.equal((await call("/api/admin/lineup", { user: "2", body: { match_id: CM, team: "home", players: mkLine("home") } })).s, 403);
const opt = await call("/api/challenge/options", { user: "2" });
assert.ok(opt.matches.some((m) => m.id === CM && m.lineups_ready), "lineups ready in options");

const c1 = await call("/api/challenge/create", { user: "2", body: { match_id: CM } });
assert.equal(c1.ok, true);
assert.match(c1.code, /^[A-Z2-9]{6}$/);
assert.equal((await call("/api/challenge/create", { user: "9", body: { match_id: CM } })).error, "profile_required");
assert.equal((await call("/api/challenge/join", { user: "2", body: { code: c1.code } })).error, "own_challenge");
const j1 = await call("/api/challenge/join", { user: "4", body: { code: c1.code } });
assert.equal(j1.challenge.status, "drafting");
assert.equal(j1.challenge.turn, "a", "creator picks first");
assert.equal(j1.challenge.next_position, "GK", "goalkeeper first");
assert.equal((await call("/api/challenge/join", { user: "3", body: { code: c1.code } })).error, "challenge_full");
assert.equal((await call("/api/challenge/state?code=" + c1.code, { user: "3" })).s, 403, "outsiders cannot read a challenge");

// turn order, mandatory positions, one player per challenge
const pk = (u, id) => call("/api/challenge/pick", { user: u, body: { challenge_id: c1.id, player_id: id } });
assert.equal((await pk("4", "home_0")).error, "not_your_turn");
assert.equal((await pk("2", "home_2")).error, "wrong_position", "a defender cannot be the first pick");
assert.equal((await pk("2", "home_0")).ok, true, "A takes the home keeper");
assert.equal((await pk("4", "home_0")).error, "player_taken");
assert.equal((await pk("4", "away_0")).ok, true, "B takes the away keeper");
assert.equal((await pk("2", "home_2")).ok, true);
assert.equal((await pk("4", "home_2")).error, "player_taken", "a player picked by one side is closed to both");
assert.equal((await pk("4", "away_3")).ok, true);

// 10 seconds: the server picks at random for whoever is on the clock
const before = (await call("/api/challenge/state?id=" + c1.id, { user: "2" })).challenge;
sql.prepare("UPDATE z_challenges SET turn_started_at=? WHERE id=?").run(t0 - 60, c1.id);
const after = (await call("/api/challenge/state?id=" + c1.id, { user: "2" })).challenge;
assert.equal(after.me.count + after.opp.count, before.me.count + before.opp.count + 1, "one automatic pick after the deadline");
const autoPick = [...after.me.picks, ...after.opp.picks].find((p) => p.auto);
assert.ok(autoPick, "the automatic pick is flagged");

// finish the draft, 11 each
const pool = [...mkLine("home"), ...mkLine("away")];
for (let i = 0; i < 30; i++) {
  const s = (await call("/api/challenge/state?id=" + c1.id, { user: "2" })).challenge;
  if (s.me.count >= 11 && s.opp.count >= 11) break;
  const u = s.turn === "a" ? "2" : "4";
  const need = POS[s.turn === "a" ? s.me.count : s.opp.count];
  const takenIds = new Set((await call("/api/challenge/state?id=" + c1.id, { user: "2" })).taken.map((x) => x.player_id));
  const next = pool.find((p) => p.position === need && !takenIds.has(p.id));
  assert.equal((await pk(u, next.id)).ok, true, "draft pick " + next.id);
}
const full = (await call("/api/challenge/state?id=" + c1.id, { user: "2" })).challenge;
assert.equal(full.me.count, 11);
assert.equal(full.opp.count, 11);
assert.equal(full.ready_for_captain, true);
assert.equal((await pk("2", "home_0")).error, "already_complete");

// captain + lock
const aPicks = full.me.picks.map((p) => p.player_id);
const bPicks = full.opp.picks.map((p) => p.player_id);
const bCap = bPicks[8];
const nulled = aPicks.find((id) => id !== aPicks[0] && pool.find((p) => p.id === id).position === "DEF");
const nulledTeam = nulled.split("_")[0];
assert.equal((await call("/api/challenge/captain", { user: "2", body: { challenge_id: c1.id, player_id: "not_in_squad" } })).error, "not_in_squad");
assert.equal((await call("/api/challenge/captain", { user: "2", body: { challenge_id: c1.id, player_id: aPicks[0] } })).ok, true);
assert.equal((await call("/api/challenge/captain", { user: "4", body: { challenge_id: c1.id, player_id: bCap } })).ok, true);
// ratings: starters 6, B captain 7, A's nulled defender replaced by a rated bench player (6.5)
for (const team of ["home", "away"]) {
  const line = mkLine(team, 6).map((p) => (p.id === bCap ? { ...p, rating: 7 } : p.id === nulled ? { ...p, rating: null } : p));
  const b = mkBench(team, 6.5).map((p) => (team === nulledTeam && p.id === `${team}_b1` ? { ...p, sub_for: nulled, rating: 6.5 } : p));
  await call("/api/admin/lineup", { body: { match_id: CM, team, players: [...line, ...b] } });
}
await call("/api/admin/settle", { body: { round_id: crd.round_id, results: [{ match_id: CM, hg: 2, ag: 1 }] } });
assert.equal((await call("/api/challenge/lock", { user: "2", body: { challenge_id: c1.id } })).ok, true);
const lk = await call("/api/challenge/lock", { user: "4", body: { challenge_id: c1.id } });
assert.equal(lk.challenge.status, "settled");
const aView = (await call("/api/challenge/state?id=" + c1.id, { user: "2" })).challenge.result;
assert.equal(lk.challenge.result.mine, 74, "B: ten 6s + a 7 captain counted twice");
assert.equal(lk.challenge.result.outcome, "win");
assert.equal(aView.mine, 72.5, "A: ten 6s + a 6.5 substitute + the 6 captain counted twice");
assert.equal(aView.opp, 74);
assert.equal(aView.winner, "b");
assert.equal(aView.outcome, "loss");
assert.equal(aView.mine + aView.opp, 146.5);
assert.equal((await call("/api/challenge/captain", { user: "2", body: { challenge_id: c1.id, player_id: aPicks[0] } })).error, "challenge_closed");
assert.equal((await call("/api/ranking?tier=free&id=" + crd.round_id, { user: "2" })).rows.length, 0, "a challenge never enters the weekly ranking");

// cancellation: nobody joined before kickoff / still no XI (not even predicted) right before it
const ck2 = Math.floor(Date.now() / 1000) + 5 * 3600;
await call("/api/admin/round", { body: { tier: "free", title: "بلا تشكيلة", lock_at: ck2, matches: [{ home: "NOH", away: "NOA", kickoff: ck2 }] } });
const nm = (await call("/api/round?tier=free", { user: "2" })).matches[0].id;
// a room needs lineups: without them the draft cannot start, so create refuses it
assert.equal((await call("/api/challenge/create", { user: "2", body: { match_id: nm } })).error, "lineups_unavailable");
const postNM = async () => { for (const team of ["home", "away"]) assert.equal((await call("/api/admin/lineup", { body: { match_id: nm, team, players: mkLine(team) } })).ok, true, "lineup " + team); };
const clearNM = () => sql.prepare("DELETE FROM z_match_lineups WHERE match_id=?").run(nm);
await postNM();
const c2 = await call("/api/challenge/create", { user: "2", body: { match_id: nm } });
assert.equal(c2.ok, true, "create works when lineups are ready");
sql.prepare("UPDATE z_challenges SET kickoff=? WHERE id=?").run(t0 - 5, c2.id);
assert.equal((await call("/api/challenge/state?id=" + c2.id, { user: "2" })).challenge.cancel_reason, "no_opponent");
const c3 = await call("/api/challenge/create", { user: "2", body: { match_id: nm } });
await call("/api/challenge/join", { user: "4", body: { code: c3.code } });
clearNM(); // the lineups disappear before the draft can finish
sql.prepare("UPDATE z_challenges SET kickoff=?, lineup_deadline=? WHERE id=?").run(t0 + 600, t0 - 5, c3.id);
assert.equal((await call("/api/challenge/state?id=" + c3.id, { user: "4" })).challenge.cancel_reason, "no_lineup");
assert.equal((await call("/api/challenge/create", { user: "2", body: { match_id: nm + 999 } })).error, "match_not_found");
// a waiting room whose match lost its lineups can no longer be joined
const c5 = await call("/api/challenge/create", { user: "2", body: { match_id: nm } });
assert.equal(c5.error, "lineups_unavailable", "still no lineups");
await postNM();
const c5b = await call("/api/challenge/create", { user: "2", body: { match_id: nm } });
assert.equal(c5b.ok, true);
clearNM();
assert.equal((await call("/api/challenge/join", { user: "4", body: { code: c5b.code } })).error, "lineups_unavailable");
await postNM();
// cancellation: the draft was still open at kickoff
const c4 = await call("/api/challenge/create", { user: "2", body: { match_id: nm } });
await call("/api/challenge/join", { user: "4", body: { code: c4.code } });
sql.prepare("UPDATE z_challenges SET kickoff=? WHERE id=?").run(t0 - 5, c4.id);
assert.equal((await call("/api/challenge/state?id=" + c4.id, { user: "4" })).challenge.cancel_reason, "match_started");
const lst = (await call("/api/challenge/list", { user: "2" })).challenges;
assert.ok(lst.length >= 4);
assert.equal(lst[0].home, "NOH", "the list carries the match names");

// a real lineup is not always 4-3-3: when the asked position runs out, any starter is allowed
const ck3 = Math.floor(Date.now() / 1000) + 5 * 3600;
const frd = await call("/api/admin/round", { body: { tier: "free", title: "مرن", lock_at: ck3, matches: [{ home: "FLX", away: "FLY", kickoff: ck3 }] } });
const fm = (await call("/api/round?tier=free&id=" + frd.round_id, { user: "2" })).matches[0].id;
const pos343 = ["GK", "DEF", "DEF", "DEF", "MID", "MID", "MID", "MID", "FWD", "FWD", "FWD"];
for (const team of ["home", "away"]) {
  const players = pos343.map((p, i) => ({ id: `${team}f_${i}`, name: `${team} f${i + 1}`, position: p, shirt: i + 1, starter: 1 }));
  assert.equal((await call("/api/admin/lineup", { body: { match_id: fm, team, players } })).ok, true, "flex lineup " + team);
}
const f1 = await call("/api/challenge/create", { user: "2", body: { match_id: fm } });
const fj = await call("/api/challenge/join", { user: "4", body: { code: f1.code } });
assert.equal(fj.challenge.status, "drafting");
let anyUsed = false;
for (let i = 0; i < 22; i++) {
  const u = i % 2 === 0 ? "2" : "4";
  const stFull = await call("/api/challenge/state?id=" + f1.id, { user: u });
  const need = stFull.challenge.next_position;
  const takenIds = new Set(stFull.taken.map((x) => x.player_id));
  const all = [...stFull.lineups.home, ...stFull.lineups.away].filter((p) => p.starter && !takenIds.has(p.player_id));
  const same = all.filter((p) => p.position === need);
  let target;
  if (same.length) {
    assert.notEqual(need, "ANY", "ANY only when the asked position is empty");
    target = same[0];
  } else {
    assert.equal(need, "ANY", "asked position ran out -> any starter");
    anyUsed = true;
    target = all[0];
  }
  const r = await call("/api/challenge/pick", { user: u, body: { challenge_id: f1.id, player_id: target.player_id } });
  assert.equal(r.ok, true, "flexible pick " + i + ": " + (r.error || ""));
}
assert.equal(anyUsed, true, "the 3-4-3 lineups ran out of defenders");
const fend = (await call("/api/challenge/state?id=" + f1.id, { user: "2" })).challenge;
assert.equal(fend.me.count, 11);
assert.equal(fend.opp.count, 11);
assert.equal(fend.status, "drafting");

// ---------- عدّاد الألقاب والإطار الذهبي (محسوبين، غير مخزّنين) ----------
await call("/api/consent", { user: "6", body: { version: "2026-11-v1" } });
assert.equal((await call("/api/profile", { user: "6", body: { name: "البطل" } })).ok, true, "title-counter player");
const KEY6 = encodeURIComponent("البطل");
const freshT = await call("/api/player?key=" + KEY6, { user: "2" });
assert.deepEqual(freshT.titles, { titles: 0, podiums: 0, played: 0 }, "a player with no rounds has zeros");
assert.equal(freshT.frame, null, "no round wins -> no golden frame");
assert.ok(!freshT.frames.includes("gold"), "gold stays locked below 3 titles");
assert.deepEqual((await call("/api/me", { user: "6" })).titles, { titles: 0, podiums: 0, played: 0 }, "/api/me exposes the counters too");

// an open (unsettled) round is never counted
const openRd = await call("/api/admin/round", { body: { tier: "free", title: "مفتوحة", lock_at: lock, matches: [{ home: "OPN", away: "OPA", kickoff: lock }] } });
const openView = await call("/api/round?tier=free&id=" + openRd.round_id, { user: "6" });
assert.equal((await call("/api/predict", { user: "6", body: { match_id: openView.matches[0].id, wdl: "1" } })).ok, true);
assert.deepEqual((await call("/api/player?key=" + KEY6, { user: "2" })).titles, { titles: 0, podiums: 0, played: 0 }, "an open round is not counted");

// settled rounds one by one: the golden frame opens on the third, not before
const winRound = async (title) => {
  const w = await call("/api/admin/round", { body: { tier: "free", title, lock_at: lock, matches: [{ home: "WIN", away: "LOS", kickoff: lock }] } });
  const v = await call("/api/round?tier=free&id=" + w.round_id, { user: "6" });
  const mid = v.matches[0].id;
  assert.equal((await call("/api/predict", { user: "6", body: { match_id: mid, wdl: "1" } })).ok, true);
  assert.equal((await call("/api/predict", { user: "2", body: { match_id: mid, wdl: "2" } })).ok, true);
  const s = await call("/api/admin/settle", { body: { round_id: w.round_id, results: [{ match_id: mid, hg: 2, ag: 0 }] } });
  assert.equal(s.settled, true, "round settled: " + title);
  return w.round_id;
};
const t2before = (await call("/api/me", { user: "2" })).titles;
await winRound("لقب 1"); await winRound("لقب 2");
const twoT = await call("/api/player?key=" + KEY6, { user: "6" });
assert.deepEqual(twoT.titles, { titles: 2, podiums: 2, played: 2 }, "two wins counted, the open round excluded");
assert.equal(twoT.frame, null, "two titles are not enough for the golden frame");
assert.ok(!twoT.frames.includes("gold"));
assert.equal((await call("/api/profile", { user: "6", body: { frame: "gold" } })).error, "frame_locked", "gold cannot be picked below 3 titles");
const r3 = await winRound("لقب 3");
const threeT = await call("/api/player?key=" + KEY6, { user: "6" });
assert.deepEqual(threeT.titles, { titles: 3, podiums: 3, played: 3 }, "three wins counted");
assert.ok(threeT.frames.includes("gold"), "the golden frame opens automatically at 3 titles");
assert.equal(threeT.frame, "gold", "and it shows on the card without being picked");
const meT = await call("/api/me", { user: "6" });
assert.ok(meT.frames.includes("gold"), "/api/me offers the golden frame");
assert.equal(meT.player.frame, "gold");
assert.equal((await call("/api/profile", { user: "6", body: { frame: "gold" } })).ok, true, "the player can now select it");
assert.equal(sql.prepare("SELECT COUNT(*) n FROM z_awards WHERE tg=? AND frame='gold'").get("6").n, 0, "the title frame is computed, never written to z_awards");
const rank3 = await call("/api/ranking?tier=free&id=" + r3, { user: "6" });
assert.equal(rank3.rows.find((x) => x.me).frame, "gold", "the golden frame follows the player into the ranking");
const t2after = (await call("/api/me", { user: "2" })).titles;
assert.equal(t2after.titles, t2before.titles, "three second places add no titles");
assert.equal(t2after.podiums, t2before.podiums + 3, "but each second place adds one podium");

// admin search: "_" is a character in the name, not a wildcard
assert.equal((await call("/api/consent", { user: "9", body: { version: "2026-11-v1" } })).ok, true);
assert.equal((await call("/api/profile", { user: "9", body: { name: "Mo_hilal" } })).ok, true);
const sp = await call("/api/admin/players?q=Mo_hilal");
assert.equal(sp.players.length, 1, "Mo_hilal is found by his exact name");
assert.equal(sp.players[0].name, "Mo_hilal");
assert.equal(sp.players[0].tg, "9");
assert.equal((await call("/api/admin/players?q=mo%20hilal")).players.length, 1, "a space instead of the underscore still finds him");
assert.equal((await call("/api/admin/players?q=HILAL")).players.length, 1, "search ignores case");
assert.equal((await call("/api/admin/grant", { body: { tg: "9", tier: "pro", days: 30 } })).ok, true);
assert.equal((await call("/api/admin/players?q=Mo_hilal")).players[0].subs[0].tier, "pro", "the grant shows on the found player");

// ---------- social layer: crowd, analyst, leagues, duels, story, settings ----------
const soc = await call("/api/admin/round", { body: { tier: "free", title: "اجتماعية", lock_at: lock, matches: [{ home: "SOC", away: "SOCA", kickoff: lock }] } });
let socView = await call("/api/round?tier=free&id=" + soc.round_id, { user: "2" });
const SM = socView.matches[0].id;
assert.equal(socView.matches[0].share, null, "the crowd stays hidden until you save your own pick");
assert.equal(socView.double, null, "a round created inside the six-hour window has no double match");
await call("/api/predict", { user: "2", body: { match_id: SM, wdl: "1" } });
await call("/api/predict", { user: "4", body: { match_id: SM, wdl: "2" } });
socView = await call("/api/round?tier=free&id=" + soc.round_id, { user: "2" });
assert.equal(socView.matches[0].share.n, 2, "after the save the crowd shows two picks");
assert.equal(socView.matches[0].share.pct["1"], 50);
assert.equal(socView.matches[0].top_reason, null, "no reasons before the lock");

// the analyst: one short reason before the lock, read and voted after it
assert.equal((await call("/api/reasons", { user: "9", body: { match_id: SM, txt: "بلا توقع" } })).error, "pick_required");
assert.equal((await call("/api/reasons", { user: "2", body: { match_id: SM, txt: "a" } })).error, "reason_too_short");
assert.equal((await call("/api/reasons", { user: "2", body: { match_id: SM, txt: "الضيف تعبان برا أرضه" } })).ok, true);
const hid = await call("/api/reasons?match_id=" + SM, { user: "4" });
assert.equal(hid.hidden, true, "reasons stay private until the lock");
assert.equal((await call("/api/admin/settle", { body: { round_id: soc.round_id, results: [{ match_id: SM, hg: 2, ag: 1 }] } })).settled, true);
const rv = await call("/api/reasons?match_id=" + SM, { user: "4" });
assert.equal(rv.hidden, false);
assert.equal(rv.items[0].txt, "الضيف تعبان برا أرضه");
assert.equal(rv.items[0].me, false);
assert.equal((await call("/api/reasons/vote", { user: "2", body: { match_id: SM, tg: "2" } })).error, "self_vote");
assert.equal((await call("/api/reasons/vote", { user: "4", body: { match_id: SM, tg: "2" } })).ok, true);
assert.equal((await call("/api/reasons?match_id=" + SM, { user: "4" })).items[0].votes, 1);

// private leagues: a code, members only
const lgc = await call("/api/league", { user: "2", body: { name: "ليغ الشلة" } });
assert.equal(lgc.ok, true);
assert.match(lgc.code, /^[A-Z2-9]{6}$/);
assert.equal((await call("/api/league/join", { user: "4", body: { code: lgc.code } })).ok, true);
assert.equal((await call("/api/league/join", { user: "4", body: { code: "ZZZZZZ" } })).error, "league_not_found");
assert.equal((await call("/api/league/join", { user: "4", body: { code: "" } })).error, "bad_code");
const lg2 = await call("/api/league", { user: "2" });
assert.equal(lg2.leagues.length, 1);
assert.equal(lg2.leagues[0].members, 2);
assert.equal(lg2.leagues[0].code, lgc.code);
assert.ok(lg2.leagues[0].rows.every((r) => ["سلطان", "الصقر"].includes(r.name)), "only members appear on the league board");
assert.equal((await call("/api/league", { user: "9" })).leagues.length, 0, "an outsider sees no league");

// friend duels: result after the match, then a revenge on the next round
const head2 = await call("/api/admin/round", { body: { tier: "free", title: "تحدي مباشر", lock_at: lock, matches: [{ home: "DUE", away: "DUA", kickoff: lock }] } });
const dv = await call("/api/round?tier=free&id=" + head2.round_id, { user: "2" });
const DM = dv.matches[0].id;
await call("/api/predict", { user: "2", body: { match_id: DM, wdl: "1" } });
await call("/api/predict", { user: "4", body: { match_id: DM, wdl: "2" } });
assert.equal((await call("/api/duel", { user: "2", body: { match_id: DM, name: "سلطان" } })).error, "self_duel");
assert.equal((await call("/api/duel", { user: "2", body: { match_id: DM, name: "ما في حدا" } })).error, "player_not_found");
const duel = await call("/api/duel", { user: "2", body: { match_id: DM, name: "الصقر" } });
assert.equal(duel.ok, true);
assert.equal((await call("/api/duel", { user: "2", body: { match_id: DM, name: "الصقر" } })).already, true, "one duel between the same two players per match");
assert.equal((await call("/api/duel", { user: "4", body: { match_id: DM, name: "سلطان" } })).already, true, "the friend sees the same duel");
await call("/api/admin/settle", { body: { round_id: head2.round_id, results: [{ match_id: DM, hg: 1, ag: 0 }] } });
const dl = await call("/api/duel", { user: "2" });
const d7 = dl.duels.find((x) => x.match.id === DM);
assert.equal(d7.done, true);
assert.equal(d7.win, true, "the home win pick beats the away pick");
assert.equal(d7.me.points, 2);
const next = await call("/api/admin/round", { body: { tier: "free", title: "الجولة الجاية", lock_at: lock, matches: [{ home: "REV", away: "REA", kickoff: lock }] } });
const rev = await call("/api/duel/revenge", { user: "2", body: { id: d7.id } });
assert.equal(rev.ok, true);
assert.equal(rev.round_id, next.round_id, "revenge lands on the next open round");
assert.equal(rev.match_id, (await call("/api/round?tier=free&id=" + next.round_id, { user: "2" })).matches[0].id);

// story card and recent form come from stored results only
const story = await call("/api/story?tier=free", { user: "2" });
assert.ok(story.story, "a settled round makes a story card");
assert.equal(story.story.round.id, next.round_id - 1, "the latest settled round is the story");
assert.ok(story.story.best && story.story.best.name);
assert.ok(story.story.surprise, "the biggest surprise is computed from the crowd");
assert.equal((await call("/api/story?tier=vip", { user: "2" })).story, null, "an empty tier has no story");
const formsNow = await call("/api/forms?tier=free", { user: "2" });
assert.ok(Object.keys(formsNow.forms).length > 0, "forms follow the open round");
assert.ok(Object.values(formsNow.forms).every((x) => x === null), "no form card when the teams have no saved history");

// settings: every kind can be switched off
const set0 = await call("/api/settings", { user: "2" });
assert.equal(set0.prefs.round, true, "all notifications are on by default");
assert.equal((await call("/api/settings", { user: "2", body: { prefs: { wheel: false } } })).prefs.wheel, false);
assert.equal((await call("/api/settings", { user: "2" })).prefs.wheel, false, "the choice is kept");
assert.equal((await call("/api/settings", { user: "2", body: { prefs: { round: false } } })).prefs.round, false);
const nBefore = (await call("/api/notifications", { user: "2" })).items.length;
await call("/api/admin/settle", { body: { round_id: next.round_id, results: [{ match_id: rev.match_id, hg: 0, ag: 0 }] } });
const nAfter = (await call("/api/notifications", { user: "2" })).items;
assert.ok(nAfter.slice(0, nAfter.length - nBefore).every((n) => n.kind !== "round"), "the round notification stays off when the player switched it off");

// friends see the overtake, streaks and badges live on the profile
assert.equal(typeof (await call("/api/me", { user: "2" })).streak, "number", "the streak is on the profile");
assert.ok(Array.isArray((await call("/api/me", { user: "2" })).badges));

// not found / assets
assert.equal((await call("/api/nope")).s, 404);
assert.equal(await (await worker.fetch(new Request("https://x/"), env)).text(), "asset");
console.log("ALL API TESTS PASSED");
