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

  /* Arena skin: reads as a game, not as a bot panel. Kept separate so the
     original layout rules stay untouched for older cached markup. */
  const arena = document.createElement('style');
  arena.textContent = `
  .ch-page{display:flex;flex-direction:column;gap:12px;position:relative}
  .ch-kicker{font:800 11px/1 'Barlow Condensed',sans-serif;letter-spacing:.22em;direction:ltr;color:#6ff0b8;text-transform:uppercase}
  .ch-hero{padding:22px 16px 18px;border-radius:24px;text-align:center;position:relative;overflow:hidden;
    border:1px solid rgba(70,227,154,.34);background:radial-gradient(120% 90% at 50% -20%,rgba(70,227,154,.30),transparent 62%),radial-gradient(90% 60% at 90% 110%,rgba(140,198,255,.16),transparent 60%),linear-gradient(160deg,#0a2a22,#071424 72%);
    box-shadow:0 22px 44px -28px #000,inset 0 1px 0 rgba(255,255,255,.14)}
  .ch-hero:before{content:"";position:absolute;inset:0;pointer-events:none;opacity:.30;background-image:linear-gradient(rgba(255,255,255,.07) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.07) 1px,transparent 1px);background-size:26px 26px;mask-image:radial-gradient(circle at 50% 0%,#000,transparent 72%)}
  .ch-title{font:900 32px/1.05 Cairo,sans-serif;letter-spacing:-.02em;margin:7px 0 4px;background:linear-gradient(180deg,#fff,#b9ffe0 60%,#46e39a);-webkit-background-clip:text;background-clip:text;color:transparent;filter:drop-shadow(0 0 14px rgba(70,227,154,.35))}
  .ch-sub{font-size:12.5px;line-height:1.65;color:#a9c6c2;max-width:290px;margin:0 auto}
  .ch-chips{display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin-top:12px;position:relative;z-index:1}
  .ch-chips span{font-size:10.5px;font-weight:800;padding:5px 9px;border-radius:999px;background:rgba(4,20,16,.56);border:1px solid rgba(70,227,154,.26);color:#cffbe7}
  .ch-cta{box-shadow:0 12px 30px -12px rgba(70,227,154,.75),inset 0 1px 0 rgba(255,255,255,.4)}
  .ch-card{padding:12px;border-radius:18px;border:1px solid rgba(70,227,154,.20);background:linear-gradient(180deg,rgba(14,38,34,.92),rgba(7,20,32,.92));box-shadow:inset 0 1px 0 rgba(255,255,255,.06)}
  .ch-join{display:flex;gap:8px;align-items:center}
  .ch-join input{flex:1;min-width:0;text-align:center;direction:ltr;text-transform:uppercase;letter-spacing:.18em;font:800 18px/1 'Barlow Condensed',sans-serif;padding:12px;border-radius:13px;background:#061512;border:1px solid rgba(70,227,154,.32);color:#cffbe7}
  .ch-join input::placeholder{letter-spacing:.1em;color:#4f7a6c}
  .ch-invite{font-size:11px;color:#7fa89a;margin:0}
  .ch-listrow{display:flex;align-items:center;gap:10px;width:100%;text-align:start;padding:10px 4px;border-bottom:1px solid rgba(255,255,255,.07)}
  .ch-listrow:last-child{border-bottom:0}
  .ch-listrow .pill{background:rgba(70,227,154,.10);border-color:rgba(70,227,154,.26)}
  .ch-foot{text-align:center;font-size:10.5px;color:#739a8e;line-height:1.7}
  .ch-top{display:flex;align-items:center;gap:10px;padding:2px 0}
  .ch-top .ch-title2{font:900 22px/1.1 Cairo,sans-serif}
  .ch-top .ch-kicker{font-size:10px}
  .ch-arena{padding:12px;border-radius:22px;position:relative;overflow:hidden;border:1px solid rgba(70,227,154,.30);background:linear-gradient(165deg,#0a2a22,#071424 70%);box-shadow:inset 0 1px 0 rgba(255,255,255,.09),0 18px 36px -28px #000}
  .ch-arena:before{content:"";position:absolute;inset:0;pointer-events:none;background:radial-gradient(circle at 50% 0%,rgba(70,227,154,.20),transparent 55%)}
  .ch-arena-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;position:relative;z-index:1}
  .ch-live{display:inline-flex;align-items:center;gap:5px;font:800 9.5px/1 'Barlow Condensed',sans-serif;letter-spacing:.18em;color:#ffdf8a}
  .ch-live i{width:6px;height:6px;border-radius:50%;background:#ff5d5d;box-shadow:0 0 8px #ff5d5d;animation:pulse 1s infinite}
  .ch-versus{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:8px;margin:12px 0 10px;position:relative;z-index:1}
  .ch-side{display:flex;flex-direction:column;align-items:center;gap:5px;min-width:0}
  .ch-side b{font-size:12.5px;font-weight:900;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .ch-side span{font-size:9px;color:#7fa89a;font-weight:700;letter-spacing:.12em}
  .ch-crest{width:44px;height:44px;object-fit:contain;filter:drop-shadow(0 4px 8px rgba(0,0,0,.55))}
  .ch-crest-fb{width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(160deg,#123d31,#071a28);border:1px solid rgba(70,227,154,.30);font:900 13px/1 'Barlow Condensed',sans-serif;color:#cffbe7}
  .ch-vsbadge{width:42px;height:42px;border-radius:50%;display:grid;place-items:center;font:800 13px/1 'Barlow Condensed',sans-serif;letter-spacing:.04em;color:#04140f;background:linear-gradient(160deg,#c9ffe8,#46e39a 55%,#159a67);box-shadow:0 0 22px rgba(70,227,154,.55),inset 0 1px 0 #fff;transform:rotate(-6deg)}
  .ch-meter{height:7px;border-radius:6px;background:rgba(0,0,0,.45);overflow:hidden;border:1px solid rgba(255,255,255,.08)}
  .ch-meter i{display:block;height:100%;border-radius:6px;background:linear-gradient(90deg,#159a67,#46e39a,#c9ffe8);box-shadow:0 0 12px rgba(70,227,154,.6);transition:width .35s}
  .ch-statline{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px;font-size:10.5px;color:#8fb5a8;position:relative;z-index:1}
  .ch-statline b{color:#d9fff0}
  .ch-turn{margin-top:10px;padding:9px 11px;border-radius:12px;background:rgba(70,227,154,.10);border:1px solid rgba(70,227,154,.24);font-size:12px;font-weight:800;color:#d9fff0;position:relative;z-index:1}
  .ch-timer{min-width:42px;height:42px;border-radius:50%;display:grid;place-items:center;font:900 16px/1 'Barlow Condensed',sans-serif;color:#04140f;background:conic-gradient(#46e39a var(--p,100%),rgba(70,227,154,.16) 0);border:2px solid rgba(70,227,154,.7);position:relative}
  .ch-timer:before{content:"";position:absolute;inset:3px;border-radius:50%;background:#071a18}
  .ch-timer span{position:relative;z-index:1;color:#d9fff0}
  .ch-timer.hot{background:conic-gradient(#ff6b6b var(--p,100%),rgba(255,107,107,.15) 0);border-color:#ff6b6b}
  .ch-timer.hot span{color:#ffd2d2}
  .ch-ticket{position:relative;margin:14px 0;padding:16px 14px;border-radius:16px;border:1.5px dashed rgba(70,227,154,.55);background:rgba(3,16,12,.55);overflow:hidden}
  .ch-ticket:before,.ch-ticket:after{content:"";position:absolute;top:50%;width:16px;height:16px;border-radius:50%;background:var(--bg,#050a18);transform:translateY(-50%)}
  .ch-ticket:before{left:-9px}.ch-ticket:after{right:-9px}
  .ch-ticket small{display:block;font-size:9.5px;letter-spacing:.18em;color:#7fa89a;font-weight:800;margin-bottom:6px}
  .ch-code{font:900 40px/1 'Barlow Condensed',sans-serif;letter-spacing:.22em;direction:ltr;color:#c9ffe8;text-shadow:0 0 22px rgba(70,227,154,.55);padding-inline-start:.22em}
  .ch-ticket p{margin:7px 0 0;font-size:10.5px;color:#86ad9f;line-height:1.6}
  .ch-steps{display:grid;gap:7px;text-align:start;margin-top:12px}
  .ch-step{display:flex;gap:9px;align-items:flex-start;padding:8px 9px;border-radius:11px;background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.06)}
  .ch-step b{width:20px;height:20px;border-radius:50%;display:grid;place-items:center;flex:0 0 auto;background:rgba(70,227,154,.16);border:1px solid rgba(70,227,154,.36);color:#c9ffe8;font-size:10px}
  .ch-step span{font-size:10.5px;line-height:1.55;color:#a9c6c2}
  .ch-match-card{display:block;text-align:start;padding:12px;border-radius:18px;border:1px solid rgba(70,227,154,.20);background:linear-gradient(160deg,rgba(14,38,34,.92),rgba(7,20,32,.92));transition:transform .15s,border-color .2s}
  .ch-match-card:active{transform:scale(.985);border-color:rgba(70,227,154,.55)}
  .ch-match-row{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:8px}
  .ch-match-row .ch-side b{font-size:11px}
  .ch-match-row .ch-crest,.ch-match-row .ch-crest-fb{width:34px;height:34px}
  .ch-match-row .ch-vsbadge{width:32px;height:32px;font-size:10px}
  .ch-match-meta{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px;margin-top:9px}
  .ch-match-meta .pill{font-size:10px;padding:3px 8px;background:rgba(70,227,154,.08);border-color:rgba(70,227,154,.22)}
  .ch-empty{padding:24px 12px;text-align:center;border-radius:18px;border:1px dashed rgba(70,227,154,.28);background:rgba(4,18,14,.4)}
  .ch-note-card{padding:10px 12px;border-radius:13px;border:1px solid rgba(255,216,107,.20);background:rgba(255,216,107,.06);font-size:10.5px;line-height:1.7;color:#d8c99a}
  .ch-score{display:flex;align-items:center;justify-content:center;gap:16px;font:900 46px/1 'Barlow Condensed',sans-serif}
  .ch-score span{font-size:22px;color:#5e8377}
  .ch-score .win{color:#6ff0b8;text-shadow:0 0 18px rgba(70,227,154,.5)}
  .ch-result-banner{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;font-size:11px;font-weight:900;border:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.06)}
  .ch-pitch-head{display:flex;align-items:center;gap:7px;margin-bottom:7px}
  .ch-pitch-head img{width:22px;height:22px;object-fit:contain}
  .ch-pitch-head b{font-size:12px}
  .pt{border-radius:18px;border:1px solid rgba(70,227,154,.20);background:linear-gradient(180deg,#0a3024,#061a16)}
  .pt-t{background:rgba(3,16,12,.55)}
  .pt-f{background-image:radial-gradient(circle at 50% 50%,rgba(202,255,232,.10) 0 1px,transparent 1px);background-size:24px 24px}
  .pl{background:rgba(5,24,20,.82);border-color:rgba(202,255,232,.16)}
  .pl.pick{border-color:#6ff0b8;box-shadow:0 0 0 2px rgba(70,227,154,.25),0 0 18px rgba(70,227,154,.35)}
  .pl.mine{background:linear-gradient(180deg,rgba(70,227,154,.34),rgba(10,60,44,.60));border-color:#46e39a}
  .ch-side-tag{font-size:9px;letter-spacing:.14em;color:#6ff0b8;font-weight:800}
  @media (max-width:360px){.ch-title{font-size:27px}.ch-code{font-size:34px}.ch-crest,.ch-crest-fb{width:38px;height:38px}}
  `;
  document.head.appendChild(arena);

  const fn = (window.CHAL = {
    view: 'list', s: null, list: [], opts: null, err: '', busy: false, code: '',
    show: 'me', left: null, leftAt: 0, pollAt: 0, pending: '', demo: null, provider: false, provErr: null,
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
    fn.pollAt = Date.now();
    const c = st && st.challenge;
    if (c && c.status === 'drafting') {
      fn.left = c.seconds_left;
      fn.leftAt = Date.now();
    } else fn.left = null;
  }
  // Polling must ignore volatile clocks/seconds; otherwise the whole screen is
  // rebuilt every second and appears to shake under the player's finger.
  function stateSig(st) {
    const c = st && st.challenge;
    if (!c) return '';
    return JSON.stringify({
      id: c.id, status: c.status, turn: c.turn, can: c.can_pick, next: c.next_position,
      me: c.me && [c.me.count, c.me.locked, c.me.captain],
      opp: c.opp && [c.opp.count, c.opp.captain], opp_name: c.opp_name,
      result: c.result, captain: c.captain_pick, ready: c.ready_for_captain,
    });
  }
  async function refresh() {
    const c = fn.s && fn.s.challenge;
    if (!c || !c.id) return;
    const r = await api('/api/challenge/state?id=' + c.id);
    if (r && r.ok) {
      const before = stateSig(fn.s);
      sync(r);
      if (S.tab === 'challenge' && fn.view === 'room' && stateSig(fn.s) !== before) render();
    }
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
      return `<button class="ch-listrow" data-a="chopen" data-v="${x.id}">
        <span class="grow"><b>${esc(x.opp_name || 'بانتظار صديق')}</b><div class="sm mute">${esc(tag)}</div></span>
        <span class="pill">${x.status === 'settled' ? (x.winner === 'draw' ? '=' : x.winner === x.side ? '🏆' : '•') : '›'}</span></button>`;
    }).join('');
    return `<div class="ch-page">
      <div class="ch-hero">
        <div class="ch-kicker">ZINGO ARENA · 1v1</div>
        <div class="ch-title">تحدي الصديق</div>
        <div class="ch-sub">مباراة واحدة، ١١ اختيار لكل لاعب. ابنِ تشكيلتك وسجّل أعلى نقاط.</div>
        <div class="ch-chips"><span>⚽ مباراة</span><span>🎯 ١١ لاعب</span><span>👑 كابتن ×٢</span></div>
      </div>
      <button class="btn ch-cta" data-a="chnew">⚡ ابدأ تحدي جديد</button>
      ${fn.err ? `<div class="ch-card sm" style="color:#ff9a9a">${esc(fn.err)}</div>` : ''}
      <div class="ch-card">
        <div class="row" style="justify-content:space-between;margin-bottom:8px"><b>عندك كود دعوة؟</b><span class="ch-kicker">JOIN ROOM</span></div>
        <div class="ch-join">
          <input id="chcode" maxlength="6" placeholder="ZNG4K2" autocomplete="off" value="${esc(fn.code || '')}">
          <button class="btn" style="width:auto;padding:12px 16px" data-a="chjoin">انضمام</button>
        </div>
        <p class="ch-invite" style="margin-top:8px">اكتب الكود اللي وصلك من صديقك قبل ما تبلّش المباراة.</p>
      </div>
      ${fn.list.length ? `<div class="ch-card"><div class="row" style="justify-content:space-between;margin-bottom:4px"><b>تحدياتي</b><span class="ch-kicker">${fn.list.length} ROOMS</span></div>${rows}</div>` : ''}
      <div class="ch-foot">التحدي مجاني · ما بينحسب بالترتيب الأسبوعي وما بيعطي XP</div>
      ${fn.provErr ? `<div class="ch-card sm" style="color:#ff9a9a">${esc(errMsg(fn.provErr))}</div>` : ''}
    </div>`;
  }

  function matchHTML() {
    const ms = fn.opts || [];
    const side = (name, logo) => `<div class="ch-side">${logo ? `<img class="ch-crest" src="${esc(logo)}" alt="" loading="lazy" onerror="this.style.display='none'">` : `<span class="ch-crest-fb">${esc(String(name || '').slice(0, 2))}</span>`}<b>${esc(name)}</b></div>`;
    return `<div class="ch-page">
      <div class="ch-top"><button class="ibtn" data-a="chback">‹</button><div class="grow"><div class="ch-kicker">CHOOSE ARENA</div><div class="ch-title2">اختر المباراة</div></div></div>
      <div class="ch-note-card">التشكيلة متوقعة، وإذا نزلت الرسمية قبل بداية المباراة بساعة بتتحدّث تلقائياً. إذا ما قدرنا نجهز تشكيلة ينلغى التحدي.</div>
      ${ms.length ? ms.map((m) => `<button class="ch-match-card" data-a="chmatch" data-v="${m.id}" data-src="${esc(m.src || 'match')}">
          <div class="ch-match-row">
            ${side(m.home, m.home_logo)}
            <div class="ch-vsbadge">VS</div>
            ${side(m.away, m.away_logo)}
          </div>
          <div class="ch-match-meta"><span class="pill">${new Date(m.kickoff * 1000).toLocaleString('ar', { dateStyle: 'short', timeStyle: 'short' })}</span>
          ${m.round ? `<span class="ch-kicker" style="font-size:9px;color:#8fb5a8">${esc(m.round)}</span>` : ''}
          ${m.lineups_ready ? '<span class="pill">التشكيلة جاهزة</span>' : '<span class="pill">تشكيلة متوقعة</span>'}</div>
        </button>`).join('') : `<div class="ch-empty"><div class="h2" style="font-size:18px">ما في مباريات مفتوحة</div><div class="sm mute" style="margin-top:6px">${fn.provider ? 'ما وصلت مباريات جديدة من المزوّد. جرّب بعد شوي.' : 'لما تنزل جولة جديدة بتقدر تفتح تحدي.'}</div></div>`}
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
        const pickable = can && !taken.has(p.player_id) && (need === 'ANY' || p.position === need);
        const cls = isMine ? 'mine' : isTheirs ? 'theirs' : pickable ? 'pick' : '';
        return `<button class="pl ${cls} ${cap === p.player_id ? 'cap' : ''}" ${pickable ? `data-a="chpick" data-v="${p.player_id}"` : 'disabled'}>
          ${cap === p.player_id ? '<span class="ch-cap">C</span>' : ''}
          ${p.photo ? `<span class="plimg"><img src="${esc(p.photo)}" alt="" loading="lazy" onerror="this.style.display='none'"></span>` : `<span class="num">${p.shirt || ''}</span>`}
          <span class="nm">${esc(short(p.name))}</span><span class="ps">${POS_AR[p.position]}</span></button>`;
      }).join('')}</div>`;
    }).join('');
    const logo = side === 'home' ? m.home_logo : m.away_logo;
    return `<div class="pt">
      <div class="pt-t">
        <span class="ch-side-tag">${side === 'home' ? 'HOME' : 'AWAY'}</span>
        <span class="ch-pitch-head" style="margin:0">${logo ? `<img src="${esc(logo)}" alt="" onerror="this.style.display='none'">` : ''}<b>${esc(teamName)}</b></span>
        <span class="grow"></span><span class="pill">٤-٣-٣</span>
      </div>
      <div class="pt-f">${rows || '<div class="sm mute" style="text-align:center;padding:18px 0">التشكيلة لسا ما نزلت</div>'}</div>
    </div>`;
  }

  function squadSection(c, st) {
    if (c.me.count < 11) return '';
    const locked = c.me.locked;
    const picks = c.me.picks;
    const cap = c.me.captain;
    return `<div class="ch-card">
      <div class="row" style="justify-content:space-between;margin-bottom:6px"><b>${locked ? 'تشكيلتك مقفلة' : 'اختر الكابتن'}</b><span class="ch-kicker">${locked ? 'LOCKED' : 'CAPTAIN ×2'}</span></div>
      <div class="sm mute" style="margin-bottom:8px">نقاط الكابتن ×${CAPTAIN_MULT}. بعد «ابدأ» ما في تعديل.</div>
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
    const sideCard = (name, logo, tag) => `<div class="ch-side"><span class="ch-side-tag">${tag}</span>${logo ? `<img class="ch-crest" src="${esc(logo)}" alt="" onerror="this.style.display='none'">` : `<span class="ch-crest-fb">${esc(String(name || '').slice(0, 2))}</span>`}<b>${esc(name || '')}</b></div>`;
    const arenaTop = (tag) => `<div class="ch-arena-bar"><span class="ch-live"><i></i>${tag}</span><span class="ch-kicker" style="font-size:9px;color:#8fb5a8">${esc(c.match.round || 'ZINGO 1v1')}</span></div>`;

    if (c.status === 'cancelled') {
      return `<div class="ch-page">
        <div class="ch-top"><button class="ibtn" data-a="chback">‹</button><div class="grow"><div class="ch-kicker">MATCH CANCELLED</div><div class="ch-title2">التحدي</div></div></div>
        <div class="ch-hero"><div class="ch-kicker">ROOM CLOSED</div><div class="ch-title">انلغى التحدي</div><div class="ch-sub">${esc(cancelText(c.cancel_reason))}</div>
        <button class="btn ch-cta" data-a="chback" style="margin-top:14px">رجوع للأرينا</button></div>
      </div>`;
    }

    if (c.status === 'waiting') {
      return `<div class="ch-page">
        <div class="ch-top"><button class="ibtn" data-a="chback">‹</button><div class="grow"><div class="ch-kicker">WAITING ROOM</div><div class="ch-title2">تحدي جديد</div></div></div>
        <div class="ch-hero">
          <div class="ch-kicker">INVITE CODE</div>
          <div class="ch-versus" style="margin:12px 0 4px">${sideCard(c.match.home, c.match.home_logo, 'HOME')}<div class="ch-vsbadge">VS</div>${sideCard(c.match.away, c.match.away_logo, 'AWAY')}</div>
          <div class="ch-ticket"><small>ZINGO ROOM CODE</small><div class="ch-code">${esc(c.code)}</div><p>ابعث الكود لصديقك، وهو يدخله من «انضمام».</p></div>
          <div class="ch-steps">
            <div class="ch-step"><b>١</b><span>ابعث الكود لصديقك على تلغرام.</span></div>
            <div class="ch-step"><b>٢</b><span>صديقك يفتح «التحدي» ويكتب الكود.</span></div>
            <div class="ch-step"><b>٣</b><span>تبلّش الاختيارات فوراً — قبل صافرة البداية.</span></div>
          </div>
          ${isDemo() ? '<button class="btn ghost" data-a="chjoin" style="margin-top:12px">تجربة كصديق</button>' : ''}
          <button class="btn ghost" data-a="chcancel" style="color:#ff8f8f;margin-top:8px">إلغاء التحدي</button>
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
          ? (c.next_position === 'ANY' ? `دورك · اختار أي لاعب لسا متبقي (${c.me.count + 1}/11)` : `دورك · اختار ${POS_AR[c.next_position] || ''} (${c.me.count + 1}/11)`)
          : `الخصم عم يختار… (${c.opp.count}/11)`;
    const prog = Math.round((c.me.count / 11) * 100);
    return `<div class="ch-page">
      <div class="ch-top">
        <button class="ibtn" data-a="chback">‹</button>
        <div class="grow"><div class="ch-kicker">DRAFT BATTLE</div><div class="ch-title2">${esc(c.opp_name || 'التحدي')} <span style="color:#6ff0b8">VS</span> أنت</div></div>
        ${picking ? `<div class="ch-timer ${left <= 3 ? 'hot' : ''}" id="chtimer" style="--p:${Math.max(0, Math.min(100, (left / PICK_SECONDS) * 100))}%"><span id="chsec">${Math.ceil(left)}</span></div>` : `<span class="pill">${esc(statusText(c))}</span>`}
      </div>
      <div class="ch-arena">
        ${arenaTop(c.status === 'locked' ? 'FULL TIME SOON' : 'ARENA LIVE')}
        <div class="ch-versus">${sideCard(c.match.home, c.match.home_logo, 'HOME')}<div class="ch-vsbadge">VS</div>${sideCard(c.match.away, c.match.away_logo, 'AWAY')}</div>
        <div class="ch-meter"><i style="width:${prog}%"></i></div>
        <div class="ch-statline"><span>تشكيلتك <b>${c.me.count}/11</b></span><span>الخصم <b>${c.opp.count}/11</b></span><span>${esc(statusText(c))}</span></div>
        <div class="ch-turn">${esc(hint)}</div>
        ${c.match.predicted ? '<div class="ch-foot" style="text-align:start;margin-top:7px">التشكيلات متوقعة — إذا نزلت الرسمية بتتحدّث لحالها.</div>' : ''}
      </div>
      ${pitch('home', c, st)}
      ${pitch('away', c, st)}
      ${c.status === 'locked' ? `<div class="ch-empty"><div class="h2" style="font-size:17px">بانتظار التقييمات</div><div class="sm mute" style="margin-top:5px">النتيجة ما بتنعلن إلا بعد ما تكتمل تقييمات اللاعبين.</div></div>` : squadSection(c, st)}
      ${c.status === 'drafting' && c.me.count >= 11 && c.opp.count < 11 ? '<div class="ch-note-card" style="text-align:center">خلصت اختياراتك. استنى الخصم يكمّل.</div>' : ''}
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
    return `<div class="ch-page">
      <div class="ch-top"><button class="ibtn" data-a="chback">‹</button><div class="grow"><div class="ch-kicker">FINAL WHISTLE</div><div class="ch-title2">نتيجة التحدي</div></div></div>
      <div class="ch-hero">
        <div class="ch-kicker">${win ? 'VICTORY' : draw ? 'DRAW' : 'DEFEAT'}</div>
        <div class="ch-title" style="font-size:28px">${win ? 'فزت! 🏆' : draw ? 'تعادل' : 'خسرت'}</div>
        <div class="ch-score"><b class="${win ? 'win' : ''}">${r.mine}</b><span>-</span><b class="${r.outcome === 'loss' ? 'win' : ''}">${r.opp}</b></div>
        <div class="ch-sub">${esc(c.match.home)} × ${esc(c.match.away)}</div>
        <div class="ch-result-banner" style="margin-top:10px">أنت ${r.mine} · ${esc(c.opp_name || 'الخصم')} ${r.opp}</div>
      </div>
      <div class="ch-card">
        <div class="row" style="margin-bottom:7px">
          <button class="ch-tag ${side === 'me' ? 'on' : ''}" data-a="chview" data-v="me">تشكيلتك</button>
          <button class="ch-tag ${side === 'opp' ? 'on' : ''}" data-a="chview" data-v="opp">تشكيلة الخصم</button>
        </div>
        ${rows}
        <div class="ch-foot" style="text-align:start;margin-top:8px">النقاط من تقييم كل لاعب بالمباراة، والكابتن محسوب مرتين.</div>
      </div>
      <button class="btn ch-cta" data-a="chback">تحدي جديد</button>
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
      const box = document.getElementById('chtimer');
      if (el) el.textContent = Math.ceil(rem);
      if (box) { box.classList.toggle('hot', rem <= 3); box.style.setProperty('--p', Math.max(0, Math.min(100, (rem / PICK_SECONDS) * 100)) + '%'); }
      if (isDemo() && rem <= 0 && c.turn === c.side) { demoAutoMe(); return; }
    }
  }, 250);
  setInterval(async function () {
    if (S.tab !== 'challenge' || fn.view !== 'room' || !fn.s || isDemo()) return;
    const c = fn.s.challenge;
    if (!['waiting', 'drafting', 'locked'].includes(c.status)) return;
    if (Date.now() - fn.pollAt < 1600) return;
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
