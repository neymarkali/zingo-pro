/* Friend challenge UI (تحدي الصديق).
   Works against /api/challenge/* inside Telegram, and with a local demo state in the browser. */
'use strict';
(function () {
  const ORDER = ['GK', 'DEF', 'DEF', 'DEF', 'DEF', 'MID', 'MID', 'MID', 'FWD', 'FWD', 'FWD'];
  const POS_AR = { GK: 'حارس', DEF: 'مدافع', MID: 'وسط', FWD: 'هجوم' };
  const PICK_SECONDS = 10;
  const CAPTAIN_MULT = 2;
  const $ = (s, r = document) => r.querySelector(s);

  const style = document.createElement('style');
  style.textContent = `
  .ch-hero{text-align:center;padding:6px 0 2px}
  .ch-code{font:800 34px/1 'Barlow Condensed',sans-serif;letter-spacing:.18em;direction:ltr;color:var(--accent2);text-shadow:0 0 18px var(--glow)}
  .ch-match{display:flex;align-items:center;justify-content:center;gap:12px;font-weight:900;font-size:16px}
  .ch-bar{height:6px;border-radius:4px;background:rgba(255,255,255,.1);overflow:hidden;margin:8px 0 6px}
  .ch-bar i{display:block;height:100%;background:var(--btn);transition:width .3s}
  .ch-timer{min-width:38px;height:38px;border-radius:50%;display:grid;place-items:center;font:800 16px/1 Cairo,sans-serif;border:2px solid var(--accent);color:var(--accent2)}
  .ch-timer.hot{border-color:var(--bad);color:var(--bad);animation:pulse .8s infinite}
  @keyframes pulse{50%{opacity:.45}}
  .pt{border:1px solid var(--line);border-radius:18px;overflow:hidden;background:linear-gradient(180deg,#0d2a1c,#061712)}
  .pt-t{display:flex;align-items:center;gap:8px;padding:9px 12px;background:rgba(0,0,0,.25);border-bottom:1px solid rgba(255,255,255,.08)}
  .pt-t b{font-size:14px}
  .pt-f{position:relative;padding:10px 6px 12px;background-image:radial-gradient(circle at 50% 50%,rgba(255,255,255,.06) 0 1px,transparent 1px);background-size:26px 26px}
  .pt-f:before{content:"";position:absolute;inset:8px;border:1px solid rgba(255,255,255,.14);border-radius:10px}
  .pt-f:after{content:"";position:absolute;left:12%;right:12%;top:50%;height:1px;background:rgba(255,255,255,.12)}
  .pt-row{display:flex;align-items:stretch;justify-content:center;gap:6px;position:relative;z-index:1;margin:6px 0}
  .pl{width:74px;min-height:56px;justify-content:center;padding:5px 3px;border-radius:11px;background:rgba(9,20,34,.82);border:1px solid rgba(255,255,255,.16);display:flex;flex-direction:column;align-items:center;gap:1px;transition:transform .12s,box-shadow .2s}
  .pl .num{font:800 11px/1 'Barlow Condensed',sans-serif;color:var(--mute)}
  .pl .nm{font-size:10.5px;font-weight:800;max-width:68px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .pl .ps{font-size:9px;color:var(--mute)}
  .pl.pick{border-color:var(--accent2);box-shadow:0 0 0 2px var(--glow),0 0 16px var(--glow);animation:pulse 1.6s infinite}
  .pl.pick:active{transform:scale(.94)}
  .pl.mine{background:linear-gradient(180deg,rgba(70,227,154,.35),rgba(20,80,60,.55));border-color:var(--ok)}
  .pl.theirs{opacity:.34;filter:grayscale(.7)}
  .pl.cap{border-color:#ffd86b;box-shadow:0 0 0 1px #ffd86b}
  .ch-cap{position:absolute;top:-6px;left:-4px;min-width:17px;height:17px;border-radius:9px;background:#ffd86b;color:#1a1204;font:900 10px/17px Cairo,sans-serif;text-align:center}
  .ch-tags{display:flex;flex-wrap:wrap;gap:6px}
  .ch-tag{padding:7px 11px;border-radius:11px;border:1px solid var(--line);background:var(--card);font-size:12px;font-weight:700}
  .ch-tag.on{background:var(--btn);color:var(--btn-fg);border-color:transparent}
  .ch-score{display:flex;align-items:center;justify-content:center;gap:16px;font:900 40px/1 'Barlow Condensed',sans-serif}
  .ch-score span{font-size:22px;color:var(--mute)}
  .ch-score .win{color:var(--ok)}
  .ch-row{display:flex;align-items:center;gap:8px;padding:7px 0;border-bottom:1px solid rgba(255,255,255,.06)}
  .ch-row:last-child{border-bottom:0}
  .ch-pt{font-weight:900;color:var(--accent2)}
  .ch-badge{font-size:10px;padding:1px 6px;border-radius:8px;background:rgba(255,216,107,.16);color:#ffd86b;font-weight:800}
  .ch-auto{font-size:10px;color:var(--mute)}
  .tlogo{width:22px;height:22px;object-fit:contain}
  .plimg{width:24px;height:24px;border-radius:50%;overflow:hidden;background:#0b1626;display:grid;place-items:center;margin-bottom:1px}
  .plimg img{width:100%;height:100%;object-fit:cover}
  .plimg b{font:800 10px/1 'Barlow Condensed',sans-serif;color:var(--mute)}
  .ch-note{font-size:11px;color:var(--mute)}
  .ch-cancel{color:var(--bad);font-size:12.5px}
  @media (max-width:360px){.pl{width:66px}.pl .nm{max-width:60px;font-size:10px}}
  `;
  document.head.appendChild(style);

  const fn = (window.CHAL = {
    view: 'list', s: null, list: [], opts: null, err: '', busy: false, code: '',
    show: 'me', left: null, leftAt: 0, pending: '', demo: null, provider: false, provErr: null,
  });

  const isDemo = () => !window.API || !API.on;
  const api = (p, b) => API.call(p, b);

  /* ---------------- demo data (browser only, no Telegram) ---------------- */
  const DEMO_TEAMS = {
    home: { key: 'BAR', name: 'برشلونة', players: ['تير شتيغن', 'كوندي', 'كوبارسي', 'إينيغو', 'بالدي', 'بيدري', 'دي يونغ', 'غافي', 'لامين يامال', 'ليفاندوفسكي', 'رافينيا'] },
    away: { key: 'RMA', name: 'ريال مدريد', players: ['كورتوا', 'كارفاخال', 'ميليتاو', 'تشواميني', 'مندي', 'فالفيردي', 'بيلينغهام', 'كامافينغا', 'فينيسيوس', 'مبابي', 'رودريغو'] },
  };
  function demoLineups() {
    const out = { home: [], away: [] };
    for (const side of ['home', 'away']) {
      DEMO_TEAMS[side].players.forEach((name, i) => {
        out[side].push({
          player_id: side + '_' + i, name, position: ORDER[i], shirt: i + 1, starter: true,
          rating: Math.round((6 + ((i * 7 + (side === 'away' ? 3 : 0)) % 14) / 10) * 10) / 10,
        });
      });
    }
    return out;
  }
  const demoTaken = (d) => [...d.a, ...d.b];
  function demoStart() {
    fn.demo = {
      stage: 'waiting', code: 'ZNG4K2', lineups: demoLineups(), a: [], b: [], turn: 'a',
      captain: null, locked: false, ratings: {}, startedAt: Date.now(),
    };
    fn.view = 'room';
    fn.s = demoState();
  }
  function demoPool(d) {
    return [...d.lineups.home, ...d.lineups.away].filter((p) => !demoTaken(d).some((x) => x.player_id === p.player_id));
  }
  function demoPick(id) {
    const d = fn.demo;
    if (!d || d.stage !== 'draft' || d.turn !== 'a' || d.a.length >= 11) return null;
    const need = ORDER[d.a.length];
    const p = d.lineups.home.concat(d.lineups.away).find((x) => x.player_id === id);
    if (!p || !p.starter || p.position !== need || demoTaken(d).some((x) => x.player_id === id)) return null;
    d.a.push({ player_id: p.player_id, position: p.position, pick_no: d.a.length + 1, auto: false });
    d.turn = 'b';
    d.startedAt = Date.now();
    setTimeout(demoBot, 800);
    return true;
  }
  function demoBot() {
    const d = fn.demo;
    if (!d || d.stage !== 'draft' || d.turn !== 'b' || d.b.length >= 11) return;
    const need = ORDER[d.b.length];
    let pool = demoPool(d).filter((p) => p.position === need);
    if (!pool.length) pool = demoPool(d);
    if (!pool.length) return;
    const p = pool[Math.floor(Math.random() * pool.length)];
    d.b.push({ player_id: p.player_id, position: p.position, pick_no: d.b.length + 1, auto: false });
    d.turn = 'a';
    d.startedAt = Date.now();
    if (S.tab === 'challenge' && fn.view === 'room') render();
  }
  function demoAutoMe() {
    const d = fn.demo;
    if (!d || d.stage !== 'draft' || d.turn !== 'a') return;
    const need = ORDER[d.a.length];
    let pool = demoPool(d).filter((p) => p.position === need);
    if (!pool.length) pool = demoPool(d);
    if (!pool.length) return;
    const p = pool[Math.floor(Math.random() * pool.length)];
    d.a.push({ player_id: p.player_id, position: p.position, pick_no: d.a.length + 1, auto: true });
    d.turn = 'b';
    d.startedAt = Date.now();
    setTimeout(demoBot, 600);
    render();
  }
  function demoPack(d, side) {
    const list = side === 'a' ? d.a : d.b;
    const settled = d.stage === 'result';
    return {
      side, locked: side === 'a' ? d.locked : true, captain: side === 'a' ? d.captain : d.oppCaptain || null,
      count: list.length,
      picks: list.map((p) => {
        const row = d.lineups.home.concat(d.lineups.away).find((x) => x.player_id === p.player_id) || {};
        const rating = settled ? (d.ratings[p.player_id] != null ? d.ratings[p.player_id] : row.rating) : null;
        return { player_id: p.player_id, position: p.position, pick_no: p.pick_no, auto: !!p.auto, name: row.name, team: p.player_id.split('_')[0], shirt: row.shirt, rating };
      }),
      total: settled ? demoTotal(d, side) : null,
    };
  }
  function demoTotal(d, side) {
    const list = side === 'a' ? d.a : d.b;
    const cap = side === 'a' ? d.captain : d.oppCaptain;
    let sum = 0;
    for (const p of list) {
      const row = d.lineups.home.concat(d.lineups.away).find((x) => x.player_id === p.player_id) || {};
      const r = d.ratings[p.player_id] != null ? d.ratings[p.player_id] : (row.rating || 6);
      sum += r;
      if (cap === p.player_id) sum += r * (CAPTAIN_MULT - 1);
    }
    return Math.round(sum * 10) / 10;
  }
  function demoState() {
    const d = fn.demo;
    const settled = d.stage === 'result';
    const mine = demoTotal(d, 'a'), theirs = demoTotal(d, 'b');
    const a = demoPack(d, 'a'), b = demoPack(d, 'b');
    return {
      ok: true, server_now: Math.floor(Date.now() / 1000),
      challenge: {
        id: 0, code: d.code, status: d.stage === 'waiting' ? 'waiting' : d.stage === 'result' ? 'settled' : d.stage === 'pending' ? 'locked' : 'drafting',
        cancel_reason: null,
        match: { id: 0, home: demoName('home'), away: demoName('away'), kickoff: Math.floor(Date.now() / 1000) + 7200, lineup_deadline: Math.floor(Date.now() / 1000) + 3600, round: 'تجربة' },
        side: 'a', turn: d.stage === 'draft' && (d.a.length < 11 || d.b.length < 11) ? d.turn : null, next_position: d.stage === 'draft' && d.turn === 'a' && d.a.length < 11 ? ORDER[d.a.length] : null,
        seconds_left: d.stage === 'draft' && d.turn === 'a' ? Math.max(0, PICK_SECONDS - Math.floor((Date.now() - d.startedAt) / 1000)) : PICK_SECONDS,
        me: a, opp: b, opp_name: 'سامر',
        result: settled ? { mine, opp: theirs, a_total: mine, b_total: theirs, winner: mine > theirs ? 'a' : theirs > mine ? 'b' : 'draw', outcome: mine > theirs ? 'win' : theirs > mine ? 'loss' : 'draw' } : null,
        captain_pick: d.captain, ready_for_captain: d.a.length >= 11,
        can_pick: d.stage === 'draft' && d.turn === 'a' && d.a.length < 11,
      },
      taken: demoTaken(d).map((p) => ({ player_id: p.player_id, tg: 'x' })),
      lineups: { home: d.lineups.home.map((p) => ({ ...p })), away: d.lineups.away.map((p) => ({ ...p })) },
    };
  }
  const demoName = (side) => DEMO_TEAMS[side].name;

  /* ---------------- data helpers ---------------- */
  function sync(st) {
    fn.s = st;
    const c = st && st.challenge;
    if (c && c.status === 'drafting') {
      fn.left = c.seconds_left;
      fn.leftAt = Date.now();
    } else fn.left = null;
  }
  async function refresh() {
    const c = fn.s && fn.s.challenge;
    if (!c || !c.id) return;
    const r = await api('/api/challenge/state?id=' + c.id);
    if (r && r.ok) { sync(r); if (S.tab === 'challenge') render(); }
  }
  async function enter() {
    fn.err = '';
    if (!isDemo() && fn.pending) { fn.code = fn.pending; fn.pending = ''; }
    await loadList();
    if (fn.pending || (fn.code && !fn.s)) { /* keep the code visible in the join box */ }
    render();
  }
  fn.enter = enter;
  async function loadList() {
    if (isDemo()) return;
    const r = await api('/api/challenge/list');
    if (r && r.ok) fn.list = r.challenges || [];
  }
  async function loadOptions() {
    if (isDemo()) {
      fn.opts = [{ id: 0, home: demoName('home'), away: demoName('away'), kickoff: Math.floor(Date.now() / 1000) + 7200, round: 'مباراة تجريبية', lineups_ready: true }];
      return;
    }
    const r = await api('/api/challenge/options');
    if (r && r.ok) {
      fn.opts = r.matches || [];
      fn.provider = !!r.provider;
      fn.provErr = r.provider_error || null;
    } else { fn.opts = []; fn.err = errMsg(r && r.error); }
  }

  /* ---------------- views ---------------- */
  const short = (n) => {
    const s = String(n || '').trim();
    if (s.length <= 11) return s;
    const parts = s.split(/\s+/);
    return parts[parts.length - 1].slice(0, 11);
  };
  const statusText = (c) => ({
    waiting: 'بانتظار صديقك', drafting: c.turn === c.side ? 'دورك تختار' : 'دور الخصم',
    locked: 'بانتظار التقييمات', settled: 'انتهى التحدي', cancelled: 'أُلغي التحدي',
  }[c.status] || '');
  const cancelText = (r) => ({
    no_opponent: 'صديقك ما دخل قبل بداية المباراة، فانلغى التحدي.',
    no_lineup: 'ما قدرنا نجهز التشكيلة (الرسمية أو المتوقعة) قبل الموعد المحدد، فانلغى التحدي.',
    match_started: 'بلّشت المباراة قبل ما تكمّل الاختيارات، فانلغى التحدي.',
    cancelled: 'انلغى التحدي.',
  }[r] || 'انلغى التحدي.');

  function listHTML() {
    const rows = fn.list.map((x) => {
      const tag = x.status === 'settled'
        ? (x.winner === 'draw' ? 'تعادل' : x.winner === x.side ? 'فزت' : 'خسرت') + ' · ' + x.mine + ' - ' + x.opp
        : x.status === 'waiting' ? 'بانتظار الصديق' : x.status === 'cancelled' ? 'ملغى' : x.status === 'locked' ? 'بانتظار التقييمات' : 'جاري الاختيار';
      return `<button class="ch-row" style="width:100%;text-align:start" data-a="chopen" data-v="${x.id}">
        <span class="grow"><b>${esc(x.opp_name || 'بانتظار صديق')}</b><div class="sm mute">${esc(tag)}</div></span>
        <span class="pill">${x.status === 'settled' ? (x.winner === 'draw' ? '=' : x.winner === x.side ? '🏆' : '•') : '›'}</span></button>`;
    }).join('');
    return `<div class="stack">
      <div class="ch-hero"><div class="h2">تحدي الصديق</div><div class="mute sm" style="margin-top:4px">لاعبان، مباراة واحدة، ١١ لاعب لكل واحد. الأعلى نقاطاً يفوز.</div></div>
      <button class="btn" data-a="chnew">تحدي جديد</button>
      ${fn.err ? `<div class="card sm" style="color:var(--bad)">${esc(fn.err)}</div>` : ''}
      <div class="card stack"><b>عندك كود دعوة؟</b>
        <div class="row"><input class="tx grow" id="chcode" maxlength="6" placeholder="مثلاً ZNG4K2" autocomplete="off" value="${esc(fn.code || '')}" style="text-transform:uppercase;letter-spacing:.12em;direction:ltr;text-align:center"><button class="btn" style="width:auto;padding:12px 16px" data-a="chjoin">انضمام</button></div>
        <div class="sm mute" style="margin:0">الكود بيوصلك من صديقك بعد ما ينشئ التحدي.</div>
      </div>
      ${fn.list.length ? `<div class="card"><div class="h2" style="font-size:16px;margin-bottom:6px">تحدياتي</div>${rows}</div>` : ''}
      <div class="card sm mute">التحدي مجاني، وما بينحسب بالترتيب الأسبوعي ولا بيعطي XP.</div>
      ${fn.provErr ? `<div class="card sm" style="color:var(--bad)">${esc(errMsg(fn.provErr))}</div>` : ''}
    </div>`;
  }

  function matchHTML() {
    const ms = fn.opts || [];
    return `<div class="stack">
      <div class="row"><button class="ibtn" data-a="chback">‹</button><div class="h2 grow">اختر المباراة</div></div>
      <div class="card stack"><div class="sm mute" style="margin:0">بتلعب على التشكيلة المتوقعة، وإذا نزلت الرسمية قبل بداية المباراة بساعة بتتحدّث تلقائياً. إذا ما قدرنا نجهز أي تشكيلة ينلغى التحدي.</div></div>
      ${ms.length ? ms.map((m) => `<button class="card" style="text-align:start" data-a="chmatch" data-v="${m.id}" data-src="${esc(m.src || 'match')}">
          <div class="ch-match">
            <span class="row" style="gap:6px">${m.home_logo ? `<img class="tlogo" src="${esc(m.home_logo)}" alt="" loading="lazy">` : ''}${esc(m.home)}</span>
            <span class="mute sm">×</span>
            <span class="row" style="gap:6px">${esc(m.away)}${m.away_logo ? `<img class="tlogo" src="${esc(m.away_logo)}" alt="" loading="lazy">` : ''}</span>
          </div>
          <div class="row" style="justify-content:center;margin-top:6px"><span class="pill">${new Date(m.kickoff * 1000).toLocaleString('ar', { dateStyle: 'short', timeStyle: 'short' })}</span>
          ${m.round ? `<span class="ch-note">${esc(m.round)}</span>` : ''}
          ${m.lineups_ready ? '<span class="pill">التشكيلة جاهزة</span>' : '<span class="sm mute">التشكيلة متوقعة</span>'}</div>
        </button>`).join('') : `<div class="card" style="text-align:center"><div class="h2" style="font-size:16px">ما في مباريات مفتوحة</div><div class="sm mute">${fn.provider ? 'ما وصلت مباريات جديدة من المزوّد. جرّب بعد شوي.' : 'لما تنزل جولة جديدة بتقدر تفتح تحدي.'}</div></div>`}
    </div>`;
  }

  function pitch(side, c, st) {
    const m = c.match;
    const teamName = side === 'home' ? m.home : m.away;
    const list = (st.lineups[side] || []).filter((p) => p.starter);
    const taken = new Set(st.taken.map((t) => t.player_id));
    const mine = new Set(c.me.picks.map((p) => p.player_id));
    const cap = c.me.captain;
    const can = c.can_pick;
    const need = c.next_position;
    const rows = ['FWD', 'MID', 'DEF', 'GK'].map((pos) => {
      const players = list.filter((p) => p.position === pos);
      if (!players.length) return '';
      return `<div class="pt-row">${players.map((p) => {
        const isMine = mine.has(p.player_id);
        const isTheirs = taken.has(p.player_id) && !isMine;
        const pickable = can && !taken.has(p.player_id) && p.position === need;
        const cls = isMine ? 'mine' : isTheirs ? 'theirs' : pickable ? 'pick' : '';
        return `<button class="pl ${cls} ${cap === p.player_id ? 'cap' : ''}" ${pickable ? `data-a="chpick" data-v="${p.player_id}"` : 'disabled'}>
          ${cap === p.player_id ? '<span class="ch-cap">C</span>' : ''}
          ${p.photo ? `<span class="plimg"><img src="${esc(p.photo)}" alt="" loading="lazy" onerror="this.style.display='none'"></span>` : `<span class="num">${p.shirt || ''}</span>`}
          <span class="nm">${esc(short(p.name))}</span><span class="ps">${POS_AR[p.position]}</span></button>`;
      }).join('')}</div>`;
    }).join('');
    const logo = side === 'home' ? m.home_logo : m.away_logo;
    return `<div class="pt"><div class="pt-t"><span style="width:22px;height:22px;display:block">${logo ? `<img class="tlogo" src="${esc(logo)}" alt="">` : crest(teamName)}</span><b>${esc(teamName)}</b><span class="grow"></span><span class="pill">٤-٣-٣</span></div><div class="pt-f">${rows || '<div class="sm mute" style="text-align:center;padding:18px 0">التشكيلة لسا ما نزلت</div>'}</div></div>`;
  }

  function squadSection(c, st) {
    if (c.me.count < 11) return '';
    const locked = c.me.locked;
    const picks = c.me.picks;
    const cap = c.me.captain;
    return `<div class="card stack">
      <div><b>${locked ? 'تشكيلتك مقفلة' : 'اختر الكابتن'}</b><div class="sm mute" style="margin-top:2px">نقاط الكابتن ×${CAPTAIN_MULT}. بعد «ابدأ» ما في تعديل.</div></div>
      <div class="ch-tags">${picks.map((p) => `<button class="ch-tag ${cap === p.player_id ? 'on' : ''}" ${locked ? 'disabled' : `data-a="chcap" data-v="${p.player_id}"`}>${cap === p.player_id ? '⭐ ' : ''}${esc(short(p.name))}</button>`).join('')}</div>
      ${locked ? '' : `<button class="btn" data-a="chlock" ${cap ? '' : 'disabled'}>${cap ? 'ابدأ · قفل التشكيلة' : 'اختر الكابتن أولاً'}</button>`}
    </div>`;
  }

  function roomHTML() {
    const st = fn.s, c = st.challenge;
    if (isDemo() && c.status === 'drafting' && fn.demo) {
      fn.left = Math.max(0, PICK_SECONDS - (Date.now() - fn.demo.startedAt) / 1000);
      fn.leftAt = Date.now();
    }
    if (c.status === 'cancelled') {
      return `<div class="stack"><div class="row"><button class="ibtn" data-a="chback">‹</button><div class="h2 grow">التحدي</div></div>
        <div class="card stack" style="text-align:center"><div class="h2" style="font-size:18px">انلغى التحدي</div><div class="ch-cancel">${esc(cancelText(c.cancel_reason))}</div>
        <button class="btn" data-a="chback">رجوع</button></div></div>`;
    }
    if (c.status === 'waiting') {
      const link = location.origin + location.pathname + '?c=' + c.code;
      return `<div class="stack"><div class="row"><button class="ibtn" data-a="chback">‹</button><div class="h2 grow">تحدي جديد</div></div>
        <div class="card stack" style="text-align:center">
          <div class="ch-match"><span>${esc(c.match.home)}</span><span class="mute sm">×</span><span>${esc(c.match.away)}</span></div>
          <div class="sm mute">ابعث هالكود لصديقك، ويدخل قبل بداية المباراة</div>
          <div class="ch-code">${esc(c.code)}</div>
          <div class="row"><button class="btn ghost grow" data-a="chcopy" data-v="${esc(link)}">نسخ الرابط</button><button class="btn grow" data-a="chinvite" data-v="${esc(link)}">إرسال الدعوة</button></div>
          <div class="sm mute">${isDemo() ? 'بالمعاينة: اضغط «تجربة كصديق» لتشوف الاختيار.' : 'التحدي بينلغى إذا ما دخل قبل صافرة البداية.'}</div>
          ${isDemo() ? '<button class="btn ghost" data-a="chjoin">تجربة كصديق</button>' : ''}
          <button class="btn ghost" data-a="chcancel" style="color:var(--bad)">إلغاء التحدي</button>
        </div>
      </div>`;
    }
    if (c.status === 'settled') return resultHTML(c, st);

    const picking = c.status === 'drafting' && c.turn === c.side && c.me.count < 11;
    const left = picking ? (fn.left == null ? PICK_SECONDS : fn.left) : null;
    const hint = c.status === 'locked'
      ? 'التشكيلة مقفلة. النتيجة بتنعلن بعد ما تكتمل تقييمات اللاعبين.'
      : c.me.count >= 11
        ? (c.opp.count >= 11 ? 'اختار الكابتن وابدأ' : 'خلصت اختياراتك · استنى الخصم')
        : c.turn === c.side
          ? `دورك · اختار ${POS_AR[c.next_position] || ''} (${c.me.count + 1}/11)`
          : `الخصم عم يختار… (${c.opp.count}/11)`;
    const prog = Math.round((c.me.count / 11) * 100);
    return `<div class="stack">
      <div class="row"><button class="ibtn" data-a="chback">‹</button><div class="h2 grow" style="font-size:17px">${esc(c.opp_name || 'التحدي')} · تحدي</div>
        ${picking ? `<div class="ch-timer ${left <= 3 ? 'hot' : ''}" id="chsec">${Math.ceil(left)}</div>` : `<span class="pill">${esc(statusText(c))}</span>`}</div>
      <div class="card">
        <div class="ch-match"><span>${esc(c.match.home)}</span><span class="mute sm">×</span><span>${esc(c.match.away)}</span></div>
        <div class="ch-bar"><i style="width:${prog}%"></i></div>
        <div class="row"><span class="sm mute grow">اختياراتك ${c.me.count}/11 · الخصم ${c.opp.count}/11</span><span class="sm" style="color:var(--accent2)">${esc(hint)}</span></div>
        ${c.match.predicted ? '<div class="ch-note" style="margin-top:6px">التشكيلات متوقعة — إذا نزلت الرسمية بتتحدّث لحالها.</div>' : ''}
      </div>
      ${pitch('home', c, st)}
      ${pitch('away', c, st)}
      ${c.status === 'locked' ? `<div class="card" style="text-align:center"><div class="h2" style="font-size:16px">بانتظار التقييمات</div><div class="sm mute">النتيجة ما بتنعلن إلا بعد ما تكتمل تقييمات اللاعبين.</div></div>` : squadSection(c, st)}
      ${c.status === 'drafting' && c.me.count >= 11 && c.opp.count < 11 ? '<div class="card sm mute" style="text-align:center">خلصت اختياراتك. استنى الخصم يكمّل.</div>' : ''}
    </div>`;
  }

  function resultHTML(c, st) {
    const r = c.result;
    const win = r.outcome === 'win', draw = r.outcome === 'draw';
    const side = fn.show;
    const list = side === 'me' ? c.me : c.opp;
    const cap = side === 'me' ? c.me.captain : c.opp.captain;
    const rows = list.picks.map((p) => `<div class="ch-row">
        <span class="ch-pt" style="min-width:34px">${p.rating == null ? '—' : p.rating}</span>
        <span class="grow"><b>${esc(p.name || p.player_id)}</b> ${cap === p.player_id ? '<span class="ch-badge">كابتن ×2</span>' : ''}
          <div class="sm mute">${POS_AR[p.position] || ''}${p.auto ? ' · <span class="ch-auto">اختيار تلقائي</span>' : ''}</div></span>
      </div>`).join('');
    return `<div class="stack">
      <div class="row"><button class="ibtn" data-a="chback">‹</button><div class="h2 grow" style="font-size:17px">نتيجة التحدي</div></div>
      <div class="card stack" style="text-align:center">
        <div class="h2" style="font-size:19px;color:${win ? 'var(--ok)' : draw ? 'var(--fg)' : 'var(--bad)'}">${win ? 'فزت! 🏆' : draw ? 'تعادل' : 'خسرت'}</div>
        <div class="ch-score"><b class="${win ? 'win' : ''}">${r.mine}</b><span>-</span><b class="${r.outcome === 'loss' ? 'win' : ''}">${r.opp}</b></div>
        <div class="sm mute">${esc(c.match.home)} × ${esc(c.match.away)} · ${esc(statusText(c))}</div>
        <div class="sm mute">أنت ${r.mine} · ${esc(c.opp_name || 'الخصم')} ${r.opp}</div>
      </div>
      <div class="card">
        <div class="row" style="margin-bottom:6px">
          <button class="ch-tag ${side === 'me' ? 'on' : ''}" data-a="chview" data-v="me">تشكيلتك</button>
          <button class="ch-tag ${side === 'opp' ? 'on' : ''}" data-a="chview" data-v="opp">تشكيلة الخصم</button>
        </div>
        ${rows}
        <div class="sm mute" style="margin-top:8px">النقاط من تقييم كل لاعب بالمباراة، والكابتن محسوب مرتين.</div>
      </div>
      <button class="btn ghost" data-a="chback">تحدي جديد</button>
    </div>`;
  }

  fn.html = function () {
    if (isDemo() && fn.demo && fn.view === 'room') fn.s = demoState();
    if (fn.view === 'match') return matchHTML();
    if (fn.view === 'room' && fn.s) return roomHTML();
    return listHTML();
  };

  /* ---------------- actions ---------------- */
  async function open(id) {
    if (isDemo()) { fn.view = 'room'; fn.s = demoState(); render(); return; }
    fn.err = '';
    const r = await api('/api/challenge/state?id=' + id);
    if (!r.ok) { toast(errMsg(r.error)); return; }
    sync(r);
    fn.view = 'room';
    render();
  }
  async function join(code) {
    fn.err = '';
    if (isDemo()) {
      if (fn.demo && fn.demo.stage === 'waiting') {
        fn.demo.stage = 'draft';
        fn.demo.turn = 'a';
        fn.demo.startedAt = Date.now();
        fn.s = demoState();
        fn.view = 'room';
      } else demoStart();
      render();
      return;
    }
    const r = await api('/api/challenge/join', { code });
    if (!r.ok) { fn.err = errMsg(r.error); toast(errMsg(r.error)); render(); return; }
    sync(r); fn.view = 'room'; render();
  }
  async function pick(pid) {
    if (isDemo()) { if (demoPick(pid)) render(); return; }
    const r = await api('/api/challenge/pick', { challenge_id: fn.s.challenge.id, player_id: pid });
    if (!r.ok) return toast(errMsg(r.error));
    sync(r); hap('ok'); render();
  }
  async function setCaptain(pid) {
    if (isDemo()) { fn.demo.captain = pid; fn.s = demoState(); render(); return; }
    const r = await api('/api/challenge/captain', { challenge_id: fn.s.challenge.id, player_id: pid });
    if (!r.ok) return toast(errMsg(r.error));
    sync(r); hap('ok'); render();
  }
  async function lockSquad() {
    if (isDemo()) {
      fn.demo.locked = true;
      fn.demo.oppCaptain = fn.demo.b[0] ? fn.demo.b[0].player_id : null;
      fn.demo.stage = 'pending';
      fn.s = demoState(); render();
      setTimeout(() => { fn.demo.stage = 'result'; fn.s = demoState(); if (S.tab === 'challenge') render(); }, 3600);
      return;
    }
    const r = await api('/api/challenge/lock', { challenge_id: fn.s.challenge.id });
    if (!r.ok) return toast(errMsg(r.error));
    sync(r); hap('ok'); toast('قفلنا تشكيلتك'); render();
  }
  async function cancelChallenge() {
    if (isDemo()) { fn.demo = null; fn.s = null; fn.view = 'list'; render(); return; }
    const r = await api('/api/challenge/abandon', { challenge_id: fn.s.challenge.id });
    if (r && r.ok) sync(r);
    else if (r) toast(errMsg(r.error));
    render();
  }
  async function createOn(matchId, src) {
    fn.err = '';
    if (isDemo()) { demoStart(); render(); return; }
    const r = await api('/api/challenge/create', { match_id: Number(matchId), src: src || 'match' });
    if (!r.ok) { fn.err = errMsg(r.error); toast(errMsg(r.error)); render(); return; }
    fn.code = r.code;
    fn.view = 'room';
    await open(r.id);
  }
  function share(link) {
    const text = 'تحدّيك بـ ZINGO ⚽\nافتح الرابط وانضم قبل بداية المباراة:\n' + link;
    try {
      if (navigator.share) { navigator.share({ text, url: link }).catch(() => {}); return; }
    } catch (e) { /* fall through */ }
    copy(link);
  }
  function copy(text) {
    const done = () => toast('اننسخ الرابط');
    try {
      if (navigator.clipboard) { navigator.clipboard.writeText(text).then(done, () => toast('ما قدرنا ننسخ')); return; }
    } catch (e) { /* fall through */ }
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('انسخ الرابط يدوياً'); }
    ta.remove();
  }

  fn.click = async function (a, b) {
    const v = b.dataset.v;
    if (a === 'chnew') { fn.view = 'match'; fn.opts = null; render(); await loadOptions(); render(); return; }
    if (a === 'chback') { fn.view = 'list'; fn.s = null; fn.show = 'me'; await loadList(); render(); return; }
    if (a === 'chopen') { await open(Number(v)); return; }
    if (a === 'chmatch') { await createOn(v, b.dataset.src); return; }
    if (a === 'chjoin') {
      const el = document.getElementById('chcode');
      const code = (el ? el.value : fn.code || '').trim().toUpperCase();
      if (!isDemo() && code.length < 4) return toast('اكتب كود الدعوة');
      await join(code || 'DEMO');
      return;
    }
    if (a === 'chpick') { await pick(v); return; }
    if (a === 'chcap') { await setCaptain(v); return; }
    if (a === 'chlock') { await lockSquad(); return; }
    if (a === 'chcancel') { await cancelChallenge(); return; }
    if (a === 'chview') { fn.show = v; render(); return; }
    if (a === 'chcopy') { copy(v); return; }
    if (a === 'chinvite') { share(v); return; }
  };

  /* ---------------- live updates ---------------- */
  setInterval(function () {
    if (S.tab !== 'challenge' || fn.view !== 'room' || !fn.s) return;
    const c = fn.s.challenge;
    if (c.status === 'drafting' && fn.left != null) {
      const rem = Math.max(0, fn.left - (Date.now() - fn.leftAt) / 1000);
      const el = document.getElementById('chsec');
      if (el) { el.textContent = Math.ceil(rem); el.classList.toggle('hot', rem <= 3); }
      if (isDemo() && rem <= 0 && c.turn === c.side) { demoAutoMe(); return; }
    }
  }, 250);
  setInterval(async function () {
    if (S.tab !== 'challenge' || fn.view !== 'room' || !fn.s || isDemo()) return;
    const c = fn.s.challenge;
    if (c.status !== 'drafting') return;
    if (Date.now() - fn.leftAt < 1100) return;
    await refresh();
  }, 1300);

  fn.init = function () {
    try {
      const code = new URLSearchParams(location.search).get('c');
      if (code) fn.pending = code.toUpperCase();
    } catch (e) { /* ignore */ }
  };
  fn.init();
})();
