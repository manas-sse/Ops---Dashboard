// # of HOTOs V3 (D-110). HOTO = project.sales_handover_datetime (E-02, OQ-61). MOP per cluster from the monthly Install Plan
// sheet (D-72). BAU vs Expansion = the 14 expansion clusters (D-77). 10-day buckets 1-10 / 11-20 / 21-end (G-03).
// No Needs action here: the page opens on the cluster table vs plan.
//  1. HOTOs vs plan by cluster: MOP this month, AOP FY27 so far (AOP pending), one list with an All / BAU / Expansion switch (D-116)
//  2. Actual vs target: month / week / day toggle
//     1 and 2 share a filter row: State -> Cluster -> Payment mode (D-132); a payment mode turns the MOP off (it is per cluster)
//  3. Cluster split: lane, payment, permits (counts and shares, no colouring)
//  4. 10-day view, with a lane switch (D-132; MOP only for all lanes)
//  5. Day x lane (D-131): HOTOs per day of one month by lane, this month by default, the 6 months before on a switch
//  6. HOTO cohorts (D-125): last 3 full HOTO months, installed in M0 / M1 / M2+ or not yet; all clusters, then by cluster for one month
//  7. People (D-126): HOTOs by COM / SOH / ZOH (AD / AVP placeholders)
// The cluster x stage view lives on HOTO -> Installation only (D-117).
// The old page (welcome-call mismatch, hidden by D-101) is kept in docs/archive/hotos_v2.js.
import { el, dataTable, segmented } from "../ui.js";
import { label, monthKey, monthBounds, monthLabel, monthsBetween, fmtDay, shiftMonth, activeFilterDims } from "../data.js";
import { fmtInt } from "../stats.js";
import * as M from "../metrics.js";
import { block, openList, tierTable, daySpanOf, daySpanSwitch, peopleBoard, blockFilters, treeDataTable, itemsOfKids } from "../layout.js";
import { comboChart } from "../charts.js";
import { p1FactList } from "../lists.js";

const PLAN_FILTERS = new Set(["region", "cluster"]);
const SKIP = new Set(["", "—", "Not mapped"]);
const box = (kids) => el("div", { class: "card" }, kids);
const tone = (p) => (p == null ? "flat" : p >= 90 ? "good" : p >= 75 ? "warn" : "bad");
const pctTxt = (p) => (p == null ? "–" : `${Math.round(p)}%`);

export function render(main, { data, state, setState, ctx }) {
  const f = data.p1, c = f.ci, pci = f.pci, inR = M.inRange, last = ctx.last;
  const rows = M.p1Rows(data, state);
  const cl = (x) => label(f, "cluster", x[c.cluster]);
  const list = p1FactList(f, (f.stages.find((s) => s.id === "F07") || f.stages.at(-1)).id);
  const openRows = (title, xs) => openList({ title, sub: `${fmtInt(xs.length)} HOTOs`, cols: list.cols, rows: xs.map(list.row), filename: `${title.replace(/\W+/g, "_").toLowerCase()}.csv` });
  const countBtn = (xs, title) => (xs.length ? el("button", { type: "button", class: "link-btn", text: fmtInt(xs.length), onclick: (e) => { e.stopPropagation(); openRows(title, xs); } }) : el("span", { class: "count", text: "0" }));

  // ---------------- MOP for the month (plan clusters; region / cluster filters only)
  const otherFilters = activeFilterDims(state.filters).filter((k) => !PLAN_FILTERS.has(k));
  const planMonth = (data.plan.months || {})[ctx.key];
  const clusters = [...new Set(rows.map(cl))].filter((k) => !SKIP.has(k));
  // D-132: table 1 and graph 2 share one filter row (State -> Cluster -> Payment mode); the MOP is per cluster, so a payment mode turns it off
  const bf = blockFilters(state, setState, "hotos", f, rows, { title: "Table 1 + graph 2" });
  const rows1 = bf.note ? rows.filter(bf.keep) : rows, payPicked = bf.has("payment_lane");
  const mopOn = !!planMonth && !otherFilters.length && !payPicked;
  const clusters1 = bf.note ? [...new Set(rows1.map(cl))].filter((k) => !SKIP.has(k)) : clusters;
  const mopOf = (name) => (mopOn && planMonth.clusters[name] ? planMonth.clusters[name].hoto_mop || 0 : null);

  // ---------------- 1 · cluster tables: MOP (this month) and AOP (FY27 so far), one list with an All / BAU / Expansion switch (D-116)
  const cur = rows.filter((x) => inR(x[c.hoto_day], ctx.cur));  // all rows: the cluster split (3) uses it
  const cur1 = rows1.filter((x) => inR(x[c.hoto_day], ctx.cur)), prev1 = rows1.filter((x) => inR(x[c.hoto_day], ctx.prevSame));
  const yday1 = rows1.filter((x) => x[c.hoto_day] === last);
  const left = Math.max(1, ctx.days - ctx.dayN);
  const mopRow = (name) => {
    const xs = M.groupBy(cur1, cl)(name), mop = mopOf(name);
    const mtd = mop == null ? null : (mop * ctx.dayN) / ctx.days;
    return { name, xs, mop, mtd, act: xs.length, ach: mtd ? (100 * xs.length) / mtd : null, lm: M.groupBy(prev1, cl)(name).length,
      rr: xs.length / Math.max(1, ctx.dayN), need: mop == null ? null : Math.max(0, (mop - xs.length) / left), yday: M.groupBy(yday1, cl)(name).length };
  };
  const mopCols = [
    { key: "name", label: "Cluster" },
    { key: "mop", label: "MOP", num: true, fmt: (v) => (v == null ? "–" : fmtInt(v)) },
    { key: "mtd", label: "MOP MTD", num: true, tip: `Month's MOP × ${ctx.dayN}/${ctx.days} days`, fmt: (v) => (v == null ? "–" : fmtInt(Math.round(v))) },
    { key: "act", label: "HOTOs MTD", num: true, fmt: (v, r) => (r.footer ? fmtInt(v) : countBtn(r.xs, `${r.name} · HOTOs ${ctx.curText}`)) },
    { key: "ach", label: "Achieved MTD", num: true, tip: "HOTOs MTD ÷ MOP MTD", fmt: (v) => (v == null ? "–" : el("span", { class: `pill ${tone(v)}`, text: pctTxt(v) })) },
    { key: "lm", label: "LMTD", num: true, fmt: fmtInt },
    { key: "dl", label: "vs LMTD", num: true, fmt: (v, r) => { const d = M.delta(r.act, r.lm, "count", "up"); return d ? el("span", { class: `delta ${d.tone}`, text: `${d.arrow} ${d.text}` }) : "–"; } },
    { key: "rr", label: "Run rate / day", num: true, fmt: (v) => v.toFixed(1) },
    { key: "need", label: "Required Run Rate", num: true, tip: "(MOP − HOTOs MTD) ÷ days left in the month: HOTOs needed per day to reach the MOP", fmt: (v) => (v == null ? "–" : v.toFixed(1)) },
    { key: "yday", label: `Yesterday`, num: true, fmt: fmtInt },
  ];
  const totalOf = (rs, name) => {
    const t = { footer: true, name, act: rs.reduce((a, r) => a + r.act, 0), lm: rs.reduce((a, r) => a + r.lm, 0), yday: rs.reduce((a, r) => a + r.yday, 0) };
    const withMop = rs.filter((r) => r.mop != null);
    t.mop = withMop.length ? withMop.reduce((a, r) => a + r.mop, 0) : null; t.mtd = withMop.length ? withMop.reduce((a, r) => a + r.mtd, 0) : null;
    const actPlan = withMop.reduce((a, r) => a + r.act, 0);
    t.ach = t.mtd ? (100 * actPlan) / t.mtd : null; t.rr = t.act / Math.max(1, ctx.dayN); t.need = t.mop == null ? null : Math.max(0, (t.mop - actPlan) / left);
    return t;
  };
  const mopRows = clusters1.map(mopRow);
  const mopSum = (t) => [el("span", {}, ["HOTOs ", el("b", { text: fmtInt(t.act) })]), t.mtd != null ? el("span", {}, ["MOP MTD ", el("b", { text: fmtInt(Math.round(t.mtd)) })]) : null,
    t.ach != null ? el("span", { class: `pill ${tone(t.ach)}`, text: `${pctTxt(t.ach)} achieved` }) : null];
  const allT = totalOf(mopRows, "All clusters");

  // AOP table: clusters by month, FY27 so far (AOP targets pending)
  const fyFrom = data.meta.windows.YTD[0], months = monthsBetween(fyFrom, last);
  const ytdRows = rows1.filter((x) => inR(x[c.hoto_day], [fyFrom, last]));
  const aopRow = (name) => { const xs = M.groupBy(ytdRows, cl)(name), r = { name, ytd: xs.length }; for (const k of months) r[k] = xs.filter((x) => monthKey(x[c.hoto_day]) === k).length; return r; };
  const aopCols = [{ key: "name", label: "Cluster" }, ...months.map((k) => ({ key: k, label: monthLabel(k), num: true, fmt: fmtInt })),
    { key: "ytd", label: "FY27 YTD", num: true, fmt: fmtInt }, { key: "aop", label: "AOP YTD", num: true, fmt: () => "–" }, { key: "aopPct", label: "Achieved YTD", num: true, fmt: () => "–" }];
  const aopTotal = (rs, name) => { const t = { footer: true, name, ytd: rs.reduce((a, r) => a + r.ytd, 0) }; for (const k of months) t[k] = rs.reduce((a, r) => a + r[k], 0); return t; };
  const aopRows = clusters1.map(aopRow);
  const aopSum = (t) => [el("span", {}, ["FY27 YTD ", el("b", { text: fmtInt(t.ytd) })]), el("span", { class: "pill flat", text: "AOP sheet pending" })];

  const tab = state.hotoPlanTab === "aop" ? "aop" : "mop";
  const tableBox = tab === "mop"
    ? el("div", {}, [
      el("div", { class: "count", style: { margin: "0 0 8px" }, text: mopOn ? `${ctx.curText} · ${ctx.curRange} · All clusters: ${fmtInt(allT.act)} HOTOs${allT.mtd != null ? ` · MOP MTD ${fmtInt(Math.round(allT.mtd))} (plan clusters) · ${pctTxt(allT.ach)} achieved` : ""}`
        : payPicked ? "MOP is per cluster, not per payment mode: clear the payment mode in the filter row to compare with it."
        : otherFilters.length ? "MOP is per cluster: clear the lane / payment / COM / SOH / ZOH / cell filters to compare with it." : `No MOP for ${ctx.curText}; actuals only.` }),
      tierTable({ rows: mopRows, cols: mopCols, totalOf, sumParts: mopSum, tier: state.tier, onTier: (v) => setState({ tier: v }), sortKey: "act", sortDir: -1 })])
    : el("div", {}, [
      el("div", { class: "count", style: { margin: "0 0 8px" }, text: `FY27 so far (${fmtDay(fyFrom)} – ${fmtDay(last)}) · AOP columns fill in once the AOP sheet is shared` }),
      tierTable({ rows: aopRows, cols: aopCols, totalOf: aopTotal, sumParts: aopSum, tier: state.tier, onTier: (v) => setState({ tier: v }), sortKey: "ytd", sortDir: -1 })]);
  main.append(block(1, "HOTOs vs plan by cluster", `${tab === "mop" ? "This month against the HOTO MOP · click a count for its HOTOs" : "FY27 so far, month on month, against the AOP"}${bf.note}`,
    bf.node,
    el("div", { class: "card-actions", style: { marginBottom: "10px", justifyContent: "flex-start" } }, [
      segmented([["mop", "MOP · this month"], ["aop", "AOP · FY27 so far"]], tab, (v) => setState({ hotoPlanTab: v }), "Plan")]),
    tableBox));

  // ---------------- 2 · actual vs target: month / week / day
  const grain = ["mom", "wow", "dod"].includes(state.hotoGrain) ? state.hotoGrain : "dod";
  // D-132: the graph follows the filter row of table 1 (it replaced the graph's own cluster picker); plan clusters stay the base when there is a MOP
  const gPlan = mopOn ? new Set(Object.keys(planMonth.clusters).filter((k) => clusters1.includes(k))) : null;
  const scope = gPlan && gPlan.size ? (x) => gPlan.has(cl(x)) : () => true;
  const scoped = rows1.filter(scope);
  const dayTarget = (d) => {  // MOP ÷ days in that month, plan clusters, months that have a MOP
    const k = monthKey(d), pm = (data.plan.months || {})[k];
    if (!pm || !gPlan) return null;
    const [a, b] = monthBounds(k), n = b - a + 1;
    return [...gPlan].reduce((s, name) => s + ((pm.clusters[name] || {}).hoto_mop || 0), 0) / n;
  };
  const byDay = new Map(); for (const x of scoped) { const d = x[c.hoto_day]; if (d != null) byDay.set(d, (byDay.get(d) || 0) + 1); }
  let labels = [], act = [], tgt = [];
  if (grain === "dod") {
    for (let d = last - (daySpanOf(state) - 1); d <= last; d++) { labels.push(fmtDay(d).slice(0, 6)); act.push(byDay.get(d) || 0); const t = dayTarget(d); tgt.push(t == null ? null : Math.round(t)); }
  } else if (grain === "wow") {
    // weeks ending on the last complete day, 12 weeks
    for (let w = 11; w >= 0; w--) {
      const b = last - 7 * w, a = b - 6; let s = 0, t = 0, has = false;
      for (let d = a; d <= b; d++) { s += byDay.get(d) || 0; const dt = dayTarget(d); if (dt != null) { t += dt; has = true; } }
      labels.push(`${fmtDay(a).slice(0, 6)}–${fmtDay(b).slice(0, 6)}`); act.push(s); tgt.push(has ? Math.round(t) : null);
    }
  } else {
    for (const k of months) {
      const [a, b] = monthBounds(k), to = Math.min(b, last); let s = 0, t = 0, has = false;
      for (let d = a; d <= to; d++) { s += byDay.get(d) || 0; const dt = dayTarget(d); if (dt != null) { t += dt; has = true; } }
      labels.push(monthLabel(k) + (to < b ? " (MTD)" : "")); act.push(s); tgt.push(has ? Math.round(t) : null);
    }
  }
  const tgtSum = tgt.filter((v) => v != null).length;
  main.append(block(2, "Actual vs target", `${gPlan && gPlan.size ? `${gPlan.size} plan clusters` : "All clusters"} · follows the filters above table 1${bf.note} · bars = HOTOs, dashed line = MOP (${grain === "dod" ? "per day" : grain === "wow" ? "per week" : "per month, to date for this month"}) · AOP line once the sheet is shared`,
    box([
      el("div", { class: "card-actions", style: { marginBottom: "8px", justifyContent: "flex-start" } }, [segmented([["mom", "Month on month"], ["wow", "Week on week"], ["dod", "Day on day"]], grain, (v) => setState({ hotoGrain: v }), "Grain"), grain === "dod" ? daySpanSwitch(state, setState) : null]),
      comboChart(labels, { label: "HOTOs", data: act, color: "--series-1" }, tgtSum ? { label: "MOP target", data: tgt, color: "--series-2" } : null, { yFormat: (v) => fmtInt(v), height: 290 }),
      tgtSum ? null : el("div", { class: "count", text: "No MOP for these periods yet (the Install Plan sheet is loaded month by month)." }),
    ])));

  // ---------------- 3 · cluster split: lane / payment / permits (this month's HOTOs)
  const split = ["lane", "payment", "permits"].includes(state.hotoSplit) ? state.hotoSplit : "lane";
  const catsOf = {
    lane: { cats: (data.meta.lanes || []).slice(), of: (x) => [label(f, "lane", x[c.lane])] },
    payment: { cats: ["DIRECT", "NBFC", "PSU"], of: (x) => [label(f, "payment_lane", x[c.payment_lane])] },
    // D-125: one column per combination, so every HOTO sits in exactly one column and the columns add up to the total
    permits: { cats: ["None", "LC", "NC", "PC", "LC+NC", "LC+PC", "NC+PC", "LC+NC+PC"], of: (x) => { const p = c.permits != null ? label(f, "permits", x[c.permits]) : "None"; return [!p || p === "—" ? "None" : p]; } },
  }[split];
  const catNames = { DIRECT: "Direct", NBFC: "NBFC", PSU: "PSU", None: "No permit change", LC: "LC only", NC: "NC only", PC: "PC only",
    "LC+NC": "LC + NC", "LC+PC": "LC + PC", "NC+PC": "NC + PC", "LC+NC+PC": "LC + NC + PC" };
  const splitRow = (name, xs) => { const r = { name, n: xs.length, xs, by: {} }; for (const k of catsOf.cats) r.by[k] = xs.filter((x) => catsOf.of(x).includes(k)); return r; };
  const splitRows = clusters.map((name) => splitRow(name, M.groupBy(cur, cl)(name))).filter((r) => r.n);
  const splitTot = splitRow("All clusters", cur); splitTot.footer = true;
  const splitCell = (k) => (v, r) => { const xs = r.by[k], p = r.n ? (100 * xs.length) / r.n : null; if (!xs.length) return el("span", { class: "count", text: "·" });
    return el("span", { class: "split-cell" }, [r.footer ? fmtInt(xs.length) : el("button", { type: "button", class: "link-btn", text: fmtInt(xs.length), onclick: (e) => { e.stopPropagation(); openRows(`${r.name} · ${catNames[k] || k}`, xs); } }), el("small", { text: pctTxt(p) })]); };
  const splitCols = [{ key: "name", label: "Cluster" }, { key: "n", label: "HOTOs", num: true, fmt: fmtInt },
    ...catsOf.cats.filter((k) => split !== "permits" || splitTot.by[k].length).map((k) => ({ key: `c_${k}`, label: catNames[k] || k, num: true, fmt: splitCell(k) }))];  // empty combinations hidden
  splitRows.forEach((r) => catsOf.cats.forEach((k) => { r[`c_${k}`] = r.by[k].length; }));
  catsOf.cats.forEach((k) => { splitTot[`c_${k}`] = splitTot.by[k].length; });
  main.append(block(3, "Cluster split", `${ctx.curText} · ${ctx.curRange} · count and share of the cluster's HOTOs${split === "permits" ? " · LC = load change, NC = name change, PC = phase change · each HOTO in one column, so they add up" : ""}`,
    box(treeDataTable("hotoSplit", (s, kids) => { const r = splitRow(s, itemsOfKids(kids, cur, cl)); catsOf.cats.forEach((k) => { r[`c_${k}`] = r.by[k].length; }); return r; })(splitCols, splitRows,
      { sortKey: "n", sortDir: -1, maxHeight: 560, footer: splitTot, bar: [segmented([["lane", "Lane"], ["payment", "Payment"], ["permits", "Permits"]], split, (v) => setState({ hotoSplit: v }), "Split")] }))));

  // ---------------- 4 · 10-day view
  const tenMonths = monthsBetween(monthBounds(shiftMonth(ctx.key, -6))[0], Math.min(monthBounds(ctx.key)[1], last));
  const planClusters = planMonth && !otherFilters.length ? new Set(Object.keys(planMonth.clusters).filter((k) => clusters.includes(k))) : null;
  const laneOfRow = (x) => label(f, "lane", x[c.lane]), gLane = M.groupBy(rows, laneOfRow);
  const tenLanes = (data.meta.lanes || []).filter((l) => gLane(l).length);
  const tenLane = tenLanes.includes(state.tenLane) ? state.tenLane : "all", tenBase = tenLane === "all" ? rows : gLane(tenLane);  // D-132
  const bucketOf = (d, a) => (d - a < 10 ? 0 : d - a < 20 ? 1 : 2);
  const tenRows = tenMonths.map((k) => {
    const [a, b] = monthBounds(k), xs = tenBase.filter((x) => inR(x[c.hoto_day], [a, Math.min(b, last)]));
    const r = { month: monthLabel(k) + (b > last ? " (to date)" : ""), key: k, b: [[], [], []], total: xs.length };
    for (const x of xs) r.b[bucketOf(x[c.hoto_day], a)].push(x);
    const mop = tenLane === "all" && (data.plan.months || {})[k] && planClusters ? [...planClusters].reduce((s, n) => s + (((data.plan.months[k].clusters[n]) || {}).hoto_mop || 0), 0) : null;
    r.mop = mop || null; return r;
  });
  const bCell = (i) => (v, r) => { const xs = r.b[i], p = r.total ? (100 * xs.length) / r.total : null;
    if (monthBounds(r.key)[0] + 10 * i > last) return el("span", { class: "count", text: "–" });  // bucket not started yet
    return el("span", { class: "split-cell" }, [
    el("button", { type: "button", class: "link-btn", text: fmtInt(xs.length), onclick: (e) => { e.stopPropagation(); openRows(`${r.month} · days ${["1–10", "11–20", "21–end"][i]}${tenLane === "all" ? "" : ` · ${tenLane}`}`, xs); } }), el("small", { text: pctTxt(p) })]); };
  main.append(block(4, "10-day view", `HOTOs in days 1–10, 11–20 and 21–month end · share of the month in grey · last 6 months and this month${tenLane === "all" ? "" : ` · ${tenLane} lane only (the MOP is not split by lane)`}`,
    box([el("div", { class: "card-actions", style: { marginBottom: "8px", justifyContent: "flex-start" } }, [segmented([["all", "All lanes"], ...tenLanes.map((l) => [l, l])], tenLane, (v) => setState({ tenLane: v }), "Lane")]), dataTable([{ key: "month", label: "Month" }, { key: "b0", label: "Days 1–10", num: true, fmt: bCell(0) }, { key: "b1", label: "Days 11–20", num: true, fmt: bCell(1) },
      { key: "b2", label: "Days 21–end", num: true, fmt: bCell(2) }, { key: "total", label: "Month", num: true, fmt: fmtInt },
      { key: "mop", label: "MOP (plan clusters)", num: true, fmt: (v) => (v == null ? "–" : fmtInt(v)) }],
    tenRows.map((r) => ({ ...r, b0: r.b[0].length, b1: r.b[1].length, b2: r.b[2].length })).reverse(), { maxHeight: 420 })])));

  // ---------------- 5 · day x lane (D-131): HOTOs per day of one month by lane; this month by default, earlier months on the switch
  const dlMonths = tenMonths.slice().reverse();  // this month first, then the 6 before it
  const dlKey = dlMonths.includes(state.hotoDayMonth) ? state.hotoDayMonth : dlMonths[0];
  const [dlA, dlB0] = monthBounds(dlKey), dlB = Math.min(dlB0, last);
  const dlRows0 = rows.filter((x) => inR(x[c.hoto_day], [dlA, dlB]));
  const laneOf = (x) => label(f, "lane", x[c.lane]);
  const dlLanes = [...(data.meta.lanes || []).filter((l) => dlRows0.some((x) => laneOf(x) === l)), ...[...new Set(dlRows0.map(laneOf))].filter((l) => !(data.meta.lanes || []).includes(l)).sort()];
  const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];  // day 0 = 1 Jan 2020, a Wednesday
  const gDay = M.groupBy(dlRows0, (x) => x[c.hoto_day]);
  const dlRow = (name, xs, extra = {}) => { const r = { name, xs, n: xs.length, by: {}, ...extra }; for (const l of dlLanes) { r.by[l] = xs.filter((x) => laneOf(x) === l); r[`l_${l}`] = r.by[l].length; } return r; };
  const dlRows = [];
  for (let d = dlA; d <= dlB; d++) dlRows.push(dlRow(`${WD[(d + 3) % 7]} ${fmtDay(d).slice(0, 6)}`, gDay(d), { day: d }));
  const dlTot = dlRow(`${monthLabel(dlKey)}${dlB0 > last ? " to date" : ""}`, dlRows0, { footer: true });
  const dlCell = (l) => (v, r) => { const xs = r.by[l]; if (!xs.length) return el("span", { class: "count", text: "·" });
    return r.footer ? el("span", { class: "split-cell" }, [fmtInt(xs.length), el("small", { text: pctTxt(r.n ? (100 * xs.length) / r.n : null) })]) : countBtn(xs, `${r.name} · ${l}`); };
  main.append(block(5, "HOTOs by day and lane", `${monthLabel(dlKey)}${dlB0 > last ? ` · 1st to ${fmtDay(dlB).slice(0, 6)} (complete days)` : ""} · one row per day, one column per lane · total row: share of the month's HOTOs · click a count for its HOTOs`,
    box([el("div", { class: "card-actions", style: { marginBottom: "8px", justifyContent: "flex-start" } }, [segmented(dlMonths.map((k) => [k, monthLabel(k)]), dlKey, (v) => setState({ hotoDayMonth: v }), "Month")]),
      dataTable([{ key: "name", label: "Day" }, ...dlLanes.map((l) => ({ key: `l_${l}`, label: l, num: true, fmt: dlCell(l) })),
        { key: "n", label: "All lanes", num: true, fmt: (v, r) => (r.footer ? fmtInt(v) : countBtn(r.xs, `${r.name} · all lanes`)) }], dlRows, { noSort: true, maxHeight: 640, footer: dlTot })])));

  // ---------------- 6 · HOTO cohorts (D-125): each of the last 3 full HOTO months, and in which month its HOTOs got installed
  const instId = (f.stages.find((s) => s.id === "F07") || f.stages.at(-1)).id;
  const instDay = (x) => { const d = x[c[instId]]; return d != null && d >= 0 ? x[c.hoto_day] + d : null; };
  const mIdx = (k) => { const [y, m] = k.split("-").map(Number); return y * 12 + m; };
  const cohortKeys = [shiftMonth(ctx.key, -3), shiftMonth(ctx.key, -2), shiftMonth(ctx.key, -1)];
  const cohortOf = (xs, k, name) => {
    const [a, b] = monthBounds(k), hs = xs.filter((x) => x[c.hoto_day] >= a && x[c.hoto_day] <= b);
    const r = { name, k, n: hs.length, m0: [], m1: [], m2: [], no: [] };
    for (const x of hs) {
      const i = instDay(x);
      if (i == null || i > last) { r.no.push(x); continue; }
      const gap = mIdx(monthKey(i)) - mIdx(k);
      (gap <= 0 ? r.m0 : gap === 1 ? r.m1 : r.m2).push(x);
    }
    for (const kk of ["m0", "m1", "m2", "no"]) r[`n_${kk}`] = r[kk].length;
    return r;
  };
  const open = (k, gap) => monthBounds(shiftMonth(k, gap))[0] > last;  // that month hasn't started yet
  const BUCKET = { m0: "M0 (same month)", m1: "M1 (next month)", m2: "M2+ (later)", no: "Not installed yet" };
  const coCell = (kk) => (v, r) => {
    const xs = r[kk], gap = { m0: 0, m1: 1, m2: 2 }[kk];
    if (gap != null && open(r.k, gap)) return el("span", { class: "count", text: "–", "data-tip": "That month hasn't started yet" });
    return el("span", { class: "split-cell" }, [r.footer || !xs.length ? fmtInt(xs.length) : el("button", { type: "button", class: "link-btn", text: fmtInt(xs.length),
      onclick: (e) => { e.stopPropagation(); openRows(`${r.name} · HOTOs of ${monthLabel(r.k)} · ${BUCKET[kk]}`, xs); } }), el("small", { text: pctTxt(r.n ? (100 * xs.length) / r.n : null) })]);
  };
  const coCols = (first) => [{ key: "name", label: first }, { key: "n", label: "HOTOs", num: true, fmt: fmtInt },
    { key: "n_m0", label: BUCKET.m0, num: true, tip: "Installed in the same month as the HOTO", fmt: coCell("m0") },
    { key: "n_m1", label: BUCKET.m1, num: true, tip: "Installed in the month after the HOTO", fmt: coCell("m1") },
    { key: "n_m2", label: BUCKET.m2, num: true, tip: "Installed two or more months after the HOTO (so far)", fmt: coCell("m2") },
    { key: "n_no", label: BUCKET.no, num: true, tip: "Not installed by the last complete day (includes later-cancelled projects unless they are hidden)", fmt: coCell("no") }];
  const monthRows = cohortKeys.map((k) => cohortOf(rows, k, monthLabel(k)));
  const pick = cohortKeys.includes(state.hotoCohort) ? state.hotoCohort : cohortKeys[2];
  const coClusters = [...new Set(rows.filter((x) => { const [a, b] = monthBounds(pick); return x[c.hoto_day] >= a && x[c.hoto_day] <= b; }).map(cl))].filter((k) => !SKIP.has(k));
  const clRows = coClusters.map((name) => cohortOf(M.groupBy(rows, cl)(name), pick, name)).filter((r) => r.n);
  const clTot = { ...cohortOf(rows, pick, "All clusters"), footer: true };
  main.append(block(6, "HOTO cohorts: when they got installed", `HOTOs of the last 3 full months · share of each month's HOTOs installed in the same month (M0), the next (M1) or later (M2+), up to ${fmtDay(last)} · click a count for its HOTOs`,
    box(dataTable(coCols("HOTO month"), monthRows, { maxHeight: 260 })),
    box(treeDataTable("hotoCohort", (s, kids) => cohortOf(itemsOfKids(kids, rows, cl), pick, s))(coCols("Cluster"), clRows,
      { sortKey: "n", sortDir: -1, maxHeight: 520, footer: clTot, bar: [segmented(cohortKeys.map((k) => [k, monthLabel(k)]), pick, (v) => setState({ hotoCohort: v }), "Cohort month")] }))));

  // ---------------- 7 · people (D-126): HOTOs by COM / SOH / ZOH. The MOP is set per cluster, so it has no per-person value here.
  const hIn = M.memoRange((rs, r) => rs.filter((x) => inR(x[c.hoto_day], r)));
  const shareOf = (test) => (rs, r) => { const h = hIn(rs, r); return h.length ? (100 * h.filter(test).length) / h.length : null; };
  const hBase = (rs, r) => hIn(rs, r).length;
  const dayOfMonth = (d) => new Date(Date.UTC(2020, 0, 1) + d * 86400000).getUTCDate();
  const payIs = (name) => (x) => label(f, "payment_lane", x[c.payment_lane]) === name;
  const pMetrics = [
    { id: "hotos", label: "HOTOs", src: "h", kind: "count", good: "up", value: (rs, r) => hIn(rs, r).length },
    { id: "late", label: "HOTOs after the 20th", src: "h", kind: "pct", good: "down", hint: "Share of the month's HOTOs on day 21 or later: these rarely install in the same month", value: shareOf((x) => dayOfMonth(x[c.hoto_day]) > 20), base: hBase },
    { id: "permit", label: "With a permit change (LC / NC / PC)", src: "h", kind: "pct", good: "down", value: shareOf((x) => c.permits != null && !["None", "—", ""].includes(label(f, "permits", x[c.permits]))), base: hBase },
    { id: "nbfc", label: "NBFC share", src: "h", kind: "pct", good: "up", rank: false, value: shareOf(payIs("NBFC")), base: hBase },
    { id: "psu", label: "PSU share", src: "h", kind: "pct", good: "up", rank: false, value: shareOf(payIs("PSU")), base: hBase },
    { id: "direct", label: "Direct share", src: "h", kind: "pct", good: "up", rank: false, value: shareOf(payIs("DIRECT")), base: hBase },
  ];
  main.append(block(7, "People: COM / SOH / ZOH / AD / AVP", `${ctx.curText} · ${ctx.curRange} · pick a level and a metric: leaderboard / laggerboard on that metric (HOTOs on the change vs the same days last month, shares on their value; people with little volume left out) · lane shares in the table only · MOP is per cluster, so not here · AD / AVP once the mapping is shared`,
    peopleBoard(pMetrics, ctx, { h: { file: f, ci: c, rows } }, { state, setState, page: "hotos" })));
}
