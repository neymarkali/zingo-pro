/* ZINGO app — تحدي الصديق (1v1).
   One real match, two players, 11 picks each in turn (10s per pick).
   The captain counts twice; points come from the match ratings.
   The server (/api/challenge/*) owns the rules; this file only shows the state. */
import { api, errorText } from "./api.js";

const ORDER = ["GK", "DEF", "DEF", "DEF", "DEF", "MID", "MID", "MID", "FWD", "FWD", "FWD"];
const POS_AR = { GK: "حارس", DEF: "مدافع", MID: "وسط", FWD: "هجوم" };
const PICK_SECONDS = 10;

const h = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const C = {
  view: "list",      // list | pick | room
  list: null,        // null = loading
  listAt: 0,
  listErr: "",
  opts: null,        // null = loading
  optsAt: 0,
  optsErr: "",
  s: null,           // server state of the open room
  err: "",
  code: "",
  show: "me",
  busy: false,
  left: null,
  leftAt: 0,
  pollAt: 0,
  sig: "",
  host: null,
  ctx: null,
};

const active = () => !!(C.host && C.host.isConnected);
const errMsg = (e) => errorText(e);
const haptic = (ms) => { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) { /* no haptics */ } };
const fmt1 = (n) => (n == null || n === "" || !Number.isFinite(Number(n)) ? "—" : Number(n).toFixed(1));
const fmtKick = (ts) => new Date(ts * 1000).toLocaleString("ar", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

function initials(name) {
  const s = String(name || "").trim();
  if (!s) return "؟";
  const parts = s.split(/\s+/);
  if (parts.length >= 2 && /[A-Za-z]/.test(s)) return (parts[0][0] + parts[1][0]).toUpperCase();
  return s.replace(/^ال/, "").slice(0, 2);
}

const shortName = (n) => {
  const s = String(n || "").trim();
  if (s.length <= 12) return s;
  const parts = s.split(/\s+/);
  return parts[parts.length - 1].slice(0, 12);
};

/* a team badge with an initials fallback under the picture */
const crest = (name, logo, cls = "") =>
  `<span class="ch-crest-wrap ${cls}"><span class="ch-crest-fb">${h(initials(name))}</span>${
    logo ? `<img class="ch-crest" src="${h(logo)}" alt="" loading="lazy" onerror="this.remove()">` : ""
  }</span>`;

async function copyText(text, okMsg) {
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); ok = true; }
  } catch (e) { /* fall through to the textarea trick */ }
  if (!ok) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand("copy");
      ta.remove();
    } catch (e) { /* the toast below tells the player to copy by hand */ }
  }
  toast(ok ? okMsg : "انسخ الكود يدوياً: " + text);
}

function toast(msg) {
  if (C.ctx && C.ctx.toast) C.ctx.toast(msg);
}

/* ---------------- data ---------------- */
function sigOf(st) {
  const c = st && st.challenge;
  if (!c) return "";
  return JSON.stringify({
    id: c.id, status: c.status, turn: c.turn, can: c.can_pick, next: c.next_position,
    me: c.me && [c.me.count, c.me.locked, c.me.captain, (c.me.picks || []).map((p) => p.player_id + ":" + (p.auto ? 1 : 0))],
    opp: c.opp && [c.opp.count, c.opp.captain, (c.opp.picks || []).map((p) => p.player_id)],
    opp_name: c.opp_name, result: c.result, cap: c.captain_pick, ready: c.ready_for_captain,
    reason: c.cancel_reason, predicted: c.match && c.match.predicted,
  });
}

function sync(st) {
  C.s = st;
  C.pollAt = Date.now();
  C.sig = sigOf(st);
  const c = st && st.challenge;
  if (c && c.status === "drafting") { C.left = Number(c.seconds_left) || 0; C.leftAt = Date.now(); }
  else C.left = null;
}

async function loadList(force) {
  if (C.list !== null && !force && Date.now() - C.listAt < 4000) return;
  if (C.list === null) { C.listErr = ""; paint(); }
  try {
    const r = await api.challengeList();
    C.list = Array.isArray(r.challenges) ? r.challenges : [];
    C.listErr = "";
    C.listAt = Date.now();
  } catch (e) {
    if (C.list === null) C.listErr = errMsg(e);
  }
  if (active() && C.view === "list") paint();
}

async function loadOptions() {
  C.optsErr = "";
  C.opts = null;
  if (active() && C.view === "pick") paint();
  try {
    const r = await api.challengeOptions();
    C.opts = Array.isArray(r.matches) ? r.matches : [];
    C.optsAt = Date.now();
  } catch (e) {
    C.opts = [];
    C.optsErr = errMsg(e);
  }
  if (active() && C.view === "pick") paint();
}

/* ---------------- view: lobby ---------------- */
function rowHTML(x) {
  const settled = x.status === "settled";
  const win = settled && x.winner === x.side && x.winner !== "draw";
  const draw = settled && x.winner === "draw";
  let tagCls = "ch-tag", tagTxt = "";
  if (settled) { tagTxt = win ? "فزت 🏆" : draw ? "تعادل" : "خسرت"; tagCls += win ? " win" : draw ? " gold" : ""; }
  else if (x.status === "waiting") { tagTxt = "بانتظار صديقك"; tagCls += " gold"; }
  else if (x.status === "drafting") { tagTxt = "الاختيارات شغّالة"; tagCls += " live"; }
  else if (x.status === "locked") { tagTxt = "بانتظار التقييمات"; tagCls += " live"; }
  else { tagTxt = "ملغى"; }
  const match = x.home ? `<bdi dir="ltr">${h(x.home)} × ${h(x.away)}</bdi>` : "مباراة";
  const meta = [x.league ? h(x.league) : "", x.kickoff ? h(fmtKick(x.kickoff)) : ""].filter(Boolean).join(" · ");
  const score = settled ? `<span class="ch-score-mini" dir="ltr">${fmt1(x.mine)} - ${fmt1(x.opp)}</span>` : "";
  const ic = settled ? (win ? "🏆" : draw ? "🤝" : "⚔️") : x.status === "waiting" ? "✉️" : "⚔️";
  return `<button class="ch-row" data-act="open" data-id="${Number(x.id)}">
    <span class="ch-row-ic" aria-hidden="true">${ic}</span>
    <span class="ch-row-main">
      <span class="ch-row-opp"><bdi>${h(x.opp_name || "بانتظار صديق")}</bdi></span>
      <span class="ch-row-match">${match}</span>
      ${meta ? `<span class="ch-row-meta">${meta}</span>` : ""}
    </span>
    <span class="ch-row-side">${score}<span class="${tagCls}">${tagTxt}</span></span>
  </button>`;
}

const skelRows = (n) => Array.from({ length: n }).map(() => `<div class="ch-skel-row"></div>`).join("");

function htmlList() {
  let listBox;
  if (C.list === null) listBox = `<div class="ch-list">${skelRows(2)}</div>`;
  else if (C.listErr) {
    listBox = `<div class="ch-empty"><b>ما قدرنا نجيب تحدياتك</b><p>${h(C.listErr)}</p><button class="btn" data-act="retry" data-what="list">جرّب مرة تانية</button></div>`;
  } else if (C.list.length) listBox = `<div class="ch-list">${C.list.map(rowHTML).join("")}</div>`;
  else listBox = "";

  return `<div class="ch-page">
    <section class="ch-hero">
      <div class="ch-kicker">ZINGO ARENA · 1v1</div>
      <h2 class="ch-hero-title">تحدي الصديق</h2>
      <p class="ch-hero-sub">مباراة واحدة وتشكيلة لكل لاعب. اختاروا ١١ لاعب بالتناوب، وسجّل أعلى نقاط.</p>
      <div class="ch-tags"><span>⚡ 10 ثواني للاختيار</span><span>👑 الكابتن ×2</span><span>🎯 ١١ لاعب</span></div>
    </section>
    ${C.err ? `<div class="ch-alert">${h(C.err)}</div>` : ""}
    <button class="btn primary ch-cta" data-act="new">⚔️ ابدأ تحدي جديد</button>
    <section class="card ch-join-card">
      <div class="ch-card-head"><b>عندك كود من صاحبك؟</b><span class="ch-kicker">JOIN ROOM</span></div>
      <div class="ch-join-row">
        <input id="ch-code" class="ch-code-input" maxlength="6" placeholder="ABC123" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${h(C.code)}" aria-label="كود الدعوة">
        <button class="btn primary ch-join-btn" data-act="join">انضمام</button>
      </div>
      <p class="ch-hint">اكتب الكود المكوّن من 6 أحرف يلي وصلك من صاحبك.</p>
    </section>
    ${listBox ? `<section class="card ch-list-card">
      <div class="ch-card-head"><b>تحدياتي</b><span class="ch-count">${C.list ? C.list.length : "…"}</span></div>
      ${listBox}
    </section>` : ""}
    ${C.list && !C.list.length ? `<section class="card ch-how">
      <div class="ch-card-head"><b>كيف بيشتغل التحدي؟</b><span class="ch-kicker">HOW IT WORKS</span></div>
      <div class="ch-steps">
        <div class="ch-step"><b>١</b><span>اختَر مباراة لسا ما بلّشت، وابدأ تحدي جديد.</span></div>
        <div class="ch-step"><b>٢</b><span>ابعث الكود لصاحبك، وهو يكتبه من تاب «التحدي».</span></div>
        <div class="ch-step"><b>٣</b><span>اختاروا ١١ لاعب بالتناوب، وكل اختيار معه 10 ثواني.</span></div>
        <div class="ch-step"><b>٤</b><span>اختَر الكابتن (نقاطه ×2) وقفل تشكيلتك. النتيجة بعد تقييمات المباراة.</span></div>
      </div>
    </section>` : ""}
    <p class="ch-foot">التحدي مجاني · ما بينحسب بترتيب الجولة الأسبوعي وما بيعطي XP</p>
  </div>`;
}

/* ---------------- view: pick a match ---------------- */
function matchHTML(m) {
  const ready = !!m.lineups_ready;
  const checked = !ready && !!m.lineups_checked;
  const badge = ready
    ? `<span class="ch-pill ok">✓ التشكيلة جاهزة</span>`
    : checked
      ? `<span class="ch-pill off">التشكيلة مو متاحة حالياً</span>`
      : `<span class="ch-pill">تشكيلة متوقعة — منجرّبها عند البدء</span>`;
  return `<button class="ch-match ${ready ? "ready" : ""} ${checked ? "off" : ""}" data-act="match" data-id="${Number(m.id)}" data-src="${h(m.src || "match")}" ${checked ? "disabled" : ""}>
    <div class="ch-match-top"><span class="ch-league"><bdi>${h(m.round || "مباراة")}</bdi></span><span class="ch-when">${h(fmtKick(m.kickoff))}</span></div>
    <div class="ch-vs ch-vs-sm">
      <div class="ch-team">${crest(m.home, m.home_logo)}<b><bdi>${h(m.home)}</bdi></b></div>
      <span class="ch-vs-badge">VS</span>
      <div class="ch-team">${crest(m.away, m.away_logo)}<b><bdi>${h(m.away)}</bdi></b></div>
    </div>
    <div class="ch-match-foot">${badge}${checked ? `<span class="ch-go off">ما بتنفتح</span>` : `<span class="ch-go">ابدأ التحدي ‹</span>`}</div>
  </button>`;
}

function htmlPick() {
  let body;
  if (C.optsErr) {
    body = `<div class="card ch-empty"><b>ما قدرنا نجيب المباريات</b><p>${h(C.optsErr)}</p><button class="btn" data-act="retry" data-what="opts">جرّب مرة تانية</button></div>`;
  } else if (C.opts === null) {
    body = `<div class="ch-matches">${skelRows(3)}</div>`;
  } else if (!C.opts.length) {
    body = `<div class="card ch-empty"><b>ما في مباريات متاحة هلق</b><p>التحدي بدو مباراة لسا ما بلّشت. لما تنزل مباريات جديدة رح تلقاها هون.</p></div>`;
  } else {
    // ready lineups first, then unchecked ones, and the checked-but-unavailable last
    const rank = (m) => (m.lineups_ready ? 0 : m.lineups_checked ? 2 : 1);
    const sorted = [...C.opts].sort((a, b) => (rank(a) - rank(b)) || a.kickoff - b.kickoff);
    body = `<div class="ch-matches">${sorted.map(matchHTML).join("")}</div>`;
  }
  return `<div class="ch-page">
    <div class="ch-top">
      <button class="ch-back" data-act="back" aria-label="رجوع">‹</button>
      <div class="grow"><div class="ch-kicker">CHOOSE ARENA</div><div class="ch-top-title">اختَر المباراة</div></div>
    </div>
    <div class="ch-note">التشكيلة الرسمية بتنزل قبل المباراة بـ40 دقيقة؛ قبلها منستعمل التشكيلة المتوقعة من آخر مباراة للفريقين. المباريات يلي عليها «✓ التشكيلة جاهزة» بتنفتح فوراً، والي عليها «مو متاحة حالياً» المزوّد ما عنده تشكيلة إلها هلق.</div>
    ${C.err ? `<div class="ch-alert">${h(C.err)}</div>` : ""}
    ${body}
  </div>`;
}

/* ---------------- view: room ---------------- */
const miniMatch = (m) => `<div class="ch-mini-match">
  <div class="ch-mini-league"><bdi>${h(m.round || "ZINGO 1v1")}</bdi>${m.kickoff ? " · " + h(fmtKick(m.kickoff)) : ""}</div>
  <div class="ch-vs ch-vs-sm">
    <div class="ch-team">${crest(m.home, m.home_logo)}<b><bdi>${h(m.home)}</bdi></b></div>
    <span class="ch-vs-badge">VS</span>
    <div class="ch-team">${crest(m.away, m.away_logo)}<b><bdi>${h(m.away)}</bdi></b></div>
  </div>
</div>`;

function htmlWaiting(c) {
  const shareBtn = `<button class="btn ch-ticket-btn" data-act="sharecode">شارك الدعوة</button>`;
  return `<div class="ch-page">
    <div class="ch-top">
      <button class="ch-back" data-act="back" aria-label="رجوع">‹</button>
      <div class="grow"><div class="ch-kicker">WAITING ROOM</div><div class="ch-top-title">تحدي جديد</div></div>
      <span class="ch-tag gold">بانتظار صديقك</span>
    </div>
    ${C.err ? `<div class="ch-alert">${h(C.err)}</div>` : ""}
    <section class="ch-hero ch-wait">
      <div class="ch-kicker">INVITE CODE</div>
      <h2 class="ch-hero-title">ابعث الكود لصاحبك</h2>
      <p class="ch-hero-sub">صاحبك يفتح تاب «التحدي» بالتطبيق، يكتب الكود، وتبلّشون الاختيارات فوراً.</p>
      ${miniMatch(c.match)}
      <div class="ch-ticket">
        <small>ZINGO ROOM CODE</small>
        <div class="ch-code" dir="ltr">${h(c.code)}</div>
        <div class="ch-ticket-actions">
          <button class="btn primary ch-ticket-btn" data-act="copycode">انسخ الكود</button>
          ${shareBtn}
        </div>
      </div>
      <div class="ch-steps">
        <div class="ch-step"><b>١</b><span>ابعث الكود لصاحبك.</span></div>
        <div class="ch-step"><b>٢</b><span>يفتح تاب «التحدي» ويكتب الكود.</span></div>
        <div class="ch-step"><b>٣</b><span>تبلّش الاختيارات — قبل صافرة البداية.</span></div>
      </div>
      <button class="ch-cancel" data-act="cancel">إلغاء التحدي</button>
    </section>
    <p class="ch-foot">هالغرفة بتنفتح لحالها أول ما يدخل صاحبك.</p>
  </div>`;
}

function pitch(side, c, st) {
  const m = c.match;
  const team = side === "home" ? m.home : m.away;
  const logo = side === "home" ? m.home_logo : m.away_logo;
  const list = (st.lineups && st.lineups[side]) || [];
  const starters = list.filter((p) => p.starter);
  const taken = new Set((st.taken || []).map((t) => t.player_id));
  const myOrder = {};
  for (const p of c.me.picks || []) myOrder[p.player_id] = p.pick_no;
  const cap = c.me.captain;
  const can = c.can_pick;
  const need = c.next_position;
  const rows = ["FWD", "MID", "DEF", "GK"].map((pos) => {
    const ps = starters.filter((p) => p.position === pos);
    if (!ps.length) return "";
    return `<div class="ch-line">${ps.map((p) => {
      const isMine = Object.prototype.hasOwnProperty.call(myOrder, p.player_id);
      const isTheirs = taken.has(p.player_id) && !isMine;
      const pickable = can && !taken.has(p.player_id) && (need === "ANY" || p.position === need);
      const cls = ["ch-pl", isMine ? "mine" : "", isTheirs ? "theirs" : "", pickable ? "pick" : "", cap === p.player_id ? "cap" : ""].filter(Boolean).join(" ");
      const attr = pickable ? ` data-act="pick" data-v="${h(p.player_id)}"` : " disabled";
      return `<button class="${cls}"${attr}>
        ${cap === p.player_id ? '<span class="ch-cap">C</span>' : ""}
        ${isMine && cap !== p.player_id ? `<span class="ch-ord">${Number(myOrder[p.player_id]) || ""}</span>` : ""}
        <span class="ch-pl-img">${p.photo ? `<img src="${h(p.photo)}" alt="" loading="lazy" onerror="this.remove()">` : ""}<b>${p.shirt == null ? "" : h(p.shirt)}</b></span>
        <span class="ch-pl-nm"><bdi>${h(shortName(p.name))}</bdi></span>
        <span class="ch-pl-ps">${POS_AR[p.position] || ""}</span>
      </button>`;
    }).join("")}</div>`;
  }).join("");
  return `<section class="ch-pitch">
    <div class="ch-pitch-head">
      <span class="ch-pitch-tag">${side === "home" ? "HOME" : "AWAY"}</span>
      ${crest(team, logo, "sm")}
      <b><bdi>${h(team)}</bdi></b>
      <span class="ch-pitch-form">4-3-3</span>
    </div>
    <div class="ch-field">${rows || `<div class="ch-field-empty">التشكيلة لسا ما نزلت</div>`}</div>
  </section>`;
}

function squadHTML(c) {
  if (c.me.count < 11) return "";
  const locked = !!c.me.locked;
  const cap = c.me.captain;
  return `<section class="card ch-cap-card">
    <div class="ch-card-head"><b>${locked ? "تشكيلتك مقفلة" : "اختَر الكابتن"}</b><span class="ch-kicker">${locked ? "LOCKED" : "CAPTAIN ×2"}</span></div>
    <p class="ch-hint" style="margin:0 0 10px">نقاط الكابتن بتنحسب مرتين. بعد ما تقفل التشكيلة ما في تعديل.</p>
    <div class="ch-caps">${c.me.picks.map((p) => `<button class="ch-capbtn ${cap === p.player_id ? "on" : ""}" ${locked ? "disabled" : `data-act="cap" data-v="${h(p.player_id)}"`}><bdi>${h(shortName(p.name))}</bdi>${cap === p.player_id ? " ⭐" : ""}</button>`).join("")}</div>
    ${locked
      ? `<div class="ch-locked-note">✓ تشكيلتك مقفلة — استنى الخصم أو التقييمات.</div>`
      : `<button class="btn primary ch-cta-sm" data-act="lock" ${cap ? "" : "disabled"}>${cap ? "اقفل التشكيلة ✓" : "اختَر الكابتن أول"}</button>`}
  </section>`;
}

function htmlDraft(c, st) {
  const picking = c.status === "drafting" && c.turn === c.side && c.me.count < 11;
  const left = picking ? (C.left == null ? PICK_SECONDS : Math.max(0, C.left - (Date.now() - C.leftAt) / 1000)) : null;
  const hint = c.status === "locked"
    ? "التشكيلة مقفلة — النتيجة بتنعلن بعد ما تكتمل تقييمات اللاعبين."
    : c.me.count >= 11
      ? (c.opp.count >= 11 ? "الاثنين خلصوا — اختَر الكابتن وقفل تشكيلتك." : "خلصت اختياراتك — استنى الخصم يكمّل.")
      : picking
        ? (c.next_position === "ANY"
          ? `دورك! اختَر أي لاعب لسا متبقي (${c.me.count + 1}/11)`
          : `دورك! اختَر ${POS_AR[c.next_position] || "لاعب"} (${c.me.count + 1}/11)`)
        : `الخصم ${c.opp_name ? `<bdi>${h(c.opp_name)}</bdi>` : ""} عم يختار… (${c.opp.count}/11)`;
  const timer = picking
    ? `<div class="ch-timer ${left <= 3 ? "hot" : ""}" id="ch-timer" style="--p:${Math.max(0, Math.min(100, (left / PICK_SECONDS) * 100))}%"><span id="ch-sec">${Math.ceil(left)}</span></div>`
    : `<span class="ch-tag ${c.status === "locked" || c.me.locked ? "live" : "gold"}">${c.status === "locked" ? "بانتظار التقييمات" : c.me.locked ? "تشكيلتك مقفلة" : c.turn === c.side && c.me.count < 11 ? "دورك" : "الخصم يختار"}</span>`;
  const title = c.opp_name
    ? `<bdi>${h(c.opp_name)}</bdi> <span class="ch-vs-word">VS</span> أنت`
    : "غرفة التحدي";
  const prog = Math.round((c.me.count / 11) * 100);
  const oppProg = Math.round((c.opp.count / 11) * 100);
  const oppLabel = c.opp_name ? `<bdi>${h(shortName(c.opp_name))}</bdi>` : "الخصم";
  return `<div class="ch-page">
    <div class="ch-top">
      <button class="ch-back" data-act="back" aria-label="رجوع">‹</button>
      <div class="grow"><div class="ch-kicker">DRAFT BATTLE</div><div class="ch-top-title">${title}</div></div>
      ${timer}
    </div>
    ${C.err ? `<div class="ch-alert">${h(C.err)}</div>` : ""}
    <section class="ch-arena">
      <div class="ch-arena-top">
        <span class="ch-live"><i></i>${c.status === "locked" ? "FULL TIME SOON" : "ARENA LIVE"}</span>
        <span class="ch-arena-league"><bdi>${h(c.match.round || "ZINGO 1v1")}</bdi></span>
      </div>
      <div class="ch-vs">
        <div class="ch-team">${crest(c.match.home, c.match.home_logo)}<b><bdi>${h(c.match.home)}</bdi></b><small>HOME</small></div>
        <span class="ch-vs-badge">VS</span>
        <div class="ch-team">${crest(c.match.away, c.match.away_logo)}<b><bdi>${h(c.match.away)}</bdi></b><small>AWAY</small></div>
      </div>
      <div class="ch-prog"><span>تشكيلتك <b>${c.me.count}/11</b></span><div class="ch-bar"><i style="width:${prog}%"></i></div></div>
      <div class="ch-prog opp"><span>${oppLabel} <b>${c.opp.count}/11</b></span><div class="ch-bar"><i style="width:${oppProg}%"></i></div></div>
      <div class="ch-turn ${picking ? "me" : ""}">${hint}</div>
      ${c.match.predicted ? `<div class="ch-arena-note">التشكيلات متوقعة — إذا نزلت الرسمية بتتحدّث لحالها.</div>` : ""}
    </section>
    ${pitch("home", c, st)}
    ${pitch("away", c, st)}
    ${c.status === "locked"
      ? `<section class="ch-waitbox"><b>بانتظار التقييمات</b><p>النتيجة ما بتنعلن إلا بعد ما تكتمل تقييمات اللاعبين بالمباراة.</p></section>`
      : squadHTML(c)}
  </div>`;
}

function htmlResult(c) {
  const r = c.result;
  const win = r.outcome === "win", draw = r.outcome === "draw";
  const side = C.show === "opp" ? "opp" : "me";
  const pack = side === "me" ? c.me : c.opp;
  const picks = (pack.picks || []).slice().sort((a, b) => (b.rating || 0) - (a.rating || 0));
  const rows = picks.map((p) => `<div class="ch-rrow ${pack.captain === p.player_id ? "cap" : ""}">
      <span class="ch-rating" dir="ltr">${p.rating == null ? "—" : fmt1(p.rating)}</span>
      <span class="ch-rrow-main">
        <b><bdi>${h(p.name || p.player_id)}</bdi></b>
        <small>${POS_AR[p.position] || ""}${p.auto ? " · اختيار تلقائي" : ""}</small>
      </span>
      ${pack.captain === p.player_id ? '<span class="ch-rbadge">كابتن ×2</span>' : ""}
    </div>`).join("");
  const total = side === "me" ? r.mine : r.opp;
  const oppName = c.opp_name || "الخصم";
  return `<div class="ch-page">
    <div class="ch-top">
      <button class="ch-back" data-act="back" aria-label="رجوع">‹</button>
      <div class="grow"><div class="ch-kicker">FINAL WHISTLE</div><div class="ch-top-title">نتيجة التحدي</div></div>
    </div>
    <section class="ch-result ${win ? "win" : draw ? "draw" : "loss"}">
      <div class="ch-kicker">${win ? "VICTORY" : draw ? "DRAW" : "DEFEAT"}</div>
      <h2 class="ch-res-title">${win ? "فزت! 🏆" : draw ? "تعادل 🤝" : "خسرت"}</h2>
      <div class="ch-score" dir="ltr"><b class="${win ? "me" : ""}">${fmt1(r.mine)}</b><span>:</span><b class="${r.outcome === "loss" ? "opp" : ""}">${fmt1(r.opp)}</b></div>
      <div class="ch-res-names"><span>أنت</span> <i>VS</i> <bdi>${h(oppName)}</bdi></div>
      <div class="ch-mini-league" style="margin-top:6px"><bdi dir="ltr">${h(c.match.home)} × ${h(c.match.away)}</bdi></div>
    </section>
    <section class="card ch-squad-card">
      <div class="ch-seg">
        <button class="ch-seg-btn ${side === "me" ? "on" : ""}" data-act="show" data-v="me">تشكيلتك</button>
        <button class="ch-seg-btn ${side === "opp" ? "on" : ""}" data-act="show" data-v="opp">تشكيلة الخصم</button>
      </div>
      <div class="ch-rlist">${rows || '<div class="ch-empty"><p>ما في اختيارات لهالتشكيلة.</p></div>'}</div>
      <div class="ch-rtotal"><span>${side === "me" ? "مجموعك" : "مجموع الخصم"}</span><b dir="ltr">${fmt1(total)}</b></div>
    </section>
    <p class="ch-foot">النقاط من تقييم كل لاعب بالمباراة · الكابتن محسوب مرتين</p>
    <button class="btn primary ch-cta" data-act="new">⚔️ تحدي جديد</button>
    <button class="btn ch-cta-ghost" data-act="back">رجوع لتحدياتي</button>
  </div>`;
}

function htmlCancelled(c) {
  const txt = {
    no_opponent: "صاحبك ما دخل قبل بداية المباراة، فانلغى التحدي.",
    no_lineup: "ما قدرنا نجهز تشكيلة اللاعبين لهالمباراة، فانلغى التحدي.",
    match_started: "بلّشت المباراة قبل ما تخلص الاختيارات، فانلغى التحدي.",
    cancelled: "انلغى التحدي.",
  }[c.cancel_reason] || "انلغى التحدي.";
  return `<div class="ch-page">
    <div class="ch-top">
      <button class="ch-back" data-act="back" aria-label="رجوع">‹</button>
      <div class="grow"><div class="ch-kicker">ROOM CLOSED</div><div class="ch-top-title">التحدي</div></div>
    </div>
    <section class="ch-hero ch-wait">
      <div class="ch-kicker">MATCH CANCELLED</div>
      <h2 class="ch-hero-title">انلغى التحدي</h2>
      <p class="ch-hero-sub">${h(txt)}</p>
    </section>
    <button class="btn primary ch-cta" data-act="new">⚔️ ابدأ تحدي جديد</button>
    <button class="btn ch-cta-ghost" data-act="back">رجوع لتحدياتي</button>
  </div>`;
}

function htmlRoom() {
  const st = C.s, c = st && st.challenge;
  if (!c) return htmlList();
  if (c.status === "cancelled") return htmlCancelled(c);
  if (c.status === "settled") return htmlResult(c);
  if (c.status === "waiting") return htmlWaiting(c);
  return htmlDraft(c, st);
}

function html() {
  if (C.view === "pick") return htmlPick();
  if (C.view === "room" && C.s) return htmlRoom();
  return htmlList();
}

function paint() {
  const host = C.host;
  if (!host) return;
  const sc = document.getElementById("screen");
  const top = sc ? sc.scrollTop : 0;
  host.innerHTML = html();
  if (sc) sc.scrollTop = top;
  const inp = host.querySelector("#ch-code");
  if (inp) {
    inp.addEventListener("input", () => {
      const v = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
      if (inp.value !== v) inp.value = v;
      C.code = v;
    });
    inp.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); doJoin(); }
    });
  }
}

function scrollTop() {
  const sc = document.getElementById("screen");
  if (sc) sc.scrollTop = 0;
}

/* ---------------- actions ---------------- */
async function openRoom(id) {
  try {
    const st = await api.challengeState(id);
    sync(st);
    C.view = "room";
    C.show = "me";
    C.err = "";
    C.busy = false;
    paint();
    scrollTop();
  } catch (e) {
    C.busy = false;
    toast(errMsg(e));
    goList();
  }
}

function goList() {
  C.view = "list";
  C.s = null;
  C.err = "";
  C.show = "me";
  C.busy = false;
  paint();
  scrollTop();
  loadList(true);
}

async function doJoin() {
  if (C.busy) return;
  const inp = C.host && C.host.querySelector("#ch-code");
  const code = String((inp ? inp.value : C.code) || "").trim().toUpperCase();
  C.code = code;
  if (code.length < 4) { toast("اكتب كود الدعوة (6 أحرف)."); if (inp) inp.focus(); return; }
  C.busy = true;
  C.err = "";
  try {
    const r = await api.challengeJoin(code);
    C.code = "";
    C.busy = false;
    sync(r);
    C.view = "room";
    C.show = "me";
    C.err = "";
    paint();
    scrollTop();
    haptic(25);
    toast("دخلت التحدي ⚔️");
  } catch (e) {
    C.busy = false;
    C.err = errMsg(e);
    toast(C.err);
    paint();
  }
}

async function doCreate(matchId, src) {
  if (C.busy) return;
  C.busy = true;
  C.err = "";
  haptic(15);
  try {
    const r = await api.challengeCreate(matchId, src || "match");
    await openRoom(r.id);
  } catch (e) {
    C.busy = false;
    if (e.code === "lineups_unavailable") {
      C.err = "تشكيلة هالمباراة لسا مو متوفرة عند المزوّد — جرّب مباراة تانية عليها «✓ التشكيلة جاهزة».";
      toast("تشكيلة هالمباراة مو متوفرة — جرّب غيرها");
      loadOptions();
    } else {
      toast(errMsg(e));
      paint();
    }
  }
}

async function doPick(pid) {
  const c = C.s && C.s.challenge;
  if (!c || C.busy || !c.can_pick) return;
  C.busy = true;
  try {
    const st = await api.challengePick(c.id, pid);
    C.busy = false;
    sync(st);
    haptic(25);
    paint();
  } catch (e) {
    C.busy = false;
    toast(errMsg(e));
    try {
      const st = await api.challengeState(c.id);
      sync(st);
      paint();
    } catch (e2) { /* the poll will try again */ }
  }
}

async function doCap(pid) {
  const c = C.s && C.s.challenge;
  if (!c || C.busy || c.me.locked) return;
  C.busy = true;
  try {
    const st = await api.challengeCaptain(c.id, pid);
    C.busy = false;
    sync(st);
    haptic(15);
    paint();
  } catch (e) {
    C.busy = false;
    toast(errMsg(e));
  }
}

async function doLock() {
  const c = C.s && C.s.challenge;
  if (!c || C.busy) return;
  if (!c.captain_pick) { toast("اختَر الكابتن أول."); return; }
  C.busy = true;
  try {
    const r = await api.challengeLock(c.id);
    C.busy = false;
    if (r && r.challenge) sync(r);
    else { const st = await api.challengeState(c.id); sync(st); }
    haptic(25);
    toast("قفلنا تشكيلتك ✓");
    paint();
  } catch (e) {
    C.busy = false;
    toast(errMsg(e));
    paint();
  }
}

async function doCancel() {
  const c = C.s && C.s.challenge;
  if (!c || C.busy) return;
  let ok = true;
  try { ok = window.confirm("تلغي التحدي؟"); } catch (e) { ok = true; }
  if (!ok) return;
  C.busy = true;
  try {
    await api.challengeAbandon(c.id);
    C.busy = false;
    toast("انلغى التحدي");
    goList();
  } catch (e) {
    C.busy = false;
    toast(errMsg(e));
  }
}

async function doShare() {
  const c = C.s && C.s.challenge;
  if (!c) return;
  const text = `تحدّيك بـ ZINGO ⚽\nافتح تاب «التحدي» بالتطبيق واكتب الكود: ${c.code}\n${c.match.home} × ${c.match.away}`;
  try {
    if (navigator.share) { await navigator.share({ text }); return; }
  } catch (e) {
    if (e && e.name === "AbortError") return;
  }
  copyText(text, "اننسخت الدعوة ✅");
}

function onClick(ev) {
  const b = ev.target && ev.target.closest ? ev.target.closest("[data-act]") : null;
  if (!b || !C.host || !C.host.contains(b) || b.disabled) return;
  const act = b.dataset.act;
  if (act === "new") {
    if (C.busy) return;
    C.view = "pick";
    C.err = "";
    C.optsErr = "";
    if (C.opts && Date.now() - C.optsAt < 30000) { paint(); scrollTop(); return; }
    paint();
    scrollTop();
    loadOptions();
  } else if (act === "back") {
    if (C.busy) return;
    goList();
  } else if (act === "join") {
    doJoin();
  } else if (act === "open") {
    if (C.busy) return;
    C.busy = true;
    openRoom(Number(b.dataset.id));
  } else if (act === "match") {
    doCreate(Number(b.dataset.id), b.dataset.src);
  } else if (act === "pick") {
    doPick(b.dataset.v);
  } else if (act === "cap") {
    doCap(b.dataset.v);
  } else if (act === "lock") {
    doLock();
  } else if (act === "cancel") {
    doCancel();
  } else if (act === "copycode") {
    const c = C.s && C.s.challenge;
    if (c) copyText(c.code, "اننسخ الكود ✅");
  } else if (act === "sharecode") {
    doShare();
  } else if (act === "show") {
    C.show = b.dataset.v === "opp" ? "opp" : "me";
    paint();
  } else if (act === "retry") {
    if (b.dataset.what === "opts") { C.optsErr = ""; C.opts = null; paint(); loadOptions(); }
    else { C.list = null; C.listErr = ""; paint(); loadList(true); }
  }
}

/* ---------------- live updates ---------------- */
function tick() {
  if (C.view !== "room" || !C.s) return;
  const c = C.s.challenge;
  if (c.status !== "drafting" || C.left == null) return;
  const box = document.getElementById("ch-timer");
  if (!box) return;
  const rem = Math.max(0, C.left - (Date.now() - C.leftAt) / 1000);
  const sec = box.querySelector("span");
  if (sec) sec.textContent = String(Math.ceil(rem));
  box.classList.toggle("hot", rem <= 3);
  box.style.setProperty("--p", Math.max(0, Math.min(100, (rem / PICK_SECONDS) * 100)) + "%");
}

async function poll() {
  if (!active() || C.view !== "room" || !C.s || C.busy) return;
  const c = C.s.challenge;
  if (!["waiting", "drafting", "locked"].includes(c.status)) return;
  const now = Date.now();
  const due = c.status === "drafting" && c.turn === c.side && C.left != null && (C.left - (now - C.leftAt) / 1000) <= -0.15;
  if (!due && now - C.pollAt < 1600) return;
  C.pollAt = now;
  try {
    const st = await api.challengeState(c.id);
    if (C.view !== "room" || !C.s || Number(C.s.challenge.id) !== Number(st.challenge.id)) return;
    const before = C.sig;
    const was = c.status;
    sync(st);
    if (C.sig !== before) {
      paint();
      if (was === "waiting" && st.challenge.status === "drafting") {
        haptic(30);
        toast("دخل صاحبك — بلّشت الاختيارات ⚔️");
      }
    }
  } catch (e) {
    if (e && (e.code === "challenge_not_found" || e.code === "forbidden")) {
      toast(errMsg(e));
      goList();
    }
  }
}

setInterval(tick, 200);
setInterval(poll, 500);

/* ---------------- entry point (called by app.js on every render) ---------------- */
export function mountChallenge(screen, ctx) {
  C.ctx = ctx;
  if (!C.host) {
    C.host = document.createElement("div");
    C.host.className = "ch-host";
    C.host.addEventListener("click", onClick);
  }
  if (C.host.parentNode !== screen) screen.append(C.host);
  paint();
  if (C.view === "list") loadList(false);
  else if (C.view === "pick" && C.opts === null && !C.optsErr) loadOptions();
}

// exposed only for quick checks in a browser console
if (typeof window !== "undefined") window.__zingoChallenge = { state: C, order: ORDER, paint };
