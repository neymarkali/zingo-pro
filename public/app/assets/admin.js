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
  const input = (ph, type) => {
    const i = h("input", "adm-in");
    i.type = type || "text";
    i.placeholder = ph || "";
    return i;
  };
  const button = (label, primary) => h("button", "btn" + (primary ? " primary" : ""), label);

  /* ---------- 0. prize claims ---------- */
  const cs = section("طلبات الجوايز");
  const cc = card(cs);
  const cOut = h("div", "adm-list");
  const cReload = button("تحديث الطلبات");
  cc.append(cOut, cReload);
  const when = (t) => {
    if (!t) return "—";
    const d = new Date(Number(t) * 1000), p = (n) => String(n).padStart(2, "0");
    return p(d.getDate()) + "/" + p(d.getMonth() + 1) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  };
  async function loadClaims() {
    cOut.replaceChildren(h("div", "small muted", "عم نحمّل الطلبات…"));
    try {
      const r = await api.admin.claims(pass);
      cOut.replaceChildren();
      if (!r.claims.length) cOut.append(h("div", "small muted", "ما في طلبات جوايز بعد."));
      for (const c of r.claims) {
        const row = h("div", "adm-claim");
        row.append(h("div", "adm-claim-t", (c.name || c.tg) + " — مركز " + c.rank + " · " + String(c.tier).toUpperCase()));
        const walletName = c.wallet === "sham" ? "شام كاش" : c.wallet === "syriatel" ? "سيرياتل كاش" : "بلا محفظة";
        row.append(h("div", "adm-claim-p", (c.title || "جولة") + "\n" + (c.prize || "") + "\nالمحفظة: " + walletName + (c.wallet_no ? " · " + c.wallet_no : "") + (c.holder ? "\nالاسم على المحفظة: " + c.holder : "") + "\n" + when(c.at) + (c.status === "done" ? " · تم التسليم" : "")));
        if (c.wallet_no) {
          const copy = button("انسخ الرقم");
          copy.onclick = async () => {
            try { await navigator.clipboard.writeText(String(c.wallet_no)); say("انسخ الرقم: " + c.wallet_no); }
            catch (e) { say("رقم المحفظة: " + c.wallet_no); }
          };
          row.append(copy);
        }
        if (c.status !== "done") {
          const b = button("تم التسليم", true);
          b.onclick = async () => {
            if (!confirm("تأكيد تسليم جائزة " + (c.name || c.tg) + "؟")) return;
            b.disabled = true;
            try { await api.admin.claimDone(c.id, pass); say("تم تسليم جائزة " + (c.name || c.tg)); loadClaims(); }
            catch (e) { fail(e); b.disabled = false; }
          };
          row.append(b);
        }
        cOut.append(row);
      }
    } catch (e) { cOut.replaceChildren(); fail(e); }
  }
  cReload.onclick = loadClaims;
  loadClaims();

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

  /* ---------- 3. rounds, results and settling ---------- */
  const rs2 = section("الجولات والنتائج");
  const list = h("div", "adm-list");
  rs2.append(list);
  const reload = button("تحديث الجولات");
  const resetBtn = button("تصفير كل النقاط والجولات");
  resetBtn.onclick = async () => {
    if (!confirm("تصفير كل النقاط والجولات؟ لا يمكن التراجع.")) return;
    resetBtn.disabled = true;
    try { await api.admin.reset(pass); say("تم التصفير ✅"); loadRounds(); }
    catch (e) { fail(e); resetBtn.disabled = false; }
  };
  rs2.append(reload, resetBtn);

  async function loadRounds() {
    list.replaceChildren(h("div", "small muted", "عم نحمّل الجولات…"));
    try {
      const r = await api.admin.rounds(pass);
      list.replaceChildren();
      if (!r.rounds.length) list.append(h("div", "small muted", "ما في جولات بعد."));
      for (const rnd of r.rounds) list.append(roundCard(rnd));
    } catch (e) { list.replaceChildren(); fail(e); }
  }

  function roundCard(rnd) {
    const c = h("div", "card adm-round");
    const head = h("div", "row");
    head.append(h("b", "grow", rnd.title));
    head.append(h("span", "badge " + (rnd.status === "settled" ? "done" : ""), rnd.tier.toUpperCase() + " · " + (rnd.status === "settled" ? "معتمدة" : "مفتوحة")));
    c.append(head);
    const pending = rnd.matches.filter((m) => m.hg == null || m.ag == null);
    c.append(h("div", "small muted", rnd.players + " مشارك · " + rnd.matches.length + " مباراة · باقي " + pending.length));

    for (const m of rnd.matches) {
      const row = h("div", "adm-match");
      row.append(h("div", "grow", m.home + " — " + m.away));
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
      c.append(row);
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
    c.append(acts);
    return c;
  }

  reload.onclick = loadRounds;
  loadRounds();
}
