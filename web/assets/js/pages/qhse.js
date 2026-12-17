// QHSE V3 (D-113): "Are installs safe and right first time, and who repeats mistakes?"  (D-71, D-82, docs/metrics/qhse.md)
// Site audited = task 046; closure TAT = 046 -> 051; open aging = days since audit; punch points / severity / risk flag as Q-5424.
// Physical-audit punch points by default; "+ IC audit fails" also counts failed IC-audit items (D-82).
// D-139: block 1 copies the QHSE team's dashboard (sites installed in a date range, audit type, State / Cluster / IC / vendor crew
// view, same counting); every other table has its own ZT / H / ZT + H / M / L switch (default ZT + H); graph 3 draws one line per
// severity picked (% of sites audited) on a right-hand axis; month on month: full months first, no lane switch.
// D-143: block 1 defaults to the 30 days up to yesterday and Physical audit, and its State view opens into clusters; table 2
// adds sites installed MTD and punch points; the punch point split (old table 4) is gone; the open-sites table opens states into
// clusters; the People table has a State / Cluster filter row.
//  1. QHSE audits by install date.  2. Cluster table.  3. Trend.  4. Open sites by days since audit.  5. People.
//  6. Month on month (above the lists, D-123).  7. Lists.
import { el, dataTable, segmented, projectList, metricCard } from "../ui.js";
import { label, fmtDay, bucketOf, matcher, monthBounds, monthLabel, monthsBetween } from "../data.js";
import { fmtInt, pct, tatSummary } from "../stats.js";
import * as M from "../metrics.js";
import { momTables, block, tierTable, openList, daySpanOf, daySpanSwitch, chartClusters, peopleBoard, blockFilters, details } from "../layout.js";
import { barLinesChart } from "../charts.js";
import { qhseSiteList } from "../lists.js";

const SEVS = ["Zero Tolerance", "High", "Medium", "Low", "(blank)"];
const SKIP = new Set(["", "—", "Not mapped"]);
const box = (kids) => el("div", { class: "card" }, kids);
const pctTxt = (p) => (p == null ? "–" : `${p < 10 ? p.toFixed(1) : Math.round(p)}%`);
const pct1 = (p) => (p == null ? "–" : `${p.toFixed(1)}%`);
const dTxt = (v) => (v == null ? "–" : `${Math.round(v)} d`);
const isoOf = (d) => new Date(Date.UTC(2020, 0, 1) + d * 864e5).toISOString().slice(0, 10);
const dayOfIso = (s) => (s ? Math.round((Date.parse(`${s}T00:00:00Z`) - Date.UTC(2020, 0, 1)) / 864e5) : NaN);

// D-139: severity switch (one per table, default ZT + H). Site bits: ZT 1, High 2, Medium 4, Low 8; mechanical code 16, any other 32.
const SEV_OPTS = [["zt", "ZT"], ["h", "H"], ["zh", "ZT + H"], ["m", "M"], ["l", "L"]];
const SEV_BITS = { zt: 1, h: 2, zh: 3, m: 4, l: 8 };
const SEV_NAME = { zt: "ZT", h: "High", zh: "ZT + High", m: "Medium", l: "Low", all: "any severity" };
const SEV_LIST = { zt: ["Zero Tolerance"], h: ["High"], zh: ["Zero Tolerance", "High"], m: ["Medium"], l: ["Low"], all: SEVS };
const SEV_BIT_OF = { "Zero Tolerance": 1, High: 2, Medium: 4, Low: 8 };
const MECH = 16, NONMECH = 32;
const sevPick = (v, allowAll = false) => (v === "all" && allowAll ? "all" : SEV_BITS[v] ? v : "zh");
// graph 3 lines: colour + dash + point shape per severity (fixed, so a line keeps its look whichever others are on)
const LINE = { zt: { color: "--series-4", dash: [], point: "circle" }, h: { color: "--series-2", dash: [6, 4], point: "triangle" },
  zh: { color: "--series-5", dash: [], point: "rect", width: 2.5 }, m: { color: "--series-1", dash: [2, 3], point: "rectRot" }, l: { color: "--series-3", dash: [9, 3, 2, 3], point: "crossRot" } };

// D-143: State rows that open into their clusters (one table, no column sorting). OPEN keeps each table's open states while
// the page is open; the biggest state comes first, and its clusters biggest first.
const OPEN = { qa: new Set(), t4: new Set() };
const groupBy = (xs, key) => { const g = new Map(); for (const x of xs) { const k = key(x); if (!g.has(k)) g.set(k, []); g.get(k).push(x); } return g; };
function treeRows(byState, splitOf, mk, sortKey, open) {
  const desc = (a, b) => (b[sortKey] || 0) - (a[sortKey] || 0);
  const out = [];
  for (const [k, xs] of [...byState.entries()].sort((a, b) => b[1].length - a[1].length)) {
    out.push(mk(k, xs));
    if (open.has(k)) out.push(...[...splitOf(xs).entries()].map(([ck, cxs]) => ({ ...mk(ck, cxs), parent: k })).sort(desc));
  }
  const tops = out.filter((r) => !r.parent).sort(desc), byParent = groupBy(out.filter((r) => r.parent), (r) => r.parent);
  return tops.flatMap((r) => [r, ...(byParent.get(r.name) || [])]);
}
const treeName = (open, redraw) => (v, r) => (r.footer ? v : r.parent ? el("span", { class: "sub-row", text: `↳ ${v}` })
  : el("button", { type: "button", class: "row-toggle", "aria-expanded": String(open.has(v)), "data-tip": open.has(v) ? "Click to hide its clusters" : "Click to show its clusters",
    onclick: (e) => { e.stopPropagation(); if (open.has(v)) open.delete(v); else open.add(v); redraw(); } }, [el("span", { class: "grp-caret", text: open.has(v) ? "▾" : "▸" }), v]));
const treeAll = (open, names, redraw) => el("button", { type: "button", class: "ms-link", text: names.every((n) => open.has(n)) ? "Hide all clusters" : "Show all clusters",
  onclick: () => { if (names.every((n) => open.has(n))) open.clear(); else names.forEach((n) => open.add(n)); redraw(); } });

// QHSE dashboard copy (block 1): audit types, which audits' punch points count (bits: 1 physical "No", 2 IC "Fail", 4 backend "No")
const QA_TYPES = [["all", "All audit types"], ["ic", "IC audit"], ["be", "Backend audit"], ["phys", "Physical audit"], ["icphys", "IC + Physical audit"]];
const QA_AUD = { all: 7, ic: 2, be: 4, phys: 1, icphys: 3 };
const QA_VIEWS = [["region", "State"], ["cluster", "Cluster"], ["ic", "IC"], ["vendor", "Vendor crew"]];
const RISKS = [["zt", "Zero tolerance", 1], ["h", "High risk", 2], ["m", "Medium risk", 4], ["l", "Low risk", 8], ["mech", "Mechanical risk", MECH], ["non", "Non-mechanical risk", NONMECH]];

/** D-139: per-site punch-point bits, worked out once per data load. pres[a] / nc[a]: points raised by audit a (0 physical "No",
 *  1 IC "Fail", 2 backend "No") and those of them not Closed; openB: points the physical audit raised that are still Open (D-146); cntP / cntA: punch points per
 *  severity (physical only / all), 4 per site; ix: fact row -> index. */
function siteBits(f) {
  if (f._bits) return f._bits;
  const pc = f.ppci, n = f.facts.length;
  const pres = [new Uint8Array(n), new Uint8Array(n), new Uint8Array(n)], nc = [new Uint8Array(n), new Uint8Array(n), new Uint8Array(n)];
  const openB = new Uint8Array(n), cntP = new Uint16Array(n * 4), cntA = new Uint16Array(n * 4);
  const sevD = f.dims.severity || [], sev = sevD.map((s) => SEV_BIT_OF[s] || 0), sevIx = sevD.map((s) => ["Zero Tolerance", "High", "Medium", "Low"].indexOf(s));
  const mech = (f.dims.flag || []).map((s) => (s === "Z+H mechanical" ? MECH : NONMECH));
  const st = f.dims.status || [], openI = st.indexOf("Open"), closedI = st.indexOf("Closed"), physI = (f.dims.source || []).indexOf("physical");
  const hasAud = pc.aud != null;
  for (const p of f.pps) {
    const i = p[pc.site], b = sev[p[pc.severity]] | mech[p[pc.flag]], k = sevIx[p[pc.severity]], phys = p[pc.source] === physI;
    const aud = hasAud ? p[pc.aud] : (phys ? 1 : 2);
    const notClosed = p[pc.status] !== closedI;
    for (let a = 0; a < 3; a++) if (aud & (1 << a)) { pres[a][i] |= b; if (notClosed) nc[a][i] |= b; }
    if (phys && p[pc.status] === openI) openB[i] |= b;  // D-146: IC / backend-only rows keep a default "Open" that nobody closes
    if (k >= 0) { cntA[i * 4 + k]++; if (phys) cntP[i * 4 + k]++; }
  }
  const ix = new Map(); f.facts.forEach((r, i) => ix.set(r, i));
  return (f._bits = { pres, nc, openB, cntP, cntA, ix });
}

export function render(main, { data, state, setState, ctx }) {
  const f = data.qhse, c = f.ci, pc = f.ppci, asOf = data.meta.as_of_day, last = ctx.last;
  const match = matcher(f, state.filters, c);
  const keepIdx = []; f.facts.forEach((r, i) => { if (match(r)) keepIdx.push(i); });
  const rows = keepIdx.map((i) => f.facts[i]);
  const base = state.qhseBase === "installed" ? "installed" : "audited";
  const withIC = state.qhsePP === "all";
  const inR = M.inRange, cl = (x) => label(f, "cluster", x[c.cluster]);
  const list = qhseSiteList(f);
  const openSites = (title, xs, lst = list) => openList({ title, sub: `${fmtInt(xs.length)} sites`, cols: lst.cols, rows: xs.map(lst.row), noun: "sites", filename: `${title.replace(/\W+/g, "_").toLowerCase()}.csv` });
  const btn = (xs, title, lst) => (xs.length ? el("button", { type: "button", class: "link-btn", text: fmtInt(xs.length), onclick: (e) => { e.stopPropagation(); openSites(title, xs, lst); } }) : el("span", { class: "count", text: "0" }));
  const audited = M.memoRange((rs, r) => rs.filter((x) => inR(x[c.audit_day], r)));
  const baseRows = M.memoRange((rs, r) => (base === "installed" ? rs.filter((x) => inR(x[c.install_day], r) && x[c.audit_day] != null) : audited(rs, r)));
  const rectified = M.memoRange((rs, r) => rs.filter((x) => inR(x[c.rect_day], r) && x[c.closure_tat] != null).map((x) => x[c.closure_tat]));
  const ageOf = (x) => (x[c.audit_day] == null ? null : asOf - x[c.audit_day]);
  const B = siteBits(f), ixOf = (x) => B.ix.get(x);
  const sevAt = (x) => { const i = ixOf(x); return withIC ? (B.pres[0][i] | B.pres[1][i] | B.pres[2][i]) : B.pres[0][i]; };
  const hasS = (bits) => (x) => (sevAt(x) & bits) !== 0;
  const openS = (bits) => (x) => (B.openB[ixOf(x)] & bits) !== 0;
  const sevSwitch = (key, cur, withAll = false) => [el("span", { class: "rank-label", text: "Severity" }),
    segmented([...SEV_OPTS, ...(withAll ? [["all", "All"]] : [])], cur, (v) => setState({ [key]: v }), "Severity")];
  const ctrl = (kids) => el("div", { class: "card-actions", style: { marginBottom: "8px", justifyContent: "flex-start", gap: "10px", flexWrap: "wrap" } }, kids);
  // repeat offenders: same IC / vendor in the same cluster with 2+ sites with the severity picked in the trailing 30 days
  const repeat = (dimKey, bits) => {
    const g = new Map(), has = hasS(bits);
    for (const x of rows) {
      if (x[c.audit_day] == null || x[c.audit_day] < last - 29 || x[c.audit_day] > last || !has(x)) continue;
      const name = label(f, dimKey, x[c[dimKey]]); if (!name || name === "Not mapped" || name === "—") continue;
      const k = `${name}|${cl(x)}`; if (!g.has(k)) g.set(k, []); g.get(k).push(x);
    }
    return [...g.entries()].filter(([, xs]) => xs.length >= 2).map(([k, xs]) => ({ name: k.split("|")[0], cluster: k.split("|")[1], n: xs.length, sites: xs.map((x) => x[c.sseid]).join(", ") }));
  };
  const clusters = [...new Set(rows.map(cl))].filter((k) => !SKIP.has(k));

  // ---------------- 1 · QHSE audits by install date (D-139: the QHSE team's dashboard, same switches, filters and counting)
  {
    const qaType = QA_AUD[state.qaType] ? state.qaType : "phys";  // D-143: Physical audit by default
    const qaView = QA_VIEWS.some(([k]) => k === state.qaView) ? state.qaView : "region";
    let qaMin = asOf; for (const x of rows) { const d = x[c.install_day]; if (d != null && d < qaMin) qaMin = d; }
    const clampD = (d) => Math.min(asOf, Math.max(qaMin, d));
    // D-143: by default the 30 days up to yesterday (the last complete day), e.g. 17 Nov – 16 Dec when opened on 17 Dec
    let qaFrom = clampD(Number.isFinite(state.qaFrom) ? state.qaFrom : asOf - 30), qaTo = clampD(Number.isFinite(state.qaTo) ? state.qaTo : asOf - 1);
    if (qaFrom > qaTo) [qaFrom, qaTo] = [qaTo, qaFrom];
    const inDates = rows.filter((x) => x[c.install_day] != null && x[c.install_day] >= qaFrom && x[c.install_day] <= qaTo);
    const bfQa = blockFilters(state, setState, "qa", f, inDates, { dims: [["region", "State"], ["cluster", "Cluster"], ["ic", "IC name"], ["vendor", "Vendor crew"]], title: "Filters" });
    const scope = bfQa.note ? inDates.filter(bfQa.keep) : inDates;
    const has = (col) => (x) => col != null && x[col] != null;
    const icA = has(c.ic_audit_day), beA = has(c.be_audit_day), phA = has(c.audit_day);
    const isAud = { all: (x) => icA(x) || beA(x) || phA(x), ic: icA, be: beA, phys: phA, icphys: (x) => icA(x) || phA(x) }[qaType];
    const am = QA_AUD[qaType];
    const presOf = (i) => (am & 1 ? B.pres[0][i] : 0) | (am & 2 ? B.pres[1][i] : 0) | (am & 4 ? B.pres[2][i] : 0);
    const ncOf = (i) => (am & 1 ? B.nc[0][i] : 0) | (am & 2 ? B.nc[1][i] : 0) | (am & 4 ? B.nc[2][i] : 0);
    const notReq = (x) => c.audit_req != null && label(f, "audit_req", x[c.audit_req]) === "No";
    const qaList = {
      cols: [...list.cols.filter((x) => !["audit", "open", "mech"].includes(x.key)), { key: "inst", label: "Installed", fmt: fmtDay, csv: fmtDay },
        { key: "icA", label: "IC audit", fmt: fmtDay, csv: fmtDay }, { key: "beA", label: "Backend audit", fmt: fmtDay, csv: fmtDay }, { key: "phA", label: "Physical audit", fmt: fmtDay, csv: fmtDay },
        { key: "open", label: "Open points", num: true }],
      row: (x) => ({ ...list.row(x), inst: x[c.install_day], icA: c.ic_audit_day != null ? x[c.ic_audit_day] : null, beA: c.be_audit_day != null ? x[c.be_audit_day] : null, phA: x[c.audit_day] }),
    };
    const qaRow = (name, xs) => {
      const r = { name, xs, inst: xs.length, audL: [], unL: [], nrL: [], noL: [] };
      const risk = RISKS.map(() => ({ sites: [], closed: 0 }));
      for (const x of xs) {
        const i = ixOf(x), a = isAud(x), pm = presOf(i), nm = ncOf(i);
        (a ? r.audL : r.unL).push(x);
        if (notReq(x)) r.nrL.push(x);
        // no punch points: none raised in the audit type picked; for All audit types the QHSE dashboard uses pp_flag = a physical-audit point
        if (a && (qaType === "all" ? B.pres[0][i] === 0 : pm === 0)) r.noL.push(x);
        RISKS.forEach(([, , bit], k) => { if (pm & bit) { risk[k].sites.push(x); if (!(nm & bit)) risk[k].closed++; } });
      }
      r.aud = r.audL.length; r.pAud = r.inst ? pct(r.aud, r.inst) : null; r.un = r.unL.length; r.nr = r.nrL.length;
      r.no = r.noL.length; r.pNo = r.aud ? pct(r.no, r.aud) : null;
      RISKS.forEach(([k], j) => { const s = risk[j]; r[`s_${k}`] = s.sites; r[`n_${k}`] = s.sites.length; r[`k_${k}`] = s.closed; r[`p_${k}`] = r.aud ? pct(s.sites.length, r.aud) : null; r[`c_${k}`] = s.sites.length ? pct(s.closed, s.sites.length) : null; });
      return r;
    };
    const gName = (x) => label(f, qaView, x[c[qaView]]) || "Not mapped";
    const tree = qaView === "region";  // D-143: the State view opens into clusters
    const qGroups = groupBy(scope, gName), clOrNm = (x) => cl(x) || "Not mapped";
    const qRowsOf = () => (tree ? treeRows(qGroups, (xs) => groupBy(xs, clOrNm), qaRow, "inst", OPEN.qa) : [...qGroups.entries()].map(([k, xs]) => qaRow(k, xs)));
    const T = { ...qaRow("Total", scope), footer: true };
    const typeTxt = QA_TYPES.find(([k]) => k === qaType)[1], viewTxt = QA_VIEWS.find(([k]) => k === qaView)[1];
    const rangeTxt = `${fmtDay(qaFrom)} – ${fmtDay(qaTo)}`;
    const cnt = (key, what) => (v, r) => btn(r[key], `${r.name} · ${what} · ${typeTxt} · installed ${rangeTxt}`, qaList);
    const qCols = [
      { key: "name", label: viewTxt, fmt: tree ? treeName(OPEN.qa, () => drawQa()) : undefined },
      { key: "inst", label: "Installed", num: true, cls: "col-sep", fmt: cnt("xs", "installed") },
      { key: "aud", label: "Audited", num: true, fmt: cnt("audL", "audited") },
      { key: "pAud", label: "Audit conducted %", num: true, fmt: pct1 },
      { key: "un", label: "Un-audited", num: true, fmt: cnt("unL", "not audited") },
      { key: "nr", label: "Audit not required", num: true, tip: "Installed sites marked \"quality audit required: No\"", fmt: cnt("nrL", "audit not required") },
      ...RISKS.flatMap(([k, name]) => [
        { key: `n_${k}`, label: "Unique sites", num: true, cls: "col-sep", fmt: cnt(`s_${k}`, `${name.toLowerCase()} sites`) },
        { key: `p_${k}`, label: "% of audited", num: true, fmt: pct1 },
        { key: `c_${k}`, label: "Closure %", num: true, fmt: (v, r) => (v == null ? "–" : el("span", { "data-tip": `${fmtInt(r[`k_${k}`])} of ${fmtInt(r[`n_${k}`])} sites have every ${name.toLowerCase()} point closed`, text: pct1(v) })) },
      ]),
      { key: "no", label: "Unique sites", num: true, cls: "col-sep", fmt: cnt("noL", "no punch points") },
      { key: "pNo", label: "% of audited", num: true, fmt: pct1 },
    ];
    const grp = [{ label: "", span: 1 }, { label: "Audit coverage", span: 5, cls: "col-sep" }, ...RISKS.map(([, name]) => ({ label: name, span: 3, cls: "col-sep" })), { label: "No punch points", span: 2, cls: "col-sep" }];
    const dateIn = (v, key, aria) => el("input", { type: "date", value: isoOf(v), min: isoOf(qaMin), max: isoOf(asOf), "aria-label": aria,
      onchange: (e) => { const d = dayOfIso(e.target.value); if (Number.isFinite(d)) setState({ [key]: clampD(d) }); } });
    const changed = Number.isFinite(state.qaFrom) || Number.isFinite(state.qaTo) || bfQa.note;
    const tile = (lab, value, foot) => metricCard({ label: lab, value, foot });
    const qaHolder = el("div");
    const drawQa = () => qaHolder.replaceChildren(...(tree ? [el("div", { class: "card-actions", style: { justifyContent: "flex-start", marginBottom: "6px" } }, [treeAll(OPEN.qa, [...qGroups.keys()], () => drawQa())])] : []),
      dataTable(qCols, qRowsOf(), tree ? { groups: grp, noSort: true, maxHeight: 560, footer: T } : { groups: grp, sortKey: "inst", sortDir: -1, maxHeight: 560, footer: T }));
    drawQa();
    const notes = [
      ["Unit", "every count is of sites (SSE IDs); a site with several punch points counts once."],
      ["Scope", "sites installed (task 039B done) between the two dates, by default the 30 days up to yesterday (the last complete day). The top-bar filters and this block's State, Cluster, IC and Vendor crew filters narrow it."],
      ["Audited", "IC audit = an IC audit finished; Backend audit = the backend audit task (045) done on a site with an IC audit; Physical audit = the audit task (046) done. IC + Physical = either of those two; All audit types = any of the three."],
      ["Un-audited", "installed, with no audit of the type picked. Audit not required = installed sites marked \"quality audit required: No\"."],
      ["Risk columns", "sites with at least one punch point of that kind raised in the audit type picked: IC audit = an item the IC marked Fail; Backend audit = an item the backend reviewer marked No; Physical audit = an item answered No in the physical audit; All audit types = any of the three. Mechanical = the 21 mechanical field codes (all Zero Tolerance or High); non-mechanical = every other code."],
      ["% of audited", "those sites ÷ sites audited, same audit type and filters."],
      ["Closure %", "share of those sites where every punch point of that kind is Closed. IC and backend points with no physical-audit status count as not closed."],
      ["No punch points", "audited sites with no punch point raised in the audit type picked. For All audit types this follows the QHSE dashboard: no physical-audit point, so it can overlap the risk columns, which count all three audits."],
    ];
    main.append(block(1, "QHSE audits by install date", `Sites installed ${rangeTxt} · ${typeTxt} · counted as the QHSE team's dashboard counts them · click a count for its sites`,
      el("div", { class: "qa-controls" }, [el("span", { class: "lbl", text: "Installed" }), dateIn(qaFrom, "qaFrom", "Installed from"), el("span", { class: "count", text: "to" }), dateIn(qaTo, "qaTo", "Installed to"), bfQa.node,
        changed ? el("button", { type: "button", class: "ms-link", text: "Reset filters", onclick: () => setState({ qaFrom: null, qaTo: null, blockFilters: { ...(state.blockFilters || {}), qa: {} } }) }) : null]),
      ctrl([el("span", { class: "rank-label", text: "Audit type" }), segmented(QA_TYPES, qaType, (v) => setState({ qaType: v }), "Audit type"),
        el("span", { class: "rank-label", text: "View by" }), segmented(QA_VIEWS, qaView, (v) => setState({ qaView: v }), "View by")]),
      el("div", { class: "qa-tiles" }, [
        tile("Installed sites", fmtInt(T.inst), `${fmtInt(T.aud)} audited`),
        tile("Audit conducted", pct1(T.pAud), `${fmtInt(T.aud)} of ${fmtInt(T.inst)} installed`),
        tile("Un-audited sites", fmtInt(T.un), `of ${fmtInt(T.inst)} installed`),
        tile("Zero tolerance sites", pct1(T.p_zt), `${fmtInt(T.n_zt)} of ${fmtInt(T.aud)} audited`),
        tile("Mechanical risk sites", pct1(T.p_mech), `${fmtInt(T.n_mech)} of ${fmtInt(T.aud)} audited`),
        tile("No punch point sites", pct1(T.pNo), `${fmtInt(T.no)} of ${fmtInt(T.aud)} audited`),
      ]),
      el("div", { class: "card qa-wrap" }, [qaHolder,
        details("How each metric is counted", null, el("ul", { class: "qa-notes" }, notes.map(([k, t]) => el("li", {}, [el("b", { text: `${k}: ` }), t]))))])));
  }

  // punch points on the sites in scope (physical audit, or + IC audit fails); used by table 2 and the punch point list
  const keep = new Set(keepIdx), audIdx = new Set(keepIdx.filter((i) => inR(f.facts[i][c.audit_day], ctx.cur)));
  const ppAll = f.pps.filter((p) => keep.has(p[pc.site]) && (withIC || label(f, "source", p[pc.source]) === "physical"));

  // ---------------- 2 · cluster table (severity switch, D-139; D-143: sites installed MTD and punch points)
  const s2 = sevPick(state.qhseSev2), b2 = SEV_BITS[s2], n2 = SEV_NAME[s2], has2 = hasS(b2), open2 = openS(b2);
  const icRep2 = repeat("ic", b2), venRep2 = repeat("vendor", b2);
  const sevs2 = new Set(SEV_LIST[s2]), pp2 = new Map();  // punch points of the severity picked, on sites audited this month, by cluster
  for (const pp of ppAll) if (audIdx.has(pp[pc.site]) && sevs2.has(label(f, "severity", pp[pc.severity]))) { const k = cl(f.facts[pp[pc.site]]); pp2.set(k, (pp2.get(k) || 0) + 1); }
  const cRow = (name) => {
    const rs = M.groupBy(rows, cl)(name), aud = audited(rs, ctx.cur), b = baseRows(rs, ctx.cur), inst = rs.filter((x) => inR(x[c.install_day], ctx.cur));
    const zs = b.filter(has2), open = rs.filter(open2), old = open.filter((x) => ageOf(x) > 30);
    return { name, inst, nI: inst.length, nPP: pp2.get(name) || 0, aud, nA: aud.length, lm: audited(rs, ctx.prevSame).length, nB: b.length, zs, pS: b.length ? pct(zs.length, b.length) : null,
      open, nOpen: open.length, old, nOld: old.length, p50: tatSummary(rectified(rs, ctx.cur)).p50,
      ic: icRep2.filter((r) => r.cluster === name).length, ven: venRep2.filter((r) => r.cluster === name).length };
  };
  const cRows = clusters.map(cRow).filter((r) => r.nI || r.nA || r.nOpen);
  const zTone = (p) => (s2 !== "zt" || p == null ? null : p >= 10 ? "bad" : p >= 5 ? "warn" : "good");
  const cols = [
    { key: "name", label: "Cluster" },
    { key: "nI", label: "Sites installed MTD", num: true, tip: "Sites installed (task 039B) this month", fmt: (v, r) => (r.footer ? fmtInt(v) : btn(r.inst, `${r.name} · sites installed ${ctx.curText}`)) },
    { key: "nA", label: "Sites audited MTD", num: true, fmt: (v, r) => (r.footer ? fmtInt(v) : btn(r.aud, `${r.name} · sites audited ${ctx.curText}`)) },
    { key: "dl", label: "vs LMTD", num: true, fmt: (v, r) => { const d = M.delta(r.nA, r.lm, "count", "up"); return d ? el("span", { class: `delta ${d.tone}`, "data-tip": `LMTD ${fmtInt(r.lm)}`, text: `${d.arrow} ${d.text}` }) : "–"; } },
    { key: "pS", label: `% with ${n2}`, num: true, tip: `Sites ${base === "installed" ? "installed (and audited)" : "audited"} this month with a ${n2} point${withIC ? " (incl. IC audit fails)" : " (physical audit)"}`,
      fmt: (v, r) => (v == null ? "–" : el("span", { class: "split-cell" }, [zTone(v) ? el("span", { class: `pill ${zTone(v)}`, text: pctTxt(v) }) : pctTxt(v), r.footer ? null : el("small", {}, [btn(r.zs, `${r.name} · sites with ${n2}`)])])) },
    { key: "nPP", label: `${n2} punch points`, num: true, tip: `${n2} punch points raised on the sites audited this month${withIC ? " (incl. IC audit fails)" : " (physical audit)"}`, fmt: fmtInt },
    { key: "nOpen", label: `Open ${n2} sites`, num: true, tip: `Sites with an open ${n2} punch point raised by the physical audit (live)`, fmt: (v, r) => (r.footer ? fmtInt(v) : btn(r.open, `${r.name} · open ${n2} sites`)) },
    { key: "nOld", label: "> 30 days open", num: true, fmt: (v, r) => (r.footer ? fmtInt(v) : btn(r.old, `${r.name} · ${n2} open more than 30 days`)) },
    { key: "p50", label: "Closure P50", num: true, tip: "Audit (046) → rectification (051), sites rectified this month", fmt: dTxt },
    { key: "ic", label: `ICs 2+ ${n2}`, num: true, tip: `ICs with 2+ ${n2} sites in this cluster in the last 30 days`, fmt: fmtInt },
    { key: "ven", label: `Vendors 2+ ${n2}`, num: true, fmt: fmtInt },
  ];
  const totalOf = (rs, name) => {
    const names = new Set(rs.map((r) => r.name)), sub = rows.filter((x) => names.has(cl(x))), b = baseRows(sub, ctx.cur), s = (k) => rs.reduce((a, r) => a + r[k], 0);
    return { footer: true, name, nI: s("nI"), nPP: s("nPP"), nA: s("nA"), lm: s("lm"), pS: b.length ? pct(b.filter(has2).length, b.length) : null,
      nOpen: s("nOpen"), nOld: s("nOld"), p50: tatSummary(rectified(sub, ctx.cur)).p50, ic: s("ic"), ven: s("ven") };
  };
  const sumParts = (t) => [el("span", {}, ["Installed ", el("b", { text: fmtInt(t.nI) })]), el("span", {}, ["Audited ", el("b", { text: fmtInt(t.nA) })]), el("span", {}, [`${n2} `, el("b", { text: pctTxt(t.pS) })]), el("span", {}, [`Open ${n2} `, el("b", { text: fmtInt(t.nOpen) })])];
  const allT = totalOf(cRows, "All clusters");
  main.append(block(2, "Quality by cluster", `${ctx.curText} · ${ctx.curRange} · open points live · click a count for its sites`,
    ctrl([el("span", { class: "rank-label", text: "% base" }), segmented([["audited", "Sites audited"], ["installed", "Sites installed"]], base, (v) => setState({ qhseBase: v }), "% base"),
      el("span", { class: "rank-label", text: "Punch points" }), segmented([["physical", "Physical audit"], ["all", "+ IC audit fails"]], withIC ? "all" : "physical", (v) => setState({ qhsePP: v }), "Punch points counted"),
      ...sevSwitch("qhseSev2", s2)]),
    el("div", { class: "count", style: { margin: "0 0 8px" }, text: `All clusters: ${fmtInt(allT.nI)} sites installed · ${fmtInt(allT.nA)} sites audited · ${pctTxt(allT.pS)} with ${n2} · ${fmtInt(allT.nPP)} ${n2} punch points · ${fmtInt(allT.nOpen)} sites with open ${n2} (${fmtInt(allT.nOld)} over 30 days) · ${icRep2.length} ICs and ${venRep2.length} vendors with 2+ ${n2} sites in 30 days` }),
    tierTable({ rows: cRows, cols, totalOf, sumParts, tier: state.tier, onTier: (v) => setState({ tier: v }), sortKey: "nA", sortDir: -1 })));

  // ---------------- 3 · trend: sites audited (bars, left axis) and % of them with each severity picked (lines, right axis; D-139)
  // D-125: the graph's own cluster picker (this graph only, inside the top-bar filters)
  const cp = chartClusters(state, setState, "qhse", rows.map(cl));
  const gRows = rows.filter((x) => cp.keep(cl(x)));
  const grain = ["mom", "wow", "dod"].includes(state.qhseGrain) ? state.qhseGrain : "wow";
  const picked = (Array.isArray(state.qhseLines) ? state.qhseLines : ["zh"]).filter((k) => SEV_BITS[k]);
  const aDay = new Map(), sDay = Object.fromEntries(SEV_OPTS.map(([k]) => [k, new Map()]));
  for (const x of gRows) {
    const d = x[c.audit_day]; if (d == null) continue;
    aDay.set(d, (aDay.get(d) || 0) + 1);
    const s = sevAt(x); for (const [k] of SEV_OPTS) if (s & SEV_BITS[k]) sDay[k].set(d, (sDay[k].get(d) || 0) + 1);
  }
  const labels = [], as = [], ss = Object.fromEntries(SEV_OPTS.map(([k]) => [k, []]));
  const addRange = (lbl, a, b) => {
    let n = 0; const z = Object.fromEntries(SEV_OPTS.map(([k]) => [k, 0]));
    for (let d = a; d <= b; d++) { n += aDay.get(d) || 0; for (const [k] of SEV_OPTS) z[k] += sDay[k].get(d) || 0; }
    labels.push(lbl); as.push(n); for (const [k] of SEV_OPTS) ss[k].push(n ? Math.round((1000 * z[k]) / n) / 10 : null);
  };
  if (grain === "dod") for (let d = last - (daySpanOf(state) - 1); d <= last; d++) addRange(fmtDay(d).slice(0, 6), d, d);
  else if (grain === "wow") for (let w = 11; w >= 0; w--) { const b = last - 7 * w, a = b - 6; addRange(`${fmtDay(a).slice(0, 6)}–${fmtDay(b).slice(0, 6)}`, a, b); }
  else for (const k of monthsBetween(data.meta.windows.YTD[0], last)) { const [a, b] = monthBounds(k); addRange(monthLabel(k) + (b > last ? " (MTD)" : ""), a, Math.min(b, last)); }
  const toggles = el("span", { class: "line-toggles" }, [el("span", { class: "rank-label", text: "Lines" }), ...SEV_OPTS.map(([k, t]) => {
    const on = picked.includes(k), st = LINE[k];
    return el("button", { type: "button", class: `chip-btn${on ? " on" : ""}`, "aria-pressed": String(on), "data-tip": `% of sites audited with a ${SEV_NAME[k]} point`,
      onclick: () => setState({ qhseLines: on ? picked.filter((x) => x !== k) : SEV_OPTS.map(([x]) => x).filter((x) => x === k || picked.includes(x)) }) },
    [el("span", { class: "swatch", style: { borderTopColor: `var(${st.color})`, borderTopStyle: st.dash.length ? (st.dash[0] <= 2 ? "dotted" : "dashed") : "solid" } }), t]);
  })]);
  main.append(block(3, "Audits and punch points over time", `Bars = sites audited (left axis) · lines = % of those sites with a point of each severity picked (right axis)${withIC ? ", incl. IC audit fails" : ", physical audit"}${cp.note}`,
    box([ctrl([segmented([["mom", "Month on month"], ["wow", "Week on week"], ["dod", "Day on day"]], grain, (v) => setState({ qhseGrain: v }), "Grain"), grain === "dod" ? daySpanSwitch(state, setState) : null, cp.node]),
      ctrl([toggles]),
      barLinesChart(labels, { label: "Sites audited", data: as, color: "--series-ctx" },
        picked.map((k) => ({ label: `% with ${SEV_NAME[k]}`, data: ss[k], ...LINE[k] })),
        { yFormat: (v) => fmtInt(v), y2Format: (v) => `${v}%`, height: 300, yTitle: "Sites audited", y2Title: "% of sites audited" })])));

  // ---------------- 4 · open sites by days since audit (severity switch, D-139; D-143: State view opening into clusters, default)
  const s5 = sevPick(state.qhseSev5), n5 = SEV_NAME[s5];
  const buckets = f.aging_buckets, bl = buckets.map((x) => x[2]);
  const openAll5 = rows.filter(openS(SEV_BITS[s5]));
  const aRow = (name, xs) => { const r = { name, n: xs.length, by: {} }; for (const b of bl) { r.by[b] = xs.filter((x) => ageOf(x) != null && bucketOf(ageOf(x), buckets) === b); r[`b_${b}`] = r.by[b].length; } return r; };
  const t4Dim = state.qhseT4Dim === "cluster" ? "cluster" : "region";
  const aTot = { ...aRow(t4Dim === "region" ? "All states" : "All clusters", openAll5), footer: true };
  const regionOf = (x) => label(f, "region", x[c.region]) || "Not mapped", t4Groups = groupBy(openAll5, regionOf);
  const t4Holder = el("div");
  const aCell = (b) => (v, r) => { const xs = r.by[b]; if (!xs.length) return el("span", { class: "count", text: "·" }); return r.footer ? fmtInt(xs.length) : btn(xs, `${r.name} · open ${n5}, ${b} since audit`); };
  const t4Cols = (nameFmt) => [{ key: "name", label: t4Dim === "region" ? "State" : "Cluster", fmt: nameFmt }, { key: "n", label: `Open ${n5} sites`, num: true, fmt: fmtInt }, ...bl.map((b) => ({ key: `b_${b}`, label: b, num: true, fmt: aCell(b) }))];
  const drawT4 = () => t4Holder.replaceChildren(...(t4Dim === "region"
    ? [el("div", { class: "card-actions", style: { justifyContent: "flex-start", marginBottom: "6px" } }, [treeAll(OPEN.t4, [...t4Groups.keys()], drawT4)]),
      dataTable(t4Cols(treeName(OPEN.t4, drawT4)), treeRows(t4Groups, (xs) => groupBy(xs, (x) => cl(x) || "Not mapped"), aRow, "n", OPEN.t4), { noSort: true, maxHeight: 480, footer: aTot })]
    : [dataTable(t4Cols(), clusters.map((n) => aRow(n, M.groupBy(openAll5, cl)(n))).filter((r) => r.n), { sortKey: "n", sortDir: -1, maxHeight: 480, footer: aTot })]));
  drawT4();
  main.append(block(4, `Open ${n5}: how long since audit`, `${fmtInt(openAll5.length)} sites with an open ${n5} point · live · days since the audit${t4Dim === "region" ? " · click a state for its clusters" : ""}`,
    box([ctrl([...sevSwitch("qhseSev5", s5), el("span", { class: "rank-label", text: "Rows" }), segmented([["region", "State"], ["cluster", "Cluster"]], t4Dim, (v) => setState({ qhseT4Dim: v }), "Rows")]), t4Holder])));

  // ---------------- 7 · lists (shown below the month on month; severity switch, D-139)
  const s8 = sevPick(state.qhseSev8), b8 = SEV_BITS[s8], n8 = SEV_NAME[s8], sevs8 = new Set(SEV_LIST[s8]);
  const which = ["sites", "pps", "ic", "ven"].includes(state.qhseList) ? state.qhseList : "sites";
  const facts = f.facts;
  const openAll8 = rows.filter(openS(b8)), icRep8 = repeat("ic", b8), venRep8 = repeat("vendor", b8);
  const ppRows = ppAll.filter((p) => label(f, "status", p[pc.status]) === "Open" && label(f, "source", p[pc.source]) === "physical" && sevs8.has(label(f, "severity", p[pc.severity]))).map((p) => { const s = facts[p[pc.site]]; return {
    sseid: s[c.sseid], cluster: cl(s), cell: label(f, "cell", s[c.cell]), lane: label(f, "lane", s[c.lane]), flag: label(f, "flag", p[pc.flag]), severity: label(f, "severity", p[pc.severity]),
    code: label(f, "code", p[pc.code]), component: label(f, "component", p[pc.component]), issue: label(f, "issue", p[pc.issue]), audited: s[c.audit_day], days: ageOf(s), ic: label(f, "ic", s[c.ic]), vendor: label(f, "vendor", s[c.vendor]) }; });
  const repCols = (who) => [{ key: "name", label: who }, { key: "cluster", label: "Cluster" }, { key: "n", label: `${n8} sites (30 d)`, num: true }, { key: "sites", label: "SSE IDs" }];
  const listNode = which === "sites" ? projectList(list.cols, openAll8.map(list.row), { searchKeys: list.cols.filter((x) => !x.num).map((x) => x.key), sortKey: "audit", sortDir: 1, filename: `qhse_open_${s8}_sites.csv`, noun: "sites" })
    : which === "pps" ? projectList([{ key: "sseid", label: "SSE ID" }, { key: "cluster", label: "Cluster" }, { key: "cell", label: "Cell" }, { key: "lane", label: "Lane" }, { key: "flag", label: "Risk type" }, { key: "severity", label: "Severity" },
      { key: "code", label: "PP code" }, { key: "component", label: "Component" }, { key: "issue", label: "Issue" }, { key: "audited", label: "Audited", fmt: fmtDay, csv: fmtDay }, { key: "days", label: "Days open", num: true }, { key: "ic", label: "IC" }, { key: "vendor", label: "Vendor" }],
      ppRows, { searchKeys: ["sseid", "cluster", "cell", "code", "ic", "vendor"], sortKey: "days", sortDir: -1, filename: `qhse_open_${s8}_punch_points.csv`, noun: "punch points" })
    : projectList(repCols(which === "ic" ? "IC" : "Vendor"), which === "ic" ? icRep8 : venRep8, { searchKeys: ["name", "cluster", "sites"], sortKey: "n", sortDir: -1, filename: which === "ic" ? `qhse_repeat_ics_${s8}.csv` : `qhse_repeat_vendors_${s8}.csv`, noun: which === "ic" ? "ICs" : "vendors" });
  const listBlock = block(7, "Lists", `Open ${n8} sites, open ${n8} punch points, and ICs / vendors with 2+ ${n8} sites in the same cluster in the last 30 days (warning / training)`,
    ctrl([segmented([["sites", `Open ${n8} sites (${fmtInt(openAll8.length)})`], ["pps", `Open punch points (${fmtInt(ppRows.length)})`], ["ic", `Repeat ICs (${icRep8.length})`], ["ven", `Repeat vendors (${venRep8.length})`]], which, (v) => setState({ qhseList: v }), "List"),
      ...sevSwitch("qhseSev8", s8)]),
    box(listNode));
  main.append(listBlock);  // the people table and the month on month go in above it (D-123)

  // ---------------- 5 · people and 6 · month on month (each its own severity switch, D-139; D-143: People filter row)
  const share = (has) => (rs, r) => { const b = baseRows(rs, r); return b.length ? pct(b.filter(has).length, b.length) : null; };
  const ppCnt = (bits) => (x) => { const i = ixOf(x), arr = withIC ? B.cntA : B.cntP; let n = 0; for (let k = 0; k < 4; k++) if (bits & (1 << k)) n += arr[i * 4 + k]; return n; };
  const metricsFor = (s) => {
    const bits = SEV_BITS[s], nm = SEV_NAME[s], has = hasS(bits), open = openS(bits), cntOf = ppCnt(bits);
    return [
      // D-126: live backlog for the people table (month on month leaves 'now' metrics out)
      { id: "open", label: `Open ${nm} sites (now)`, src: "q", kind: "now", good: "down", value: (rs) => rs.filter(open).length },
      { id: "audited", label: "Sites audited", src: "q", kind: "count", good: "up", value: (rs, r) => audited(rs, r).length, pick: audited },
      { id: "pct", label: `% sites with ${nm}`, src: "q", kind: "pct", good: "down", value: share(has), base: (rs, r) => baseRows(rs, r).length },
      { id: "pps", label: `${nm} punch points raised`, src: "q", kind: "count", good: "down", value: (rs, r) => audited(rs, r).reduce((t, x) => t + cntOf(x), 0) },
      { id: "close50", label: "Closure TAT P50", src: "q", kind: "days", good: "down", minBase: 15, value: (rs, r) => tatSummary(rectified(rs, r)).p50, base: (rs, r) => rectified(rs, r).length },
      { id: "close75", label: "Closure TAT P75", src: "q", kind: "days", good: "down", minBase: 15, value: (rs, r) => tatSummary(rectified(rs, r)).p75, base: (rs, r) => rectified(rs, r).length },
      { id: "close90", label: "Closure TAT P90", src: "q", kind: "days", good: "down", minBase: 15, value: (rs, r) => tatSummary(rectified(rs, r)).p90, base: (rs, r) => rectified(rs, r).length },
    ];
  };
  const pSrc = { q: { file: f, ci: c, rows, list } };
  const s6 = sevPick(state.qhseSev6), s7 = sevPick(state.qhseSev7);
  const bfP = blockFilters(state, setState, "qhsePeople", f, rows, { dims: [["region", "State"], ["cluster", "Cluster"]], title: "Filters" });
  const pSrcP = bfP.note ? { q: { ...pSrc.q, rows: rows.filter(bfP.keep) } } : pSrc;
  main.insertBefore(block(5, "People: COM / SOH / ZOH / AD / AVP", `${ctx.curText} · ${ctx.curRange} · pick a level and a metric: leaderboard / laggerboard on that metric (counts on the change vs the same days last month, rates and TATs on their value; people with little volume left out), every metric in the table below · AD / AVP once the mapping is shared`,
    ctrl(sevSwitch("qhseSev6", s6)), bfP.node, peopleBoard(metricsFor(s6), ctx, pSrcP, { state, setState, page: "qhse" })), listBlock);  // D-126, D-143
  main.insertBefore(block(6, "Month on month", `Full months and month to date, last 6 months · ${SEV_NAME[s7]} punch points`,
    ctrl(sevSwitch("qhseSev7", s7)), momTables(metricsFor(s7), ctx, pSrc, { state, setState, lane: false, fullFirst: true })), listBlock);
}
