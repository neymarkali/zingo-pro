// Highlightly football data (https://highlightly.net) — real fixtures, lineups, ratings and player photos.
// Key: HIGHLIGHTLY_KEY (Cloudflare secret, never in the repo).
// Free plan: 100 requests/day, so everything is cached in Workers cache + D1.

// The same key works on both: a key created on highlightly.net talks to its own
// host, a RapidAPI key only to the RapidAPI host. Try the one that worked last.
const BASES = [
  { url: "https://soccer.highlightly.net", headers: {} },
  { url: "https://football-highlights-api.p.rapidapi.com", headers: { "x-rapidapi-host": "football-highlights-api.p.rapidapi.com" } },
];
let baseIdx = 0;
export const activeBase = () => BASES[baseIdx].url;

// Small key/value note (z_meta) so /api/health can show why a sync failed.
async function note(env, value) {
  try {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS z_meta (k TEXT PRIMARY KEY, v TEXT)").run();
    await env.DB.prepare(
      "INSERT INTO z_meta (k,v) VALUES ('hl_sync',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v"
    ).bind(JSON.stringify(value)).run();
  } catch (e) { /* diagnostics must never break the sync */ }
}
// Names as the provider writes them, matched loosely (lowercase substring) so
// "English Premier League", "LaLiga" or "UEFA Champions League" all pass.
export const LEAGUES = [
  "premier league", "la liga", "laliga", "serie a", "bundesliga", "ligue 1",
  "champions league", "europa league", "saudi pro league", "eredivisie",
  "primeira liga", "liga portugal", "pro league",
];
const BLOCKED = /(women|feminine|u1[5-9]|u2[0-3]|reserve|youth|friendly|cup qualification)/i;
const leagueOk = (name) => {
  const n = String(name || "").toLowerCase();
  if (!n || BLOCKED.test(n)) return false;
  return LEAGUES.some((l) => n.includes(l));
};

const now = () => Math.floor(Date.now() / 1000);
const ymd = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);

export const hasProvider = (env) => Boolean(env.HIGHLIGHTLY_KEY);

// ---------- transport ----------
export async function hl(env, path, { params, cacheMin = 5 } = {}) {
  const key = env.HIGHLIGHTLY_KEY;
  if (!key) return { error: "no_highlightly_key" };
  const qs = params ? "?" + new URLSearchParams(params).toString() : "";
  let cache = null;
  try { cache = caches.default; } catch (e) { /* no cache outside Workers */ }
  let lastErr = "hl_network", lastStatus = 0;
  const tries = [];
  for (let i = 0; i < BASES.length; i++) {
    const idx = (baseIdx + i) % BASES.length;
    const base = BASES[idx];
    const url = base.url + path + qs;
    const cacheKey = new Request("https://zingo-cache.internal/hl/" + encodeURIComponent(url));
    if (cache) {
      const hit = await cache.match(cacheKey);
      if (hit) return { data: await hit.json(), base: base.url };
    }
    let r;
    try {
      r = await fetch(url, { headers: { "x-rapidapi-key": key, Accept: "application/json", ...base.headers } });
    } catch (e) {
      lastErr = "hl_network";
      continue;
    }
    lastStatus = r.status;
    let hint = "";
    try { hint = (await r.clone().text()).slice(0, 120); } catch (e) { /* ignore */ }
    tries.push(base.url.split("//")[1].split(".")[0] + ":" + r.status + (r.status === 429 ? " " + hint : ""));
    if (r.status === 401 || r.status === 403) { lastErr = "hl_auth"; continue; }
    if (r.status === 429) { lastErr = "hl_rate_limited"; continue; }
    if (!r.ok) { lastErr = "hl_" + r.status; continue; }
    const j = await r.json().catch(() => null);
    if (!j) { lastErr = "hl_bad_json"; continue; }
    if (cache) {
      await cache.put(cacheKey, new Response(JSON.stringify(j), { headers: { "Cache-Control": "max-age=" + cacheMin * 60 } }));
    }
    baseIdx = idx;
    return { data: j, base: base.url };
  }
  return { error: lastErr, http: lastStatus, tries };
}

const normPos = (p) => {
  const s = String(p || "").toLowerCase();
  if (s === "gk" || s.startsWith("goal")) return "GK";
  if (s === "def" || s === "df" || s.startsWith("def")) return "DEF";
  if (s === "mid" || s === "mf" || s.startsWith("mid")) return "MID";
  if (s === "fwd" || s === "fw" || s.startsWith("for") || s.startsWith("att")) return "FWD";
  return "MID";
};
const scoreOf = (state) => {
  const raw = state && state.score && state.score.current;
  if (!raw || typeof raw !== "string") return { hg: null, ag: null };
  const m = raw.match(/(\d+)\s*-\s*(\d+)/);
  return m ? { hg: Number(m[1]), ag: Number(m[2]) } : { hg: null, ag: null };
};

// ---------- fixtures ----------
// The league id and country tell the top leagues apart ("Premier League" is also the
// name of many smaller leagues around the world).
function matchStmt(env, m) {
  const { hg, ag } = scoreOf(m.state);
  const lg = m.league || {};
  const c = m.country || {};
  const clock = m.state && m.state.clock != null && Number.isFinite(Number(m.state.clock)) ? Number(m.state.clock) : null;
  return env.DB.prepare(
    `INSERT INTO z_cmatches (id,league,league_id,country_code,country_name,home,away,home_logo,away_logo,home_id,away_id,kickoff,state,clock,hg,ag,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET league=excluded.league, league_id=excluded.league_id,
       country_code=excluded.country_code, country_name=excluded.country_name,
       home=excluded.home, away=excluded.away, home_logo=excluded.home_logo, away_logo=excluded.away_logo,
       home_id=excluded.home_id, away_id=excluded.away_id, kickoff=excluded.kickoff,
       state=excluded.state, clock=excluded.clock, hg=excluded.hg, ag=excluded.ag, updated_at=excluded.updated_at`
  ).bind(
    Number(m.id), lg.name || "", Number(lg.id) || null, c.code || null, c.name || null,
    m.homeTeam ? m.homeTeam.name : "", m.awayTeam ? m.awayTeam.name : "",
    m.homeTeam ? m.homeTeam.logo || null : null, m.awayTeam ? m.awayTeam.logo || null : null,
    m.homeTeam ? Number(m.homeTeam.id) || null : null, m.awayTeam ? Number(m.awayTeam.id) || null : null,
    Math.floor(Date.parse(m.date) / 1000) || 0, (m.state && m.state.description) || "", clock, hg, ag, now()
  );
}
async function upsertMatch(env, m) {
  await matchStmt(env, m).run();
}

// Import the next days of real fixtures (cached: at most one import per 20 minutes).
// back = how many past days to include too (late matches that finished after midnight).
export async function syncFixtures(env, days = 2, back = 0) {
  if (!hasProvider(env)) return { error: "no_highlightly_key" };
  const fresh = await env.DB.prepare("SELECT MAX(updated_at) AS t FROM z_cmatches").first();
  if (fresh && fresh.t && now() - fresh.t < 1200) return { ok: true, cached: true };
  const all = [];
  for (let d = -back; d < days; d++) {
    const r = await hl(env, "/matches", { params: { date: ymd(d), timezone: "UTC", limit: 100 }, cacheMin: 10 });
    if (r.error) {
      await note(env, { error: r.error, tries: r.tries || null, date: ymd(d), imported: 0, at: now() });
      return { error: r.error, imported: 0 };
    }
    for (const m of r.data.data || []) {
      if (!m.league || !m.homeTeam || !m.awayTeam) continue;
      if (BLOCKED.test(String(m.league.name || ""))) continue;
      all.push(m);
    }
  }
  // Prefer the big leagues; if the provider names them differently, keep everything real.
  // A match that belongs to an open round is always refreshed, whatever its league name,
  // so its result arrives and the round can settle.
  let openExt = new Set();
  try {
    const rows = (await env.DB.prepare(
      "SELECT m.ext_id FROM z_matches m JOIN z_rounds r ON r.id=m.round_id WHERE r.status='open' AND m.ext_id IS NOT NULL"
    ).all()).results || [];
    openExt = new Set(rows.map((x) => String(x.ext_id)));
  } catch (e) { /* no open rounds yet */ }
  let chosen = all.filter((m) => leagueOk(m.league.name) || openExt.has(String(m.id)));
  if (!chosen.length) chosen = all;
  let imported = 0;
  for (const m of chosen) { await upsertMatch(env, m); imported++; }
  await note(env, { error: null, imported, seen: all.length, base: activeBase(), days, at: now() });
  return { ok: true, imported, seen: all.length };
}

// The five best leagues, by id: England, Spain, Italy, Germany, France.
// Each id is asked for one day, so a busy day cannot push the big leagues out of the page.
const TOP_LEAGUE_IDS = [33973, 119924, 115669, 67162, 52695];
// The week of fixtures for the Saturday round: 7 days from startDate. First one call per
// top league per day (5 x 7 = 35), then one general call per day as a fallback (7).
// 42 requests in total, split into small steps to stay under the Worker subrequest limit.
function weekTasks(startDate) {
  const base = Date.parse(startDate + "T00:00:00Z");
  if (!Number.isFinite(base)) return null;
  const dates = [];
  for (let i = 0; i < 7; i++) dates.push(new Date(base + i * 86400000).toISOString().slice(0, 10));
  const tasks = [];
  for (const date of dates) for (const leagueId of TOP_LEAGUE_IDS) tasks.push({ date, leagueId });
  for (const date of dates) tasks.push({ date });
  return tasks;
}
// One step of the weekly sync: up to maxCalls provider calls, progress saved in z_meta.
export async function syncWeekStep(env, startDate, maxCalls = 12) {
  if (!hasProvider(env)) return { error: "no_highlightly_key" };
  const tasks = weekTasks(startDate);
  if (!tasks) return { error: "bad_date" };
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS z_meta (k TEXT PRIMARY KEY, v TEXT)").run().catch(() => {});
  const key = "hl_week:" + startDate;
  const row = await env.DB.prepare("SELECT v FROM z_meta WHERE k=?").bind(key).first().catch(() => null);
  let st = null;
  try { st = row && row.v ? JSON.parse(row.v) : null; } catch (e) { st = null; }
  if (st && st.done) return { ok: true, done: true, imported: Number(st.imported) || 0 };
  const chosen = new Map();
  let i = (st && Number(st.next)) || 0, calls = 0, errors = 0;
  for (; i < tasks.length && calls < maxCalls; i++) {
    const t = tasks[i];
    calls++;
    const params = t.leagueId
      ? { leagueId: t.leagueId, date: t.date, timezone: "UTC", limit: 100 }
      : { date: t.date, timezone: "UTC", limit: 100 };
    const r = await hl(env, "/matches", { params, cacheMin: 60 * 12 });
    if (r.error) { errors++; continue; }
    for (const m of (r.data && r.data.data) || []) {
      if (!m.league || !m.homeTeam || !m.awayTeam) continue;
      if (BLOCKED.test(String(m.league.name || ""))) continue;
      if (!chosen.has(Number(m.id))) chosen.set(Number(m.id), m);
    }
  }
  const stmts = [...chosen.values()].map((m) => matchStmt(env, m));
  for (let k = 0; k < stmts.length; k += 40) await env.DB.batch(stmts.slice(k, k + 40));
  const done = i >= tasks.length;
  const imported = ((st && Number(st.imported)) || 0) + stmts.length;
  await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .bind(key, JSON.stringify({ next: i, imported, done, at: now() })).run();
  if (done) await note(env, { error: null, imported, seen: imported, base: activeBase(), days: 7, week: startDate, at: now() });
  return { ok: true, done, next: i, total: tasks.length, imported: stmts.length, calls, errors };
}

// Live refresh: one general call for today's fixtures updates state, clock and the
// current score of every match stored today. Used by the cron only while a round
// has a match in play, so it stays inside the free daily request budget.
export async function syncLiveDay(env) {
  if (!hasProvider(env)) return { error: "no_highlightly_key" };
  const date = ymd(0);
  const r = await hl(env, "/matches", { params: { date, timezone: "UTC", limit: 100 }, cacheMin: 1 });
  if (r.error) return { error: r.error };
  const dayStart = Math.floor(Date.parse(date + "T00:00:00Z") / 1000);
  const stmts = [];
  for (const m of (r.data && r.data.data) || []) {
    if (!m.league || !m.homeTeam || !m.awayTeam) continue;
    const k = Math.floor(Date.parse(m.date) / 1000) || 0;
    if (k < dayStart - 4 * 3600 || k > dayStart + 30 * 3600) continue;
    stmts.push(matchStmt(env, m));
  }
  for (let i = 0; i < stmts.length; i += 40) await env.DB.batch(stmts.slice(i, i + 40));
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS z_meta (k TEXT PRIMARY KEY, v TEXT)").run().catch(() => {});
  await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES ('hl_live',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .bind(JSON.stringify({ imported: stmts.length, at: now() })).run().catch(() => {});
  return { ok: true, imported: stmts.length };
}

// ---------- lineups ----------
const flatten = (team) => {
  const starters = [];
  for (const row of (team && team.initialLineup) || []) for (const p of row || []) starters.push(p);
  const subs = (team && team.substitutes) || [];
  return { starters, subs, formation: (team && team.formation) || null };
};

async function storeTeam(env, matchId, side, teamId, players, { predicted, logo } = {}) {
  await env.DB.prepare("DELETE FROM z_match_lineups WHERE match_id=? AND team=?").bind(matchId, side).run();
  const stmts = players.map((p) => env.DB.prepare(
    `INSERT INTO z_match_lineups (match_id,team,team_id,player_id,name,position,shirt,starter,sub_for,rating,photo,predicted)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(
    matchId, side, teamId || null, String(p.id != null ? p.id : p.name), String(p.name || ""), normPos(p.position),
    p.number != null ? Number(p.number) : null, p.starter ? 1 : 0, p.sub_for || null,
    p.rating != null ? Number(p.rating) : null, p.photo || logo || null, predicted ? 1 : 0
  ));
  if (stmts.length) await env.DB.batch(stmts);
}

// The provider only publishes players inside a match lineup, and an official lineup
// appears 40 minutes before kickoff. Before that the predicted XI is the team's most
// recent finished match, cached per team so a day of usage stays inside the free quota.
async function savedXi(env, teamId) {
  try {
    const r = await env.DB.prepare("SELECT lineup, updated_at FROM z_squad_cache WHERE team_id=?").bind(teamId).first();
    if (!r || !r.lineup || now() - Number(r.updated_at) > 7 * 86400) return null;
    const p = JSON.parse(r.lineup);
    return Array.isArray(p) && p.length >= 11 ? p : null;
  } catch (e) { return null; }
}
async function saveXi(env, teamId, players) {
  try {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS z_squad_cache (team_id INTEGER PRIMARY KEY, lineup TEXT, updated_at INTEGER)").run();
    await env.DB.prepare(
      "INSERT INTO z_squad_cache (team_id,lineup,updated_at) VALUES (?,?,?) ON CONFLICT(team_id) DO UPDATE SET lineup=excluded.lineup, updated_at=excluded.updated_at"
    ).bind(teamId, JSON.stringify(players), now()).run();
  } catch (e) { /* the challenge still works without the cache */ }
}

async function predictedFromHistory(env, cm, side, teamId, logo) {
  if (!teamId) return 0;
  let xi = await savedXi(env, teamId);
  if (!xi) {
    const last = await hl(env, "/last-five-games", { params: { teamId }, cacheMin: 60 * 12 });
    if (last.error) return 0;
    const games = Array.isArray(last.data) ? last.data : (last.data && last.data.data) || [];
    const finished = games.filter((g) =>
      String((g.state && g.state.description) || "").startsWith("Finished") && Number(g.id) !== Number(cm.id));
    if (!finished.length) return 0;
    finished.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    const lg = await hl(env, "/lineups/" + finished[0].id, { cacheMin: 60 * 24 });
    if (lg.error) return 0;
    const body = lg.data && lg.data.data ? lg.data.data : lg.data;
    const block = [body && body.homeTeam, body && body.awayTeam].find((t) => t && Number(t.id) === Number(teamId));
    if (!block) return 0;
    const { starters, subs } = flatten(block);
    if (starters.length < 11) return 0;
    xi = [
      ...starters.map((p) => ({ id: p.id, name: p.name, position: p.position, number: p.number, starter: 1 })),
      ...subs.map((p) => ({ id: p.id, name: p.name, position: p.position, number: p.number, starter: 0 })),
    ];
    await saveXi(env, teamId, xi);
  }
  const players = xi.map((p) => ({ id: p.id, name: p.name, position: p.position, number: p.number, starter: !!p.starter }));
  if (players.filter((p) => p.starter).length < 11) return 0;
  await storeTeam(env, cm.id, side, teamId, players, { predicted: true, logo });
  return 11;
}

// Make sure both teams have XI players stored: the official lineup when it is out,
// the predicted XI from each team's last match before that.
export async function prepareLineups(env, cm, { force = false } = {}) {
  if (!cm || !hasProvider(env)) return { error: "no_highlightly_key" };
  const count = await env.DB.prepare(
    "SELECT team, SUM(starter) AS n, SUM(predicted) AS p FROM z_match_lineups WHERE match_id=? GROUP BY team"
  ).bind(cm.id).all();
  const rows = count.results || [];
  const got = (side) => (rows.find((x) => x.team === side) || {}).n || 0;
  const ready = got("home") >= 11 && got("away") >= 11;
  const official = ready && !rows.some((x) => Number(x.p) > 0);
  if (ready && official) return { ok: true, cached: true };
  if (!force && cm.lineups_at && now() - Number(cm.lineups_at) < 600) return { ok: true, cached: true, pending: !ready };

  let filled = 0;
  // The published XI only exists from 40 minutes before kickoff; do not spend a request before that.
  if ((Number(cm.kickoff) - now()) / 60 <= 45) {
    const r = await hl(env, "/lineups/" + cm.id, { cacheMin: 5 });
    if (!r.error && r.data) {
      const body = r.data.data && (r.data.data.homeTeam || r.data.data.awayTeam) ? r.data.data : r.data;
      for (const [side, team, id] of [["home", body.homeTeam, cm.home_id], ["away", body.awayTeam, cm.away_id]]) {
        const { starters, subs } = flatten(team);
        if (starters.length >= 11) {
          const players = [
            ...starters.map((p) => ({ ...p, starter: true })),
            ...subs.map((p) => ({ ...p, starter: false })),
          ];
          await storeTeam(env, cm.id, side, id, players, { predicted: false, logo: team && team.logo });
          filled++;
        }
      }
    }
  }
  let predicted = false;
  if (filled < 2) {
    for (const [side, id, logo] of [["home", cm.home_id, cm.home_logo], ["away", cm.away_id, cm.away_logo]]) {
      if (got(side) >= 11) continue;
      await predictedFromHistory(env, cm, side, id, logo);
    }
    predicted = true;
  }
  await env.DB.prepare("UPDATE z_cmatches SET lineups_at=? WHERE id=?").bind(now(), cm.id).run();
  const after = (await env.DB.prepare(
    "SELECT team, SUM(starter) AS n FROM z_match_lineups WHERE match_id=? GROUP BY team"
  ).bind(cm.id).all()).results || [];
  return { ok: true, predicted, ready: after.filter((x) => Number(x.n) >= 11).length >= 2 };
}

// Diagnostic for /api/health?lineup=1: why a match has (or has not) an XI ready.
export async function diagnoseLineups(env, matchId = 0) {
  const m = matchId
    ? await providerMatch(env, matchId)
    : await env.DB.prepare("SELECT * FROM z_cmatches WHERE kickoff > ? ORDER BY kickoff LIMIT 1").bind(now()).first();
  if (!m) return { error: "no_match" };
  const prep = await prepareLineups(env, m, { force: true }).catch((e) => ({ error: String(e) }));
  const rows = (await env.DB.prepare(
    "SELECT team, SUM(starter) AS starters, SUM(predicted) AS predicted, COUNT(*) AS total FROM z_match_lineups WHERE match_id=? GROUP BY team"
  ).bind(m.id).all()).results || [];
  const lprobe = await hl(env, "/lineups/" + m.id);
  const history = async (teamId) => {
    if (!teamId) return { error: "no_team_id" };
    const r = await hl(env, "/last-five-games", { params: { teamId } });
    if (r.error) return { error: r.error };
    const games = Array.isArray(r.data) ? r.data : (r.data && r.data.data) || [];
    const last = games.filter((g) => String((g.state && g.state.description) || "").startsWith("Finished"))
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))[0] || null;
    return {
      count: games.length,
      last: last && { id: last.id, date: last.date, home: last.homeTeam && last.homeTeam.name, away: last.awayTeam && last.awayTeam.name },
      cached: Boolean(await savedXi(env, teamId)),
    };
  };
  return {
    match: { id: m.id, home: m.home, away: m.away, home_id: m.home_id, away_id: m.away_id, kickoff: m.kickoff, lineups_at: m.lineups_at },
    prep, rows,
    probes: {
      lineups: lprobe.error ? { error: lprobe.error } : { ok: true },
      history_home: await history(m.home_id),
      history_away: await history(m.away_id),
    },
  };
}

// ---------- ratings ----------
export async function syncRatings(env, cm) {
  if (!cm || !hasProvider(env)) return { error: "no_highlightly_key" };
  if (cm.ratings_at && now() - cm.ratings_at < 600) return { ok: true, cached: true };
  const r = await hl(env, "/box-score/" + cm.id, { cacheMin: 5 });
  if (r.error) return { error: r.error };
  let rated = 0;
  for (const group of r.data || []) {
    const teamSide = Number(group.team && group.team.id) === Number(cm.home_id) ? "home" : "away";
    for (const p of group.players || []) {
      const rating = p.matchRating != null ? Number(p.matchRating) : null;
      const photo = p.logo || null;
      const upd = await env.DB.prepare(
        "UPDATE z_match_lineups SET rating=COALESCE(?,rating), photo=COALESCE(?,photo) WHERE match_id=? AND player_id=?"
      ).bind(Number.isFinite(rating) ? rating : null, photo, cm.id, String(p.id)).run();
      if (!upd.meta.changes) {
        // substitutes that were not in the lineup grid still matter for replacing a missing starter
        await env.DB.prepare(
          `INSERT OR IGNORE INTO z_match_lineups (match_id,team,team_id,player_id,name,position,shirt,starter,sub_for,rating,photo,predicted)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,0)`
        ).bind(cm.id, teamSide, group.team ? group.team.id : null, String(p.id), String(p.name || ""),
          normPos(p.position), p.shirtNumber != null ? Number(p.shirtNumber) : null,
          p.isSubstitute ? 0 : 1, null, Number.isFinite(rating) ? rating : null, photo).run();
      }
      if (Number.isFinite(rating)) rated++;
    }
  }
  // final score + state
  const det = await hl(env, "/matches/" + cm.id, { cacheMin: 2 });
  if (!det.error && det.data) {
    const m = det.data.data || det.data;
    const { hg, ag } = scoreOf(m.state);
    await env.DB.prepare("UPDATE z_cmatches SET hg=?,ag=?,state=?,clock=?,updated_at=? WHERE id=?")
      .bind(hg, ag, (m.state && m.state.description) || cm.state || "",
        m.state && m.state.clock != null ? Number(m.state.clock) : cm.clock, now(), cm.id).run();
  }
  await env.DB.prepare("UPDATE z_cmatches SET ratings_at=? WHERE id=?").bind(now(), cm.id).run();
  return { ok: true, rated };
}

// ---------- read helpers ----------
export async function providerMatch(env, id) {
  return env.DB.prepare("SELECT * FROM z_cmatches WHERE id=?").bind(Number(id)).first();
}
export async function upcoming(env, limit = 20) {
  return (await env.DB.prepare(
    `SELECT * FROM z_cmatches WHERE kickoff > ? ORDER BY kickoff LIMIT ?`
  ).bind(now() + 20 * 60, limit).all()).results || [];
}
export async function dueForRatings(env) {
  return (await env.DB.prepare(
    `SELECT * FROM z_cmatches WHERE hg IS NULL AND kickoff < ? AND kickoff > ? ORDER BY kickoff DESC LIMIT 5`
  ).bind(now(), now() - 6 * 3600).all()).results || [];
}
