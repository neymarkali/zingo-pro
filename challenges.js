// Friend challenge (تحدي الصديق).
// Two players draft 11 starters each from both teams' lineups (4-3-3), alternating turns.
// Every pick has 10 seconds; the server auto-picks for a player who runs out of time.
// Points come from the match ratings; the captain counts twice. Challenge results never
// touch the weekly ranking, XP or achievements.

import { hasProvider, syncFixtures, prepareLineups, syncRatings, providerMatch, upcoming as providerUpcoming, dueForRatings } from "./highlightly.js";

export const CHALLENGE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS z_cmatches (
    id INTEGER PRIMARY KEY, league TEXT, league_id INTEGER, country_code TEXT, country_name TEXT,
    home TEXT NOT NULL, away TEXT NOT NULL,
    home_logo TEXT, away_logo TEXT, home_id INTEGER, away_id INTEGER,
    kickoff INTEGER NOT NULL, state TEXT, clock INTEGER, hg INTEGER, ag INTEGER,
    lineups_at INTEGER, ratings_at INTEGER, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS z_challenges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_id INTEGER NOT NULL,
    code TEXT NOT NULL UNIQUE,
    a_tg TEXT NOT NULL,
    b_tg TEXT,
    status TEXT NOT NULL DEFAULT 'waiting',
    a_locked INTEGER NOT NULL DEFAULT 0,
    b_locked INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    turn_started_at INTEGER,
    kickoff INTEGER NOT NULL,
    lineup_deadline INTEGER NOT NULL,
    cancelled_at INTEGER,
    cancel_reason TEXT,
    a_total REAL,
    b_total REAL,
    winner TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS z_challenge_picks (
    challenge_id INTEGER NOT NULL,
    tg TEXT NOT NULL,
    pick_no INTEGER NOT NULL,
    player_id TEXT NOT NULL,
    position TEXT NOT NULL,
    picked_at INTEGER NOT NULL,
    auto INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (challenge_id, tg, pick_no)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS z_cp_one_pick ON z_challenge_picks(challenge_id, player_id)`,
  `CREATE TABLE IF NOT EXISTS z_challenge_captain (
    challenge_id INTEGER NOT NULL,
    tg TEXT NOT NULL,
    player_id TEXT NOT NULL,
    PRIMARY KEY (challenge_id, tg)
  )`,
  `CREATE TABLE IF NOT EXISTS z_match_lineups (
    match_id INTEGER NOT NULL,
    team TEXT NOT NULL,
    player_id TEXT NOT NULL,
    name TEXT NOT NULL,
    position TEXT NOT NULL,
    shirt INTEGER,
    starter INTEGER NOT NULL DEFAULT 1,
    sub_for TEXT,
    rating REAL,
    PRIMARY KEY (match_id, team, player_id)
  )`,
];

// One slot per pick, in this order, for both players.
export const PICK_ORDER = ["GK", "DEF", "DEF", "DEF", "DEF", "MID", "MID", "MID", "FWD", "FWD", "FWD"];
export const PICK_SECONDS = 10;
export const CAPTAIN_MULT = 2;
const LINEUP_DEADLINE = 60 * 60; // lineups must be published 60 minutes before kickoff
const MIN_CREATE_BEFORE = 20 * 60; // a challenge needs at least 20 minutes before kickoff

const now = () => Math.floor(Date.now() / 1000);
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
const fail = (error, status = 400) => json({ ok: false, error }, status);

function normPos(p) {
  const s = String(p || "").toUpperCase();
  if (s.startsWith("GK") || s === "G" || s.includes("حارس")) return "GK";
  if (s.startsWith("D") || s.startsWith("B")) return "DEF"; // DEF / DF / D
  if (s.startsWith("M") || s.includes("وسط")) return "MID";
  if (s.startsWith("F") || s.startsWith("S") || s.startsWith("A") || s.includes("هجوم")) return "FWD";
  return "MID";
}

async function load(env, id) {
  return env.DB.prepare("SELECT * FROM z_challenges WHERE id=?").bind(id).first();
}
async function byCode(env, code) {
  return env.DB.prepare("SELECT * FROM z_challenges WHERE code=?").bind(String(code || "").toUpperCase()).first();
}
async function picksOf(env, id) {
  return (await env.DB.prepare("SELECT * FROM z_challenge_picks WHERE challenge_id=? ORDER BY pick_no").bind(id).all()).results || [];
}
async function captainsOf(env, ch) {
  const rows = (await env.DB.prepare("SELECT * FROM z_challenge_captain WHERE challenge_id=?").bind(ch.id).all()).results || [];
  const out = {};
  for (const r of rows) { const s = sideOf(ch, r.tg); if (s) out[s] = r.player_id; }
  return out;
}
async function lineupRows(env, matchId) {
  return (await env.DB.prepare("SELECT * FROM z_match_lineups WHERE match_id=? ORDER BY team, starter DESC, shirt").bind(matchId).all()).results || [];
}
const sideOf = (ch, tg) => (ch && String(tg) === String(ch.a_tg) ? "a" : ch && ch.b_tg && String(tg) === String(ch.b_tg) ? "b" : null);
const turnSide = (picks) => (picks.length % 2 === 0 ? "a" : "b");

function code6() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  for (let i = 0; i < 6; i++) s += A[b[i] % A.length];
  return s;
}

async function cancel(env, ch, reason) {
  if (["settled", "cancelled"].includes(ch.status)) return ch;
  await env.DB.prepare("UPDATE z_challenges SET status='cancelled', cancelled_at=?, cancel_reason=? WHERE id=?")
    .bind(now(), reason, ch.id).run();
  return load(env, ch.id);
}

// Both teams' starting elevens are needed before the lineup deadline.
async function lineupsPosted(env, matchId) {
  const rows = await lineupRows(env, matchId);
  const byTeam = {};
  for (const r of rows) if (Number(r.starter) === 1) (byTeam[r.team] ||= 0), byTeam[r.team]++;
  return Object.values(byTeam).filter((n) => n >= 11).length >= 2;
}

// A challenge can point at an admin round match or at a real provider match.
// Small match summary for the challenge list (team names, league, score).
async function matchBrief(env, ch) {
  try {
    if (ch.src === "cmatch") {
      const m = await env.DB.prepare("SELECT home, away, league, hg, ag FROM z_cmatches WHERE id=?").bind(ch.match_id).first();
      if (m) return { home: m.home, away: m.away, league: m.league || "", hg: m.hg, ag: m.ag };
    } else {
      const m = await env.DB.prepare("SELECT m.home, m.away, m.hg, m.ag, r.title AS league FROM z_matches m JOIN z_rounds r ON r.id=m.round_id WHERE m.id=?").bind(ch.match_id).first();
      if (m) return { home: m.home, away: m.away, league: m.league || "", hg: m.hg, ag: m.ag };
    }
  } catch (e) { /* a missing match never hides the challenge */ }
  return null;
}

async function matchOf(env, ch) {
  if (ch.src === "cmatch") {
    const m = await providerMatch(env, ch.match_id);
    if (!m) return null;
    return { home: m.home, away: m.away, kickoff: Number(m.kickoff), hg: m.hg, ag: m.ag, home_logo: m.home_logo || null, away_logo: m.away_logo || null, league: m.league || "", src: "cmatch" };
  }
  const m = await env.DB.prepare("SELECT m.*, r.title AS round_title FROM z_matches m JOIN z_rounds r ON r.id=m.round_id WHERE m.id=?").bind(ch.match_id).first();
  if (!m) return null;
  return { home: m.home, away: m.away, kickoff: Number(m.kickoff), hg: m.hg, ag: m.ag, home_logo: null, away_logo: null, league: m.round_title || "", src: "match" };
}

async function insertPick(env, ch, tg, pickNo, p, isAuto) {
  await env.DB.prepare(
    "INSERT INTO z_challenge_picks (challenge_id,tg,pick_no,player_id,position,picked_at,auto) VALUES (?,?,?,?,?,?,?)"
  ).bind(ch.id, tg, pickNo, String(p.player_id), normPos(p.position), now(), isAuto ? 1 : 0).run();
  await env.DB.prepare("UPDATE z_challenges SET turn_started_at=? WHERE id=?").bind(now(), ch.id).run();
}

// The next pick asks for a position from PICK_ORDER. Real lineups do not always
// hold enough players of that position (a 3-4-3 has six defenders for eight DEF
// slots), so when that position runs out any remaining starter is allowed.
function poolFor(rows, picks, need) {
  const taken = new Set(picks.map((p) => String(p.player_id)));
  const starters = rows.filter((r) => Number(r.starter) === 1 && !taken.has(String(r.player_id)));
  const same = starters.filter((r) => normPos(r.position) === need);
  return same.length ? { need, pool: same } : { need: "ANY", pool: starters };
}

// If the player on the clock let the 10 seconds run out, pick for them at random.
async function autoPlay(env, ch) {
  const starters = (await lineupRows(env, ch.match_id)).filter((r) => Number(r.starter) === 1);
  for (let guard = 0; guard < 24; guard++) {
    const picks = await picksOf(env, ch.id);
    const a = picks.filter((p) => String(p.tg) === String(ch.a_tg));
    const b = picks.filter((p) => String(p.tg) === String(ch.b_tg));
    if (a.length >= 11 && b.length >= 11) break;
    const side = turnSide(picks);
    const mine = side === "a" ? a : b;
    if (mine.length >= 11) break;
    const startedAt = ch.turn_started_at || now();
    if (now() - startedAt < PICK_SECONDS) break;
    const need = PICK_ORDER[mine.length];
    const { pool } = poolFor(starters, picks, need);
    if (!pool.length) break;
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    await insertPick(env, ch, side === "a" ? ch.a_tg : ch.b_tg, mine.length + 1, chosen, true);
    ch.turn_started_at = now();
  }
  return load(env, ch.id);
}

// A player who did not play is replaced by the substitute who came on in his position.
// No substitute in that position means zero points for that slot.
function rateOf(rows, row) {
  if (!row) return null;
  if (row.rating != null) return Number(row.rating);
  const bench = rows.filter((r) => r.team === row.team && Number(r.starter) === 0 && normPos(r.position) === normPos(row.position));
  const direct = bench.find((r) => r.sub_for && String(r.sub_for) === String(row.player_id) && r.rating != null);
  if (direct) return Number(direct.rating);
  const any = bench.find((r) => r.rating != null);
  return any ? Number(any.rating) : null;
}

async function settleIfReady(env, ch) {
  const rows = await lineupRows(env, ch.match_id);
  if (!rows.length) return ch;
  const m = await matchOf(env, ch);
  if (!m || m.hg == null || m.ag == null) return ch;
  const rowFor = (playerId) => rows.find((r) => String(r.player_id) === String(playerId));
  const picks = await picksOf(env, ch.id);
  const pickRows = (tg) => picks.filter((p) => String(p.tg) === String(tg));
  const a = pickRows(ch.a_tg), b = pickRows(ch.b_tg);
  if (a.length < 11 || b.length < 11) return ch;
  // every picked player must be rated, or have a rated substitute in his position
  for (const p of [...a, ...b]) if (rateOf(rows, rowFor(p.player_id)) == null) return ch;
  const caps = await captainsOf(env, ch);
  const total = (side) => {
    const list = side === "a" ? a : b;
    const cap = caps[side];
    let sum = 0;
    for (const p of list) {
      const r = rateOf(rows, rowFor(p.player_id)) || 0;
      sum += r;
      if (cap && String(cap) === String(p.player_id)) sum += r * (CAPTAIN_MULT - 1);
    }
    return Math.round(sum * 10) / 10;
  };
  const aTotal = total("a"), bTotal = total("b");
  const winner = aTotal > bTotal ? "a" : bTotal > aTotal ? "b" : "draw";
  await env.DB.prepare("UPDATE z_challenges SET status='settled', a_total=?, b_total=?, winner=? WHERE id=?")
    .bind(aTotal, bTotal, winner, ch.id).run();
  // rank points for the challenge (separate from weekly ranking / XP)
  try {
    const season = (d => { const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day); const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); const w = Math.ceil(((t - y) / 86400000 + 1) / 7); return t.getUTCFullYear() + "-W" + String(w).padStart(2, "0"); })(new Date());
    const upsert = async (tg, amt) => {
      const r = await env.DB.prepare("SELECT rp FROM z_ranks WHERE tg=? AND season=?").bind(tg, season).first();
      const cur = r ? Number(r.rp) : 0;
      await env.DB.prepare("INSERT INTO z_ranks (tg,season,rp,updated_at) VALUES (?,?,?,?) ON CONFLICT(tg,season) DO UPDATE SET rp=excluded.rp, updated_at=excluded.updated_at").bind(tg, season, cur + amt, Math.floor(Date.now() / 1000)).run();
    };
    if (winner === "draw") { await upsert(ch.a_tg, 25); await upsert(ch.b_tg, 25); }
    else { await upsert(winner === "a" ? ch.a_tg : ch.b_tg, 50); await upsert(winner === "a" ? ch.b_tg : ch.a_tg, 10); }
  } catch (e) { /* best-effort */ }
  return load(env, ch.id);
}

// Lazy state machine: called on every read and every action.
async function advance(env, ch) {
  if (!ch) return ch;
  if (ch.status === "waiting") {
    if (now() >= Number(ch.kickoff)) return cancel(env, ch, "no_opponent");
  }
  // the draft must be finished and locked before kickoff
  if (ch.status === "drafting" && now() >= Number(ch.kickoff)) return cancel(env, ch, "match_started");
  // No stored lineups means nobody can pick: close the room instead of leaving it stuck.
  if (ch.status === "drafting" && !(await lineupsPosted(env, ch.match_id))) return cancel(env, ch, "no_lineup");
  if (ch.status === "waiting" || ch.status === "drafting") {
    // The XI may be the predicted one, so keep the challenge alive until the match is
    // about to start; earlier cancels just because the official lineup is not out yet.
    if (now() >= Number(ch.kickoff) - 15 * 60 && !(await lineupsPosted(env, ch.match_id))) return cancel(env, ch, "no_lineup");
  }
  if (ch.status === "drafting") ch = await autoPlay(env, ch);
  if (ch.status === "locked") ch = await settleIfReady(env, ch);
  return ch;
}

async function view(env, user, ch) {
  const match = await matchOf(env, ch);
  const rows = await lineupRows(env, ch.match_id);
  const picks = await picksOf(env, ch.id);
  const caps = await captainsOf(env, ch);
  const side = sideOf(ch, user.id);
  const nameOf = async (tg) => {
    if (!tg) return null;
    const p = await env.DB.prepare("SELECT name FROM z_players WHERE tg=?").bind(tg).first();
    return p ? p.name : "لاعب";
  };
  const myTg = side === "a" ? ch.a_tg : ch.b_tg;
  const oppTg = side === "a" ? ch.b_tg : ch.a_tg;
  const settled = ch.status === "settled";
  const pack = (tg, asSide) => {
    const mine = picks.filter((p) => String(p.tg) === String(tg));
    return {
      side: asSide,
      name: asSide === side ? "أنت" : undefined,
      locked: asSide === "a" ? !!ch.a_locked : !!ch.b_locked,
      captain: caps[asSide] || null,
      count: mine.length,
      picks: mine.map((p) => {
        const row = rows.find((r) => String(r.player_id) === String(p.player_id));
        const rating = settled ? rateOf(rows, row) : null;
        return {
          player_id: p.player_id, position: normPos(p.position), pick_no: p.pick_no, auto: !!p.auto,
          name: row ? row.name : p.player_id, team: row ? row.team : null, shirt: row ? row.shirt : null,
          photo: row ? row.photo || null : null, predicted: row ? !!Number(row.predicted) : false,
          rating: rating == null ? null : Math.round(rating * 10) / 10,
        };
      }),
      total: settled ? Math.round((asSide === "a" ? ch.a_total : ch.b_total) * 10) / 10 : null,
    };
  };
  const taken = picks.map((p) => ({ player_id: p.player_id, tg: p.tg }));
  const byTeam = (team) => rows.filter((r) => r.team === team).map((r) => ({
    player_id: r.player_id, name: r.name, position: normPos(r.position), shirt: r.shirt,
    starter: !!Number(r.starter), sub_for: r.sub_for || null, photo: r.photo || null, predicted: !!Number(r.predicted),
    rating: settled ? (r.rating == null ? null : Math.round(Number(r.rating) * 10) / 10) : null,
  }));
  const nextNeed = (() => {
    const t = turnSide(picks);
    const mine = picks.filter((p) => p.tg === (t === "a" ? ch.a_tg : ch.b_tg));
    if (mine.length >= 11) return null;
    const top = rows.filter((r) => Number(r.starter) === 1);
    return poolFor(top, picks, PICK_ORDER[mine.length]).need;
  })();
  const myPicks = picks.filter((p) => String(p.tg) === String(myTg));
  return json({
    ok: true,
    server_now: now(),
    challenge: {
      id: ch.id, code: ch.code, status: ch.status, cancel_reason: ch.cancel_reason || null,
      match: {
        id: ch.match_id, src: ch.src || "match", home: match ? match.home : "", away: match ? match.away : "",
        home_logo: match ? match.home_logo : null, away_logo: match ? match.away_logo : null,
        kickoff: Number(ch.kickoff), lineup_deadline: Number(ch.lineup_deadline), round: match ? match.league : "",
        predicted: rows.some((r) => Number(r.predicted)),
      },
      side, turn: ch.status === "drafting" ? turnSide(picks) : null, next_position: nextNeed,
      seconds_left: ch.status === "drafting" ? Math.max(0, PICK_SECONDS - (now() - Number(ch.turn_started_at || now()))) : null,
      me: pack(myTg, side), opp: pack(oppTg, side === "a" ? "b" : "a"),
      opp_name: await nameOf(oppTg),
      result: settled ? {
        a_total: Math.round(ch.a_total * 10) / 10, b_total: Math.round(ch.b_total * 10) / 10,
        mine: Math.round((side === "a" ? ch.a_total : ch.b_total) * 10) / 10,
        opp: Math.round((side === "a" ? ch.b_total : ch.a_total) * 10) / 10,
        winner: ch.winner, outcome: ch.winner === "draw" ? "draw" : ch.winner === side ? "win" : "loss",
      } : null,
      captain_pick: caps[side] || null,
      ready_for_captain: myPicks.length >= 11,
      can_pick: ch.status === "drafting" && turnSide(picks) === side && myPicks.length < 11,
    },
    taken,
    lineups: { home: byTeam("home"), away: byTeam("away") },
  });
}

// ---------- handlers ----------
async function options(env) {
  const out = [];
  let providerError = null;
  if (hasProvider(env)) {
    const sync = await syncFixtures(env, 2);
    if (sync.error) providerError = sync.error;
    else if (!sync.imported && !sync.cached) providerError = "no_fixtures";
    const upcoming = await providerUpcoming(env, 20);
    // Fill lineups for the next few matches (throttled: one sweep per 30 minutes,
    // three matches at most), so the list shows which match is really ready to play.
    let sweep = false;
    if (upcoming.length) {
      try {
        const r = await env.DB.prepare("SELECT v FROM z_meta WHERE k='ch_sweep'").first();
        if (now() - (r ? Number(r.v) || 0 : 0) >= 1800) {
          await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES ('ch_sweep',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(String(now())).run();
          sweep = true;
        }
      } catch (e) { /* best effort */ }
    }
    let swept = 0;
    for (const m of upcoming) {
      const cnt = (await env.DB.prepare(
        "SELECT team, SUM(starter) AS n FROM z_match_lineups WHERE match_id=? GROUP BY team"
      ).bind(m.id).all()).results || [];
      let ready = cnt.filter((x) => Number(x.n) >= 11).length >= 2;
      let tried = false;
      if (!ready && sweep && swept < 3) {
        swept++;
        tried = true;
        await prepareLineups(env, m).catch(() => {});
        ready = await lineupsPosted(env, m.id);
      }
      // checked = we looked for this match's lineups in the last day and found none
      let checked = false;
      if (!ready) {
        if (tried) checked = true;
        else {
          const row = await env.DB.prepare("SELECT lineups_at FROM z_cmatches WHERE id=?").bind(m.id).first();
          const at = row ? Number(row.lineups_at) || 0 : 0;
          checked = at > 0 && now() - at < 86400;
        }
      }
      out.push({
        id: m.id, src: "cmatch", home: m.home, away: m.away, kickoff: Number(m.kickoff), round: m.league,
        home_logo: m.home_logo, away_logo: m.away_logo, lineups_ready: ready, lineups_checked: checked,
      });
    }
  }
  const rows = (await env.DB.prepare(
    `SELECT m.id, m.home, m.away, m.kickoff, r.title AS round_title, r.tier
       FROM z_matches m JOIN z_rounds r ON r.id=m.round_id
      WHERE r.status='open' AND m.kickoff > ?
      ORDER BY m.kickoff LIMIT 30`
  ).bind(now() + MIN_CREATE_BEFORE).all()).results || [];
  for (const m of rows) {
    const ready = await lineupsPosted(env, m.id);
    out.push({ id: m.id, src: "match", home: m.home, away: m.away, kickoff: m.kickoff, round: m.round_title, home_logo: null, away_logo: null, lineups_ready: ready });
  }
  out.sort((a, b) => a.kickoff - b.kickoff);
  if (hasProvider(env) && !providerError && !out.length) providerError = "no_fixtures";
  return json({ ok: true, provider: hasProvider(env), provider_error: providerError, matches: out, deadline_minutes: LINEUP_DEADLINE / 60 });
}

async function create(env, user, b) {
  if (!(await env.DB.prepare("SELECT 1 x FROM z_players WHERE tg=?").bind(user.id).first())) return fail("profile_required", 403);
  const wanted = Number(b.match_id);
  const cm = b.src === "cmatch" ? await providerMatch(env, wanted) : null;
  let src = "match", kickoff, id = wanted;
  if (cm) {
    src = "cmatch";
    kickoff = Number(cm.kickoff);
    if (kickoff < now() + MIN_CREATE_BEFORE) return fail("match_closed", 409);
    await prepareLineups(env, cm).catch(() => {});
  } else {
    const m = await env.DB.prepare(
      "SELECT m.*, r.status AS round_status FROM z_matches m JOIN z_rounds r ON r.id=m.round_id WHERE m.id=?"
    ).bind(wanted).first();
    if (!m) return fail("match_not_found", 404);
    if (m.round_status !== "open" || Number(m.kickoff) < now() + MIN_CREATE_BEFORE) return fail("match_closed", 409);
    id = m.id;
    kickoff = Number(m.kickoff);
  }
  // A room needs both starting elevens; otherwise the draft cannot start.
  if (!(await lineupsPosted(env, id))) return fail("lineups_unavailable", 409);
  const cod = code6();
  const lineupDeadline = kickoff - LINEUP_DEADLINE;
  try {
    const r = await env.DB.prepare(
      "INSERT INTO z_challenges (match_id,src,code,a_tg,status,created_at,kickoff,lineup_deadline) VALUES (?,?,?,?,'waiting',?,?,?)"
    ).bind(id, src, cod, user.id, now(), kickoff, lineupDeadline).run();
    return json({ ok: true, id: r.meta.last_row_id, code: cod });
  } catch (e) {
    if (String(e).includes("UNIQUE")) return fail("try_again", 409);
    throw e;
  }
}

async function join(env, user, b) {
  let ch = await byCode(env, b.code || b.c);
  if (!ch) return fail("challenge_not_found", 404);
  if (!(await env.DB.prepare("SELECT 1 x FROM z_players WHERE tg=?").bind(user.id).first())) return fail("profile_required", 403);
  ch = await advance(env, ch);
  if (String(ch.a_tg) === String(user.id)) return fail("own_challenge", 409);
  if (ch.status === "waiting") {
    if (now() >= Number(ch.kickoff)) return fail("match_started", 409);
    if (ch.src === "cmatch" && hasProvider(env)) {
      const cm = await providerMatch(env, ch.match_id);
      if (cm) await prepareLineups(env, cm).catch(() => {});
    }
    if (!(await lineupsPosted(env, ch.match_id))) return fail("lineups_unavailable", 409);
    await env.DB.prepare("UPDATE z_challenges SET b_tg=?, status='drafting', started_at=?, turn_started_at=? WHERE id=? AND status='waiting'")
      .bind(user.id, now(), now(), ch.id).run();
    ch = await load(env, ch.id);
  } else if (String(ch.b_tg) !== String(user.id)) {
    return fail("challenge_full", 409);
  }
  return state(env, user, ch.id);
}

async function state(env, user, id) {
  let ch = await load(env, Number(id));
  if (!ch) return fail("challenge_not_found", 404);
  if (!sideOf(ch, user.id)) return fail("forbidden", 403);
  if (ch.src === "cmatch" && hasProvider(env)) {
    const cm = await providerMatch(env, ch.match_id);
    if (cm) {
      await prepareLineups(env, cm).catch(() => {});
      if (now() >= Number(cm.kickoff) - 5 * 60) await syncRatings(env, cm).catch(() => {});
    }
  }
  ch = await advance(env, ch);
  return view(env, user, ch);
}

async function stateByCode(env, user, code) {
  const ch = await byCode(env, code);
  if (!ch) return fail("challenge_not_found", 404);
  return state(env, user, ch.id);
}

async function pick(env, user, b) {
  let ch = await load(env, Number(b.challenge_id));
  if (!ch) return fail("challenge_not_found", 404);
  const side = sideOf(ch, user.id);
  if (!side) return fail("forbidden", 403);
  ch = await advance(env, ch);
  if (ch.status === "waiting") return fail("not_started", 409);
  if (ch.status !== "drafting") return fail("challenge_closed", 409);
  const picks = await picksOf(env, ch.id);
  if (turnSide(picks) !== side) return fail("not_your_turn", 409);
  const mine = picks.filter((p) => p.tg === (side === "a" ? ch.a_tg : ch.b_tg));
  if (mine.length >= 11) return fail("already_complete", 409);
  const need = PICK_ORDER[mine.length];
  const rows = await lineupRows(env, ch.match_id);
  const row = rows.find((r) => String(r.player_id) === String(b.player_id));
  if (!row) return fail("player_not_found", 404);
  if (!Number(row.starter)) return fail("not_starting", 409);
  // the required position is enforced while it still has a free player; once it
  // runs out (a real XI is not always 4-3-3) any remaining starter is accepted
  if (normPos(row.position) !== need) {
    const stillFree = rows.some((r) => Number(r.starter) === 1 && normPos(r.position) === need && !picks.some((p) => String(p.player_id) === String(r.player_id)));
    if (stillFree) return fail("wrong_position", 409);
  }
  if (picks.some((p) => String(p.player_id) === String(row.player_id))) return fail("player_taken", 409);
  try {
    await insertPick(env, ch, side === "a" ? ch.a_tg : ch.b_tg, mine.length + 1, row, false);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return fail("player_taken", 409);
    throw e;
  }
  return state(env, user, ch.id);
}

async function captain(env, user, b) {
  let ch = await load(env, Number(b.challenge_id));
  if (!ch) return fail("challenge_not_found", 404);
  const side = sideOf(ch, user.id);
  if (!side) return fail("forbidden", 403);
  if (["settled", "cancelled"].includes(ch.status)) return fail("challenge_closed", 409);
  if (Number(side === "a" ? ch.a_locked : ch.b_locked)) return fail("locked", 409);
  const mine = (await picksOf(env, ch.id)).filter((p) => p.tg === (side === "a" ? ch.a_tg : ch.b_tg));
  if (mine.length < 11) return fail("picks_incomplete", 409);
  if (!mine.some((p) => String(p.player_id) === String(b.player_id))) return fail("not_in_squad", 409);
  await env.DB.prepare("INSERT OR REPLACE INTO z_challenge_captain (challenge_id,tg,player_id) VALUES (?,?,?)")
    .bind(ch.id, side === "a" ? ch.a_tg : ch.b_tg, String(b.player_id)).run();
  return state(env, user, ch.id);
}

async function lock(env, user, b) {
  let ch = await load(env, Number(b.challenge_id));
  if (!ch) return fail("challenge_not_found", 404);
  const side = sideOf(ch, user.id);
  if (!side) return fail("forbidden", 403);
  ch = await advance(env, ch);
  if (!["drafting", "locked"].includes(ch.status)) return fail("challenge_closed", 409);
  const mine = (await picksOf(env, ch.id)).filter((p) => p.tg === (side === "a" ? ch.a_tg : ch.b_tg));
  if (mine.length < 11) return fail("picks_incomplete", 409);
  const caps = await captainsOf(env, ch);
  if (!caps[side]) return fail("captain_required", 409);
  if (Number(side === "a" ? ch.a_locked : ch.b_locked)) return json({ ok: true, already: true });
  const col = side === "a" ? "a_locked" : "b_locked";
  await env.DB.prepare(`UPDATE z_challenges SET ${col}=1 WHERE id=?`).bind(ch.id).run();
  ch = await load(env, ch.id);
  if (Number(ch.a_locked) && Number(ch.b_locked)) {
    await env.DB.prepare("UPDATE z_challenges SET status='locked' WHERE id=? AND status='drafting'").bind(ch.id).run();
    ch = await load(env, ch.id);
    ch = await settleIfReady(env, ch);
  }
  return state(env, user, ch.id);
}

async function abandon(env, user, b) {
  let ch = await load(env, Number(b.challenge_id));
  if (!ch) return fail("challenge_not_found", 404);
  if (sideOf(ch, user.id) !== "a") return fail("forbidden", 403);
  if (ch.status !== "waiting") return fail("challenge_started", 409);
  ch = await cancel(env, ch, "cancelled");
  return view(env, user, ch);
}

async function list(env, user) {
  const rows = (await env.DB.prepare(
    "SELECT * FROM z_challenges WHERE a_tg=? OR b_tg=? ORDER BY id DESC LIMIT 20"
  ).bind(user.id, user.id).all()).results || [];
  const out = [];
  for (const ch of rows) {
    const fresh = await advance(env, ch);
    const other = String(fresh.a_tg) === String(user.id) ? fresh.b_tg : fresh.a_tg;
    const p = other ? await env.DB.prepare("SELECT name FROM z_players WHERE tg=?").bind(other).first() : null;
    const mb = await matchBrief(env, fresh);
    out.push({
      id: fresh.id, code: fresh.code, status: fresh.status, cancel_reason: fresh.cancel_reason || null,
      match_id: fresh.match_id, kickoff: Number(fresh.kickoff), side: sideOf(fresh, user.id),
      home: mb ? mb.home : null, away: mb ? mb.away : null, league: mb ? mb.league : null,
      hg: mb ? mb.hg : null, ag: mb ? mb.ag : null, created_at: Number(fresh.created_at) || null,
      opp_name: p ? p.name : null,
      mine: fresh.status === "settled" ? (sideOf(fresh, user.id) === "a" ? fresh.a_total : fresh.b_total) : null,
      opp: fresh.status === "settled" ? (sideOf(fresh, user.id) === "a" ? fresh.b_total : fresh.a_total) : null,
      winner: fresh.winner || null,
    });
  }
  return json({ ok: true, challenges: out });
}

// Admin: pull real fixtures, lineups and ratings from the provider now.
async function adminSync(env) {
  if (!hasProvider(env)) return fail("no_highlightly_key", 409);
  const fx = await syncFixtures(env, 3);
  if (fx.error) return fail(fx.error, 502);
  let prepared = 0, rated = 0;
  for (const m of await providerUpcoming(env, 12)) {
    const r = await prepareLineups(env, m);
    if (r && r.ok) prepared++;
  }
  for (const m of await dueForRatings(env)) {
    const r = await syncRatings(env, m);
    if (r && r.ok) rated++;
  }
  return json({ ok: true, imported: fx.imported || 0, prepared, rated });
}

// Admin: publish or update a team's lineup and the match ratings.
async function adminLineup(env, b) {
  const matchId = Number(b.match_id);
  const m = await env.DB.prepare("SELECT id FROM z_matches WHERE id=?").bind(matchId).first();
  if (!m) return fail("match_not_found", 404);
  const team = String(b.team || "");
  if (!["home", "away"].includes(team)) return fail("bad_team");
  if (!Array.isArray(b.players) || !b.players.length || b.players.length > 40) return fail("bad_lineup");
  const seen = new Set();
  const rows = [];
  for (const p of b.players) {
    const id = String(p.id || p.player_id || "").trim();
    const name = String(p.name || "").trim();
    if (!id || !name || seen.has(id)) return fail("bad_lineup");
    seen.add(id);
    const starter = p.starter === false || p.starter === 0 ? 0 : 1;
    const rating = p.rating == null || p.rating === "" ? null : Number(p.rating);
    if (rating != null && (!Number.isFinite(rating) || rating < 0 || rating > 10)) return fail("bad_rating");
    rows.push({ id, name, position: normPos(p.position), shirt: p.shirt == null ? null : Number(p.shirt), starter, sub_for: p.sub_for ? String(p.sub_for) : null, rating });
  }
  if (rows.filter((r) => r.starter).length !== 11) return fail("need_eleven_starters");
  await env.DB.prepare("DELETE FROM z_match_lineups WHERE match_id=? AND team=?").bind(matchId, team).run();
  await env.DB.batch(rows.map((r) => env.DB.prepare(
    "INSERT INTO z_match_lineups (match_id,team,player_id,name,position,shirt,starter,sub_for,rating) VALUES (?,?,?,?,?,?,?,?,?)"
  ).bind(matchId, team, r.id, r.name, r.position, r.shirt, r.starter, r.sub_for, r.rating)));
  return json({ ok: true, saved: rows.length });
}

export async function handleChallenge(request, env, user, path, q, body) {
  const post = request.method === "POST";
  switch (path) {
    case "/api/challenge/options": return options(env);
    case "/api/challenge/list": return list(env, user);
    case "/api/challenge/state": return q.get("code") ? stateByCode(env, user, q.get("code")) : state(env, user, q.get("id"));
    case "/api/challenge/create": return post ? create(env, user, body) : fail("method", 405);
    case "/api/challenge/join": return post ? join(env, user, body) : fail("method", 405);
    case "/api/challenge/pick": return post ? pick(env, user, body) : fail("method", 405);
    case "/api/challenge/captain": return post ? captain(env, user, body) : fail("method", 405);
    case "/api/challenge/lock": return post ? lock(env, user, body) : fail("method", 405);
    case "/api/challenge/abandon": return post ? abandon(env, user, body) : fail("method", 405);
    case "/api/admin/lineup": return post ? adminLineup(env, body) : fail("method", 405);
    case "/api/admin/sync": return post ? adminSync(env) : fail("method", 405);
  }
  return fail("not_found", 404);
}
