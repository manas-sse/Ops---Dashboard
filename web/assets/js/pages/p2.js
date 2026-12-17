// Install -> Commissioning V3 (D-112): "How fast do installs get commissioned, and what blocks them?"
//  1. Cluster table (All / BAU / Expansion switch, D-116): commissioned MTD vs LMTD, installs MTD, pending, days of backlog, past the limit
//     (global stuck rule, India-wide install -> commissioning), over 30 days, install -> commissioning P50 / P75 / P90.
//  2. Commissioned by state / cluster, last 7 months: days 1-N and full months (D-138, leadership sheet "State L7M Commissions" A-P).
//  3. Trend: commissioned (bars) vs installs (line), month / week / day.
//  4. Commissioned within 30 days of install, by install month (D-133, from the Control Tower's "This month" tab).
//  5. Pending by install month, each count with the share of that month's installs still pending (D-138 Pan India Commissioning
//     "Comm Dashboard" tables 1-2, merged into one table by D-143).
//  6. State / cluster x current step: counts per stage only (D-138 Comm Dashboard table 3; D-143 dropped late and paperwork).
//  7. Current step x days at that step (D-138, Comm Dashboard table 4).  8. People.  9. Month on month (above the list, D-123).
//  10. Pending list.  (D-143 removed "Why it waits", the delay reason split.) Blocks 6 and 7 show only the real commissioning
//  stages: projects with no open commissioning task have no stage and are left out, with a note that opens them.
// Definitions: docs/metrics/p2-install-to-commissioning.md (D-34, D-35, D-42, D-48), step order docs/metrics/stage-glossary.md.
import { el, dataTable, segmented, projectList } from "../ui.js";
import { label, fmtDay, monthKey, monthBounds, monthLabel, monthsBetween, shiftMonth } from "../data.js";
import { tatSummary, fmtInt } from "../stats.js";
import * as M from "../metrics.js";
import { momTables, block, tierTable, openList, daySpanOf, daySpanSwitch, chartClusters, peopleBoard, blockFilters, deferred } from "../layout.js";
import { comboChart, stackedBarChart } from "../charts.js";
import { p2FactList, p2PendingList } from "../lists.js";

const SUB_ORDER = ["Sanction / Feasibility", "NM Application", "DCR Certificate", "WCR Creation", "WCR Sign", "WCR Submission", "Meter Testing", "NOC Visit", "Release Order", "Meter Installation", "Commissioning"];
const SKIP = new Set(["", "—", "Not mapped"]);
const box = (kids) => el("div", { class: "card" }, kids);
const dTxt = (v) => (v == null ? "–" : `${Math.round(v)} d`);
const pf1 = (p) => (p == null ? "–" : `${p.toFixed(1)}%`);
// D-138: the State / Cluster filter row of blocks 2, 5, 6 and 7, and the State / Cluster row switch of blocks 2, 5 and 6
const GROUP_DIMS = [["region", "State"], ["cluster", "Cluster"]];
const AGE_B = [[0, 1, "0–1 d"], [2, 4, "2–4 d"], [5, 7, "5–7 d"], [8, 15, "8–15 d"], [16, 30, "16–30 d"], [31, null, "Over 30 d"]];

export function render(main, { data, state, setState, ctx }) {
  const f = data.p2, ci = f.ci, pci = f.pci;
  const rows = M.p2Rows(data, state), pend = M.p2Pending(data, state);
  const inR = M.inRange, last = ctx.last, asOf = data.meta.as_of_day, R = M.stuckShort(ctx);
  const cl = (x) => label(f, "cluster", x[ci.cluster]), clp = (x) => label(f, "cluster", x[pci.cluster]);
  const factList = p2FactList(f), pendList = p2PendingList(f);
  const openFacts = (title, xs) => openList({ title, sub: `${fmtInt(xs.length)} projects`, cols: factList.cols, rows: xs.map(factList.row), filename: `${title.replace(/\W+/g, "_").toLowerCase()}.csv` });
  const lateCols = [...pendList.cols, { key: "late", label: "Late", tip: `Pending longer than the install → commissioning limit (${R}, India)` }];
  const lateRow = (x) => ({ ...pendList.row(x), late: limit != null && x[pci.aging_days] > limit ? `Late (past ${R})` : "Not late" });
  const openPend = (title, xs) => openList({ title, sub: `${fmtInt(xs.length)} projects · live`, cols: lateCols, rows: [...xs].sort((a, b) => b[pci.aging_days] - a[pci.aging_days]).map(lateRow), filename: `${title.replace(/\W+/g, "_").toLowerCase()}.csv` });
  const btn = (xs, onClick) => (xs.length ? el("button", { type: "button", class: "link-btn", text: fmtInt(xs.length), onclick: (e) => { e.stopPropagation(); onClick(); } }) : el("span", { class: "count", text: "0" }));
  const limit = M.commStuckLimit(data, ctx);  // India-wide install -> commissioning limit by the stuck rule
  const closed = M.memoRange((rs, r) => rs.filter((x) => inR(x[ci.commissioned_day], r) && x[ci.tat_days] != null).map((x) => x[ci.tat_days]));

  // ---------------- 1 · cluster table
  const clusters = [...new Set([...rows.map(cl), ...pend.map(clp)])].filter((k) => !SKIP.has(k));
  const inst30 = (rs) => rs.filter((x) => x[ci.installed_day] != null && x[ci.installed_day] > asOf - 31 && x[ci.installed_day] <= asOf - 1).length;
  const cRow = (name) => {
    const rs = M.groupBy(rows, cl)(name), ps = M.groupBy(pend, clp)(name);
    const comm = rs.filter((x) => inR(x[ci.commissioned_day], ctx.cur)), lm = rs.filter((x) => inR(x[ci.commissioned_day], ctx.prevSame)).length;
    const inst = rs.filter((x) => inR(x[ci.installed_day], ctx.cur)), t = tatSummary(closed(rs, ctx.cur)), i30 = inst30(rs);
    const late = limit == null ? [] : ps.filter((x) => x[pci.aging_days] > limit), old = ps.filter((x) => x[pci.aging_days] > 30);
    return { name, comm, nC: comm.length, lm, inst, nI: inst.length, ps, nP: ps.length, backlog: i30 ? (ps.length / i30) * 30 : null, late, nL: late.length, old, nO: old.length, p50: t.p50, p75: t.p75, p90: t.p90 };
  };
  const cRows = clusters.map(cRow).filter((r) => r.nC || r.nP || r.nI);
  const cols = [
    { key: "name", label: "Cluster" },
    { key: "nC", label: "Commissioned MTD", num: true, fmt: (v, r) => (r.footer ? fmtInt(v) : btn(r.comm, () => openFacts(`${r.name} · commissioned ${ctx.curText}`, r.comm))) },
    { key: "dl", label: "vs LMTD", num: true, tip: "Commissioned MTD vs the same days last month (no plan for commissioning yet; AOP when shared)", fmt: (v, r) => { const d = M.delta(r.nC, r.lm, "count", "up"); return d ? el("span", { class: `delta ${d.tone}`, "data-tip": `LMTD ${fmtInt(r.lm)}`, text: `${d.arrow} ${d.text}` }) : "–"; } },
    { key: "nI", label: "Installs MTD", num: true, tip: "Inflow into this stage", fmt: (v, r) => (r.footer ? fmtInt(v) : btn(r.inst, () => openFacts(`${r.name} · installed ${ctx.curText}`, r.inst))) },
    { key: "nP", label: "Pending", num: true, tip: "Installed, not commissioned (live)", fmt: (v, r) => (r.footer ? fmtInt(v) : btn(r.ps, () => openPend(`${r.name} · pending commissioning`, r.ps))) },
    { key: "backlog", label: "Days of backlog", num: true, tip: "Pending ÷ installs in the last 30 days × 30: days of installs waiting to be commissioned", fmt: (v) => (v == null ? "–" : v.toFixed(1)) },
    { key: "nL", label: `Past ${R}`, num: true, tip: `Pending longer than the install → commissioning ${R} (${limit == null ? "–" : Math.round(limit)} days, India, last 6 full months)`, fmt: (v, r) => (r.footer ? fmtInt(v) : btn(r.late, () => openPend(`${r.name} · pending past ${R}`, r.late))) },
    { key: "nO", label: "> 30 days", num: true, fmt: (v, r) => (r.footer ? fmtInt(v) : btn(r.old, () => openPend(`${r.name} · pending more than 30 days`, r.old))) },
    { key: "p50", label: "Install → comm. P50", num: true, tip: "Projects commissioned this month: days from installation", fmt: dTxt },
    { key: "p75", label: "P75", num: true, fmt: dTxt },
    { key: "p90", label: "P90", num: true, fmt: dTxt },
  ];
  const totalOf = (rs, name) => {
    const names = new Set(rs.map((r) => r.name)), sub = rows.filter((x) => names.has(cl(x))), t = tatSummary(closed(sub, ctx.cur)), s = (k) => rs.reduce((a, r) => a + r[k], 0), i30 = inst30(sub);
    return { footer: true, name, nC: s("nC"), lm: s("lm"), nI: s("nI"), nP: s("nP"), backlog: i30 ? (s("nP") / i30) * 30 : null, nL: s("nL"), nO: s("nO"), p50: t.p50, p75: t.p75, p90: t.p90 };
  };
  const sumParts = (t) => [el("span", {}, ["Commissioned ", el("b", { text: fmtInt(t.nC) })]), el("span", {}, ["Pending ", el("b", { text: fmtInt(t.nP) })]),
    el("span", {}, ["Backlog ", el("b", { text: t.backlog == null ? "–" : `${t.backlog.toFixed(1)} d` })]), el("span", {}, [`Past ${R} `, el("b", { text: fmtInt(t.nL) })])];
  const allT = totalOf(cRows, "All clusters");
  const dAll = M.delta(allT.nC, allT.lm, "count", "up");
  main.append(block(1, "Install → commissioning by cluster", `${ctx.curText} · ${ctx.curRange} · pending live · click a count for its projects`,
    el("div", { class: "count", style: { margin: "0 0 8px" }, text: `All clusters: ${fmtInt(allT.nC)} commissioned${dAll ? ` (${dAll.arrow} ${dAll.text} vs LMTD ${fmtInt(allT.lm)})` : ""} · ${fmtInt(allT.nP)} pending · ${allT.backlog == null ? "–" : allT.backlog.toFixed(1)} days of backlog · ${fmtInt(allT.nL)} past ${R} (${limit == null ? "–" : Math.round(limit)} d) · P50 ${dTxt(allT.p50)}` }),
    tierTable({ rows: cRows, cols, totalOf, sumParts, tier: state.tier, onTier: (v) => setState({ tier: v }), sortKey: "nP", sortDir: -1 })));

  // ---------------- 2 · commissioned by state / cluster, last 7 months (D-138, the leadership sheet's "State L7M Commissions", columns A–P)
  // Left: days 1–N of each of the last 7 months (N = days done in the month picked at the top). Right: the full months, the picked one to date.
  const grpSw = (key, cur) => segmented([["region", "State"], ["cluster", "Cluster"]], cur, (v) => setState({ [key]: v }), "Rows");
  const actions = (...kids) => el("div", { class: "card-actions", style: { marginBottom: "8px", justifyContent: "flex-start" } }, kids);
  const nameOf = (dim) => (dim === "cluster" ? "Cluster" : "State"), allOf = (dim) => (dim === "cluster" ? "All clusters" : "India");
  const l7Dim = state.p2L7Dim === "cluster" ? "cluster" : "region";
  const bfL7 = blockFilters(state, setState, "p2l7", f, rows, { dims: GROUP_DIMS });
  const l7Months = Array.from({ length: 7 }, (_, i) => shiftMonth(ctx.key, i - 6)), l7Start = l7Months.map((k) => monthBounds(k)[0]);
  const l7N = Math.min(monthBounds(ctx.key)[1], last) - l7Start[6] + 1;
  const l7End = (j, part) => Math.min(part === "mtd" ? l7Start[j] + l7N - 1 : monthBounds(l7Months[j])[1], monthBounds(l7Months[j])[1], last);
  main.append(block(2, "Commissioned by state / cluster: last 7 months", `Left: days 1–${l7N} of each month, so every month is compared over the same days · right: full months, ${monthLabel(ctx.key)} to date · the leadership sheet's State L7M Commissions view · click a count for its projects${bfL7.note}`,
    box([actions(grpSw("p2L7Dim", l7Dim)), bfL7.node, deferred("p2l7", () => {
      const mk = () => ({ mtd: l7Months.map(() => []), full: l7Months.map(() => []) });
      const groups = new Map(), all = mk();
      for (const x of rows) {
        const c = x[ci.commissioned_day]; if (c == null || c < l7Start[0] || c > last || !bfL7.keep(x)) continue;
        let j = 6; while (c < l7Start[j]) j -= 1;
        const g = label(f, l7Dim, x[ci[l7Dim]]) || "Not mapped";
        if (!groups.has(g)) groups.set(g, mk());
        const inMtd = c <= l7End(j, "mtd");
        for (const o of [groups.get(g), all]) { o.full[j].push(x); if (inMtd) o.mtd[j].push(x); }
      }
      const head = (j, part) => (part === "mtd" ? `${monthLabel(l7Months[j])} 1–${l7N}` : `${monthLabel(l7Months[j])}${monthBounds(l7Months[j])[1] > last ? " MTD" : ""}`);
      const span = (j, part) => `${fmtDay(l7Start[j])} – ${fmtDay(l7End(j, part))}`;
      const cnt = (j, part) => (v, r) => btn(r.o[part][j], () => openFacts(`${r.name} · commissioned ${span(j, part)}`, r.o[part][j]));
      const l7Cols = [{ key: "name", label: nameOf(l7Dim) },
        ...l7Months.map((k, j) => ({ key: `m${j}`, label: head(j, "mtd"), num: true, width: 66, tip: `Commissioned ${span(j, "mtd")}`, fmt: cnt(j, "mtd") })),
        ...l7Months.map((k, j) => ({ key: `f${j}`, label: head(j, "full"), num: true, width: 66, cls: j === 0 ? "col-sep" : null, tip: `Commissioned ${span(j, "full")}`, fmt: cnt(j, "full") }))];
      const l7Row = (name, o) => { const r = { name, o }; l7Months.forEach((k, j) => { r[`m${j}`] = o.mtd[j].length; r[`f${j}`] = o.full[j].length; }); return r; };
      return dataTable(l7Cols, [...groups].map(([g, o]) => l7Row(g, o)), { sortKey: "m6", sortDir: -1, maxHeight: 520, footer: l7Row(allOf(l7Dim), all) });
    })])));

  // ---------------- 3 · trend: commissioned vs installs
  // D-125: the graph's own cluster picker (this graph only, inside the top-bar filters)
  const cp = chartClusters(state, setState, "p2", rows.map(cl));
  const gRows = rows.filter((x) => cp.keep(cl(x)));
  const grain = ["mom", "wow", "dod"].includes(state.p2Grain) ? state.p2Grain : "wow";
  const byDay = (field) => { const m = new Map(); for (const x of gRows) { const d = x[ci[field]]; if (d != null) m.set(d, (m.get(d) || 0) + 1); } return m; };
  const cDay = byDay("commissioned_day"), iDay = byDay("installed_day");
  const labels = [], cs = [], is = [];
  const addRange = (lbl, a, b) => { let c = 0, i = 0; for (let d = a; d <= b; d++) { c += cDay.get(d) || 0; i += iDay.get(d) || 0; } labels.push(lbl); cs.push(c); is.push(i); };
  if (grain === "dod") for (let d = last - (daySpanOf(state) - 1); d <= last; d++) addRange(fmtDay(d).slice(0, 6), d, d);
  else if (grain === "wow") for (let w = 11; w >= 0; w--) { const b = last - 7 * w, a = b - 6; addRange(`${fmtDay(a).slice(0, 6)}–${fmtDay(b).slice(0, 6)}`, a, b); }
  else for (const k of monthsBetween(data.meta.windows.YTD[0], last)) { const [a, b] = monthBounds(k); addRange(monthLabel(k) + (b > last ? " (MTD)" : ""), a, Math.min(b, last)); }
  main.append(block(3, "Commissioned vs installed over time", "Bars = commissioned, dashed line = installs (the inflow) · when the bars sit below the line, the backlog grows" + cp.note,
    box([el("div", { class: "card-actions", style: { marginBottom: "8px", justifyContent: "flex-start" } }, [segmented([["mom", "Month on month"], ["wow", "Week on week"], ["dod", "Day on day"]], grain, (v) => setState({ p2Grain: v }), "Grain"), grain === "dod" ? daySpanSwitch(state, setState) : null, cp.node]),
      comboChart(labels, { label: "Commissioned", data: cs, color: "--series-1" }, { label: "Installed", data: is, color: "--series-2" }, { yFormat: (v) => fmtInt(v), height: 290 })])));

  // ---------------- 4 · commissioned within 30 days of install, by install month (D-133, from the Control Tower's "This month" tab)
  // per install: commissioned within 30 days / missed (day 30 has passed, not commissioned by then) / window still open (not yet day 30)
  const w30Months = monthsBetween(monthBounds(shiftMonth(ctx.key, -5))[0], Math.min(monthBounds(ctx.key)[1], last));
  const W30 = [["ok", "Commissioned ≤ 30 days", "--good"], ["miss", "Missed 30 days", "--bad"], ["open", "Window still open", "--axis"]];
  const w30Of = (x) => { const i = x[ci.installed_day], c = x[ci.commissioned_day]; return c != null && c <= last && c - i <= 30 ? "ok" : i + 30 <= last ? "miss" : "open"; };
  const w30 = w30Months.map((k) => { const [a, b] = monthBounds(k), o = { key: k, n: 0, ok: [], miss: [], open: [] };
    for (const x of rows) { const i = x[ci.installed_day]; if (i == null || i < a || i > Math.min(b, last)) continue; o.n += 1; o[w30Of(x)].push(x); }
    return o; });
  const sh = (o, k) => (o.n ? (100 * o[k].length) / o.n : 0);
  const w30Chart = stackedBarChart(w30.map((o) => `${monthLabel(o.key)}${monthBounds(o.key)[1] > last ? " MTD" : ""} (${fmtInt(o.n)})`),
    W30.map(([k, t, c]) => ({ label: t, color: c, data: w30.map((o) => Math.round(sh(o, k) * 10) / 10) })),
    { yFormat: (v) => `${v}%`, height: 280, max: 100,
      tip: (di, j) => `${W30[di][1]}: ${fmtInt(w30[j][W30[di][0]].length)} (${Math.round(sh(w30[j], W30[di][0]))}%)`,
      onBar: (di, j) => { const xs = w30[j][W30[di][0]]; if (xs.length) openFacts(`Installed ${monthLabel(w30[j].key)} · ${W30[di][1].toLowerCase()}`, xs); } });
  const w30Cell = (k) => (v, o) => el("span", { class: "split-cell" }, [btn(o.r[k], () => openFacts(`Installed ${o.month} · ${W30.find((w) => w[0] === k)[1].toLowerCase()}`, o.r[k])), el("small", { text: o.r.n ? `${Math.round(sh(o.r, k))}%` : "–" })]);
  const w30Rows = w30.map((o) => ({ month: monthLabel(o.key), n: o.n, ok: o.ok.length, miss: o.miss.length, open: o.open.length,
    rate: o.ok.length + o.miss.length ? (100 * o.ok.length) / (o.ok.length + o.miss.length) : null, r: o })).reverse();
  main.append(block(4, "Installation → commissioning within 30 days", `Of everything installed in a month (installs in brackets), the share commissioned within 30 days of its install · installs that haven't reached day 30 yet are "window still open", not a miss · click a segment or a count for its projects`,
    box([w30Chart, dataTable([{ key: "month", label: "Month installed" }, { key: "n", label: "Installed", num: true, fmt: fmtInt },
      { key: "ok", label: "Commissioned ≤ 30 d", num: true, fmt: w30Cell("ok") }, { key: "miss", label: "Missed 30 d", num: true, fmt: w30Cell("miss") },
      { key: "open", label: "Window still open", num: true, fmt: w30Cell("open") },
      { key: "rate", label: "≤ 30 d of closed windows", num: true, tip: "Commissioned within 30 days ÷ (commissioned within 30 days + missed): the rate once every install of the month has had its 30 days", fmt: (v) => (v == null ? "–" : `${Math.round(v)}%`) }],
      w30Rows, { noSort: true })])));

  // ---------------- 5 · pending by install month (D-138, the Pan India Commissioning sheet's Comm Dashboard tables 1 and 2)
  // Live pending (active, or active + on-hold with the switch) by the month it was installed: the last 6 months, older ones together.
  // D-143: one table; each month's count carries, in brackets, the share of that month's installs still pending (hover: installs).
  const holdOn = !!state.stageHold;
  const pendSm = M.p2Pending(data, { ...state, hideCancelled: false }).filter((x) => { const s = label(f, "state", x[pci.state]); return s === "active" || (holdOn && s === "on-hold"); });
  const holdSw = () => segmented([["active", "Active"], ["hold", "Active + on-hold"]], holdOn ? "hold" : "active", (v) => setState({ stageHold: v === "hold" }), "Projects");
  const holdTxt = holdOn ? "active + on-hold" : "active";
  const pendV = { dims: f.dims, ci: pci };  // the pending rows, read by the same filter row
  const pmDim = state.p2PmDim === "cluster" ? "cluster" : "region";
  const bfPm = blockFilters(state, setState, "p2pm", pendV, pendSm, { dims: GROUP_DIMS });
  const liveKey = monthKey(last), pmMonths = Array.from({ length: 6 }, (_, i) => shiftMonth(liveKey, i - 5)), pmStart = pmMonths.map((k) => monthBounds(k)[0]);
  const before = `Before ${monthLabel(pmMonths[0])}`;
  main.append(block(5, "Pending commissioning by install month", `${holdTxt} projects installed and not commissioned, live, by the month they were installed · in brackets: share of that month's installs still pending (hover for the installs) · the Pan India Commissioning sheet's Comm Dashboard tables 1–2 · click a number for its projects${bfPm.note}`,
    box([actions(grpSw("p2PmDim", pmDim), holdSw()), bfPm.node, deferred("p2pm", () => {
      const jOf = (d) => { for (let j = 5; j >= 0; j--) if (d >= pmStart[j]) return j; return -1; };
      const mk = () => ({ m: pmMonths.map(() => []), prior: [], all: [], inst: pmMonths.map(() => 0), upTo: pmMonths.map(() => []) });
      const groups = new Map(), all = mk();
      const gOf = (g) => { if (!groups.has(g)) groups.set(g, mk()); return groups.get(g); };
      for (const x of pendSm) {
        if (!bfPm.keep(x)) continue;
        const i = x[pci.installed_day], j = i == null ? -1 : jOf(i);
        for (const o of [gOf(label(f, pmDim, x[pci[pmDim]]) || "Not mapped"), all]) {
          o.all.push(x); (j < 0 ? o.prior : o.m[j]).push(x);
          if (j >= 0 && i <= last) o.upTo[j].push(x);  // the share leaves out today's installs, like the installs it is divided by
        }
      }
      const keepF = bfPm.keepIn(f, ci);
      for (const x of rows) {
        const i = x[ci.installed_day]; if (i == null || i < pmStart[0] || i > last || !keepF(x)) continue;
        const j = jOf(i);
        for (const o of [gOf(label(f, pmDim, x[ci[pmDim]]) || "Not mapped"), all]) o.inst[j] += 1;
      }
      const named = [...groups].filter(([, o]) => o.all.length);
      const cnt = (pick, what) => (v, r) => btn(pick(r.o), () => openPend(`${r.name} · pending, ${what}`, pick(r.o)));
      const monthCell = (j) => (v, r) => {
        const xs = r.o.m[j], base = r.o.inst[j], k = pmMonths[j], n = r.o.upTo[j].length;
        if (!xs.length) return el("span", { class: "count", text: "0" });
        const share = base ? (100 * n) / base : null;
        return el("span", { class: "split-cell", "data-tip": `${monthLabel(k)} installs${j === 5 ? ` up to ${fmtDay(last)}` : ""}: ${fmtInt(base)} · ${fmtInt(n)} not commissioned yet${share == null ? "" : ` (${pf1(share)})`}` }, [
          btn(xs, () => openPend(`${r.name} · pending, installed ${monthLabel(k)}`, xs)), el("small", { text: share == null ? "" : `(${pf1(share)})` })]);
      };
      const t1Cols = [{ key: "name", label: nameOf(pmDim) },
        { key: "prior", label: before, num: true, tip: `Installed before ${fmtDay(pmStart[0])}`, fmt: cnt((o) => o.prior, `installed before ${monthLabel(pmMonths[0])}`) },
        ...pmMonths.map((k, j) => ({ key: `m${j}`, label: monthLabel(k), num: true, tip: `Installed in ${monthLabel(k)}${j === 5 ? " (today's installs too)" : ""} and not commissioned yet · in brackets: share of that month's installs still pending · hover for the installs`, fmt: monthCell(j) })),
        { key: "n", label: "Total", num: true, fmt: cnt((o) => o.all, "all install months") }];
      const t1Row = (name, o) => { const r = { name, o, prior: o.prior.length, n: o.all.length }; pmMonths.forEach((k, j) => { r[`m${j}`] = o.m[j].length; }); return r; };
      return dataTable(t1Cols, named.map(([g, o]) => t1Row(g, o)), { sortKey: "n", sortDir: -1, maxHeight: 460, footer: t1Row(allOf(pmDim), all) });
    })])));

  // ---------------- 6 · state / cluster x current step (D-138: State / Cluster switch, filter row). D-143: counts per stage only, real
  // commissioning stages only; projects with no open commissioning task have no stage, so they are left out with a note.
  const smDim = state.p2SmDim === "cluster" ? "cluster" : "region";
  const bfSm = blockFilters(state, setState, "p2sm", pendV, pendSm, { dims: GROUP_DIMS });
  const stepOf = (x) => label(f, "substage", x[pci.substage]), realStep = (x) => SUB_ORDER.includes(stepOf(x));
  const smAll = pendSm.filter(bfSm.keep), smItems = smAll.filter(realStep), noStep = smAll.filter((x) => !realStep(x));
  const smCols = SUB_ORDER.filter((st) => smItems.some((x) => stepOf(x) === st));
  const smRow = (name, xs) => { const r = { name, xs, n: xs.length, by: {} }; for (const st of smCols) { r.by[st] = xs.filter((x) => stepOf(x) === st); r[`s_${st}`] = r.by[st].length; } return r; };
  const smGroups = new Map(); for (const x of smItems) { const g = label(f, smDim, x[pci[smDim]]) || "Not mapped"; if (!smGroups.has(g)) smGroups.set(g, []); smGroups.get(g).push(x); }
  const smCell = (st) => (v, r) => (v ? btn(r.by[st], () => openPend(`${r.name} · ${st}`, r.by[st])) : el("span", { class: "count", text: "·" }));
  const noStepNote = (xs) => (xs.length ? el("div", { class: "count", style: { margin: "8px 0 0" } }, [`Not shown: `, btn(xs, () => openPend("Pending, no open commissioning task", xs)),
    ` pending ${xs.length === 1 ? "project has" : "projects have"} no open commissioning task, so no stage (often waiting on Payment 2 or the post-install QHSE audit)`]) : null);
  main.append(block(6, "Where commissioning waits: state / cluster × current step", `${fmtInt(smItems.length)} installed, not commissioned (${holdTxt}) · live · projects at each commissioning stage, in chain order · click a number for its projects${bfSm.note}`,
    actions(grpSw("p2SmDim", smDim), holdSw()), bfSm.node,
    box([dataTable([{ key: "name", label: nameOf(smDim) }, ...smCols.map((st) => ({ key: `s_${st}`, label: st, num: true, fmt: smCell(st) })),
      { key: "n", label: "Total", num: true, fmt: (v, r) => btn(r.xs, () => openPend(`${r.name} · pending`, r.xs)) }],
      [...smGroups].map(([g, xs]) => smRow(g, xs)), { sortKey: "n", sortDir: -1, maxHeight: 520, footer: { ...smRow(allOf(smDim), smItems), footer: true } }), noStepNote(noStep)])));

  // ---------------- 7 · current step x days at that step (D-138, the Comm Dashboard's table 4: task ageing buckets; D-143: real stages only)
  const bfAge = blockFilters(state, setState, "p2age", pendV, pendSm, { dims: GROUP_DIMS });
  const tAge = (x) => (x[pci.task_since_day] == null ? null : Math.max(0, asOf - x[pci.task_since_day]));
  main.append(block(7, "How long projects sit at their current step", `${holdTxt} pending by current step and days since that step (OMS task) opened, to today · the Comm Dashboard's table 4 buckets · click a number for its projects${bfAge.note}`,
    actions(holdSw()), bfAge.node, box(deferred("p2age", () => {
      const inScope = pendSm.filter(bfAge.keep), items = inScope.filter(realStep), cnt = new Map();
      for (const x of items) cnt.set(stepOf(x), (cnt.get(stepOf(x)) || 0) + 1);
      const steps = SUB_ORDER.filter((st) => cnt.has(st));
      const bOf = (x) => { const a = tAge(x); return a == null ? AGE_B.length : AGE_B.findIndex(([lo, hi]) => a >= lo && (hi == null || a <= hi)); };
      const mk = (name, xs) => { const r = { name, b: [...AGE_B, null].map(() => []), all: xs }; for (const x of xs) r.b[bOf(x)].push(x); AGE_B.forEach((bb, i) => { r[`b${i}`] = r.b[i].length; }); r.nd = r.b[AGE_B.length].length; r.n = xs.length; return r; };
      const ageRows = steps.map((s) => mk(s, items.filter((x) => stepOf(x) === s))), tot = mk("All steps", items);
      const cell = (i, what) => (v, r) => btn(r.b[i], () => openPend(`${r.name} · ${what} at the step`, r.b[i]));
      const cols = [{ key: "name", label: "Current step" },
        ...AGE_B.map((bb, i) => ({ key: `b${i}`, label: bb[2], num: true, tip: `${bb[1] == null ? `More than ${bb[0] - 1}` : `${bb[0]}–${bb[1]}`} days since the current step opened`, fmt: cell(i, bb[2]) })),
        ...(tot.nd ? [{ key: "nd", label: "No task date", num: true, tip: "The current step's OMS task has no created date", fmt: cell(AGE_B.length, "no task date") }] : []),
        { key: "n", label: "Total", num: true, fmt: (v, r) => btn(r.all, () => openPend(`${r.name} · pending`, r.all)) }];
      return el("div", {}, [dataTable(cols, ageRows, { noSort: true, maxHeight: 520, footer: tot }), noStepNote(inScope.filter((x) => !realStep(x)))]);
    }))));

  // ---------------- 10 · pending list (shown below the month on month)
  const listBlock = block(10, "Pending commissioning: project list", `${fmtInt(pend.length)} projects · live · longest wait first${state.hideCancelled ? " · active only" : ""}`,
    box(projectList(pendList.cols, [...pend].sort((a, b) => b[pci.aging_days] - a[pci.aging_days]).map(pendList.row), { searchKeys: pendList.cols.filter((x) => !x.num).map((x) => x.key), sortKey: "days", sortDir: -1, filename: "pending_commissioning.csv" })));
  main.append(listBlock);  // the month on month goes in above it (D-123)

  // ---------------- 8 / 9 · people, month on month (inserted above the list, D-123)
  const tat = (key) => (rs, r) => tatSummary(closed(rs, r))[key], nClosed = (rs, r) => closed(rs, r).length;
  const metrics = [
  // D-126: live backlog for the people table (month on month leaves 'now' metrics out)
    { id: "pend", label: "Pending commissioning (now)", src: "pp", kind: "now", good: "down", value: (rs) => rs.length },
    { id: "comm", label: "Commissioned", src: "f", kind: "count", good: "up", value: (rs, r) => rs.filter((x) => inR(x[ci.commissioned_day], r)).length, pick: (rs, r) => rs.filter((x) => inR(x[ci.commissioned_day], r)) },
    { id: "inst", label: "Installed (039B)", src: "f", kind: "count", good: "up", value: (rs, r) => rs.filter((x) => inR(x[ci.installed_day], r)).length, pick: (rs, r) => rs.filter((x) => inR(x[ci.installed_day], r)) },
    { id: "p50", label: "Install → commissioning P50", src: "f", kind: "days", good: "down", value: tat("p50"), base: nClosed },
    { id: "p75", label: "Install → commissioning P75", src: "f", kind: "days", good: "down", value: tat("p75"), base: nClosed },
    { id: "p90", label: "Install → commissioning P90", src: "f", kind: "days", good: "down", value: tat("p90"), base: nClosed },
  ];
  const pSrc = { pp: { file: f, ci: pci, rows: pend }, f: { file: f, ci, rows, list: factList } };
  main.insertBefore(block(8, "People: COM / SOH / ZOH / AD / AVP", `${ctx.curText} · ${ctx.curRange} · pick a level and a metric: leaderboard / laggerboard on that metric (counts on the change vs the same days last month, rates and TATs on their value; people with little volume left out), every metric in the table below · AD / AVP once the mapping is shared`,
    peopleBoard(metrics, ctx, pSrc, { state, setState, page: "p2" })), listBlock);  // D-126
  main.insertBefore(block(9, "Month on month", "Month to date and full months, last 6 months", momTables(metrics, ctx, pSrc, { state, setState, lane: false })), listBlock);  // D-139: no lane switch here
}
