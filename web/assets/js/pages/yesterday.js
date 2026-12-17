// Yesterday (D-108): everything Ops did on one day (yesterday by default; any past day from the date picker),
// compared with the day before, the average of the 7 days before it and, where a plan exists, the day's plan.
// Counts are events dated that day (IST). Backlogs are rebuilt as of the end of that day from the dates.
// D-143: design / sanction / payment-ready / commissioned / ticket / subsidy cards removed; permit pending and cell allocation
// (from the ops Control Tower) added to the backlog; the cluster table has a column for every card.
import { el, card, dataTable } from "../ui.js";
import { label, fmtDay, monthKey, monthBounds, matcher, activeFilterDims, weekdayOf } from "../data.js";
import { fmtInt } from "../stats.js";
import * as M from "../metrics.js";
import { block, openList, wire, treeDataTable, mergeRows } from "../layout.js";
import { p1FactList, p2FactList, p1PendingList, qhseSiteList, escTicketList } from "../lists.js";

const PLAN_FILTERS = new Set(["region", "cluster"]);
const GROUP_COLOR = { flow: "--g-volume", quality: "--g-quality", backlog: "--g-now" };

export function render(main, { data, state, ctx }) {
  const day = ctx.day, asOf = data.meta.as_of_day;
  const { p1, p2, qhse, esc } = data;
  const c1 = p1.ci, c2 = p2.ci, cq = qhse.ci, ce = esc.ci, pci1 = p1.pci, pci2 = p2.pci;
  const p1r = M.p1Rows(data, state), p2r = M.p2Rows(data, state), qr = M.qhseRows(data, state);
  const er = esc.facts.filter(matcher(esc, state.filters, ce));
  const installStage = (p1.stages.find((s) => s.id === "F07") || p1.stages.at(-1)).id;
  const stageDay = (sid) => (x) => { const v = x[c1[sid]]; return v != null && v >= 0 ? x[c1.hoto_day] + v : null; };
  const lists = { p1: p1FactList(p1, installStage), p2: p2FactList(p2), q: qhseSiteList(qhse), e: escTicketList(esc), pend: p1PendingList(p1) };
  const files = { p1, p2, q: qhse, e: esc }, cis = { p1: c1, p2: c2, q: cq, e: ce };
  const rowsOf = { p1: p1r, p2: p2r, q: qr, e: er };
  const dayTxt = (d) => `${weekdayOf(d)} ${fmtDay(d)}`;

  // ---------- plan for the day (install plan's daily figure; MOP / days in month), plan clusters, region / cluster filters only
  const mKey = monthKey(day), [mA, mB] = monthBounds(mKey), daysInMonth = mB - mA + 1, dIdx = day - mA;
  const planMonth = (data.plan.months || {})[mKey];
  const otherFilters = activeFilterDims(state.filters).filter((k) => !PLAN_FILTERS.has(k));
  const present = new Set([...p2r.map((x) => label(p2, "cluster", x[c2.cluster])), ...p1r.map((x) => label(p1, "cluster", x[c1.cluster]))]);
  const planClusters = planMonth && !otherFilters.length ? Object.entries(planMonth.clusters).filter(([k]) => present.has(k)) : [];
  const inPlan = new Set(planClusters.map(([k]) => k));
  const instPlanOf = (pc, d) => { const i = d - mA; if (i < 0 || i >= daysInMonth) return null; return pc.base_cum ? pc.base_cum[i] - (i ? pc.base_cum[i - 1] : 0) : pc.base_total / daysInMonth; };
  const hotoPlanOf = (pc) => (pc.hoto_mop || 0) / daysInMonth;
  const planFor = { inst: (d) => (planClusters.length && monthKey(d) === mKey ? planClusters.reduce((a, [, pc]) => a + (instPlanOf(pc, d) || 0), 0) : null),
    hotos: () => (planClusters.length ? planClusters.reduce((a, [, pc]) => a + hotoPlanOf(pc), 0) : null) };

  // ---------- metric definitions: events dated that day
  const hotoAge = (x) => { const a = monthKey(x[c2.installed_day]), b = monthKey(x[c2.hoto_day] ?? x[c2.installed_day]); const n = (Number(a.slice(0, 4)) - Number(b.slice(0, 4))) * 12 + Number(a.slice(5)) - Number(b.slice(5)); return Math.min(2, Math.max(0, n)); };
  const flow = [
    { id: "hotos", label: "HOTOs", src: "p1", at: (x) => x[c1.hoto_day], plan: "hotos", planRows: (x) => inPlan.has(label(p1, "cluster", x[c1.cluster])), hint: "Sales handover that day" },
    { id: "erp", label: "ERP raised", src: "p1", at: stageDay("F05"), hint: "BOM created (task 022) that day" },
    { id: "planned", label: "Installations planned", src: "p1", at: stageDay("F06"), hint: "Installation scheduled (task 032B / NM054C) that day" },
    { id: "inst", label: "Installations", src: "p2", at: (x) => x[c2.installed_day], plan: "inst", planRows: (x) => inPlan.has(label(p2, "cluster", x[c2.cluster])), hint: "Installation (039B) done that day",
      foot: (xs) => { const a = [0, 1, 2].map((k) => xs.filter((x) => hotoAge(x) === k).length); return `M0 ${fmtInt(a[0])} · M1 ${fmtInt(a[1])} · M2+ ${fmtInt(a[2])}`; } },
  ];
  const quality = [
    { id: "audited", label: "QHSE sites audited", src: "q", at: (x) => x[cq.audit_day], hint: "Physical audits done that day" },
    { id: "zt", label: "Sites with ZT", src: "q", at: (x) => (x[cq.zt] ? x[cq.audit_day] : null), good: "down", hint: "Audited that day with a Zero Tolerance punch point" },
    { id: "zh", label: "Sites with ZT + High", src: "q", at: (x) => (x[cq.zh] ? x[cq.audit_day] : null), good: "down", hint: "Audited that day with a ZT or High punch point" },
    { id: "rect", label: "Sites rectified", src: "q", at: (x) => x[cq.rect_day], hint: "Punch points closed (rectification done) that day" },
  ];

  // index each metric's rows by day for the window [day-7, day]
  const lo = day - 7;
  const indexed = (m) => {
    const by = new Map();
    for (const x of rowsOf[m.src]) { const d = m.at(x); if (d != null && d >= lo && d <= day) { if (!by.has(d)) by.set(d, []); by.get(d).push(x); } }
    return by;
  };
  const series = new Map([...flow, ...quality].map((m) => [m.id, indexed(m)]));
  const rowsAt = (m, d) => series.get(m.id).get(d) || [];
  const avg7 = (m) => { let s = 0; for (let d = day - 7; d <= day - 1; d++) s += rowsAt(m, d).length; return s / 7; };

  const openRows = (m, xs, title) => openList({ title, sub: `${fmtInt(xs.length)} ${m.src === "e" ? "tickets" : m.src === "q" ? "sites" : "projects"} · ${dayTxt(day)}`,
    cols: lists[m.src].cols, rows: xs.map(lists[m.src].row), noun: m.src === "e" ? "tickets" : m.src === "q" ? "sites" : "projects", filename: `${m.id}_${fmtDay(day).replace(/ /g, "")}.csv` });

  const pctTone = (p) => (p == null ? "flat" : p >= 90 ? "good" : p >= 75 ? "warn" : "bad");
  const tile = (m, group) => {
    const xs = rowsAt(m, day), v = xs.length, b = rowsAt(m, day - 1).length, a = avg7(m);
    const good = m.good || "up";
    const dB = M.delta(v, b, "count", good), dA = M.delta(v, a, "count", good);
    const node = el("div", { class: "card metric day-tile", style: { "--group": `var(${GROUP_COLOR[group]})` } }, [
      el("div", { class: "m-label", text: m.label }),
      el("div", { class: "m-row" }, [el("span", { class: "m-value", text: fmtInt(v) }), dB ? el("span", { class: `delta ${dB.tone}`, text: `${dB.arrow} ${dB.text}` }) : null]),
      el("div", { class: "m-prev", text: `day before: ${fmtInt(b)}` }),
      el("div", { class: "m-prev" }, [`7-day avg: ${a.toFixed(1)}`, dA ? el("span", { class: `delta small ${dA.tone}`, text: `${dA.arrow} ${dA.text}` }) : null]),
    ]);
    if (m.plan) {
      const plan = planFor[m.plan](day);
      if (plan != null) {
        const inP = xs.filter(m.planRows).length, p = plan ? Math.round((100 * inP) / plan) : null;
        node.append(el("div", { class: "m-foot day-plan" }, [`plan ${fmtInt(Math.round(plan))}${planClusters.length < present.size ? ` (${planClusters.length} plan clusters: ${fmtInt(inP)} done)` : ""} · `, el("b", { class: pctTone(p), text: p == null ? "–" : `${p}% achieved` })]));
      }
    }
    if (m.foot) node.append(el("div", { class: "m-foot", text: m.foot(xs) }));
    node.setAttribute("data-tip", [`${m.label} on ${dayTxt(day)}: ${fmtInt(v)}`, m.hint || "", `Day before (${dayTxt(day - 1)}): ${fmtInt(b)}`,
      `Average of the 7 days before (${fmtDay(day - 7)} – ${fmtDay(day - 1)}): ${a.toFixed(1)}`,
      m.plan === "inst" ? "Plan = the install plan's figure for that day (its daily curve), plan clusters only" : m.plan === "hotos" ? "Plan = the month's MOP ÷ days in the month, plan clusters only" : "",
      "Click the number for the list"].filter(Boolean).join("\n"));
    wire(node, xs.length ? () => openRows(m, xs, `${m.label} · ${dayTxt(day)}`) : null, null);
    return node;
  };

  if (day > asOf - 1) main.append(el("div", { class: "count", text: "Today is not complete yet; pick yesterday or an earlier day." }));

  // ---------- 1 · project flow
  main.append(block(1, `Project flow on ${dayTxt(day)}`, "Each number = events dated that day · chip = vs the day before · second chip = vs the average of the 7 days before · click a number for its projects",
    el("div", { class: "grid metrics" }, flow.map((m) => tile(m, "flow")))));

  // ---------- 2 · quality and customer
  main.append(block(2, "Quality (QHSE)", "QHSE physical audits and rectifications that day",
    el("div", { class: "grid metrics" }, quality.map((m) => tile(m, "quality")))));

  // ---------- 3 · backlog at the end of the day (rebuilt from dates). D-143: cancelled projects never counted in 'Not yet installed'
  // (split by today's project state); permit pending and cell allocation copied from the ops Control Tower's Critical Review cards.
  const ALIVE = { active: "Active", "on-hold": "On-hold", "seeking-cancellation": "Seeking cancellation" };
  const PERMIT_LANES = new Set(["DIRECT", "NBFC"]);
  const hasPermits = pci1.permits != null, hasCell = pci1.cell_alloc_day != null;  // both arrive with the D-143 data refresh
  const pipeNow = M.p1Pending(data, state), pendNow = M.p2Pending(data, state), activeNow = M.p1Pending(data, state, "active");
  const clOf = (f, ci, x) => label(f, "cluster", x[ci.cluster]);
  const bump = (m, k, n = 1) => m.set(k, (m.get(k) || 0) + n);
  const push = (m, k, x) => { if (!m.has(k)) m.set(k, []); m.get(k).push(x); };
  const instDay = (x) => { const v = x[c1[installStage]]; return v != null && v >= 0 ? x[c1.hoto_day] + v : null; };
  const pipeAt = (d) => {  // HOTO done, not installed at the end of day d, by today's project state
    const st = { active: 0, "on-hold": 0, "seeking-cancellation": 0 }, byCl = new Map(), stCl = new Map();
    const put = (s, k, n) => { st[s] += n; bump(byCl, k, n); if (!stCl.has(k)) stCl.set(k, { active: 0, "on-hold": 0, "seeking-cancellation": 0 }); stCl.get(k)[s] += n; };
    for (const x of pipeNow) { const s = label(p1, "state", x[pci1.state]); if (s in st) put(s, clOf(p1, pci1, x), 1); }
    for (const x of p1r) {
      const s = label(p1, "state", x[c1.state]); if (s === "cancelled") continue;
      const h = x[c1.hoto_day], i = instDay(x);
      if (h > d && i == null) { if (s in st) put(s, clOf(p1, c1, x), -1); }  // waiting now, but its HOTO came after the day
      else if (h <= d && i != null && i > d) put(s in st ? s : "active", clOf(p1, c1, x), 1);  // installed since: it was waiting then
    }
    return { total: st.active + st["on-hold"] + st["seeking-cancellation"], st, byCl, stCl };
  };
  const pendAt = (d) => {  // installed, not commissioned at the end of day d
    const byCl = new Map(); let total = 0;
    for (const x of pendNow) { bump(byCl, clOf(p2, pci2, x)); total += 1; }
    for (const x of p2r) {
      const i = x[c2.installed_day], c = x[c2.commissioned_day];
      if (i != null && i > d && c == null) { bump(byCl, clOf(p2, c2, x), -1); total -= 1; } else if (i != null && i <= d && c != null && c > d) { bump(byCl, clOf(p2, c2, x)); total += 1; }
    }
    return { total, byCl };
  };
  const escAt = (d, onlyTrue) => {
    const xs = er.filter((x) => (!onlyTrue || x[ce.true_esc]) && x[ce.created_day] != null && x[ce.created_day] <= d && (x[ce.closed_day] != null ? x[ce.closed_day] > d : x[ce.is_open]));
    const byCl = new Map(), lists = new Map();
    for (const x of xs) { const k = clOf(esc, ce, x); bump(byCl, k); push(lists, k, x); }
    return { total: xs.length, byCl, xs, lists };
  };
  const permitOk = (f, ci, x, d, g, sn) => g != null && g <= d && (sn == null || sn > d) && PERMIT_LANES.has(label(f, "payment_lane", x[ci.payment_lane])) && label(f, "permits", x[ci.permits]) === "None";
  const permitAt = (d) => {  // active, design approved, sanction (permit) not done at the end of day d, Direct / NBFC, no NC / LC / PC
    const xs = activeNow.filter((x) => permitOk(p1, pci1, x, d, x[pci1.E_CX_DESIGN], x[pci1.E_SANCTION]));
    // installed since the day: off the live list, so they come back from the HOTO cohort (not in the click-through list)
    const later = p1r.filter((x) => { const st = label(p1, "state", x[c1.state]), i = instDay(x); return (st === "active" || st === "completed") && i != null && i > d && permitOk(p1, c1, x, d, x[c1.cx_design_day], x[c1.sanction_day]); });
    const byCl = new Map(), lists = new Map();
    for (const x of xs) { const k = clOf(p1, pci1, x); bump(byCl, k); push(lists, k, x); }
    for (const x of later) bump(byCl, clOf(p1, c1, x));
    return { total: xs.length + later.length, byCl, xs, lists, later: later.length };
  };
  const cellNow = () => {  // live: active projects whose Manual Cell Allocation task (004) has been open more than 2 days
    const open = activeNow.filter((x) => x[pci1.cell_alloc_day] != null), age = (x) => asOf - x[pci1.cell_alloc_day];
    const xs = open.filter((x) => age(x) > 2), byCl = new Map(), lists = new Map();
    for (const x of xs) { const k = clOf(p1, pci1, x); bump(byCl, k); push(lists, k, x); }
    return { total: xs.length, byCl, xs, lists, open: open.length, b25: xs.filter((x) => age(x) <= 5).length, b5: xs.filter((x) => age(x) > 5).length };
  };
  const memo = (fn) => { const m = new Map(); return (d) => { if (!m.has(d)) m.set(d, fn(d)); return m.get(d); }; };
  const stamp = data.meta.generated_at.replace("T", " ").slice(0, 16);
  const backlog = [
    { id: "pipe", label: "Not yet installed", short: "Not yet installed", at: memo(pipeAt), foot: (r) => Object.entries(ALIVE).map(([k, t]) => `${t} ${fmtInt(r.st[k])}`).join(" · "),
      hint: "HOTO done, not installed, at the end of the day: active + on-hold + seeking cancellation (cancelled projects are never counted). Rebuilt from today's list and the HOTO / install dates, by today's project state" },
    { id: "pend", label: "Pending commissioning", short: "Pending commissioning", at: memo(pendAt), hint: "Installed, not commissioned, at the end of the day. Rebuilt from today's list and the install / commissioning dates" },
    { id: "permit", label: "Permit pending: Direct + NBFC, no DISCOM dependency", short: "Permit pending", ok: hasPermits, at: memo(permitAt), list: true,
      hint: "Active projects with the customer design approved and the sanction (permit) not done at the end of the day, paid Direct or through an NBFC, needing no name, load or phase change (so no DISCOM dependency). The ops Control Tower's card. Rebuilt from the design and sanction dates" },
    { id: "cell", label: "Cell allocation > 2 days", short: "Cell allocation > 2 d", ok: hasCell, live: true, at: memo(cellNow), list: true,
      foot: (r) => `2–5 days ${fmtInt(r.b25)} · 5+ days ${fmtInt(r.b5)} · open in all ${fmtInt(r.open)}`,
      hint: "Active projects whose Manual Cell Allocation task (004) has been open more than 2 days. Live, as of the last data refresh: past days can't be rebuilt, so it has no day-before chip. The ops Control Tower's card" },
    { id: "esc", label: "Open escalation tickets", short: "Open tickets", at: memo((d) => escAt(d, false)), tickets: true, hint: "Created on or before the day, not closed by its end" },
    { id: "trueEsc", label: "Open true escalations", short: "Open true escalations", at: memo((d) => escAt(d, true)), tickets: true, hint: "L3–L5 + Red Alert (D-143), created on or before the day, not closed by its end" },
  ];
  const openBack = (b, xs, title, extra = 0) => (b.tickets
    ? openList({ title, sub: `${fmtInt(xs.length)} tickets`, cols: lists.e.cols, rows: xs.map(lists.e.row), noun: "tickets", filename: `${b.id}_${fmtDay(day).replace(/ /g, "")}.csv` })
    : openList({ title, sub: `${fmtInt(xs.length)} projects${extra ? ` · ${fmtInt(extra)} installed since then are counted but not listed` : ""}`, cols: lists.pend.cols, rows: xs.map(lists.pend.row), noun: "projects", filename: `${b.id}_${fmtDay(day).replace(/ /g, "")}.csv` }));
  const backTile = (b) => {
    const tone = { "--group": `var(${GROUP_COLOR.backlog})` };
    if (b.ok === false) return el("div", { class: "card metric day-tile", style: tone, "data-tip": `${b.label}\n${b.hint}` }, [
      el("div", { class: "m-label", text: b.label }), el("div", { class: "m-row" }, [el("span", { class: "m-value", text: "–" })]), el("div", { class: "m-prev", text: "arrives with the next data refresh" })]);
    const r = b.at(day), v = r.total, kids = [el("div", { class: "m-label", text: b.label })];
    if (b.live) kids.push(el("div", { class: "m-row" }, [el("span", { class: "m-value", text: fmtInt(v) })]), el("div", { class: "m-prev", text: `live, as of ${stamp}` }));
    else {
      const y = b.at(day - 1).total; let sum = 0; for (let d = day - 7; d <= day - 1; d++) sum += b.at(d).total; const a = sum / 7;
      const dB = M.delta(v, y, "count", "down"), dA = M.delta(v, a, "count", "down");
      kids.push(el("div", { class: "m-row" }, [el("span", { class: "m-value", text: fmtInt(v) }), dB ? el("span", { class: `delta ${dB.tone}`, text: `${dB.arrow} ${dB.text}` }) : null]),
        el("div", { class: "m-prev", text: `end of day before: ${fmtInt(y)}` }),
        el("div", { class: "m-prev" }, [`7-day avg: ${fmtInt(Math.round(a))}`, dA ? el("span", { class: `delta small ${dA.tone}`, text: `${dA.arrow} ${dA.text}` }) : null]));
    }
    if (b.foot) kids.push(el("div", { class: "m-foot", text: b.foot(r) }));
    const node = el("div", { class: "card metric day-tile", style: tone, "data-tip": `${b.label} ${b.live ? "now" : `at the end of ${dayTxt(day)}`}: ${fmtInt(v)}\n${b.hint}${b.tickets || b.list ? "\nClick the number for the list" : ""}` }, kids);
    if (b.tickets || b.list) wire(node, r.xs.length ? () => openBack(b, r.xs, `${b.label} · ${b.live ? "now" : `end of ${dayTxt(day)}`}`, r.later || 0) : null, null);
    return node;
  };
  main.append(block(3, `Backlog at the end of ${dayTxt(day)}`, "As it stood that night · chip = vs the end of the day before · lower is better · cell allocation is live (today)",
    el("div", { class: "grid metrics" }, backlog.map(backTile))));

  // ---------- 4 · by cluster: a column for every card above (D-143)
  const cols = [...flow, ...quality];
  const clusterOf = (m, x) => label(files[m.src], "cluster", x[cis[m.src].cluster]);
  const skipCl = (k) => !k || k === "—" || k === "Not mapped";
  const byCl = new Map();  // cluster -> metric id -> rows
  const ensure = (k) => { if (!byCl.has(k)) byCl.set(k, {}); return byCl.get(k); };
  for (const m of cols) for (const x of rowsAt(m, day)) { const k = clusterOf(m, x); if (!skipCl(k)) (ensure(k)[m.id] ||= []).push(x); }
  const backs = backlog.filter((b) => b.ok !== false), backNow = new Map(backs.map((b) => [b.id, b.at(day)]));
  for (const r of backNow.values()) for (const [k, n] of r.byCl) if (!skipCl(k) && n > 0) ensure(k);
  for (const k of present) if (!skipCl(k)) ensure(k);
  const planOf = new Map(planClusters);
  const rows = [...byCl.entries()].map(([name, ms]) => {
    const r = { name, ms };
    for (const m of cols) r[m.id] = (ms[m.id] || []).length;
    for (const b of backs) r[`bk_${b.id}`] = Math.max(0, backNow.get(b.id).byCl.get(name) || 0);
    const pc = planOf.get(name);
    r.instPlan = pc ? instPlanOf(pc, day) : null; r.hotoPlan = pc ? hotoPlanOf(pc) : null;
    r.instPct = r.instPlan ? Math.round((100 * r.inst) / r.instPlan) : null; r.hotoPct = r.hotoPlan ? Math.round((100 * r.hotos) / r.hotoPlan) : null;
    r.short = r.instPlan != null ? r.inst - r.instPlan : null;
    return r;
  }).filter((r) => cols.some((m) => r[m.id]) || r.instPlan || backs.some((b) => r[`bk_${b.id}`]));
  rows.sort((a, b) => (a.short == null) - (b.short == null) || (a.short ?? 0) - (b.short ?? 0) || b.inst - a.inst);
  const cnt = (m) => (n, r) => (r.footer ? fmtInt(n) : n ? el("button", { type: "button", class: "link-btn", text: fmtInt(n), onclick: (e) => { e.stopPropagation(); openRows(m, r.ms[m.id], `${r.name} · ${m.label} · ${dayTxt(day)}`); } }) : el("span", { class: "count", text: "0" }));
  const vsPlan = (key, planKey) => (p, r) => (r[planKey] == null ? "–" : el("span", { class: `band-${pctTone(p) === "flat" ? "good" : pctTone(p)}`, text: `${p}% of ${r[planKey] < 10 ? r[planKey].toFixed(1) : Math.round(r[planKey])}` }));
  const bkCell = (b) => (n, r) => {
    if (r.footer) return fmtInt(n);
    if (!n) return el("span", { class: "count", text: "0" });
    const res = backNow.get(b.id), names = r.kids ? r.kids.map((k) => k.name) : [r.name];  // D-145: a state row = its clusters' lists
    const xs = res.lists ? names.flatMap((k) => res.lists.get(k) || []) : null;
    const sts = b.id === "pipe" && res.stCl ? names.map((k) => res.stCl.get(k)).filter(Boolean) : [];
    const st = sts.length ? sts.reduce((a, s) => { for (const k of Object.keys(ALIVE)) a[k] = (a[k] || 0) + (s[k] || 0); return a; }, {}) : null;
    const tip = st ? Object.entries(ALIVE).map(([k, t]) => `${t} ${fmtInt(Math.max(0, st[k]))}`).join(" · ") : null;
    return xs && xs.length ? el("button", { type: "button", class: "link-btn", text: fmtInt(n), onclick: (e) => { e.stopPropagation(); openBack(b, xs, `${r.name} · ${b.label} · ${b.live ? "now" : `end of ${dayTxt(day)}`}`); } })
      : el("span", { "data-tip": tip, text: fmtInt(n) });
  };
  const tot = { footer: true, name: "All clusters" };
  for (const m of cols) tot[m.id] = rows.reduce((a, r) => a + r[m.id], 0);
  for (const b of backs) tot[`bk_${b.id}`] = rows.reduce((a, r) => a + r[`bk_${b.id}`], 0);
  const sumPlan = (k) => rows.reduce((a, r) => a + (r[k] || 0), 0);
  tot.instPlan = planClusters.length ? sumPlan("instPlan") : null; tot.hotoPlan = planClusters.length ? sumPlan("hotoPlan") : null;
  const instInPlan = rows.filter((r) => r.instPlan != null).reduce((a, r) => a + r.inst, 0), hotoInPlan = rows.filter((r) => r.hotoPlan != null).reduce((a, r) => a + r.hotos, 0);
  tot.instPct = tot.instPlan ? Math.round((100 * instInPlan) / tot.instPlan) : null; tot.hotoPct = tot.hotoPlan ? Math.round((100 * hotoInPlan) / tot.hotoPlan) : null;
  const byId = Object.fromEntries(cols.map((m) => [m.id, m]));
  const tCols = [
    { key: "name", label: "Cluster" },
    { key: "hotos", label: "HOTOs", num: true, cls: "col-sep", fmt: cnt(byId.hotos) },
    { key: "hotoPct", label: "HOTOs vs MOP", num: true, tip: "HOTOs that day ÷ (the month's MOP ÷ days in month); plan clusters only", fmt: vsPlan("hotos", "hotoPlan") },
    { key: "erp", label: "ERP raised", num: true, fmt: cnt(byId.erp) },
    { key: "planned", label: "Installations planned", num: true, fmt: cnt(byId.planned) },
    { key: "inst", label: "Installs", num: true, fmt: cnt(byId.inst) },
    { key: "instPct", label: "Installs vs plan", num: true, tip: "Installs that day ÷ the install plan's figure for that day; plan clusters only", fmt: vsPlan("inst", "instPlan") },
    { key: "audited", label: "Sites audited", num: true, cls: "col-sep", fmt: cnt(byId.audited) },
    { key: "zt", label: "ZT sites", num: true, fmt: cnt(byId.zt) },
    { key: "zh", label: "ZT + High sites", num: true, fmt: cnt(byId.zh) },
    { key: "rect", label: "Sites rectified", num: true, fmt: cnt(byId.rect) },
    ...backs.map((b, i) => ({ key: `bk_${b.id}`, label: b.short, num: true, cls: i ? null : "col-sep", tip: b.hint, fmt: bkCell(b) })),
  ];
  const dayState = (s, kids) => {  // D-145: a state row = its clusters added up; plan % from its plan clusters only
    const r = mergeRows(kids, s), ip = kids.filter((k) => k.instPlan != null), hp = kids.filter((k) => k.hotoPlan != null);
    const ipI = ip.reduce((a, k) => a + k.inst, 0), hpH = hp.reduce((a, k) => a + k.hotos, 0);
    r.instPlan = ip.length ? ip.reduce((a, k) => a + k.instPlan, 0) : null; r.hotoPlan = hp.length ? hp.reduce((a, k) => a + k.hotoPlan, 0) : null;
    r.instPct = r.instPlan ? Math.round((100 * ipI) / r.instPlan) : null; r.hotoPct = r.hotoPlan ? Math.round((100 * hpH) / r.hotoPlan) : null;
    r.short = r.instPlan != null ? ipI - r.instPlan : null;
    return r;
  };
  const dayOrder = (a, b) => (a.short == null) - (b.short == null) || (a.short ?? 0) - (b.short ?? 0) || b.inst - a.inst;
  const table = treeDataTable("dayCl", dayState)(tCols, rows, { maxHeight: 620, footer: tot, orderTops: dayOrder,
    groups: [{ label: "", span: 1 }, { label: "Project flow that day", span: 6, cls: "col-sep" }, { label: "QHSE that day", span: 4, cls: "col-sep" },
      { label: `Backlog at the end of the day${backs.some((b) => b.live) ? " (cell allocation: live)" : ""}`, span: backs.length, cls: "col-sep" }] });
  main.append(block(4, `By cluster on ${dayTxt(day)}`, planClusters.length ? "Plan clusters furthest below the day's install plan first · every card above as a column · click a number for its projects" : "Biggest first · every card above as a column · click a number for its projects (no plan for this month or these filters)",
    (() => { const c = card("Every cluster that day", "Counts of events dated that day, and the backlog at the end of the day · % = done ÷ that day's plan", table); c.classList.add("day-cl"); return c; })()));
}
