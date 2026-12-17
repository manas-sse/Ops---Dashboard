// HOTO -> Installation V3 (D-111): "How fast do HOTOs become installs, and where do they wait?"
//  1. Cluster table (All / BAU / Expansion): HOTOs MTD, installs MTD split by HOTO month (M0 / M1 / M2+, D-125), HOTO -> install P50 / P75 / P90,
//     not installed, crossed P90 (older than the cluster's own P90 TAT, D-134), over 90 days (Stuck at stage removed, D-136).
//  2. Trend: HOTO -> install P50 / P90 by month or week (D-134: conversion and the day view taken out).
//     1 and 2 share a filter row: State -> Cluster -> Payment mode (D-134).
//  3–5 (D-133, the Control Tower's "This month" tab): 3. installation vintage mix M0–M5+ (payment mode, MTD / entire month);
//     4. the same with State -> Cluster -> Payment mode and DISCOM work filters, and the HOTOs per month (MTD vs full month) under the
//     same filters (D-134: one block); 5. M0 / M1 / M2 MTD by state or cluster, this month vs last, or M0+M1 / M0+M1+M2 MTD (D-135)
//     (follows block 4's filters). (D-134: the DISCOM work impact table was removed.)
//  6. M0, M0+M1 and M0+M1+M2 MTD of the last 5 months, every month cut at the same day (D-135, M0 D-137; follows block 4's filters).
//  7. HOTO cohorts of the last 5 months: each HOTO month's share installed in M0 / M1 / M2+ and till date (D-137; block 4's filters).
//  8. When in the month HOTOs land (Prasanna's TAT brief): HOTOs, share of the cluster's HOTOs and share installed in the same month, by HOTO day.
//  9. Cluster x lane TAT with the network's best per lane (the brief's "art of the possible").
//  10. Cluster x stage (Pre-RTI / RTI / Post-RTI, or OMS status).  11. People.  12. Month on month (above the list, D-123).  13. Not-installed list.
//  Table 1's total row opens its lists too (D-135).
// Definitions: docs/metrics/p1-hoto-to-install.md, docs/metrics/stage-glossary.md, docs/dashboard/redesign-v3-pages-proposal.md.
import { el, dataTable, segmented, projectList } from "../ui.js";
import { label, fmtDay, monthKey, monthBounds, monthLabel, monthsBetween, shiftMonth } from "../data.js";
import { fmtInt, percentile } from "../stats.js";
import * as M from "../metrics.js";
import { momTables, block, tierTable, openList, stageMatrix, peopleBoard, blockFilters, deferred, treeDataTable, itemsOfKids } from "../layout.js";
import { lineChart, barChart, stackedBarChart, withTable } from "../charts.js";
import { p1FactList, p2FactList, p1PendingList } from "../lists.js";
import { pushModel } from "../push.js";

const SKIP = new Set(["", "—", "Not mapped"]);
const OMS_ORDER = ["Pending Onboarding", "Pending DEV Schedule", "DEV scheduled", "In 3D Design", "3D Design Approval", "3D Design & Installation guide verification",
  "Awaiting Client Design Approval", "Payment 1 Scheduled", "Payment 1 Confirmation", "EMI Dependancy System Task", "Payment 2 Scheduled", "Payment 2 Confirmation",
  "Pending PO Approval", "Pending Material Delivery Schedule", "Pending Material Delivery", "Pending Installation"];
const RTI_GROUPS = M.RTI_GROUPS;  // shared with Installations vs plan (D-132)
const SKEW = [[1, 7, "Days 1–7"], [8, 14, "8–14"], [15, 21, "15–21"], [22, 27, "22–27"], [28, 31, "28–31"]];
const MIN_LANE_N = 40;  // the brief: cells with 40+ installs carry a distribution
const pctTxt = (p) => (p == null ? "–" : `${Math.round(p)}%`);
const box = (kids) => el("div", { class: "card" }, kids);
const convTone = (p) => (p == null ? "flat" : p >= 50 ? "good" : p >= 25 ? "warn" : "bad");
// D-133: day -> month index / day of month, as lookups (the vintage blocks touch every HOTO several times; a Date per touch cost ~2 s)
const DAY_N = 8000, DAY_MI = new Int32Array(DAY_N), DAY_DOM = new Uint8Array(DAY_N);
for (let d = 0; d < DAY_N; d++) { const x = new Date(Date.UTC(2020, 0, 1) + d * 86400000); DAY_MI[d] = x.getUTCFullYear() * 12 + x.getUTCMonth(); DAY_DOM[d] = x.getUTCDate(); }
const dayMI = (d) => (d >= 0 && d < DAY_N ? DAY_MI[d] : (() => { const x = new Date(Date.UTC(2020, 0, 1) + d * 86400000); return x.getUTCFullYear() * 12 + x.getUTCMonth(); })());
const dayDOM = (d) => (d >= 0 && d < DAY_N ? DAY_DOM[d] : new Date(Date.UTC(2020, 0, 1) + d * 86400000).getUTCDate());

export function render(main, { data, state, setState, ctx }) {
  const f = data.p1, ci = f.ci, pci = f.pci, stages = f.stages, p2 = data.p2;
  const rows = M.p1Rows(data, state), p2r = M.p2Rows(data, state);
  const install = stages.find((s) => s.id === "F07") || stages.at(-1);
  const inR = M.inRange, last = ctx.last, R = M.stuckShort(ctx);
  const cl = (x) => label(f, "cluster", x[ci.cluster]), cl2 = (x) => label(p2, "cluster", x[p2.ci.cluster]);
  const instDay = (x) => { const d = x[ci[install.id]]; return d != null && d >= 0 ? x[ci.hoto_day] + d : null; };
  const conv = (rs, r, k) => M.mConversion(rs, r, k, (x) => x[ci.hoto_day], instDay);
  const hotoList = p1FactList(f, install.id), pendList = p1PendingList(f);
  const openHotos = (title, xs) => openList({ title, sub: `${fmtInt(xs.length)} HOTOs`, cols: hotoList.cols, rows: xs.map(hotoList.row), filename: `${title.replace(/\W+/g, "_").toLowerCase()}.csv` });
  // D-125: installs in the month (install -> commissioning facts), split by the HOTO month they came from:
  // M0 = HOTO this month, M1 = last month, M2+ = two or more months back (or no HOTO date)
  const AGE = { i0: "from M0 HOTOs", i1: "from M1 HOTOs", i2: "from M2+ HOTOs" };
  const p2l = p2FactList(p2);
  const openInst = (title, xs) => openList({ title, sub: `${fmtInt(xs.length)} installs`, cols: p2l.cols, rows: xs.map(p2l.row), noun: "installs", filename: `${title.replace(/\W+/g, "_").toLowerCase()}.csv` });
  const mI = dayMI;  // month index (year * 12 + month) of a day
  const installsBy = (r2) => {
    const inst = r2.filter((x) => inR(x[p2.ci.installed_day], ctx.cur)), i0 = [], i1 = [], i2 = [];
    for (const x of inst) { const h = x[p2.ci.hoto_day], g = h == null ? 99 : mI(x[p2.ci.installed_day]) - mI(h); (g <= 0 ? i0 : g === 1 ? i1 : i2).push(x); }
    return { inst, nI: inst.length, i0, i1, i2, nM0: i0.length, nM1: i1.length, nM2: i2.length };
  };
  const lateCols = [...pendList.cols, { key: "late", label: "Late", tip: `Past its stage's limit in days from HOTO (stuck rule: ${R}, top bar)` }];
  const lateRow = (x) => ({ ...pendList.row(x), late: push.isStuck(x) ? `Late (past ${R})` : "Not late" });
  const openPend = (title, xs) => openList({ title, sub: `${fmtInt(xs.length)} projects · live · filter Late to see the late ones`, cols: lateCols, rows: [...xs].sort((a, b) => b[pci.days_since_hoto] - a[pci.days_since_hoto]).map(lateRow), filename: `${title.replace(/\W+/g, "_").toLowerCase()}.csv` });
  const btn = (n, onClick) => (n ? el("button", { type: "button", class: "link-btn", text: fmtInt(n), onclick: (e) => { e.stopPropagation(); onClick(); } }) : el("span", { class: "count", text: "0" }));

  // ---------------- 1 · cluster table
  const push = pushModel(data, state, ctx);  // active not-installed projects per cluster, with the stuck rule
  // clusters with HOTOs in the data, plus any cluster that only has old pending projects, so totals match the pipeline
  const clusters = [...new Set([...rows.map(cl), ...push.clusters])].filter((k) => !SKIP.has(k));
  // D-134: table 1 and graph 2 share one filter row (State -> Cluster -> Payment mode), as on # of HOTOs and Installations (D-132);
  // it narrows the HOTOs, the installs and the live pipeline alike. The blocks below keep the whole page.
  const bf = blockFilters(state, setState, "p1Top", f, rows, { title: "Table 1 + graph 2" });
  const rows1 = bf.note ? rows.filter(bf.keep) : rows, p2r1 = bf.note ? p2r.filter(bf.keepIn(p2, p2.ci)) : p2r;
  const pKeep = bf.keepIn(f, pci), pendOf = (name) => (bf.note ? push.of(name).filter(pKeep) : push.of(name));
  const clusters1 = bf.note ? [...new Set([...rows1.map(cl), ...push.clusters.filter((k) => pendOf(k).length)])].filter((k) => !SKIP.has(k)) : clusters;
  const cRow = (name) => {
    const rs = M.groupBy(rows1, cl)(name), r2 = M.groupBy(p2r1, cl2)(name);
    const hotos = rs.filter((x) => inR(x[ci.hoto_day], ctx.cur));
    const ins = installsBy(r2);  // D-125: installs this month, split by the HOTO month they came from
    const tat = M.hotoToInstall(data, r2, ctx.cur), pend = pendOf(name), old = pend.filter((x) => x[pci.days_since_hoto] > 90);
    const crossed = tat.p90 == null ? [] : pend.filter((x) => x[pci.days_since_hoto] > tat.p90);  // D-134
    return { name, hotos, nH: hotos.length, ...ins, p50: tat.p50, p75: tat.p75, p90: tat.p90, nTat: tat.count,
      pend, nP: pend.length, crossed, nC: tat.p90 == null ? null : crossed.length, old, nO: old.length };
  };
  const cRows = clusters1.map(cRow);
  const ageCell = (k) => (v, r) => { const xs = r[k] || [];
    return el("span", { class: "split-cell" }, [!xs.length ? fmtInt(xs.length) : btn(xs.length, () => openInst(`${r.name} · installs ${ctx.curText} · ${AGE[k]}`, xs)),
      el("small", { text: r.nI ? `${Math.round((100 * xs.length) / r.nI)}%` : "–" })]); };
  const dCell = (v) => (v == null ? "–" : `${Math.round(v)} d`);
  const cols = [
    { key: "name", label: "Cluster" },
    { key: "nH", label: "HOTOs MTD", num: true, fmt: (v, r) => (btn(v, () => openHotos(`${r.name} · HOTOs ${ctx.curText}`, r.hotos))) },
    { key: "nI", label: "Installs MTD", num: true, tip: "Projects installed this month (task 039B)", fmt: (v, r) => (btn(v, () => openInst(`${r.name} · installs ${ctx.curText}`, r.inst))) },
    { key: "nM0", label: "From M0 HOTOs", num: true, tip: "Installs this month whose HOTO was this month; small = share of the installs", fmt: ageCell("i0") },
    { key: "nM1", label: "From M1 HOTOs", num: true, tip: "Installs this month whose HOTO was last month", fmt: ageCell("i1") },
    { key: "nM2", label: "From M2+ HOTOs", num: true, tip: "Installs this month whose HOTO was two or more months ago (or has no HOTO date)", fmt: ageCell("i2") },
    { key: "p50", label: "HOTO → install P50", num: true, tip: "Projects installed this month: days from HOTO to installation", fmt: dCell },
    { key: "p75", label: "P75", num: true, fmt: dCell },
    { key: "p90", label: "P90", num: true, fmt: dCell },
    { key: "nP", label: "Not installed", num: true, tip: "Active projects with HOTO done, not installed (live)", fmt: (v, r) => (btn(v, () => openPend(`${r.name} · not installed`, r.pend))) },
    { key: "nC", label: "Crossed P90", num: true, tip: "Not installed, and older than this row's P90: HOTO more days ago than the P90 column (the days 9 in 10 of this month's installs took from HOTO)",
      fmt: (v, r) => (v == null ? "–" : btn(v, () => openPend(`${r.name} · not installed, older than its P90 (${Math.round(r.p90)} d)`, r.crossed))) },
    { key: "nO", label: "> 90 days", num: true, tip: "Active, HOTO more than 90 days ago, not installed", fmt: (v, r) => (btn(v, () => openPend(`${r.name} · not installed > 90 days`, r.old))) },
  ];
  const totalOf = (rs, name) => {
    const names = new Set(rs.map((r) => r.name)), sub = rows1.filter((x) => names.has(cl(x))), sub2 = p2r1.filter((x) => names.has(cl2(x)));
    const tat = M.hotoToInstall(data, sub2, ctx.cur), s = (k) => rs.reduce((a, r) => a + r[k], 0);
    const pendAll = rs.flatMap((r) => r.pend), crossed = tat.p90 == null ? [] : pendAll.filter((x) => x[pci.days_since_hoto] > tat.p90);  // against the total's own P90
    // D-135: the total row carries its lists, so its counts open them like a cluster's
    return { footer: true, name, hotos: rs.flatMap((r) => r.hotos), nH: s("nH"), ...installsBy(sub2), p50: tat.p50, p75: tat.p75, p90: tat.p90,
      pend: pendAll, nP: s("nP"), crossed, nC: tat.p90 == null ? null : crossed.length, old: rs.flatMap((r) => r.old), nO: s("nO") };
  };
  const sumParts = (t) => [el("span", {}, ["HOTOs ", el("b", { text: fmtInt(t.nH) })]), el("span", {}, ["Installs ", el("b", { text: fmtInt(t.nI) })]),
    el("span", {}, ["P50 ", el("b", { text: dCell(t.p50) })])];
  const allT = totalOf(cRows, "All clusters");
  const shareOf = (n) => (allT.nI ? `${Math.round((100 * n) / allT.nI)}%` : "–");
  main.append(block(1, "HOTO → installation by cluster", `${ctx.curText} · ${ctx.curRange} · installs this month split by the month of their HOTO · TAT of projects installed this month · pipeline live (active) · cohort conversion (M0 / M1 / M2+ of each HOTO month) is in block 7 and on # of HOTOs · click a count for its projects${bf.note}`,
    bf.node,
    el("div", { class: "count", style: { margin: "0 0 8px" }, text: `All clusters: ${fmtInt(allT.nH)} HOTOs · ${fmtInt(allT.nI)} installs: ${fmtInt(allT.nM0)} from M0 HOTOs (${shareOf(allT.nM0)}), ${fmtInt(allT.nM1)} from M1 (${shareOf(allT.nM1)}), ${fmtInt(allT.nM2)} from M2+ (${shareOf(allT.nM2)}) · HOTO → install P50 ${dCell(allT.p50)} · ${fmtInt(allT.nP)} not installed: ${allT.nC == null ? "" : `${fmtInt(allT.nC)} crossed P90 (${dCell(allT.p90)}), `}${fmtInt(allT.nO)} over 90 days` }),
    tierTable({ rows: cRows, cols, totalOf, sumParts, tier: state.tier, onTier: (v) => setState({ tier: v }), sortKey: "nH", sortDir: -1 })));

  // ---------------- 2 · trend: HOTO -> install TAT (D-134: TAT only, by month or week; follows the filter row of table 1)
  const grain = state.p1Grain === "wow" ? "wow" : "mom";
  const tLabels = [], tP50 = [], tP90 = [];
  const tatPoint = (lbl, r) => { const t = M.hotoToInstall(data, p2r1, r); tLabels.push(lbl); tP50.push(t.count >= 20 ? t.p50 : null); tP90.push(t.count >= 20 ? t.p90 : null); };
  if (grain === "wow") for (let w = 11; w >= 0; w--) { const b = last - 7 * w, a = b - 6; tatPoint(`${fmtDay(a).slice(0, 6)}–${fmtDay(b).slice(0, 6)}`, [a, b]); }
  else for (const k of monthsBetween(data.meta.windows.YTD[0], last)) { const [a, b] = monthBounds(k); tatPoint(monthLabel(k) + (b > last ? " (MTD)" : ""), [a, Math.min(b, last)]); }
  const tatChart = lineChart(tLabels, [{ label: "P50", data: tP50, color: "--series-1" }, { label: "P90", data: tP90, color: "--series-2" }], { yFormat: (v) => `${v} d`, height: 290 });
  main.append(block(2, "HOTO → install TAT over time", `Projects installed in each ${grain === "wow" ? "week (last 12)" : "month (this FY)"}: days from HOTO to installation, P50 and P90 · periods with fewer than 20 installs left blank · follows the filters above table 1${bf.note}`,
    box([el("div", { class: "card-actions", style: { marginBottom: "8px", justifyContent: "flex-start", gap: "10px" } }, [
      segmented([["mom", "Month"], ["wow", "Week"]], grain, (v) => setState({ p1Grain: v }), "Grain")]), tatChart])));

  // ---------------- 3–5 · the Control Tower's "This month" views (D-133), all from the HOTO facts (one row per HOTO, with its install day):
  // installs in each of the last 5 months split by the month of their HOTO (vintage M0–M5+), each against its own HOTO cohort.
  // MTD = every month cut at the same day of month (the last complete day), the M0 cohort too; M1+ cohorts are full months.
  const VINT = ["M0", "M1", "M2", "M3", "M4", "M5+"], VCOL = ["--series-1", "--series-2", "--series-3", "--text-2", "--muted", "--muted"];  // M5+ = paler M4 (light: true)
  const PAY = [["DIRECT", "Direct", "--series-1"], ["NBFC", "NBFC", "--series-2"], ["PSU", "PSU", "--series-3"]];
  const domOf = dayDOM;
  const kIdx = (k) => { const [y, m] = k.split("-").map(Number); return y * 12 + m - 1; };
  const kOf = (n) => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
  const cutN = domOf(Math.min(monthBounds(ctx.key)[1], last));  // day of month every month is cut at (MTD)
  const vMonths = [-4, -3, -2, -1, 0].map((n) => shiftMonth(ctx.key, n));
  const payOf = (x) => label(f, "payment_lane", x[ci.payment_lane]);
  const discomOf = (x) => { const p = label(f, "permits", x[ci.permits]); return !p || p === "—" ? null : p === "None" ? "no" : "yes"; };
  const pf = (p) => (p == null ? "–" : `${Math.round(p * 10) / 10}%`);
  const vintage = (rs, mtd) => {
    const first = kIdx(vMonths[0]);
    const win = vMonths.map((k) => { const [a, b] = monthBounds(k); return [a, Math.min(b, last, mtd ? a + cutN - 1 : b)]; });  // installs counted in these days
    const full = new Map(), part = new Map(), hit = vMonths.map(() => VINT.map(() => []));
    let minM = Infinity;
    for (const x of rs) {
      const h = x[ci.hoto_day]; if (h == null || h > last) continue;
      const hm = mI(h); if (hm < minM) minM = hm;
      full.set(hm, (full.get(hm) || 0) + 1);
      if (domOf(h) <= cutN) part.set(hm, (part.get(hm) || 0) + 1);
      const i = instDay(x); if (i == null || i < h) continue;
      const j = mI(i) - first; if (j < 0 || j > 4 || i < win[j][0] || i > win[j][1]) continue;
      hit[j][Math.min(5, mI(i) - hm)].push(x);
    }
    return vMonths.map((k, j) => {
      const im = first + j;
      const base = [0, 1, 2, 3, 4].map((v) => (v === 0 && mtd ? part.get(im) : full.get(im - v)) || 0);
      let b5 = 0; for (const [hm, n] of full) if (hm <= im - 5) b5 += n;
      base.push(b5);
      const n = hit[j].map((xs) => xs.length);
      return { key: k, installs: n.reduce((a, b) => a + b, 0), n, base, hit: hit[j], minM, pct: n.map((c, v) => (base[v] ? (100 * c) / base[v] : null)) };
    });
  };
  // D-135: cumulative conversion of one HOTO month at the cut day of each of the 5 months. Row month R: M0+M1 = R−1's HOTOs installed in
  // R−1 or in days 1–N of R; M0+M1+M2 = R−2's HOTOs installed in R−2, R−1 or days 1–N of R; base = that HOTO month (whole month).
  const cumul = (rs) => {
    const first = kIdx(vMonths[0]);
    const out = vMonths.map((k) => ({ key: k, c: [{ base: 0, hit: [] }, { base: 0, hit: [] }, { base: 0, hit: [] }] }));
    for (const x of rs) {
      const h = x[ci.hoto_day]; if (h == null || h > last) continue;
      const hm = mI(h), i = instDay(x), ok = i != null && i >= h && i <= last;
      // D-137: M0 MTD = the month's HOTOs of days 1–N installed by day N (as the vintage view's MTD M0)
      const j0 = hm - first;
      if (j0 >= 0 && j0 <= 4 && domOf(h) <= cutN) { const o = out[j0].c[0]; o.base += 1; if (ok && mI(i) === hm && domOf(i) <= cutN) o.hit.push(x); }
      for (const kk of [1, 2]) {
        const j = hm + kk - first; if (j < 0 || j > 4) continue;
        const o = out[j].c[kk]; o.base += 1;
        if (ok) { const im = mI(i); if (im < hm + kk || (im === hm + kk && domOf(i) <= cutN)) o.hit.push(x); }
      }
    }
    for (const o of out) for (const kk of [0, 1, 2]) { const c = o.c[kk]; c.n = c.hit.length; c.pct = c.base ? (100 * c.n) / c.base : null; }
    return out;
  };
  const CUM = ["M0", "M0+M1", "M0+M1+M2"], pf1 = (p) => (p == null ? "–" : `${p.toFixed(1)}%`);  // one decimal always
  const cumTxt = (key, kk) => { if (!kk) return `${monthLabel(key)} HOTOs of days 1–${cutN} installed by day ${cutN}`;
    const c0 = shiftMonth(key, -kk), mids = Array.from({ length: kk }, (_, t) => monthLabel(shiftMonth(c0, t)));
    return `${monthLabel(c0)} HOTOs installed in ${mids.join(", ")} or on days 1–${cutN} of ${monthLabel(key)}`; };
  const vTip = (r, v) => `${VINT[v]}: ${pf(r.pct[v])} (${fmtInt(r.n[v])} of ${fmtInt(r.base[v])} HOTOs${v === 5 && r.minM !== Infinity ? `, ${monthLabel(kOf(r.minM))} – ${monthLabel(kOf(kIdx(r.key) - 5))}` : ""})`;
  const vintageChart = (res, scope) => {
    const chart = barChart(res.map((r) => `${monthLabel(r.key)} (${fmtInt(r.installs)})`),
      VINT.map((nm, v) => ({ label: nm, color: VCOL[v], light: v === 5, data: res.map((r) => (r.pct[v] == null ? null : Math.round(r.pct[v] * 10) / 10)) })),
      { yFormat: (v) => `${v}%`, height: 320, tip: (v, j) => vTip(res[j], v),
        values: (v, j) => { const p = res[j].pct[v]; return p != null && p >= 0.5 ? pf(p) : null; },
        onBar: (v, j) => { const r = res[j]; if (r.hit[v].length) openHotos(`${monthLabel(r.key)} installs from ${VINT[v]} HOTOs${scope}`, r.hit[v]); } });
    const tCols = [{ key: "month", label: "Month" }, { key: "installs", label: "Installs", num: true, fmt: fmtInt },
      ...VINT.map((nm, v) => ({ key: `v${v}`, label: nm, num: true, fmt: (p, o) => el("span", { class: "split-cell", "data-tip": vTip(o.r, v) }, [pf(p), el("small", { text: `${fmtInt(o.r.n[v])} / ${fmtInt(o.r.base[v])}` })]) }))];
    const tRows = res.map((r) => { const o = { month: monthLabel(r.key), installs: r.installs, r }; VINT.forEach((nm, v) => { o[`v${v}`] = r.pct[v]; }); return o; }).reverse();
    return withTable(chart, tCols, tRows);
  };
  const actions = (kids) => el("div", { class: "card-actions", style: { marginBottom: "8px", justifyContent: "flex-start", gap: "10px", flexWrap: "wrap" } }, kids);
  const viewSeg = (v, key) => segmented([["mtd", "MTD"], ["full", "Entire month"]], v, (x) => setState({ [key]: x }), "View");
  const m5Txt = (res) => `M5+ = all HOTOs five or more months back${res[0] && res[0].minM !== Infinity ? ` (the data starts ${monthLabel(kOf(res[0].minM))})` : ""}`;
  const viewNote = (v, res) => (v === "mtd"
    ? `MTD vs MTD: every month is cut at day ${cutN} on both sides (installs and the M0 HOTOs), so the months compare like for like; M1+ cohorts are full months · ${m5Txt(res)}`
    : `Entire month: installs in the whole month (${monthLabel(ctx.key)} up to ${fmtDay(Math.min(monthBounds(ctx.key)[1], last))}); the M0 cohort is the whole month's HOTOs · ${m5Txt(res)}`);

  // 3 · installation vintage mix (payment mode + view only). Blocks 3–10 draw their chart / table just after the top of the page shows.
  const vPay = PAY.some(([p]) => p === state.vinPay) ? state.vinPay : "all", vView = state.vinView === "full" ? "full" : "mtd";
  main.append(block(3, "Installation vintage mix (M0–M5+)", `Data through day ${cutN} of ${monthLabel(ctx.key)} · each bar = installs in the month from one HOTO month ÷ that month's HOTOs, so the bars of a month don't add to 100% · brackets = installs in the month · click a bar for its projects`,
    deferred("p1vin3", () => {
      const res3 = vintage(vPay === "all" ? rows : rows.filter((x) => payOf(x) === vPay), vView === "mtd");
      const vt3 = vintageChart(res3, vPay === "all" ? "" : ` · ${vPay}`);
      return box([actions([segmented([["all", "Overall"], ...PAY.map(([p, t]) => [p, t])], vPay, (v) => setState({ vinPay: v }), "Payment mode"), viewSeg(vView, "vinView"), vt3.button]),
        el("div", { class: "count", style: { margin: "0 0 8px" }, text: viewNote(vView, res3) }), vt3.node]);
    })));

  // 4 · same view, filterable: State -> Cluster -> Payment mode, DISCOM work, view
  const bfV = blockFilters(state, setState, "p1Vintage", f, rows, { title: "Filters" });
  const vDis = ["yes", "no"].includes(state.vinDiscom) ? state.vinDiscom : "all", vView4 = state.vinView4 === "full" ? "full" : "mtd";
  const DIS_TXT = { all: "all", yes: "needs NC / PC / LC", no: "none" };
  const rows4a = bfV.note ? rows.filter(bfV.keep) : rows;  // before the DISCOM pick
  const rows4 = vDis === "all" ? rows4a : rows4a.filter((x) => discomOf(x) === vDis);
  const scope4 = `${bfV.note}${vDis === "all" ? "" : ` · DISCOM work: ${DIS_TXT[vDis]}`}`;
  const mtdTxt = `days 1–${cutN}`;
  main.append(block(4, "Same view, filterable", `By state, cluster, payment mode and DISCOM work (LC / NC / PC on the project): the vintage mix, then the HOTOs behind it · blocks 5–7 follow these filters too${scope4}`,
    box([bfV.node, deferred("p1vin4", () => {
      const res4 = vintage(rows4, vView4 === "mtd"), r4 = res4[4], vt4 = vintageChart(res4, scope4);
      return el("div", {}, [actions([segmented([["all", "All"], ["yes", "Needs NC / PC / LC"], ["no", "No DISCOM work"]], vDis, (v) => setState({ vinDiscom: v }), "DISCOM work"), viewSeg(vView4, "vinView4"), vt4.button]),
        vt4.node,
        el("div", { class: "count", style: { margin: "8px 0 0" }, text: `${bfV.note ? bfV.note.replace(/^ · /, "") : "All states, all clusters, all payment modes"} · DISCOM work: ${DIS_TXT[vDis]} · latest month M0 cohort: ${fmtInt(r4.base[0])} HOTOs, ${fmtInt(r4.n[0])} installed` })]);
    })]),
    // D-134: the HOTOs per month sit in the same block, under the same filters (was block 5)
    el("div", { class: "card" }, [el("div", { class: "card-head" }, [el("div", {}, [el("h3", { text: "HOTOs per month: MTD and full month" }),
      el("div", { class: "card-sub", text: `The cohorts behind the rates above, same filters · left bar (solid) = ${mtdTxt} (MTD, the base of a month's M0), right bar (paler) = the full month (the base of M1+ in later months) · hover a segment for the count, click for the HOTOs` })])]),
    deferred("p1vin5", () => {
      const first5 = kIdx(vMonths[0]);
      const hm5 = vMonths.map((k) => ({ key: k, mtd: Object.fromEntries(PAY.map(([p]) => [p, []])), full: Object.fromEntries(PAY.map(([p]) => [p, []])), other: 0 }));
      for (const x of rows4) {
        const h = x[ci.hoto_day]; if (h == null || h > last) continue;
        const j = mI(h) - first5; if (j < 0 || j > 4) continue;
        const o = hm5[j], p = payOf(x); if (!o.full[p]) { o.other += 1; continue; }
        o.full[p].push(x); if (domOf(h) <= cutN) o.mtd[p].push(x);
      }
      const sumOf = (o, st) => PAY.reduce((a, [p]) => a + o[st][p].length, 0);
      const s5 = [...PAY.map(([p, t, c]) => ({ label: t, color: c, stack: "mtd", p, data: hm5.map((o) => o.mtd[p].length) })),
        ...PAY.map(([p, t, c]) => ({ label: `${t} · full month`, color: c, stack: "full", p, light: true, legend: false, data: hm5.map((o) => o.full[p].length) }))];
      const hotoChart = stackedBarChart(vMonths.map((k) => monthLabel(k)), s5, { yFormat: (v) => fmtInt(v), height: 300,
        top: (st, j) => fmtInt(sumOf(hm5[j], st)),
        tip: (di, j) => `${s5[di].stack === "mtd" ? `MTD (${mtdTxt})` : "Full month"} · ${PAY[di % 3][1]}: ${fmtInt(s5[di].data[j])}`,
        onBar: (di, j) => { const sr = s5[di], xs = hm5[j][sr.stack][sr.p]; if (xs.length) openHotos(`${monthLabel(hm5[j].key)} HOTOs · ${sr.stack === "mtd" ? mtdTxt : "full month"} · ${PAY[di % 3][1]}${bfV.note}`, xs); } });
      const hCols = [{ key: "month", label: "Month" }, { key: "m", label: `MTD (${mtdTxt})`, num: true, fmt: fmtInt }, ...PAY.map(([p, t]) => ({ key: `m_${p}`, label: t, num: true, fmt: fmtInt })),
        { key: "fl", label: "Full month", num: true, fmt: fmtInt }, ...PAY.map(([p, t]) => ({ key: `f_${p}`, label: `${t} `, num: true, fmt: fmtInt }))];
      const hRows = hm5.map((o) => { const r = { month: monthLabel(o.key), m: sumOf(o, "mtd"), fl: sumOf(o, "full") }; for (const [p] of PAY) { r[`m_${p}`] = o.mtd[p].length; r[`f_${p}`] = o.full[p].length; } return r; }).reverse();
      const ht = withTable(hotoChart, hCols, hRows);
      return el("div", {}, [actions([ht.button]), ht.node]);
    })])));

  // 5 · M0 / M1 / M2 MTD conversion by state or cluster: this month vs last month (the Control Tower's "lagging metrics")
  const lagBy = "cluster", lagWord = "Cluster";  // D-145: cluster rows under their state (State / Cluster switch in the table)
  const lagView = state.vinLagView === "cum" ? "cum" : "single";  // D-135: M0 / M1 / M2, or M0+M1 / M0+M1+M2 (cumulative)
  const lagKey = (x) => label(f, lagBy, x[ci[lagBy]]);
  const lagRow = (name, rs) => {
    const r = vintage(rs, true), cur = r[4], prev = r[3], o = { name, cur, prev };
    for (const v of [0, 1, 2]) {
      o[`c${v}`] = cur.base[v] >= 5 ? cur.pct[v] : null; o[`p${v}`] = prev.base[v] >= 5 ? prev.pct[v] : null;
      o[`d${v}`] = o[`c${v}`] != null && o[`p${v}`] != null ? o[`c${v}`] - o[`p${v}`] : null;
    }
    return o;
  };
  const lagRowCum = (name, rs) => {  // D-135
    const r = cumul(rs), cur = r[4], prev = r[3], o = { name, cur, prev };
    for (const kk of [1, 2]) {
      const a = cur.c[kk], b = prev.c[kk];
      o[`c${kk}`] = a.base >= 5 ? a.pct : null; o[`p${kk}`] = b.base >= 5 ? b.pct : null;
      o[`d${kk}`] = o[`c${kk}`] != null && o[`p${kk}`] != null ? o[`c${kk}`] - o[`p${kk}`] : null;
    }
    return o;
  };
  const cumPct = (kk, which) => (p, o) => { const c = o[which].c[kk];
    return p == null ? el("span", { class: "count", text: c.base ? `n ${c.base}` : "–" }) : el("span", { "data-tip": `${cumTxt(o[which].key, kk)}: ${fmtInt(c.n)} of ${fmtInt(c.base)}` }, pf1(p)); };
  const lagPct = (v, which) => (p, o) => { const r = o[which]; return p == null ? el("span", { class: "count", text: r.base[v] ? `n ${r.base[v]}` : "–" }) : el("span", { "data-tip": vTip(r, v) }, pf(p)); };
  const lagD = (d) => (d == null ? "–" : Math.abs(d) < 0.05 ? el("span", { class: "count", text: "0.0 pp" }) : el("span", { class: `delta ${d > 0 ? "good" : "bad"}`, text: `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(1)} pp` }));
  const mThis = monthLabel(vMonths[4]), mPrev = monthLabel(vMonths[3]);
  const lagCols = [{ key: "name", label: lagWord }, ...[0, 1, 2].flatMap((v) => [
    { key: `c${v}`, label: `M${v} ${mThis}`, num: true, tip: `M${v} MTD: ${["this month's HOTOs installed in", "last month's HOTOs installed in", "HOTOs of two months back installed in"][v]} days 1–${cutN} of ${mThis}`, fmt: lagPct(v, "cur") },
    { key: `p${v}`, label: `M${v} ${mPrev}`, num: true, tip: `The same, one month earlier (days 1–${cutN} of ${mPrev})`, fmt: lagPct(v, "prev") },
    { key: `d${v}`, label: `M${v} Δ`, num: true, tip: "Change in points, this month vs last month", fmt: lagD }])];
  const cumCols = [{ key: "name", label: lagWord }, ...[1, 2].flatMap((kk) => [
    { key: `c${kk}`, label: `${CUM[kk]} ${mThis}`, num: true, tip: `${CUM[kk]} MTD: ${cumTxt(vMonths[4], kk)}, ÷ all ${monthLabel(shiftMonth(vMonths[4], -kk))} HOTOs`, fmt: cumPct(kk, "cur") },
    { key: `p${kk}`, label: `${CUM[kk]} ${mPrev}`, num: true, tip: `The same, one month earlier: ${cumTxt(vMonths[3], kk)}`, fmt: cumPct(kk, "prev") },
    { key: `d${kk}`, label: `${CUM[kk]} Δ`, num: true, tip: "Change in points, this month vs last month", fmt: lagD }])];
  const lagTitle = lagView === "cum" ? "M0+M1 and M0+M1+M2 MTD conversion by state and cluster" : "M0 / M1 / M2 MTD conversion by state and cluster";
  const lagSub = lagView === "cum"
    ? `${mThis} vs ${mPrev}, both through day ${cutN} · M0+M1 = last month's HOTOs installed in their own month or in days 1–${cutN} ÷ those HOTOs; M0+M1+M2 = the HOTOs of two months back installed by day ${cutN} ÷ those HOTOs`
    : `${mThis} vs ${mPrev}, both through day ${cutN} · M0 = HOTOs of the month installed in the same days; M1 = last month's HOTOs installed in days 1–${cutN}; M2 = two months back`;
  main.append(block(5, lagTitle, `${lagSub} · cohorts under 5 HOTOs show their size (n) · same filters as block 4${scope4}`,
    box([actions([segmented([["single", "M0 / M1 / M2"], ["cum", "M0+M1 / M0+M1+M2"]], lagView, (v) => setState({ vinLagView: v }), "View")]),
      deferred("p1lag", () => {
        const lagNames = [...new Set(rows4.map(lagKey))].filter((k) => !SKIP.has(k)).sort((a, b) => a.localeCompare(b));
        const rowFn = lagView === "cum" ? lagRowCum : lagRow;
        const lagRows = lagNames.map((n) => rowFn(n, M.groupBy(rows4, lagKey)(n)));
        const lagTot = { ...rowFn("All clusters", rows4), footer: true };
        return treeDataTable("p1lag", (s, kids) => rowFn(s, itemsOfKids(kids, rows4, lagKey)))(lagView === "cum" ? cumCols : lagCols, lagRows, { sortKey: "name", sortDir: 1, maxHeight: 520, footer: lagTot });
      })])));

  // ---------------- 6 · M0, M0+M1 and M0+M1+M2 MTD of the last 5 months (D-135, M0 D-137), every month cut at the same day; follows block 4's filters
  main.append(block(6, "M0, M0+M1 and M0+M1+M2 MTD: last 5 months", `Every month cut at day ${cutN} · M0 MTD = the month's HOTOs of days 1–${cutN} installed by day ${cutN} ÷ those HOTOs · M0+M1 MTD = (last month's HOTOs installed in that month + in days 1–${cutN} of this month) ÷ last month's HOTOs · M0+M1+M2 MTD = (the HOTOs of two months back installed in that month, the next month and days 1–${cutN} of this month) ÷ those HOTOs · click a rate for the installed projects · same filters as block 4${scope4}`,
    box([deferred("p1cum", () => {
      const res = cumul(rows4);
      const cCell = (kk) => (p, o) => {
        const c = o.r.c[kk]; if (!c.base) return "–";
        const tip = `${cumTxt(o.r.key, kk)}: ${fmtInt(c.n)} of ${fmtInt(c.base)} HOTOs`;
        return el("span", { class: "split-cell", "data-tip": tip }, [c.n ? el("button", { type: "button", class: "link-btn", text: pf1(p), onclick: (e) => { e.stopPropagation(); openHotos(`${cumTxt(o.r.key, kk)}${scope4}`, c.hit); } }) : pf1(p),
          el("small", { text: `${fmtInt(c.n)} / ${fmtInt(c.base)}` })]);
      };
      const cumT = [{ key: "month", label: "Month" },
        { key: "k0", label: "M0 MTD", num: true, tip: `The month's HOTOs of days 1–${cutN} installed by day ${cutN} ÷ those HOTOs (D-137)`, fmt: cCell(0) },
        { key: "k1", label: "M0+M1 MTD", num: true, tip: `Last month's HOTOs installed in that month or in days 1–${cutN} of this one ÷ last month's HOTOs`, fmt: cCell(1) },
        { key: "k2", label: "M0+M1+M2 MTD", num: true, tip: `The HOTOs of two months back installed in that month, the next one or days 1–${cutN} of this one ÷ those HOTOs`, fmt: cCell(2) }];
      const rowsT = res.map((r) => ({ month: monthLabel(r.key), k0: r.c[0].pct, k1: r.c[1].pct, k2: r.c[2].pct, r })).reverse();
      return dataTable(cumT, rowsT, { maxHeight: 360 });
    })])));

  // ---------------- 7 · HOTO cohorts of the last 5 months (D-137, Yash's sketch): one row per HOTO month, the share of its HOTOs installed in
  // the same month (M0), the next (M1), two or more months later (M2+) and till date (= M0 + M1 + M2+). Installs count up to the last
  // complete day of the month picked at the top; a column whose month has not come yet shows "–". Follows block 4's filters.
  const cohEnd = Math.min(monthBounds(ctx.key)[1], last);
  main.append(block(7, "HOTO cohorts: last 5 months", `Rows = HOTO month · M0 = share of the month's HOTOs installed in the same month, M1 = in the next month, M2+ = two or more months later, till date = installed by ${fmtDay(cohEnd)} (M0 + M1 + M2+) · ${monthLabel(ctx.key)} counts up to ${fmtDay(cohEnd)} · click a count or rate for its projects · same filters as block 4${scope4}`,
    box([deferred("p1coh", () => {
      const first = kIdx(vMonths[0]), curI = first + 4;
      const res = vMonths.map((k) => ({ key: k, hotos: [], g: [[], [], []], all: [] }));
      for (const x of rows4) {
        const h = x[ci.hoto_day]; if (h == null || h > cohEnd) continue;
        const j = mI(h) - first; if (j < 0 || j > 4) continue;
        const o = res[j]; o.hotos.push(x);
        const i = instDay(x); if (i == null || i < h || i > cohEnd) continue;
        o.g[Math.min(2, mI(i) - mI(h))].push(x); o.all.push(x);
      }
      const gTxt = (k, g) => (g === 0 ? `installed in ${monthLabel(k)}` : g === 1 ? `installed in ${monthLabel(shiftMonth(k, 1))}` : `installed from ${monthLabel(shiftMonth(k, 2))} on`);
      const rateCell = (xs, base, what) => {
        if (!base) return "–";
        const p = (100 * xs.length) / base;
        return el("span", { class: "split-cell", "data-tip": `${what}: ${fmtInt(xs.length)} of ${fmtInt(base)} HOTOs` }, [
          xs.length ? el("button", { type: "button", class: "link-btn", text: pf1(p), onclick: (e) => { e.stopPropagation(); openHotos(`${what}${scope4}`, xs); } }) : pf1(p),
          el("small", { text: `${fmtInt(xs.length)} / ${fmtInt(base)}` })]);
      };
      const upTo = (k, g) => (kIdx(k) + g >= curI ? ` (up to ${fmtDay(cohEnd)})` : "");
      const gCell = (g) => (v, o) => (kIdx(o.r.key) + g > curI ? el("span", { class: "count", text: "–" })
        : rateCell(o.r.g[g], o.r.hotos.length, `${monthLabel(o.r.key)} HOTOs ${gTxt(o.r.key, g)}${upTo(o.r.key, g)}`));
      const cohT = [{ key: "month", label: "HOTO month" },
        { key: "n", label: "HOTOs", num: true, fmt: (v, o) => btn(v, () => openHotos(`${monthLabel(o.r.key)} HOTOs${scope4}`, o.r.hotos)) },
        { key: "g0", label: "M0", num: true, tip: "Installed in the HOTO month", fmt: gCell(0) },
        { key: "g1", label: "M1", num: true, tip: "Installed in the month after the HOTO month", fmt: gCell(1) },
        { key: "g2", label: "M2+", num: true, tip: "Installed two or more months after the HOTO month", fmt: gCell(2) },
        { key: "td", label: "Till date", num: true, tip: `Installed by ${fmtDay(cohEnd)}: M0 + M1 + M2+`, fmt: (v, o) => rateCell(o.r.all, o.r.hotos.length, `${monthLabel(o.r.key)} HOTOs installed by ${fmtDay(cohEnd)}`) }];
      const cohRows = res.map((r) => ({ month: monthLabel(r.key), n: r.hotos.length, g0: r.g[0].length, g1: r.g[1].length, g2: r.g[2].length, td: r.all.length, r }));
      return dataTable(cohT, cohRows, { maxHeight: 360 });
    })])));

  // ---------------- 8 · when in the month HOTOs land (last 3 full months of HOTOs): volume, share, same-month conversion (D-134)
  const skewMonths = [shiftMonth(ctx.key, -3), shiftMonth(ctx.key, -2), shiftMonth(ctx.key, -1)];
  main.append(block(8, "When in the month HOTOs land", `HOTOs of ${monthLabel(skewMonths[0])} – ${monthLabel(skewMonths[2])} · for each part of the month: HOTOs that landed (small = share of the cluster's HOTOs) and the share of them installed in the same month (M0) · a HOTO after the 27th almost never makes M0 · clusters with 30+ HOTOs · click a count for the HOTOs, a rate for the ones not installed`,
    deferred("p1skew", () => {
    const skFrom = monthBounds(skewMonths[0])[0], skTo = monthBounds(skewMonths[2])[1];
    const dom = dayDOM;
    const skewCells = (rs) => SKEW.map(([a, b]) => {
      const xs = rs.filter((x) => { const h = x[ci.hoto_day]; if (h == null || h < skFrom || h > skTo) return false; const dd = dom(h); return dd >= a && dd <= b; });
      const hit = xs.filter((x) => { const i = instDay(x); return i != null && monthKey(i) === monthKey(x[ci.hoto_day]); });
      const hs = new Set(hit); return { xs, n: xs.length, hit: hit.length, p: xs.length ? (100 * hit.length) / xs.length : null, miss: xs.filter((x) => !hs.has(x)) };
    });
    const lateShare = (rs) => { const xs = rs.filter((x) => inR(x[ci.hoto_day], [skFrom, skTo])); return xs.length ? (100 * xs.filter((x) => dom(x[ci.hoto_day]) >= 22).length) / xs.length : null; };
    const lateNow = (rs) => {  // only once day 22 has passed, else every month reads 0%
      if (dom(ctx.cur[1]) < 22 && ctx.live) return null;
      const xs = rs.filter((x) => inR(x[ci.hoto_day], ctx.cur)); return xs.length ? (100 * xs.filter((x) => dom(x[ci.hoto_day]) >= 22).length) / xs.length : null; };
    const skRows = clusters.map((name) => { const rs = M.groupBy(rows, cl)(name); return { name, cells: skewCells(rs), n: rs.filter((x) => inR(x[ci.hoto_day], [skFrom, skTo])).length, late: lateShare(rs), lateNow: lateNow(rs) }; }).filter((r) => r.n >= 30);
    const skTot = { footer: true, name: "All clusters", cells: skewCells(rows), n: rows.filter((x) => inR(x[ci.hoto_day], [skFrom, skTo])).length, late: lateShare(rows), lateNow: lateNow(rows) };
    const skCell = (i) => (v, r) => { const c = r.cells[i]; if (!c.n || c.n < 10) return el("span", { class: "count", text: "·" });
      return el("span", { class: `pill ${convTone(c.p)}`, "data-tip": `${r.name} · HOTO on ${SKEW[i][2].replace("Days ", "days ")}: ${c.hit} of ${c.n} installed in the same month\nClick for the ${c.n - c.hit} that weren't`, role: r.footer ? null : "button",
        onclick: r.footer ? null : (e) => { e.stopPropagation(); openHotos(`${r.name} · HOTO ${SKEW[i][2]} · not installed in the same month`, c.miss); } }, pctTxt(c.p)); };
    const skVol = (i) => (v, r) => { const c = r.cells[i]; if (!c.n) return el("span", { class: "count", text: "·" });
      return el("span", { class: "split-cell", "data-tip": `${r.name} · HOTO on ${SKEW[i][2].replace("Days ", "days ")}: ${fmtInt(c.n)} of ${fmtInt(r.n)} HOTOs (${pctTxt(r.n ? (100 * c.n) / r.n : null)})` }, [
        r.footer ? fmtInt(c.n) : btn(c.n, () => openHotos(`${r.name} · HOTO ${SKEW[i][2]}`, c.xs)), el("small", { text: pctTxt(r.n ? (100 * c.n) / r.n : null) })]); };
    const skAll = [skTot, ...skRows];
    skAll.forEach((r) => SKEW.forEach((_, i) => { r[`s${i}`] = r.cells[i].p; r[`h${i}`] = r.cells[i].n; }));
    const skState = (s, kids) => {  // D-145: a state row from its clusters' HOTOs
      const rs = itemsOfKids(kids, rows, cl), r = { name: s, cells: skewCells(rs), n: rs.filter((x) => inR(x[ci.hoto_day], [skFrom, skTo])).length, late: lateShare(rs), lateNow: lateNow(rs) };
      SKEW.forEach((_, i) => { r[`s${i}`] = r.cells[i].p; r[`h${i}`] = r.cells[i].n; }); return r; };
      return box(treeDataTable("p1skew", skState)([{ key: "name", label: "Cluster" }, { key: "n", label: "HOTOs", num: true, fmt: fmtInt },
      ...SKEW.flatMap(([, , lbl], i) => { const d = lbl.replace("Days ", ""); return [
        { key: `h${i}`, label: `${d} · HOTOs`, num: true, tip: `HOTOs that landed on days ${d} of their month; small = share of the cluster's HOTOs`, fmt: skVol(i) },
        { key: `s${i}`, label: `${d} · same month`, num: true, tip: `Share of those HOTOs installed in the same month (M0); click for the ones that weren't`, fmt: skCell(i) }]; }),
      { key: "late", label: "HOTOs on day 22+", num: true, tip: "Share of the cluster's HOTOs that land on day 22 or later (same 3 months)", fmt: (v) => pctTxt(v) },
      { key: "lateNow", label: `…this month`, num: true, tip: `Same share for ${ctx.curText} so far (shown once day 22 has passed)`, fmt: (v) => pctTxt(v) }], skRows, { sortKey: "late", sortDir: -1, maxHeight: 520, footer: skTot }));
    })));

  // ---------------- 9 · cluster x lane TAT with the network's best (HOTOs of the last 6 full months, installed)
  const lanes = (data.meta.lanes || []).slice();
  const from6 = ctx.cols.at(0).range[0], to6 = ctx.cols.at(-1).range[1];
  const tatOf = (x) => { const h = x[ci.hoto_day], i = instDay(x); return h != null && h >= from6 && h <= to6 && i != null && i >= h ? i - h : null; };
  const laneOf = (x) => label(f, "lane", x[ci.lane]);
  const dist = (xs) => { const t = xs.map(tatOf).filter((v) => v != null); return t.length ? { n: t.length, p10: percentile(t, 0.1), p50: percentile(t, 0.5), p90: percentile(t, 0.9) } : { n: 0 }; };
  // D-125: P10 / P50 / P90 switch (default P90); the network best follows it
  const Q = ["p10", "p50", "p90"].includes(state.p1LaneQ) ? state.p1LaneQ : "p90", QV = { p10: 0.1, p50: 0.5, p90: 0.9 }[Q], QL = Q.toUpperCase();
  main.append(block(9, "HOTO → install by cluster and lane, against the best", `HOTOs of ${monthLabel(monthKey(from6))} – ${monthLabel(monthKey(to6))} that are installed · ${QL} days, small = days slower than the network's best cluster for that lane at the same percentile (green within 3, amber within 10) · cells with ${MIN_LANE_N}+ installs · hover for all three`,
    el("div", { class: "card-actions", style: { marginBottom: "8px", justifyContent: "flex-start" } }, [segmented([["p10", "P10"], ["p50", "P50"], ["p90", "P90"]], Q, (v) => setState({ p1LaneQ: v }), "Percentile")]),
    deferred("p1lanes", () => {
    const best = {};  // network best per lane = the cluster with the lowest chosen percentile among cells with 40+ installs (all clusters, no filters)
    const allFacts = f.facts, allCl = (x) => label(f, "cluster", x[ci.cluster]);
    const byLane = new Map();  // lane -> cluster -> TATs, one pass over all HOTOs
    for (const x of allFacts) { const t = tatOf(x); if (t == null) continue; const ln = laneOf(x), k = allCl(x); let m = byLane.get(ln); if (!m) byLane.set(ln, (m = new Map())); let a = m.get(k); if (!a) m.set(k, (a = [])); a.push(t); }
    for (const ln of lanes) {
      const by = byLane.get(ln) || new Map();
      let b = null; for (const [k, t] of by) { if (t.length < MIN_LANE_N || SKIP.has(k)) continue; const p = percentile(t, QV); if (!b || p < b.v) b = { name: k, v: p, n: t.length }; }
      best[ln] = b;
    }
    const lRows = clusters.map((name) => { const rs = M.groupBy(rows, cl)(name), r = { name, n: 0 }; for (const ln of lanes) { const d = dist(rs.filter((x) => laneOf(x) === ln)); r[ln] = d; r.n += d.n; } return r; }).filter((r) => r.n >= MIN_LANE_N);
    const lCell = (ln) => (d, r) => {
      if (!d || d.n < MIN_LANE_N) return el("span", { class: "count", text: d && d.n ? `n ${d.n}` : "·" });
      const b = best[ln], gap = b ? d[Q] - b.v : null, t = gap == null ? "flat" : gap <= 3 ? "good" : gap <= 10 ? "warn" : "bad";
      return el("span", { class: "split-cell", "data-tip": `${r.name} · ${ln}: P10 ${Math.round(d.p10)} · P50 ${Math.round(d.p50)} · P90 ${Math.round(d.p90)} days (${d.n} installs)${b ? `\nNetwork best ${QL}: ${b.name} ${Math.round(b.v)} days` : ""}` }, [
        `${Math.round(d[Q])} d`, gap != null ? el("small", { class: `t-${t}`, text: gap <= 0.5 ? "best" : `+${Math.round(gap)}` }) : null]);
    };
    const bestRow = { footer: true, name: `Network best (${QL})` }; for (const ln of lanes) bestRow[ln] = best[ln];
    const bestCell = (ln) => (d, r) => (r.footer ? (best[ln] ? el("span", { class: "split-cell" }, [`${Math.round(best[ln].v)} d`, el("small", { text: best[ln].name })]) : "–") : lCell(ln)(d, r));
    const lState = (s, kids) => { const rs = itemsOfKids(kids, rows, cl), r = { name: s, n: 0 }; for (const ln of lanes) { const d = dist(rs.filter((x) => laneOf(x) === ln)); r[ln] = d; r.n += d.n; } return r; };  // D-145
      return box(treeDataTable("p1lanes", lState)([{ key: "name", label: "Cluster" }, { key: "n", label: "Installs", num: true, fmt: fmtInt }, ...lanes.map((ln) => ({ key: ln, label: ln, num: true, fmt: bestCell(ln) }))],
      lRows, { sortKey: "n", sortDir: -1, maxHeight: 560, footer: bestRow }));
    })));

  // ---------------- 10 · cluster x stage (Pre-RTI / RTI / Post-RTI, or OMS status)
  const holdOn = !!state.stageHold, view = state.p1StageView === "oms" ? "oms" : "ours";
  const pendSm = M.p1Pending(data, { ...state, hideCancelled: false }).filter((x) => { const s = label(f, "state", x[pci.state]); return s === "active" || (holdOn && s === "on-hold"); });
  const yard = M.stageP90s(data, ctx);
  const stageOf = (x) => label(f, "next_stage", x[pci.next_stage]);
  const late = push.isStuck;  // the top bar's stuck rule
  const omsOf = (x) => { const v = label(f, "status", x[pci.status]); return v && v !== "—" ? v : "No status"; };
  main.append(block(10, "Where HOTOs wait: cluster × stage", `${fmtInt(pendSm.length)} with HOTO done, not installed (${holdOn ? "active + on-hold" : "active"}) · live · late = past the stage's limit (${R})`,
    el("div", { class: "card-actions", style: { marginBottom: "10px", justifyContent: "flex-start", gap: "10px" } }, [
      segmented([["ours", "Our stages"], ["oms", "OMS status"]], view, (v) => setState({ p1StageView: v }), "Stage view"),
      segmented([["active", "Active"], ["hold", "Active + on-hold"]], holdOn ? "hold" : "active", (v) => setState({ stageHold: v === "hold" }), "Projects")]),
    deferred("p1stage", () => box(stageMatrix({ items: pendSm, groupOf: (x) => label(f, "cluster", x[pci.cluster]), late, onCell: (xs, title) => openPend(title, xs), lateWord: `past ${R}`,
      stageOf: view === "oms" ? omsOf : stageOf, order: view === "oms" ? OMS_ORDER : stages.map((s) => s.name),
      colGroups: view === "oms" ? null : RTI_GROUPS, colLabel: (s) => s.replace(" (P1 collected / RFD)", "") })))));

  // ---------------- 13 · not-installed list (shown below the month on month)
  const pipe = M.p1Pending(data, state);
  const listBlock = block(13, "Not installed: project list", `${fmtInt(pipe.length)} projects · live · oldest HOTO first${state.hideCancelled ? " · active only" : " · active, on-hold and seeking cancellation"}`,
    box(projectList(lateCols, [...pipe].sort((a, b) => b[pci.days_since_hoto] - a[pci.days_since_hoto]).map(lateRow), { searchKeys: pendList.cols.filter((x) => !x.num).map((x) => x.key), sortKey: "days", sortDir: -1, filename: "hoto_to_install_pipeline.csv" })));
  main.append(listBlock);  // the month on month goes in above it (D-123)

  // ---------------- 11 / 12 · people, month on month (inserted above the list, D-123)
  const convM = (k) => (rs, r) => conv(rs, r, k).pct, convB = (k) => (rs, r) => conv(rs, r, k).base, h2i = (q) => (rs, r) => M.hotoToInstall(data, rs, r)[q];
  // D-135: cumulative M0+M1 / M0+M1+M2 in the month on month only (MTD table: by the same day of each month; full months: by month end)
  const cumK = [0, 1, 2].map((k) => M.memoRange((rs, r) => M.mCumConversion(rs, r, k, (x) => x[ci.hoto_day], instDay))), cumM = (k) => (rs, r) => cumK[k](rs, r).pct, cumB = (k) => (rs, r) => cumK[k](rs, r).base;
  const metrics = [
  // D-126: live backlog for the people table (month on month leaves 'now' metrics out)
    { id: "pipe", label: "Not installed (now)", src: "pp", kind: "now", good: "down", value: (rs) => rs.length },
    { id: "hotos", label: "HOTOs", src: "f", kind: "count", good: "up", value: (rs, r) => rs.filter((x) => inR(x[ci.hoto_day], r)).length, pick: (rs, r) => rs.filter((x) => inR(x[ci.hoto_day], r)) },
    { id: "m0", label: "M0 conversion", src: "f", kind: "pct", good: "up", minBase: 30, value: convM(0), base: convB(0) },
    { id: "m1", label: "M1 conversion", src: "f", kind: "pct", good: "up", minBase: 30, value: convM(1), base: convB(1) },
    { id: "m2", label: "M2 conversion", src: "f", kind: "pct", good: "up", minBase: 30, value: convM(2), base: convB(2) },
    { id: "m01", label: "M0+M1 conversion", src: "f", kind: "pct", good: "up", minBase: 30, rank: false, table: false, value: cumM(1), base: cumB(1) },
    { id: "m012", label: "M0+M1+M2 conversion", src: "f", kind: "pct", good: "up", minBase: 30, rank: false, table: false, value: cumM(2), base: cumB(2) },
    { id: "h2i", label: "HOTO → install P50", src: "i", kind: "days", good: "down", value: h2i("p50"), base: (rs, r) => M.hotoToInstall(data, rs, r).count },
    { id: "h2i75", label: "HOTO → install P75", src: "i", kind: "days", good: "down", value: h2i("p75"), base: (rs, r) => M.hotoToInstall(data, rs, r).count },
    { id: "h2i90", label: "HOTO → install P90", src: "i", kind: "days", good: "down", value: h2i("p90"), base: (rs, r) => M.hotoToInstall(data, rs, r).count },
  ];
  const pSrc = { pp: { file: f, ci: pci, rows: pipe }, f: { file: f, ci, rows, list: hotoList }, i: { file: p2, ci: p2.ci, rows: p2r, list: p2FactList(p2) } };
  main.insertBefore(block(11, "People: COM / SOH / ZOH / AD / AVP", `${ctx.curText} · ${ctx.curRange} · pick a level and a metric: leaderboard / laggerboard on that metric (counts on the change vs the same days last month, rates and TATs on their value; people with little volume left out), every metric in the table below · AD / AVP once the mapping is shared`,
    peopleBoard(metrics, ctx, pSrc, { state, setState, page: "p1" })), listBlock);  // D-126
  main.insertBefore(block(12, "Month on month", "Month to date and full months · M0 / M1 / M2 = share of each HOTO month installed in the same, next and following month · M0+M1 / M0+M1+M2 = share of last month's / two months back's HOTOs installed by the end of the month (MTD: by the same day)",
    momTables(metrics, ctx, pSrc, { state, setState })), listBlock);
}
