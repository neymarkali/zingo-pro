/* ZINGO admin panel for the standalone app.
   Everything here talks to /api/admin/* with the password the owner typed once
   (or with the Telegram admin account, which needs no password).
   Job list: grant subscriptions, fetch fixtures, add a round, save results, settle. */

import { adminPass, api, errorText } from "./api.js";

const h = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const TIERS = [
  { id: "free", name: "FREE" },
  { id: "pro", name: "PRO" },
  { id: "vip", name: "VIP" },
];

export function openAdminScreen({ toast }) {
  const pass = adminPass.get();
  const root = h("div", "adm");
  const top = h("div", "adm-top");
  const back = h("button", "icon-btn", "‹");
  const title = h("div", "adm-title", "إدارة زينغو");
  const lock = h("button", "icon-btn", "⎋");
  top.append(back, title, lock);
  const body = h("div", "adm-body");
  root.append(top, body);
  document.body.append(root);
  back.onclick = () => root.remove();
  lock.title = "إغلاق وقفل الإدارة";
  lock.onclick = () => { adminPass.set(""); root.remove(); toast("قفلت لوحة الإدارة."); };

  // A toast can be missed over the full-screen panel, so every answer also stays on screen.
  const status = h("div", "adm-status");
  status.hidden = true;
  body.append(status);
  const say = (msg) => { status.textContent = msg; status.hidden = false; toast(msg); };
  const fail = (e) => say(errorText(e) || "صار خطأ.");

  const section = (name) => {
    const s = h("div", "adm-sec");
    s.append(h("div", "section-title", name));
    body.append(s);
    return s;
  };
  const card = (parent) => {
    const c = h("div", "card");
    parent.append(c);
    return c;
  };
  // A box that opens and closes when its header is tapped. The open state is kept
  // by key, so reloading the lists does not fold what the owner had opened.
  const openState = {};
  const paintFold = (head, caret, bodyWrap, key) => {
    const open = !!openState[key];
    bodyWrap.hidden = !open;
    caret.textContent = open ? "▾" : "▸";
    head.classList.toggle("open", open);
    head.setAttribute("aria-expanded", open ? "true" : "false");
  };
  const foldHead = (title, sub, key) => {
    const head = h("button", "adm-round-h");
    head.type = "button";
    const caret = h("span", "adm-caret", "▸");
    head.append(caret, title);
    if (sub) head.append(sub);
    const bodyWrap = h("div", "adm-fold-b");
    head.onclick = () => { openState[key] = !openState[key]; paintFold(head, caret, bodyWrap, key); };
    return { head, caret, bodyWrap, paint: () => paintFold(head, caret, bodyWrap, key) };
  };
  const input = (ph, type) => {
    const i = h("input", "adm-in");
    i.type = type || "text";
    i.placeholder = ph || "";
    return i;
  };
  const button = (label, primary) => h("button", "btn" + (primary ? " primary" : ""), label);

  const when = (t) => {
    if (!t) return "—";
    const d = new Date(Number(t) * 1000), p = (n) => String(n).padStart(2, "0");
    return p(d.getDate()) + "/" + p(d.getMonth() + 1) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  };

  /* ---------- 1. subscriptions ---------- */
  const gs = section("منح اشتراكات");
  const gc = card(gs);
  const gRow = h("div", "adm-row");
  const gSearch = input("اسم اللاعب أو الآيدي — مثال: Mo_hilal");
  const gFind = button("بحث");
  gRow.append(gSearch, gFind);
  const gOut = h("div", "adm-list");
  gc.append(gRow, gOut);
  const grantRow = (p) => {
    const row = h("div", "adm-item");
    row.append(h("div", "adm-item-t", p.name + " · " + p.tg));
    const subs = h("div", "small muted", p.subs && p.subs.length ? p.subs.map((s) => s.tier).join(" · ") : "بلا اشتراك");
    row.append(subs);
    const acts = h("div", "adm-row");
    ["pro", "vip"].forEach((tier) => {
      const b = button(tier.toUpperCase() + " · ٧ أيام");
      b.onclick = async () => {
        b.disabled = true;
        try {
          await api.admin.grant({ tg: p.tg, tier, days: 7 }, pass);
          const next = new Set((p.subs || []).map((s) => s.tier)); next.add(tier);
          p.subs = [...next].map((t) => ({ tier: t }));
          subs.textContent = p.subs.map((s) => s.tier).join(" · ");
          say("انمنح " + tier.toUpperCase() + " لـ " + p.name);
        }
        catch (e) { fail(e); }
        finally { b.disabled = false; }
      };
      acts.append(b);
    });
    row.append(acts);
    return row;
  };
  gFind.onclick = async () => {
    gOut.replaceChildren(h("div", "small muted", "عم نبحث…"));
    try {
      const r = await api.admin.players(gSearch.value.trim(), pass);
      gOut.replaceChildren();
      if (!r.players.length) gOut.append(h("div", "small muted", "ما في لاعب بهالاسم."));
      for (const p of r.players) gOut.append(grantRow(p));
    } catch (e) { gOut.replaceChildren(); fail(e); }
  };

  /* ---------- 1b. subscription requests ---------- */
  const sr = section("طلبات الاشتراك");
  const sc = card(sr);
  const srReload = button("تحديث");
  const srList = h("div", "adm-list");
  sc.append(srReload, srList);
  const loadSubs = async () => {
    srList.replaceChildren(h("div", "small muted", "عم نحمل…"));
    try {
      const r = await api.admin.subReqs(pass);
      const reqs = r.requests || [];
      srList.replaceChildren();
      if (!reqs.length) srList.append(h("div", "small muted", "ما في طلبات اشتراك."));
      for (const q of reqs) {
        const row = h("div", "adm-claim");
        const st = q.status === "open" ? "بانتظار المراجعة" : q.status === "approved" ? "تمت الموافقة" : q.status === "rejected" ? "مرفوض" : q.status === "awaiting" ? "لسا ما دفع" : q.status;
        row.append(h("div", "adm-claim-t", q.name + " · " + q.tg + " — " + String(q.tier).toUpperCase() + " · " + st));
        row.append(h("div", "adm-claim-p", q.price + " ليرة جديدة · " + q.wallet_label + (q.wallet_no ? " · " + q.wallet_no : "") + "\nالكود: " + q.code + (q.txn ? " · رقم العملية: " + q.txn : "") + "\n" + when(q.at) + (q.status === "approved" ? " · " + (q.days || 7) + " أيام" : "")));
        if (q.status === "open") {
          const acts = h("div", "adm-row");
          const ok = button("موافقة ومنح ٧ أيام", true);
          ok.onclick = async () => {
            ok.disabled = true;
            try {
              await api.admin.subReqAction({ id: q.id, action: "approve", days: 7 }, pass);
              say("تم تفعيل " + String(q.tier).toUpperCase() + " لـ " + q.name);
              loadSubs();
            } catch (e) { fail(e); ok.disabled = false; }
          };
          const no = button("رفض");
          no.onclick = async () => {
            if (!confirm("رفض طلب " + q.name + "؟")) return;
            no.disabled = true;
            try {
              await api.admin.subReqAction({ id: q.id, action: "reject" }, pass);
              say("انرفض طلب " + q.name);
              loadSubs();
            } catch (e) { fail(e); no.disabled = false; }
          };
          acts.append(ok, no);
          row.append(acts);
        }
        srList.append(row);
      }
    } catch (e) { srList.replaceChildren(); fail(e); }
  };
  srReload.onclick = loadSubs;
  loadSubs();

  /* ---------- 1c. payment wallet numbers ---------- */
  const pw = section("أرقام الدفع");
  const pc = card(pw);
  const pwRow = h("div", "adm-row");
  const syrIn = input("رقم سيرياتل كاش");
  const shamIn = input("رقم شام كاش");
  syrIn.style.direction = "ltr";
  shamIn.style.direction = "ltr";
  pwRow.append(syrIn, shamIn);
  const pwSave = button("حفظ الأرقام", true);
  const pwNote = h("div", "small muted", "");
  pc.append(pwRow, pwSave, pwNote);
  const loadW = async () => {
    try {
      const r = await api.admin.payWallets(pass);
      syrIn.value = (r.numbers && r.numbers.syriatel) || "";
      shamIn.value = (r.numbers && r.numbers.sham) || "";
      pwNote.textContent = "المبلغ المطلوب: " + ((r.price && r.price.pro) || 250) + " ليرة سورية جديدة";
    } catch (e) { fail(e); }
  };
  pwSave.onclick = async () => {
    pwSave.disabled = true;
    try {
      await api.admin.savePayWallets({ syriatel: syrIn.value.trim(), sham: shamIn.value.trim() }, pass);
      say("انحفظت أرقام الدفع ✅");
    } catch (e) { fail(e); } finally { pwSave.disabled = false; }
  };
  loadW();

  /* ---------- 2. add a round from fixtures ---------- */
  const rs = section("جلب مباريات وإضافة جولة");
  const rc = card(rs);
  const tierSel = h("select", "adm-in");
  TIERS.forEach((t) => tierSel.append(new Option(t.name, t.id)));
  const rTitle = input("عنوان الجولة", "text");
  const rLock = input("", "datetime-local");
  rLock.title = "وقت إقفال التوقعات";
  const fromI = input("", "date"); fromI.value = today();
  const toI = input("", "date"); toI.value = plusDays(3);
  const fx = button("جلب المباريات");
  const grid = h("div", "adm-list");
  const createBtn = button("أضف الجولة", true);
  createBtn.disabled = true;
  let picked = [];
  // Each match closes 30 minutes before its own kickoff. This time only closes the
  // total-goals guess, so it follows the earliest picked match until the owner edits it.
  let lockAuto = true;
  rLock.oninput = () => { lockAuto = false; };
  const setAutoLock = () => {
    if (!lockAuto || !picked.length) return;
    const first = Math.min(...picked.map((m) => Number(m.kickoff)));
    const d = new Date((first - 1800) * 1000), p = (n) => String(n).padStart(2, "0");
    rLock.value = d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
  };
  const fxRow = h("div", "adm-row");
  fxRow.append(fromI, toI, fx);
  const metaRow = h("div", "adm-row");
  metaRow.append(tierSel, rTitle, rLock);
  rc.append(metaRow, h("div", "small muted", "النوع · عنوان الجولة · وقت إقفال توقع مجموع الأهداف (كل مباراة بتقفل لحالها قبل انطلاقها بنص ساعة)"), fxRow, grid, createBtn);

  fx.onclick = async () => {
    grid.replaceChildren(h("div", "small muted", "عم نجلب…"));
    picked = [];
    createBtn.disabled = true;
    fx.disabled = true;
    try {
      const r = await api.admin.fixtures(fromI.value, toI.value, pass);
      grid.replaceChildren();
      if (!r.matches || !r.matches.length) {
        grid.append(h("div", "small muted", r.detail || "ما في مباريات بهالتواريخ — جرّب توسّع المدى يوم أو يومين."));
        say(r.detail || "ما في مباريات بهالتواريخ.");
        return;
      }
      grid.append(h("div", "small muted", r.matches.length + " مباراة" + (r.source === "highlightly" ? " · من مزوّد المباريات" : "") + (r.detail ? " · " + r.detail : "")));
      r.matches.forEach((m, i) => {
        const row = h("label", "adm-item adm-pick");
        const cb = h("input");
        cb.type = "checkbox";
        cb.onchange = () => {
          if (cb.checked) picked.push(m);
          else picked = picked.filter((x) => x !== m);
          createBtn.disabled = !picked.length;
          setAutoLock();
        };
        const t = h("div", "adm-item-t", m.home + " — " + m.away);
        const d = h("div", "small muted", new Date(m.kickoff * 1000).toLocaleString("ar"));
        row.append(cb, h("div", "grow", ""), t);
        row.lastChild.append(d);
        grid.append(row);
      });
    } catch (e) {
      const msg = errorText(e) || "ما قدرنا نجلب المباريات.";
      grid.replaceChildren(h("div", "small muted", msg));
      say(msg);
    } finally { fx.disabled = false; }
  };

  createBtn.onclick = async () => {
    if (!rLock.value) { say("حدد وقت الإقفال."); return; }
    createBtn.disabled = true;
    try {
      await api.admin.round({
        tier: tierSel.value,
        title: rTitle.value.trim() || "جولة " + tierSel.value.toUpperCase(),
        lock_at: Math.floor(new Date(rLock.value).getTime() / 1000),
        matches: picked.map((m) => ({
          home: m.home, away: m.away, kickoff: m.kickoff,
          home_crest: m.home_crest, away_crest: m.away_crest, ext_id: m.ext_id,
        })),
      }, pass);
      say("انضافت الجولة ✅");
      picked = [];
      createBtn.disabled = true;
      grid.replaceChildren();
      loadRounds();
    } catch (e) { fail(e); createBtn.disabled = false; }
  };

  /* ---------- 3. rounds and results: its own foldable list ---------- */
  const rs2 = h("div", "adm-sec");
  body.append(rs2);
  const rHead = foldHead(h("b", null, "الجولات والنتائج"), h("span", "small muted adm-fold-sub", "اضغط للفتح والإغلاق"), "sec:rounds");
  const list = h("div", "adm-list");
  rHead.bodyWrap.append(list);
  rs2.append(rHead.head, rHead.bodyWrap);
  const reload = button("تحديث الجولات");
  const resetBtn = button("تصفير كل النقاط والجولات");
  resetBtn.onclick = async () => {
    if (!confirm("تصفير كل النقاط والجولات؟ لا يمكن التراجع.")) return;
    resetBtn.disabled = true;
    try { await api.admin.reset(pass); say("تم التصفير ✅"); loadRounds(); }
    catch (e) { fail(e); resetBtn.disabled = false; }
  };
  const rTools = h("div", "adm-row");
  rTools.append(reload, resetBtn);
  rHead.bodyWrap.append(rTools);
  rHead.paint();

  /* ---------- 4. prizes and transfers: its own foldable box ---------- */
  const ps = h("div", "adm-sec");
  body.append(ps);
  const pHead = foldHead(h("b", null, "الجوايز والحوالات"), h("span", "small muted adm-fold-sub", "اضغط للفتح والإغلاق"), "sec:prizes");
  const prizeList = h("div", "adm-list");
  pHead.bodyWrap.append(prizeList);
  ps.append(pHead.head, pHead.bodyWrap);
  pHead.paint();

  async function loadRounds() {
    list.replaceChildren(h("div", "small muted", "عم نحمّل الجولات…"));
    prizeList.replaceChildren(h("div", "small muted", "عم نحمّل الجوايز…"));
    try {
      const r = await api.admin.rounds(pass);
      list.replaceChildren();
      prizeList.replaceChildren();
      if (!r.rounds.length) {
        list.append(h("div", "small muted", "ما في جولات بعد."));
        prizeList.append(h("div", "small muted", "ما في جوائز بعد."));
      }
      for (const rnd of r.rounds) {
        list.append(roundCard(rnd));
        prizeList.append(prizeCard(rnd));
      }
    } catch (e) { list.replaceChildren(); prizeList.replaceChildren(); fail(e); }
  }

  function roundCard(rnd) {
    const c = h("div", "card adm-round");
    const pending = rnd.matches.filter((m) => m.hg == null || m.ag == null);
    const headInfo = foldHead(
      h("b", "grow", rnd.title),
      h("span", "badge " + (rnd.status === "settled" ? "done" : ""), rnd.tier.toUpperCase() + " · " + (rnd.status === "settled" ? "معتمدة" : "مفتوحة")),
      "round:" + rnd.id
    );
    headInfo.head.append(h("span", "small muted adm-fold-sub", rnd.players + " مشارك · " + rnd.matches.length + " مباراة · باقي " + pending.length + (rnd.ends_at ? " · تنتهي " + when(rnd.ends_at) : "")));
    const b = headInfo.bodyWrap;
    headInfo.paint();
    c.append(headInfo.head, headInfo.bodyWrap);

    // list of results as they are saved so far
    if (rnd.status === "settled" && rnd.top && rnd.top.length) {
      const win = h("div", "adm-list");
      win.append(h("div", "small muted", "النتيجة النهائية والفائزون"));
      for (const w of rnd.top) win.append(h("div", "adm-item-t", "مركز " + w.rank + " — " + w.name + " · " + w.points + " نقطة"));
      if (rnd.total_goals != null) win.append(h("div", "small muted", "مجموع أهداف الجولة: " + rnd.total_goals));
      b.append(win);
    }
    const doneMs = rnd.matches.filter((m) => m.hg != null && m.ag != null);
    if (doneMs.length) {
      const resBox = h("div", "adm-list");
      resBox.append(h("div", "small muted", "النتائج (" + doneMs.length + ")"));
      for (const m of doneMs) resBox.append(h("div", "adm-match", m.home + " " + m.hg + " - " + m.ag + " " + m.away + " · " + when(m.kickoff)));
      b.append(resBox);
    }

    // matches grouped by Damascus day, so a long round is easy to read
    let lastDay = "";
    for (const m of rnd.matches) {
      const dayLabel = new Date(Number(m.kickoff) * 1000).toLocaleDateString("ar-SY", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: "Asia/Damascus" });
      if (dayLabel !== lastDay) { lastDay = dayLabel; b.append(h("div", "small muted", "📅 " + dayLabel)); }
      const row = h("div", "adm-match");
      row.append(h("div", "grow", m.home + " — " + m.away));
      row.append(h("div", "small muted", when(m.kickoff)));
      const hg = input("0", "number"); hg.value = m.hg == null ? "" : m.hg;
      const ag = input("0", "number"); ag.value = m.ag == null ? "" : m.ag;
      hg.className = "adm-score"; ag.className = "adm-score";
      const save = button("حفظ");
      save.onclick = async () => {
        save.disabled = true;
        try {
          const r = await api.admin.result({ match_id: m.id, hg: Number(hg.value), ag: Number(ag.value) }, pass);
          say(r.settled ? "انحسبت واعتُمدت الجولة ✅" : "انحسبت المباراة ✅ (باقي " + r.pending + ")");
          loadRounds();
        } catch (e) { fail(e); save.disabled = false; }
      };
      row.append(hg, ag, save);
      b.append(row);
    }

    if (rnd.status === "open") {
      b.append(h("div", "small muted", "ضيف مباراة لهالجولة:"));
      const addRow = h("div", "adm-row");
      const homeI = input("الفريق الأول");
      const awayI = input("الفريق الثاني");
      const whenI = input("", "datetime-local");
      whenI.title = "موعد انطلاق المباراة";
      const addBtn = button("➕ ضيف مباراة");
      addBtn.onclick = async () => {
        if (!homeI.value.trim() || !awayI.value.trim() || !whenI.value) { say("املأ الفريقين والوقت."); return; }
        addBtn.disabled = true;
        try {
          await api.admin.addMatch({
            round_id: rnd.id, home: homeI.value.trim(), away: awayI.value.trim(),
            kickoff: Math.floor(new Date(whenI.value).getTime() / 1000),
          }, pass);
          say("انضافت المباراة للجولة ✅");
          loadRounds();
        } catch (e) { fail(e); addBtn.disabled = false; }
      };
      addRow.append(homeI, awayI, whenI, addBtn);
      b.append(addRow);
    }

    const acts = h("div", "adm-row");
    const auto = button("نتائج تلقائية");
    auto.onclick = async () => {
      auto.disabled = true;
      try {
        const r = await api.admin.results(rnd.id, pass);
        say("سُجلت " + (r.results || []).filter((x) => x.hg != null).length + " نتيجة" + (r.settled ? " واعتُمدت الجولة" : ""));
        loadRounds();
      } catch (e) { fail(e); auto.disabled = false; }
    };
    const settle = button("اعتماد الجولة", true);
    settle.onclick = async () => {
      settle.disabled = true;
      try {
        const r = await api.admin.settle({ round_id: rnd.id }, pass);
        say(r.settled ? "اعتُمدت الجولة ✅ مجموع الأهداف: " + r.total_goals : "باقي " + r.pending + " مباراة بلا نتيجة");
        loadRounds();
      } catch (e) { fail(e); settle.disabled = false; }
    };
    const del = button("حذف");
    del.onclick = async () => {
      if (!confirm("حذف الجولة " + rnd.title + "؟")) return;
      try { await api.admin.deleteRound(rnd.id, pass); say("انحذفت الجولة."); loadRounds(); }
      catch (e) { fail(e); }
    };
    acts.append(auto, settle, del);
    b.append(acts);
    return c;
  }

  function prizeCard(rnd) {
    const c = h("div", "card adm-round adm-prize");
    const claims = rnd.claims || [];
    const headInfo = foldHead(
      h("b", "grow", "جوائز " + rnd.title),
      h("span", "badge " + (rnd.status === "settled" ? "done" : ""), rnd.tier.toUpperCase() + " · " + claims.length + " طلب"),
      "prize:" + rnd.id
    );
    headInfo.head.append(h("span", "small muted adm-fold-sub", (rnd.pool ? "الجمع " + rnd.pool + " · " : "") + (rnd.status === "settled" ? "معتمدة" : "مفتوحة")));
    headInfo.paint();
    c.append(headInfo.head, headInfo.bodyWrap);
    const b = headInfo.bodyWrap;

    // prizes of this round (what the top three win; settled rounds show the money)
    const prizeBox = h("div", "adm-list");
    prizeBox.append(h("div", "small muted", "الجوائز"));
    const lines = rnd.prize_lines || [];
    if (!lines.length) prizeBox.append(h("div", "small muted", "ما في جوائز محددة لهالجولة."));
    for (const line of lines) prizeBox.append(h("div", "adm-item-t", line));
    b.append(prizeBox);

    // prize requests and transfers of this round
    const clBox = h("div", "adm-list");
    clBox.append(h("div", "small muted", "طلبات الجوايز والحوالات (" + claims.length + ")"));
    if (!claims.length) clBox.append(h("div", "small muted", "ما في طلبات لهالجولة."));
    for (const cl of claims) {
      const row = h("div", "adm-claim");
      row.append(h("div", "adm-claim-t", (cl.name || cl.tg) + " — مركز " + cl.rank + " · " + String(cl.tier).toUpperCase()));
      const walletName = cl.wallet === "sham" ? "شام كاش" : cl.wallet === "syriatel" ? "سيرياتل كاش" : "بلا محفظة";
      row.append(h("div", "adm-claim-p", (cl.prize || "") + "\nالمحفظة: " + walletName + (cl.wallet_no ? " · " + cl.wallet_no : "") + (cl.holder ? "\nالاسم على المحفظة: " + cl.holder : "") + "\n" + when(cl.at) + (cl.status === "done" ? " · تم التسليم" : "")));
      if (cl.wallet_no) {
        const copy = button("انسخ الرقم");
        copy.onclick = async () => {
          try { await navigator.clipboard.writeText(String(cl.wallet_no)); say("انسخ الرقم: " + cl.wallet_no); }
          catch (e) { say("رقم المحفظة: " + cl.wallet_no); }
        };
        row.append(copy);
      }
      if (cl.status !== "done") {
        const done = button("تم التسليم", true);
        done.onclick = async () => {
          if (!confirm("تأكيد تسليم جائزة " + (cl.name || cl.tg) + "؟")) return;
          done.disabled = true;
          try { await api.admin.claimDone(cl.id, pass); say("تم تسليم جائزة " + (cl.name || cl.tg)); loadRounds(); }
          catch (e) { fail(e); done.disabled = false; }
        };
        row.append(done);
      }
      clBox.append(row);
    }
    b.append(clBox);
    return c;
  }

  reload.onclick = loadRounds;
  loadRounds();
}
