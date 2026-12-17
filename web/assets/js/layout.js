// Shared page blocks (D-81, reworked in D-94 / D-110): month context, Month on month tables (MTD + full months, lane switch,
// State / Cluster filter row), People table (leaderboard / laggerboard + full table by COM / SOH / ZOH / AD / AVP), cluster x
// stage matrix, block filter rows, tier tables, list / panel drawers and deferred() for slow bodies. Pages pick what they need.
// Some older helpers here are no longer used by any page (glance, pace, drill, foldTable, the momTable alias).
// A page declares its metrics once; all blocks read the same definitions, so numbers can't disagree between blocks.
//
// Metric: { id, label, src, kind: 'count'|'pct'|'days'|'now'|'num' (2 decimals)|'calls' (calls per order), good: 'up'|'down',
//           value(rows, range) -> number|null, base?(rows, range) -> sample size, minBase?, kpi?, mom?, rank?, foot? }
// Sources: { [src]: { file, ci, rows } }  (rows already filtered by the global filters)
import { el, card, segmented, metricCard, dataTable, downloadCSV, projectList, caps, facetMenu } from "./ui.js";
import { monthKey, monthLabel, monthBounds, shiftMonth, fmtDay, label, isExpansion, matcher, stateOfCluster } from "./data.js";
import { delta } from "./metrics.js";
import { fmtInt, fmtPct } from "./stats.js";

export const LEVELS = [["cluster", "Cluster"], ["com", "COM"], ["soh", "SOH"], ["zoh", "ZOH"]];  // D-86: cluster, not city
const SKIP = new Set(["", "—", "Not mapped", "No cell", "Unknown"]);
const MOM_MONTHS = 6;

export const fmtD = (v) => (v == null ? "–" : (Number.isInteger(v) ? String(v) : v.toFixed(1)));
export function fmtKind(kind, v) {
  if (v == null || Number.isNaN(v)) return "–";
  if (kind === "pct") return fmtPct(v);
  if (kind === "days") return `${fmtD(v)} d`;
  if (kind === "num") return v.toFixed(2);  // D-124: e.g. calls per order
  if (kind === "calls") return fmtD(v);  // D-129: calls per order percentiles: "2", "1.5"
  return fmtInt(v);
}
const deltaKind = (kind) => (kind === "pct" ? "pct" : kind === "days" ? "days" : "count");
const GROUP = { count: "--g-volume", days: "--g-speed", pct: "--g-quality", now: "--g-now" };

// ---------------------------------------------------------------- month context
export function monthOptions(meta) {
  const out = [];
  let k = monthKey(meta.as_of_day);
  const first = monthKey(meta.trend_from_day);
  while (k >= first) { out.push(k); k = shiftMonth(k, -1); }
  return out;
}

/** The month a visit opens on: the month of the last complete day (D-97). */
export const defaultMonth = (meta) => monthKey(meta.as_of_day - 1);

// D-97: month to date runs to YESTERDAY (complete days); today's partial day is left out (ctx.today holds its range; no page shows it now).
export function monthContext(meta, key) {
  const asOf = meta.as_of_day, last = asOf - 1;
  const [a, b] = monthBounds(key);
  const live = key === monthKey(last) && last < b;
  const prevKey = shiftMonth(key, -1), [pa, pb] = monthBounds(prevKey);
  const span = live ? last - a : b - a;                       // days after the 1st that count
  const cur = [a, live ? last : b];
  const prevSame = live ? [pa, Math.min(pa + span, pb)] : [pa, pb];
  const cols = [], mtdCols = [];
  for (let i = MOM_MONTHS; i >= 1; i--) {
    const k = shiftMonth(key, -i), r = monthBounds(k);
    cols.push({ key: k, label: monthLabel(k), range: r });
    mtdCols.push({ key: k, label: monthLabel(k), range: [r[0], Math.min(r[0] + span, r[1])] });
  }
  const dayN = span + 1, days = b - a + 1;
  const rangeText = (r) => `${fmtDay(r[0])} – ${fmtDay(r[1])}`;
  return {
    key, live, cur, prevSame, prevFull: [pa, pb], prevKey, cols, mtdCols, asOf, last, today: [asOf, asOf],
    label: monthLabel(key), prevLabel: monthLabel(prevKey), dayN, days,
    curText: live ? `${monthLabel(key)} MTD` : monthLabel(key),
    prevText: live ? `${monthLabel(prevKey)} MTD` : monthLabel(prevKey),
    curRange: rangeText(cur), prevRange: rangeText(prevSame),
    sub: live ? `${monthLabel(key)} · ${rangeText(cur)} (day ${dayN} of ${days}, complete days) · vs ${rangeText(prevSame)} · today not counted yet`
              : `${monthLabel(key)} · full month · vs ${monthLabel(prevKey)}`,
  };
}

const val = (m, src, range) => m.value(src.rows, range);
const projected = (m, v, ctx) => (m.kind === "count" && ctx.live && v != null ? Math.round((v / ctx.dayN) * ctx.days) : v);

// ---------------------------------------------------------------- tooltips + project-list drawer (D-94)
let tipEl = null;
/** Every element with data-tip shows that text on hover / focus (multi-line with \n). */
export function initTooltips() {
  if (tipEl) return;
  tipEl = el("div", { class: "tip", role: "tooltip", hidden: true });
  document.body.append(tipEl);
  // D-130: a tip shows only once the pointer rests (~180 ms) and never while the page scrolls. Placing a tip measures the page, and
  // doing that for every cell the pointer crossed while scrolling made scrolling stutter.
  let timer = null, scrolling = 0, current = null;
  const place = (t) => {
    if (!t.isConnected) return;
    tipEl.textContent = t.getAttribute("data-tip");
    tipEl.hidden = false;
    const r = t.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    let x = r.left + r.width / 2 - w / 2, y = r.top - h - 8;
    if (y < 8) y = r.bottom + 8;
    x = Math.max(8, Math.min(x, window.innerWidth - w - 8));
    tipEl.style.left = `${x}px`; tipEl.style.top = `${y}px`;
  };
  const show = (e) => {
    const t = e.target.closest ? e.target.closest("[data-tip]") : null;
    if (t === current) return;
    current = t;
    clearTimeout(timer);
    if (!tipEl.hidden) tipEl.hidden = true;
    if (!t || Date.now() - scrolling < 200) return;
    timer = setTimeout(() => place(t), e.type === "focusin" ? 0 : 180);
  };
  document.addEventListener("mouseover", show, { passive: true });
  document.addEventListener("focusin", show);
  document.addEventListener("scroll", () => { scrolling = Date.now(); clearTimeout(timer); current = null; if (!tipEl.hidden) tipEl.hidden = true; }, { capture: true, passive: true });
}

let listEl = null;
// D-130: opening the drawer adds a step to the browser history, so the browser's Back (mouse back button, swipe, Alt+←) closes the
// drawer instead of leaving the page. ✕, Escape and a click outside take that step back off again.
let listStep = false;
/** Builds the shared side drawer, its scrim and the Escape / Back / page-change listeners, once. */
function ensureListEl() {
  if (!listEl) {
    listEl = el("aside", { class: "drawer list-drawer", "aria-hidden": "true" });
    const scrim = el("div", { class: "scrim list-scrim", hidden: true, onclick: () => closeList() });
    document.body.append(scrim, listEl);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeList(); });
    window.addEventListener("popstate", () => { if (listStep) { listStep = false; closeList(true); } });
    // leaving for another page from inside the drawer (e.g. "Open HOTO → Installation" in a cluster panel): just close it
    window.addEventListener("hashchange", () => { listStep = false; closeList(true); });
  }
}
function showDrawer(title, sub, body, back) {
  ensureListEl();
  listEl.replaceChildren(
    el("div", { class: "drawer-head" }, [
      back ? el("button", { class: "small-btn back-btn", type: "button", text: "← Back", onclick: back }) : null,
      el("div", { style: { flex: "1", minWidth: "0" } }, [el("h2", { text: title }), sub ? el("div", { class: "card-sub", text: sub }) : null]),
      el("button", { class: "icon-btn", type: "button", "aria-label": "Close", text: "✕", onclick: () => closeList() })]),
    el("div", { class: "drawer-body" }, body),
  );
  listEl.classList.add("open"); listEl.setAttribute("aria-hidden", "false");
  document.querySelector(".list-scrim").hidden = false;
  listEl.querySelector(".drawer-body").scrollTop = 0;
  if (!listStep) { try { history.pushState({ opsList: true }, ""); listStep = true; } catch { /* history blocked: Back leaves the page as before */ } }
}
/** A project list in the side drawer. `back` (optional) adds a Back button, e.g. to return to a cluster panel. */
export function openList({ title, sub, cols, rows, filename, noun, back }) {
  const numCol = cols.find((c) => c.num);
  showDrawer(title, sub, projectList(cols, rows, { searchKeys: cols.filter((c) => !c.num).map((c) => c.key), sortKey: numCol ? numCol.key : null, sortDir: -1,
    filename: filename || "projects.csv", noun: noun || (cols.some((c) => c.key === "sseid") ? "projects" : "rows") }), back);
}
/** Any content in the same side drawer (cluster panel, D-107). */
export function openPanel({ title, sub, body }) { showDrawer(title, sub, body, null); }
function closeList(fromHistory = false) {
  if (!listEl || !listEl.classList.contains("open")) return;
  listEl.classList.remove("open"); listEl.setAttribute("aria-hidden", "true");
  document.querySelector(".list-scrim").hidden = true;
  if (listStep && !fromHistory) { listStep = false; history.back(); }  // take the drawer's history step back off
}

/** Opens the list behind metric m for a range, when the metric can pick its rows and the source can list them. */
export function drill(m, s, range, ctx, title) {
  if (!m.pick || !s.list) return null;
  return () => {
    const rows = m.pick(s.rows, range);
    openList({ title: title || m.label, sub: `${fmtInt(rows.length)} projects${range ? ` · ${fmtDay(range[0])} – ${fmtDay(range[1])}` : " · live"}`,
      cols: s.list.cols, rows: rows.map(s.list.row), filename: `${m.id}_${ctx.key}.csv` });
  };
}

function tipText(m, ctx, s) {
  const lines = [m.label, m.hint || ""];
  if (m.kind === "now") {
    lines.push("Live count, as of the latest refresh.");
    if (m.at) { const w = m.at(s.rows, ctx.asOf - 7); if (w != null) lines.push(`One week ago: ${fmtKind("count", w)}`); }
  } else {
    lines.push(`${ctx.curText} (${ctx.curRange}): ${fmtKind(m.kind, val(m, s, ctx.cur))}`);
    lines.push(`${ctx.live ? "Same days last month" : ctx.prevLabel} (${ctx.prevRange}): ${fmtKind(m.kind, val(m, s, ctx.prevSame))}`);
    if (ctx.live) lines.push(`${ctx.prevLabel} full month: ${fmtKind(m.kind, val(m, s, ctx.prevFull))}`);
    if (ctx.live && m.kind === "count") {
      const full = val(m, s, ctx.prevFull), v = val(m, s, ctx.cur);
      if (full) lines.push(`${Math.round((100 * v) / full)}% of ${ctx.prevLabel}'s full month reached · day ${ctx.dayN} of ${ctx.days} (${Math.round((100 * ctx.dayN) / ctx.days)}% of the month)`);
    }
  }
  if (m.pick && s.list) lines.push("Click the number for the project list.");
  return lines.filter(Boolean).join("\n");
}

// ---------------------------------------------------------------- 1. at a glance
export function glance(metrics, ctx, sources, opts = {}) {
  return el("div", { class: "grid metrics" }, metrics.filter((m) => m.kpi).map((m) => {
    const s = sources[m.src];
    const goTo = opts.links && opts.links[m.id] ? () => { location.hash = opts.links[m.id]; } : null;
    let node;
    if (m.kind === "now") {
      const v = val(m, s, null), w = m.at ? m.at(s.rows, ctx.asOf - 7) : null;
      node = metricCard({ label: m.label, value: fmtKind("count", v), now: true, group: GROUP.now,
        delta: w != null ? delta(v, w, "count", m.good) : null, prevText: w != null ? `one week ago: ${fmtKind("count", w)}` : null,
        foot: m.foot ? m.foot(s.rows) : null });
      wire(node, drill(m, s, null, ctx), goTo);
    } else {
      const v = val(m, s, ctx.cur), p = val(m, s, ctx.prevSame);
      const full = ctx.live ? val(m, s, ctx.prevFull) : null;
      const unit = m.kind === "days" ? "d" : null;
      const shown = m.kind === "days" ? fmtD(v) : fmtKind(m.kind, v);
      node = metricCard({
        label: m.label, value: shown, unit, group: GROUP[m.kind],
        delta: delta(v, p, deltaKind(m.kind), m.good),
        prevText: `${ctx.live ? "same days last month" : ctx.prevLabel}: ${fmtKind(m.kind, p)}`,
        foot: ctx.live ? `${ctx.prevLabel} full month: ${fmtKind(m.kind, full)}` : (m.foot ? m.foot(s.rows) : null),
      });
      wire(node, drill(m, s, ctx.cur, ctx), goTo);
      // merged TAT card: P50 is the headline, P75 / P90 (with their change) on one line underneath
      if (m.also) {
        const items = m.also.map((id) => metrics.find((x) => x.id === id)).filter(Boolean).map((o) => {
          const os = sources[o.src], ov = val(o, os, ctx.cur), op = val(o, os, ctx.prevSame), od = delta(ov, op, deltaKind(o.kind), o.good);
          return el("span", { class: "m-also-item" }, [el("small", { text: o.short || o.label }), fmtKind(o.kind, ov), od ? el("span", { class: `delta ${od.tone}`, text: `${od.arrow} ${od.text}` }) : null]);
        });
        node.querySelector(".m-row").after(el("div", { class: "m-also" }, items));
      }
    }
    let tip = tipText(m, ctx, s);
    if (m.also) tip += "\n" + m.also.map((id) => metrics.find((x) => x.id === id)).filter(Boolean).map((o) => `${o.label}: ${fmtKind(o.kind, val(o, sources[o.src], ctx.cur))} (same days last month ${fmtKind(o.kind, val(o, sources[o.src], ctx.prevSame))})`).join("\n");
    node.setAttribute("data-tip", tip);
    return node;
  }));
}

/** Number opens the project list; with onPage, the rest of the card links to a page (Yesterday tiles use the list only). */
export function wire(node, onList, onPage) {
  const v = node.querySelector(".m-value");
  if (onList && v) {
    v.classList.add("clickable"); v.setAttribute("role", "button"); v.setAttribute("tabindex", "0");
    v.addEventListener("click", (e) => { e.stopPropagation(); onList(); });
    v.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.stopPropagation(); onList(); } });
  }
  if (onPage) {
    node.classList.add("linked"); node.setAttribute("role", "link"); node.setAttribute("tabindex", "0");
    node.addEventListener("click", onPage); node.addEventListener("keydown", (e) => { if (e.key === "Enter") onPage(); });
  }
}

// ---------------------------------------------------------------- 2. month on month: MTD table + full-month table (D-94)
// Lane switch above the two tables (D-118): All lanes, or one lane at a time, inside the top bar's filters.
export const LANE_ORDER = ["PSU", "FL Direct", "FL NBFC", "Name change", "LC only", "Phase change"];
// D-131: how a project gets its one lane (pipeline/common/dims.py lane(), D-95), shown on the lane switch
const LANE_TIP = "Lanes do not overlap: each project sits in exactly one, taken in this order: PSU (payment lane PSU) > Phase change > Name change > LC only (load change outside MH; in MH a load change alone stays in FL NBFC / FL Direct) > FL NBFC / FL Direct (no permit change, by payment lane). So a project with both a name change and a phase change is in Phase change, and a PSU project with any permit change is in PSU. Before HOTO (Order -> HOTO only) = orders whose project does not exist yet, so their permit changes are not known.";
/** Lanes present in the sources' rows (top-bar filters already applied) and the sources narrowed to one lane ("all": untouched). */
function laneScope(sources, lane) {
  const present = new Set();
  for (const s of Object.values(sources)) {
    const li = s.ci ? s.ci.lane : null;
    if (li == null) continue;
    const labels = s.file.dims.lane || [], seen = new Set();
    for (const r of s.rows) seen.add(r[li]);
    for (const i of seen) if (labels[i]) present.add(labels[i]);
  }
  const lanes = [...LANE_ORDER.filter((l) => present.has(l)), ...[...present].filter((l) => !LANE_ORDER.includes(l)).sort()];
  const cur = lane && lane !== "all" && lanes.includes(lane) ? lane : "all";
  if (cur === "all") return { lanes, cur, sources };
  const narrowed = {};
  for (const [k, s] of Object.entries(sources)) {
    const keep = s.ci && s.ci.lane != null ? matcher(s.file, { lane: [cur] }, s.ci) : () => true;
    narrowed[k] = { ...s, rows: s.rows.filter(keep) };
  }
  return { lanes, cur, sources: narrowed };
}

/**
 * Month on month: MTD table + full-month table (D-94). opts = { state, setState } adds the lane switch on top (D-118, shared
 * state `momLane`) and (D-139) a State -> Cluster filter row that narrows only these two tables (saved per page, key
 * `mom:<page>` or opts.filterKey). opts.lane = false: no lane switch; opts.fullFirst: the full-month table above the MTD one.
 * A rate or TAT cell that rests on fewer than minBase projects (default 20) is greyed, its count in the tooltip.
 */
export function momTables(metrics, ctx, sourcesIn, opts = {}) {
  return later("mom", () => momTables_(metrics, ctx, sourcesIn, opts));
}

// D-130: the people and month on month tables are the slowest part of a page. They are drawn just after the top of the page shows,
// in their own step, in a box that keeps the height they had last time (so the page doesn't jump when a switch redraws it).
// D-133: the boxes wait in one queue, built in steps of about 150 ms (the first after the first paint, the next ones as soon as the browser
// has had a turn); each box's height is read in the next frame
// (reading it right after each build forced a full page layout per box, about a second on a long page).
const lastHeight = new Map();
const laterQueue = [];
function runLater() {
  const t0 = performance.now();
  while (laterQueue.length) {
    laterQueue.shift()();
    if (laterQueue.length && performance.now() - t0 > 150) { setTimeout(runLater, 0); return; }  // yield to input / paint, then go on
  }
}
function later(kind, build) {
  const key = `${location.hash.split("?")[0]}|${kind}`;
  const box = el("div", { class: "later" });
  const h = lastHeight.get(key);
  box.style.minHeight = `${h || 160}px`;
  box.append(el("div", { class: "count later-note", text: "Working out the numbers…" }));
  laterQueue.push(() => {
    if (!box.isConnected) return;  // the page was redrawn in the meantime
    let node;
    try { node = build(); } catch (err) { console.error(err); node = el("div", { class: "empty", text: `Could not draw this table: ${err.message}` }); }
    box.replaceChildren(node);
    box.style.minHeight = "";
    requestAnimationFrame(() => { if (box.isConnected) lastHeight.set(key, box.offsetHeight); });
  });
  if (laterQueue.length === 1) requestAnimationFrame(() => setTimeout(runLater, 0));
  return box;
}
// D-133: any block's slow body can use the same step (HOTO -> Installation blocks 3-10, Install -> Commissioning blocks 2, 5, 8)
export const deferred = later;

function momTables_(metrics, ctx, sourcesAll, opts = {}) {
  const rows = metrics.filter((m) => m.kind !== "now" && m.mom !== false);
  const canSet = typeof opts.setState === "function";
  // D-139: State -> Cluster filter row on every page's month on month (options from the first source that has both dims)
  const hasGeo = (s) => s && s.ci && s.ci.region != null && s.ci.cluster != null;
  const prim = canSet ? Object.values(sourcesAll).find(hasGeo) : null;
  const bf = prim ? blockFilters(opts.state || {}, opts.setState, opts.filterKey || `mom:${location.hash.split("?")[0].replace(/^#\/?/, "") || "home"}`,
    { dims: prim.file.dims, ci: prim.ci }, prim.rows, { dims: [["region", "State"], ["cluster", "Cluster"]], title: "Filters" }) : null;
  const sourcesIn = bf && bf.note ? Object.fromEntries(Object.entries(sourcesAll).map(([k, s]) => [k, hasGeo(s) ? { ...s, rows: s.rows.filter(bf.keepIn(s.file, s.ci)) } : s])) : sourcesAll;
  const withLane = canSet && opts.lane !== false;
  const { lanes, cur: lane, sources } = withLane ? laneScope(sourcesIn, opts.state ? opts.state.momLane : "all") : { lanes: [], cur: "all", sources: sourcesIn };
  const laneNote = (lane === "all" ? "" : ` · ${lane} lane only`) + (bf ? bf.note : "");
  const cell = (m, s, range, cls = "num") => {
    const v = val(m, s, range);
    const n = v != null && m.base && (m.kind === "pct" || m.kind === "days") ? m.base(s.rows, range) : null;
    const low = n != null && n < (m.minBase ?? 20);
    // D-125: a row may carry a share (m.share -> %), shown small next to the value, e.g. "612 · 45%"
    const sh = v != null && m.share ? m.share(s.rows, range) : null;
    return el("td", { class: `${cls}${low ? " low-n" : ""}`,
      "data-tip": low ? `Based on only ${fmtInt(n)} project${n === 1 ? "" : "s"}: too few to read much into` : sh != null && m.shareTip ? m.shareTip : null },
    [fmtKind(m.kind, v), sh != null ? el("small", { class: "mom-share", text: ` · ${Math.round(sh)}%` }) : null]);
  };
  const out = [];
  if (bf) out.push(bf.node);
  if (withLane && lanes.length > 1) {
    out.push(el("div", { class: "mom-lane" }, [
      segmented([["all", "All lanes"], ...lanes.map((l) => [l, l])], lane, (v) => opts.setState({ momLane: v }), "Lane"),
      el("span", { class: "mom-lane-note", "data-tip": LANE_TIP, text: `${lane === "all" ? "Pick a lane to see both tables for that lane only" : `Both tables: ${lane} lane only · the rest of the page follows the top bar`} · ⓘ how projects are put in lanes` }),
    ]));
  }
  if (ctx.live) {
    const head = el("tr", {}, [el("th", { text: "Metric" }), ...ctx.mtdCols.map((c) => el("th", { class: "num", text: `${c.label} MTD`, "data-tip": `${fmtDay(c.range[0])} – ${fmtDay(c.range[1])}` })),
      el("th", { class: "num cur", text: ctx.curText, "data-tip": ctx.curRange }), el("th", { class: "num", text: "vs last month" })]);
    const body = rows.map((m) => {
      const s = sources[m.src], v = val(m, s, ctx.cur), p = val(m, s, ctx.mtdCols.at(-1).range), d = delta(v, p, deltaKind(m.kind), m.good);
      return el("tr", {}, [el("td", { text: m.label, "data-tip": m.hint || null }),
        ...ctx.mtdCols.map((c) => cell(m, s, c.range)),
        cell(m, s, ctx.cur, "num cur"),
        el("td", { class: `num ${d ? `tone-${d.tone}` : ""}`, text: d ? `${d.arrow} ${d.text}` : "–" })]);
    });
    out.push(card("Month to date, month on month", `Day 1 – ${ctx.dayN} of each month (complete days) · hover a month for its dates${laneNote}`,
      el("div", { class: "table-wrap" }, el("table", { class: "data mom" }, [el("thead", {}, head), el("tbody", {}, body)]))));
  }
  const curHead = ctx.live ? `${ctx.label} to date` : ctx.label;
  const head = el("tr", {}, [el("th", { text: "Metric" }), ...ctx.cols.map((c) => el("th", { class: "num", text: c.label })),
    el("th", { class: "num cur", text: curHead, "data-tip": ctx.live ? `${ctx.curRange} (complete days)` : null }),
    el("th", { class: "num", text: ctx.live ? `vs ${ctx.prevLabel} full` : `vs ${ctx.prevLabel}`, "data-tip": ctx.live ? "Counts: share of last month's full total reached so far. Rates and TATs: change vs last month's full-month value." : null })]);
  const body = rows.map((m) => {
    const s = sources[m.src], v = val(m, s, ctx.cur), p = val(m, s, ctx.prevFull);
    const share = ctx.live && m.kind === "count";
    const d = share ? null : delta(v, p, deltaKind(m.kind), m.good);
    const changeCell = share
      ? el("td", { class: "num", text: p ? `${Math.round((100 * v) / p)}% of ${ctx.prevLabel}` : "–", "data-tip": `Day ${ctx.dayN} of ${ctx.days} = ${Math.round((100 * ctx.dayN) / ctx.days)}% of the month gone` })
      : el("td", { class: `num ${d ? `tone-${d.tone}` : ""}`, text: d ? `${d.arrow} ${d.text}` : "–" });
    return el("tr", {}, [el("td", { text: m.label, "data-tip": m.hint || null }),
      ...ctx.cols.map((c) => cell(m, s, c.range)),
      cell(m, s, ctx.cur, "num cur"), changeCell]);
  });
  const fullCard = card("Full month, month on month", (ctx.live ? `Last 6 full months · ${ctx.label} so far, as a share of last month (counts) or vs last month (rates, TATs)` : "Last 6 full months") + laneNote,
    el("div", { class: "table-wrap" }, el("table", { class: "data mom" }, [el("thead", {}, head), el("tbody", {}, body)])));
  // D-139: opts.fullFirst puts the full-month table above the MTD one (QHSE)
  const mtdAt = out.findIndex((n) => n.classList && n.classList.contains("card"));
  if (opts.fullFirst && mtdAt >= 0) out.splice(mtdAt, 0, fullCard); else out.push(fullCard);
  return el("div", { class: "stack" }, out);
}
export const momTable = momTables;  // old name; no page uses it now

// ---------------------------------------------------------------- needs action: exception cards (D-94, D-99)
// defs: [{label, value, valueText?, tone:'bad'|'warn'|'ok', rule, sub?, onClick?}]
/**
 * Needs action (D-94, D-109). With `groups` ([[key, title], ...] in the order to act) the cards are laid out as labelled rows:
 * worst first within a row (red, then amber, keeping the given order), and cards with nothing to do (green) shrink to small
 * 'all clear' chips at the end of their row; a group given as [key, title, { keepOrder: true }] keeps its cards in the given
 * (stage) order. Without `groups`: one grid, as before.
 */
export function exceptions(defs, groups) {
  if (groups && groups.length) {
    const rank = { bad: 0, warn: 1, ok: 2 };
    const toneOf = (d) => d.tone || (d.value ? "bad" : "ok");
    const rows = groups.map(([key, title, opt], i) => {
      const ds = defs.filter((d) => (d.group || groups[0][0]) === key);
      if (!ds.length) return null;
      const act = ds.filter((d) => toneOf(d) !== "ok").map((d, j) => ({ d, j })).sort((a, b) => (opt && opt.keepOrder ? 0 : rank[toneOf(a.d)] - rank[toneOf(b.d)]) || a.j - b.j).map((x) => x.d);
      const clear = ds.filter((d) => toneOf(d) === "ok");
      const chips = clear.map((d) => el(d.onClick && d.value ? "button" : "span", { type: d.onClick && d.value ? "button" : null, class: "exc-chip", "data-tip": `${d.label}
Rule: ${d.rule}`,
        onclick: d.onClick && d.value ? d.onClick : null }, [el("span", { class: "exc-chip-ok", text: "✓" }), `${d.label}: ${d.valueText != null ? d.valueText : fmtInt(d.value)}`]));
      return el("div", { class: "exc-row", style: `--n: ${Math.max(1, act.length)}` }, [
        el("div", { class: "exc-row-head" }, [el("span", { class: "exc-row-n", text: String(i + 1) }), el("span", { text: title }),
          !act.length ? el("span", { class: "exc-row-ok", text: "all clear" }) : null]),
        act.length ? exceptions(act) : null,
        chips.length ? el("div", { class: "exc-chips" }, chips) : null,
      ]);
    }).filter(Boolean);
    // renumber shown rows 1..n
    rows.forEach((r, i) => { r.querySelector(".exc-row-n").textContent = String(i + 1); });
    return el("div", { class: "exc-rows" }, rows);
  }
  return el("div", { class: "grid exc-grid" }, defs.map((d) => {
    const tone = d.tone || (d.value ? "bad" : "ok");
    const node = el("div", { class: `card exc ${tone}${d.onClick ? " linked" : ""}`, "data-tip": `${d.label}\nRule: ${d.rule}${d.onClick ? "\nClick for the list." : ""}`,
      role: d.onClick ? "button" : null, tabindex: d.onClick ? "0" : null }, [
      el("div", { class: "exc-value", text: d.valueText != null ? d.valueText : fmtInt(d.value) }),
      el("div", { class: "exc-label", text: d.label }),
      d.sub ? el("div", { class: "exc-sub", text: d.sub }) : null,
      el("div", { class: "exc-rule", text: d.rule }),
    ]);
    if (d.onClick) { node.addEventListener("click", d.onClick); node.addEventListener("keydown", (e) => { if (e.key === "Enter") d.onClick(); }); }
    return node;
  }));
}

// ---------------------------------------------------------------- pace (D-94)
// items: [{label, mtd, today?, target?, targetToDate?, stretch?, lastFull, lastSame, onClick?, sub?}]
export function pace(items, ctx) {
  // Reference layout (D-107): title · big number · "Plan MTD: X · Y% achieved" · bar · "±% vs N LMTD · run rate" · "Month plan · required run rate".
  // Plan cards: achieved = done ÷ plan MTD (the plan's daily curve to yesterday; straight line when the plan has no curve, e.g. MOP).
  // No-plan cards: the yardstick is last month to the same day (LMTD), D-106. Projection and the rest are in the tooltip.
  return el("div", { class: "grid pace-grid" }, items.map((it) => {
    const rr = ctx.dayN ? it.mtd / ctx.dayN : 0, left = Math.max(1, ctx.days - ctx.dayN);
    const hasPlan = !!it.target;
    const goal = hasPlan ? it.target : it.lastFull;
    const planCurve = hasPlan && it.targetToDate != null;
    const yard = hasPlan ? (planCurve ? it.targetToDate : (it.target * ctx.dayN) / ctx.days) : (it.lastSame || null);  // plan MTD, or LMTD
    const ach = yard ? (100 * it.mtd) / yard : null;
    const tone = ach == null ? "flat" : ach >= 90 ? "good" : ach >= 75 ? "warn" : "bad";  // D-99: amber below 90%, red below 75%
    const proj = yard && goal ? Math.round((it.mtd / yard) * goal) : Math.round(rr * ctx.days);
    const need = goal ? Math.max(0, (goal - it.mtd) / left) : null;
    const d = delta(it.mtd, it.lastSame, "count", "up");
    // no plan: LMTD is a benchmark, not a target, so show how far behind / ahead of it (D-107 refined): amber up to 10% behind, red beyond
    const gap = !hasPlan && it.lastSame ? (100 * (it.mtd - it.lastSame)) / it.lastSame : null;
    const gapTone = gap == null ? "flat" : gap >= 0 ? "good" : gap >= -10 ? "warn" : "bad";
    const gapTxt = gap == null ? "–" : Math.abs(gap) < 0.05 ? "level with LMTD" : `${gap > 0 ? "▲" : "▼"} ${Math.abs(gap).toFixed(1)}% ${gap > 0 ? "ahead of" : "behind"} LMTD`;
    const tip = [`${it.label}${it.sub ? ` (${it.sub})` : ""}, ${ctx.curRange}: ${fmtInt(it.mtd)}`, it.today != null ? `Today so far (partial, not counted): ${fmtInt(it.today)}` : "",
      hasPlan ? `Plan MTD ${fmtInt(Math.round(yard))} = what the plan expects by the end of ${ctx.dayN === 1 ? "day 1" : `day ${ctx.dayN}`} (${planCurve ? "the plan's daily curve" : `month plan × ${ctx.dayN}/${ctx.days} days, no daily curve`}) · achieved ${ach != null ? Math.round(ach) : "–"}%`
        : `No plan: benchmark = ${ctx.prevLabel} to the same day (LMTD ${fmtInt(it.lastSame)}) · ${gapTxt}`,
      hasPlan ? `Month plan (base) ${fmtInt(it.target)}${it.stretch ? ` · stretch (aggressive) ${fmtInt(it.stretch)}` : ""} · ${fmtInt(Math.round((100 * it.mtd) / it.target))}% of the month done` : `${ctx.prevLabel} full month ${fmtInt(it.lastFull)} · ${goal ? Math.round((100 * it.mtd) / goal) : "–"}% of it done`,
      `Same days last month (LMTD): ${fmtInt(it.lastSame)}${d ? ` · ${d.arrow} ${d.text}` : ""}`,
      `Run rate ${rr.toFixed(1)}/day · projected month-end ${fmtInt(proj)}${goal ? ` (${Math.round((100 * proj) / goal)}% of ${hasPlan ? "plan" : ctx.prevLabel})` : ""}${yard ? " = done ÷ yardstick to date × month total" : ""}`,
      need != null ? `Required run rate ${need.toFixed(1)}/day for the remaining ${left} days to reach ${hasPlan ? "the plan" : `${ctx.prevLabel}'s total`}` : ""].filter(Boolean).join("\n");
    const achTxt = ach == null ? "–" : `${Math.round(ach)}%`;
    const node = el("div", { class: `card pace2${it.onClick ? " linked" : ""}`, "data-tip": tip }, [
      el("div", { class: "p2-title" }, [it.label, it.sub ? el("span", { text: ` · ${it.sub}` }) : null]),
      el("div", { class: "p2-value", text: fmtInt(it.mtd) }),
      el("div", { class: "p2-line" }, hasPlan
        ? [`Plan MTD: ${fmtInt(Math.round(yard))} ·`, el("b", { class: tone, text: `${achTxt} achieved` })]
        : [`LMTD: ${fmtInt(it.lastSame)} ·`, el("b", { class: gapTone, text: gapTxt })]),
      hasPlan ? el("div", { class: "pace-bar" }, el("i", { class: tone, style: { width: `${ach == null ? 0 : Math.min(100, ach)}%` } })) : null,
      el("div", { class: "p2-line" }, hasPlan
        ? [el("span", { class: "nowrap" }, [d ? el("span", { class: `delta ${d.tone}`, text: `${d.arrow} ${d.text}` }) : null, ` vs ${fmtInt(it.lastSame)} LMTD`]), el("span", { class: "nowrap", text: `· run rate ${rr.toFixed(1)}/day` })]
        : [`Run rate ${rr.toFixed(1)}/day`]),
      el("div", { class: "p2-line muted", text: hasPlan ? `Month plan ${fmtInt(it.target)} · required run rate ${need.toFixed(1)}/day` : `${ctx.prevLabel} full month ${fmtInt(it.lastFull)} · required run rate ${need != null ? need.toFixed(1) : "–"}/day` }),
    ]);
    if (it.onClick) { node.setAttribute("role", "link"); node.setAttribute("tabindex", "0"); node.addEventListener("click", it.onClick); }
    return node;
  }));
}

// ---------------------------------------------------------------- 3 + 4. rankings
const groupMemo = new WeakMap();  // D-130: one grouping per rows array and level, shared by every metric (so their caches hit)
function groupRows(src, dim) {
  let m = groupMemo.get(src.rows);
  if (!m) { m = new Map(); groupMemo.set(src.rows, m); }
  if (!m.has(dim)) m.set(dim, groupRows_(src, dim));
  return m.get(dim);
}
function groupRows_(src, dim) {
  const g = new Map();
  for (const r of src.rows) {
    const k = label(src.file, dim, r[src.ci[dim]]);
    if (SKIP.has(k)) continue;
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(r);
  }
  return g;
}

/** One row per group: value now, value same days last month, change, sample size; groups below the minimum sample are left out. */
function scoreGroups(m, ctx, sources, dim) {
  const src = sources[m.src];
  const out = [];
  for (const [name, rows] of groupRows(src, dim)) {
    if (m.kind === "now") {
      const v = m.value(rows, null);
      if (v == null) continue;
      out.push({ name, v, p: null, d: null, base: rows.length, score: v });
      continue;
    }
    const v = m.value(rows, ctx.cur), p = m.value(rows, ctx.prevSame);
    const base = m.base ? m.base(rows, ctx.cur) : (m.kind === "count" ? Math.max(v || 0, p || 0) : rows.length);
    const min = m.minBase ?? (m.kind === "count" ? 10 : 20);
    if (v == null || base < min) continue;
    const d = delta(v, p, deltaKind(m.kind), m.good);
    // counts rank on change vs same days last month (a big COM / SOH isn't "leading" just because it's big); rates on their value
    const score = m.kind === "count" ? (p ? (100 * (v - p)) / p : null) : v;
    if (score == null) continue;
    out.push({ name, v, p, d, base, score, vol: m.volume ? m.volume(rows, ctx.cur) : null });
  }
  return out;
}

function boardList(rows, m, tone) {
  const box = el("div", { class: "board-list" });
  if (!rows.length) box.append(el("div", { class: "count", text: "Not enough volume to rank." }));
  rows.forEach((r, i) => box.append(el("div", { class: "board-row" }, [
    el("span", { class: "att-rank", text: String(i + 1) }),
    el("span", { class: "board-name", text: r.name, title: r.name }),
    // D-134: a rate with a volume shows it next to the value, e.g. "18% · 12 of 66"
    r.vol ? el("span", { class: "board-val", "data-tip": m.volLabel ? `${m.volLabel}: ${fmtInt(r.vol[0])} of ${fmtInt(r.vol[1])}` : null }, [fmtKind(m.kind, r.v), el("small", { class: "board-vol", text: ` · ${fmtInt(r.vol[0])} of ${fmtInt(r.vol[1])}` })])
      : el("span", { class: "board-val", text: fmtKind(m.kind === "now" ? "count" : m.kind, r.v) }),
    r.d ? el("span", { class: `delta ${r.d.tone}`, text: `${r.d.arrow} ${r.d.text}` }) : el("span", { class: `board-tag ${tone}` }),
  ])));
  return box;
}

export function rankings(metrics, ctx, sources, { level, metricId, onLevel, onMetric, page, levels = LEVELS }) {
  const rankable = metrics.filter((m) => m.rank !== false);
  const m = rankable.find((x) => x.id === metricId) || rankable.find((x) => x.kind !== "now") || rankable[0];  // default: the page's first period metric
  const dim = levels.some(([k]) => k === level) ? level : levels[0][0];
  const dimLabel = levels.find(([k]) => k === dim)[1];
  const scored = scoreGroups(m, ctx, sources, dim);
  const better = m.good === "up" ? (a, b) => b.score - a.score : (a, b) => a.score - b.score;
  const sorted = [...scored].sort(better);
  const lagN = Math.min(5, Math.floor(sorted.length / 2)), leadN = Math.min(5, sorted.length - lagN);  // never the same name on both boards
  const leaders = sorted.slice(0, leadN);
  const laggers = sorted.slice(sorted.length - lagN).reverse();
  const how = m.kind === "now" ? "live count" : m.kind === "count" ? `change vs ${ctx.live ? "same days last month" : ctx.prevLabel}` : `${ctx.curText} value`;
  const sel = el("select", { class: "mini-select", "aria-label": "Metric to rank" }, rankable.map((x) => el("option", { value: x.id, text: x.label, selected: x.id === m.id })));
  sel.addEventListener("change", () => onMetric(sel.value));
  const controls = el("div", { class: "rank-controls" }, [
    segmented(levels, dim, onLevel, "Rank by level"), el("span", { class: "rank-label", text: "Metric" }), sel,
    el("span", { class: "count", text: `Ranked on ${how} · ${scored.length} ${dimLabel}s with enough volume` }),
  ]);
  // live counts (backlogs) have no "leaders": the best are simply the ones with nothing open, so show the biggest backlogs only
  const boards = m.kind === "now"
    ? el("div", { class: "grid" }, [el("div", { class: "card board bad" }, [el("div", { class: "board-head", text: `Biggest backlog · top 10 ${dimLabel}` }),
        boardList([...scored].sort((a, b) => b.score - a.score).filter((r) => r.score > 0).slice(0, 10), m, "bad")])])
    : el("div", { class: "grid two" }, [
      el("div", { class: "card board good" }, [el("div", { class: "board-head", text: `Leaderboard · top 5 ${dimLabel}` }), boardList(leaders, m, "good")]),
      el("div", { class: "card board bad" }, [el("div", { class: "board-head", text: `Laggerboard · bottom 5 ${dimLabel}` }), boardList(laggers, m, "bad")]),
    ]);
  // the table shows every period metric except table: false ones, including rank: false ones kept out of the dropdown (e.g.
  // lane shares with no good / bad side); live counts only when rankable
  return el("div", {}, [controls, boards, rankTable(metrics.filter((x) => x.table !== false && x.kind !== "now" || (x.kind === "now" && x.rank !== false)), ctx, sources, dim, dimLabel, page)]);
}

function rankTable(metrics, ctx, sources, dim, dimLabel, page) {
  const byName = new Map();
  for (const m of metrics) {
    const src = sources[m.src];
    for (const [name, rows] of groupRows(src, dim)) {
      const r = byName.get(name) || { name };
      if (m.kind === "now") r[`v_${m.id}`] = m.value(rows, null);
      else {
        const v = m.value(rows, ctx.cur), p = m.value(rows, ctx.prevSame);
        r[`v_${m.id}`] = v;
        if (m.volume) { const vol = m.volume(rows, ctx.cur); r[`n_${m.id}`] = vol[0]; r[`b_${m.id}`] = vol[1]; }
        const d = delta(v, p, deltaKind(m.kind), m.good);
        r[`d_${m.id}`] = d ? (m.kind === "count" ? (p ? Math.round((1000 * (v - p)) / p) / 10 : null) : Math.round(10 * (v - p)) / 10) : null;
      }
      byName.set(name, r);
    }
  }
  const rows = [...byName.values()];
  const cols = [{ key: "name", label: dimLabel }];
  // D-135: at SOH level, the cells their projects sit in (main cell + how many more), the top 12 on hover, all in the CSV
  const cells = dim === "soh" ? sohCells(metrics, ctx, sources) : null;
  if (cells) {
    for (const r of rows) { const c = cells.byName.get(r.name); r.cells = c ? c.text : "–"; r.cellTip = c ? c.tip : ""; r.cellAll = c ? c.all : ""; }
    cols.push({ key: "cells", label: "Cells", tip: `Cells of the SOH's ${cells.what} since ${cells.since} (other data on the page when there are none): the main cell, then +N = more cells holding 5% or more of them; hover for the top 12 cells, Export CSV for all`,
      width: 190, fmt: (v, r) => el("span", { "data-tip": r.cellTip, text: v }), csv: (v, r) => r.cellAll });
  }
  for (const m of metrics) {
    cols.push({ key: `v_${m.id}`, label: m.label, num: true, fmt: (v) => fmtKind(m.kind === "now" ? "count" : m.kind, v), csv: (v) => v });
    if (m.volume) cols.push({ key: `n_${m.id}`, label: m.volLabel || "Volume", num: true, fmt: (v, r) => (v == null ? "" : `${fmtInt(v)} / ${fmtInt(r[`b_${m.id}`])}`), csv: (v) => v });
    if (m.kind !== "now") cols.push({ key: `d_${m.id}`, label: m.kind === "count" ? "Δ %" : m.kind === "pct" ? "Δ pts" : "Δ d", num: true, fmt: (v) => (v == null ? "" : `${v > 0 ? "+" : ""}${v}`), csv: (v) => v });
  }
  const first = metrics[0];
  const exportBtn = el("button", { class: "small-btn", type: "button", text: "Export CSV", onclick: () => downloadCSV(`${page}_${dim}_${ctx.key}.csv`, cols, rows) });
  return card(`All ${dimLabel}s`, `${ctx.curText} · Δ vs ${ctx.live ? "same days last month" : ctx.prevLabel} · click a header to sort`,
    dataTable(cols, rows, { sortKey: `v_${first.id}`, sortDir: -1, maxHeight: 420 }), [el("span", { class: "count", text: `${rows.length} rows` }), exportBtn]);
}

/** D-135: SOH -> cells: the cells of the SOH's rows since the first of the 6 full months the month on month shows (each source's first
 *  *_day column), main cell first. From the page's main source (its first period metric); an SOH with no rows there since then
 *  takes its cells from the page's other sources. */
const CELL_NOUN = { hoto_day: "HOTOs", installed_day: "installs", install_day: "installed sites", order_day: "orders", created_day: "tickets", comm_day: "commissioned projects" };
function sohCells(metrics, ctx, sources) {
  const main = metrics.find((x) => x.kind !== "now" && sources[x.src] && sources[x.src].ci.cell != null);
  if (!main) return null;
  const srcs = [...new Set([main.src, ...metrics.map((x) => x.src)])].map((k) => sources[k]).filter((x) => x && x.ci.cell != null && x.ci.soh != null);
  const from = ctx.cols.length ? Math.min(...ctx.cols.map((c) => c.range[0])) : -Infinity;
  const since = from === -Infinity ? "the start of the data" : monthLabel(monthKey(from));
  const byName = new Map();
  for (const src of [...new Set(srcs)]) {
    const dayKey = Object.keys(src.ci).find((k) => k.endsWith("_day")), noun = CELL_NOUN[dayKey] || "projects";
    for (const [name, rs] of groupRows(src, "soh")) {
      if (byName.has(name)) continue;
      const cnt = new Map(); let n = 0;
      for (const x of rs) {
        if (dayKey && !(x[src.ci[dayKey]] >= from)) continue;
        const c = label(src.file, "cell", x[src.ci.cell]); if (!c || SKIP.has(c)) continue;
        cnt.set(c, (cnt.get(c) || 0) + 1); n += 1;
      }
      if (!n) continue;
      const top = [...cnt].sort((a, b) => b[1] - a[1]), more = top.slice(1).filter(([, v]) => v / n >= 0.05).length;
      const pctOf = (v) => `${Math.round((100 * v) / n)}%`;
      byName.set(name, { text: top[0][0] + (more ? ` +${more}` : ""), all: top.map(([k, v]) => `${k} ${v}`).join("; "),
        tip: `${fmtInt(n)} ${noun} since ${since} · ` + top.slice(0, 12).map(([k, v]) => `${k} ${fmtInt(v)} (${pctOf(v)})`).join(" · ") + (top.length > 12 ? ` · ${top.length - 12} more cells` : "") });
    }
  }
  const mk = Object.keys(sources[main.src].ci).find((k) => k.endsWith("_day"));
  return { byName, what: CELL_NOUN[mk] || "projects", since };
}

// ---------------------------------------------------------------- people table (D-126)
/** Levels of the people table on every module page. AD / D and AVP have no source in the data yet (OQ-05, D-51): they keep their
 *  place in the switch and show a note until the mapping arrives. */
export const PEOPLE_LEVELS = [["com", "COM"], ["soh", "SOH"], ["zoh", "ZOH"], ["ad", "AD / D"], ["avp", "AVP"]];
const PEOPLE_PENDING = { ad: "AD / D", avp: "AVP" };
/**
 * Leaderboard + laggerboard + full table of the page's metrics by COM / SOH / ZOH (D-126; the V2 rankings, D-81). Ranks on the
 * metric picked in the dropdown (counts on the change vs the same days last month, rates and TATs on their value; people with too
 * little volume left out). Level and metric are shared state: `peopleLevel`, `rank[page]`.
 */
export function peopleBoard(metrics, ctx, sources, opts) {
  return later("people", () => peopleBoard_(metrics, ctx, sources, opts));
}
function peopleBoard_(metrics, ctx, sources, { state, setState, page }) {
  const lv =PEOPLE_LEVELS.some(([k]) => k === state.peopleLevel) ? state.peopleLevel : "com";
  const onLevel = (v) => setState({ peopleLevel: v });
  if (PEOPLE_PENDING[lv]) {
    return el("div", {}, [
      el("div", { class: "rank-controls" }, [segmented(PEOPLE_LEVELS, lv, onLevel, "Rank by level")]),
      el("div", { class: "card count", text: `${PEOPLE_PENDING[lv]}: the mapping isn't in the data yet. This view fills in once the ${PEOPLE_PENDING[lv]} list (by cluster or cell) is shared and added to the Config sheet.` }),
    ]);
  }
  return rankings(metrics, ctx, sources, { level: lv, levels: PEOPLE_LEVELS, metricId: (state.rank || {})[page], page,
    onLevel, onMetric: (v) => setState({ rank: { ...(state.rank || {}), [page]: v } }) });
}

// ---------------------------------------------------------------- 5. details
export function details(title, sub, ...children) {
  return el("details", { class: "fold" }, [
    el("summary", {}, [el("span", { class: "fold-title", text: title }), sub ? el("span", { class: "fold-sub", text: sub }) : null]),
    el("div", { class: "fold-body" }, children),
  ]);
}

// ---------------------------------------------------------------- page skeleton
export function block(n, title, sub, ...children) {
  return el("section", { class: "section" }, [
    el("div", { class: "section-head" }, [el("h2", {}, [el("span", { class: "step", text: String(n) }), ...(typeof title === "string" ? caps(title) : [title])]), sub ? el("span", { class: "sub", text: sub }) : null]),
    ...children,
  ]);
}

// ---------------------------------------------------------------- State rows that open into clusters (D-145)
// Every cluster table opens on State rows (click a state for its clusters, or Show all), with a switch to the flat Cluster list.
// The choice and the open states are kept per table while the dashboard is open (not saved between visits).
const ROWS_BY = new Map(), TREE_OPEN = new Map();
export const tableId = (...parts) => [location.hash.split("?")[0], ...parts].join("|");
export const rowsByOf = (id) => ROWS_BY.get(id) || "state";
export const treeOpenOf = (id) => { if (!TREE_OPEN.has(id)) TREE_OPEN.set(id, new Set()); return TREE_OPEN.get(id); };
export const rowsBySwitch = (id, redraw) => segmented([["state", "State"], ["cluster", "Cluster"]], rowsByOf(id), (v) => { ROWS_BY.set(id, v); redraw(); }, "Rows");
/** Cluster rows grouped by their state: Map state -> rows (in the order given). */
export function byState(rows, nameOf = (r) => r.name) {
  const g = new Map();
  for (const r of rows) { const s = stateOfCluster(nameOf(r)); if (!g.has(s)) g.set(s, []); g.get(s).push(r); }
  return g;
}
/**
 * A state row made from its cluster rows: lists joined, counts added, month / bucket arrays merged bucket by bucket, objects
 * merged key by key; a text keeps its value when every cluster has the same one, else reads "–". Rates and percentiles must be recomputed by the caller (e.g. with the
 * page's own total function), since adding them up would be wrong.
 */
export function mergeRows(rs, name) {
  const isRowList = (v) => v.every((e) => !Array.isArray(e) || !e.length || !Array.isArray(e[0])) && v.some((e) => !Array.isArray(e) || (e.length && !Array.isArray(e[0])));
  const add = (o, k, v) => {
    if (v == null) { if (o[k] === undefined) o[k] = v; return; }
    if (typeof v === "number") { o[k] = (typeof o[k] === "number" ? o[k] : 0) + v; return; }
    if (typeof v === "string" || typeof v === "boolean") { if (o[k] === undefined) o[k] = v; else if (o[k] !== v) o[k] = "–"; return; }  // a text the clusters differ on reads "–"
    if (Array.isArray(v)) {
      if (!v.length) { if (o[k] === undefined) o[k] = []; return; }
      if (v.every((e) => typeof e === "number" || e == null)) { const t = Array.isArray(o[k]) ? o[k] : []; v.forEach((e, i) => { t[i] = (t[i] || 0) + (e || 0); }); o[k] = t; return; }
      if (isRowList(v)) { o[k] = (Array.isArray(o[k]) ? o[k] : []).concat(v); return; }
      const t = Array.isArray(o[k]) ? o[k] : []; v.forEach((e, i) => { const box = { x: t[i] }; add(box, "x", e); t[i] = box.x; }); o[k] = t; return;  // buckets
    }
    if (typeof v === "object" && !(v instanceof Node) && !(v instanceof Map) && !(v instanceof Set)) { const t = o[k] && typeof o[k] === "object" ? o[k] : {}; for (const [kk, vv] of Object.entries(v)) add(t, kk, vv); o[k] = t; return; }
    if (o[k] === undefined) o[k] = v;
  };
  const out = {};
  for (const r of rs) for (const [k, v] of Object.entries(r)) { if (k !== "name" && k !== "kids" && k !== "footer") add(out, k, v); }
  return { ...out, name };
}
/**
 * A cluster table that opens on State rows (D-145). rows = the page's cluster rows; stateRow(state, kidRows) builds a state row
 * (default: mergeRows, right for count-only tables); total = the footer row (named "India" in the State view when it is
 * "All clusters"). opts go to dataTable (sortKey, sortDir, maxHeight, groups, noSort); bar = controls shown before the switch.
 */
export function treeTable({ id, cols, rows, stateRow = (s, kids) => mergeRows(kids, s), total = null, opts = {}, bar = [], orderTops = null }) {
  const holder = el("div", { class: "tree-host" });
  const draw = () => {
    const sw = rowsBySwitch(id, draw);
    if (rowsByOf(id) !== "state") { holder.replaceChildren(el("div", { class: "tree-bar" }, [...bar, sw]), dataTable(cols, rows, { ...opts, footer: total })); return; }
    const tops = [...byState(rows)].map(([s, kids]) => ({ ...stateRow(s, kids), footer: false, name: s, kids }));
    if (orderTops) tops.sort(orderTops);
    const foot = total && total.name === "All clusters" ? { ...total, name: "India" } : total;
    holder.replaceChildren(dataTable([{ ...cols[0], label: "State", tip: "Click a state for its clusters" }, ...cols.slice(1)], tops,
      { ...opts, footer: foot, tree: { open: treeOpenOf(id), noun: "clusters", bar: [...bar, sw] } }));
  };
  draw();
  return holder;
}
/**
 * dataTable's own call shape with State rows (D-145): treeDataTable(id, stateRow)(cols, clusterRows, { footer, sortKey, ..., bar, orderTops }).
 * stateRow(state, kidRows) builds a state row; leave it out for count-only tables (the clusters are added up).
 */
export const treeDataTable = (id, stateRow) => (cols, rows, opts = {}) => {
  const { footer = null, bar = [], orderTops = null, ...rest } = opts;
  return treeTable({ id: tableId(id), cols, rows, stateRow: stateRow || undefined, total: footer, opts: rest, bar, orderTops });
};
/** The cluster rows' items (for state rows recomputed from the projects): the items whose cluster is one of the kids. */
export const itemsOfKids = (kids, items, clusterOf) => { const names = new Set(kids.map((k) => k.name)); return items.filter((x) => names.has(clusterOf(x))); };

// ---------------------------------------------------------------- cluster x stage (D-105)
/**
 * Rows = groupOf (clusters by default, or states; worst first: most late), columns = stages in `order` (any other value goes
 * last, biggest first). Each cell: how many are late (`late(x)`, worded by `lateWord`, the stuck rule) in big, and below it
 * 'of N · share late' (D-125); shaded by the share late: 20-40% light,
 * 40-60% mid, 60%+ strong (open stages run ~27% past P90 India-wide, so the bands pick out the worst cells); cells under
 * 5 projects stay unshaded. Click a cell, a row total or a column total for its projects.
 */
export function stageMatrix({ items, stageOf, groupOf, late, order = [], onCell, corner = "Cluster", what = "projects", colLabel = (c) => c, colGroups = null, lateWord = "past P90", expand = null, extra = [], id = null }) {
  // D-145: when the rows are clusters, the table opens on State rows (click a state for its clusters), with a State / Cluster switch
  const treeOk = corner === "Cluster", smId = id || tableId("sm", what, lateWord), smOpen = treeOpenOf(smId);
  const count = new Map();
  for (const x of items) count.set(stageOf(x), (count.get(stageOf(x)) || 0) + 1);
  const stages = [...order.filter((s) => count.has(s)), ...[...count.keys()].filter((s) => !order.includes(s)).sort((a, b) => count.get(b) - count.get(a))];
  const groups = new Map();
  for (const x of items) { const g = groupOf(x); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(x); }
  const byWorst = (a, b) => b.late - a.late || b.xs.length - a.xs.length || String(a.g).localeCompare(String(b.g));
  const rowsG = [...groups].map(([g, xs]) => ({ g, xs, late: xs.filter(late).length })).sort(byWorst);
  const stateG = treeOk ? [...byState(rowsG, (r) => r.g)].map(([s, kids]) => { const xs = kids.flatMap((k) => k.xs); return { g: s, xs, late: xs.filter(late).length, kids }; }).sort(byWorst) : [];
  const tint = (n, l) => (!n ? "zero" : n < 5 || l / n < 0.2 ? "" : l / n >= 0.6 ? "t3" : l / n >= 0.4 ? "t2" : "t1");
  const pctTxt = (n, l) => (n ? `${Math.round((100 * l) / n)}%` : "–");
  // D-138: extra columns after "All stages", each { label, tip, of(xs) -> { text, sub, items } } (e.g. the share still on paperwork)
  const extraTd = (e, xs, rowName) => {
    const v = xs.length ? e.of(xs) : null;
    if (!v) return el("td", { class: "sm zero", text: "–" });
    const open = v.items && v.items.length ? () => onCell(v.items, `${rowName} · ${e.label}`) : null;
    return el("td", { class: "sm", tabindex: open ? "0" : null, role: open ? "button" : null, "data-tip": `${rowName} · ${e.label}\n${v.sub}${open ? "\nClick for the list" : ""}`,
      onclick: open, onkeydown: open ? (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(); } } : null },
    [el("span", { class: "sm-l", text: v.text }), el("span", { class: "sm-late", text: v.sub })]);
  };
  const cellTd = (xs, rowName, colName, extra = "") => {
    const n = xs.length, l = xs.filter(late).length;
    if (!n) return el("td", { class: `sm zero${extra}`, text: "·" });
    const title = colName ? `${rowName} · ${colName}` : rowName;
    // D-125: late first (the number to act on), then "of <all in the cell> · share late"
    return el("td", { class: `sm ${tint(n, l)}${extra}`, tabindex: "0", role: "button",
      "data-tip": `${title}\n${fmtInt(l)} ${lateWord} of ${fmtInt(n)} ${what} (${pctTxt(n, l)})\nClick for the list`,
      onclick: () => onCell(xs, title), onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onCell(xs, title); } } },
    [el("span", { class: l ? "sm-l" : "sm-l none", text: fmtInt(l) }), el("span", { class: "sm-late", text: `of ${fmtInt(n)} · ${pctTxt(n, l)}` })]);
  };
  // column groups (D-110): e.g. Pre-RTI / RTI / Post-RTI, each collapsible to one total column (collapsed by default)
  const gdefs = colGroups ? colGroups.map((g) => ({ ...g, stages: g.stages.filter((s) => count.has(s)) })) : null;
  if (gdefs) { const used = new Set(gdefs.flatMap((g) => g.stages)); const rest = stages.filter((s) => !used.has(s)); if (rest.length) gdefs.push({ name: "Other", stages: rest }); }
  const openSet = new Set();
  const holder = el("div", { class: "table-wrap", style: { maxHeight: "560px", overflow: "auto" } });
  const smBar = el("div", { class: "tree-bar" });
  const allLate = items.filter(late).length;
  const draw = () => {
    const st = treeOk && rowsByOf(smId) === "state";
    if (treeOk) {
      const names = stateG.map((r) => r.g), all = names.length > 0 && names.every((n) => smOpen.has(n));
      smBar.replaceChildren(rowsBySwitch(smId, draw), ...(st ? [el("button", { type: "button", class: "ms-link", text: all ? "Hide all clusters" : "Show all clusters",
        onclick: () => { for (const n of names) { if (all) smOpen.delete(n); else smOpen.add(n); } draw(); } })] : []));
    }
    // columns: {label, tip, match(stage), first (group start, for the divider)}
    const cols = [];
    if (gdefs) {
      for (const g of gdefs) {
        if (!g.stages.length) continue;
        if (openSet.has(g.name)) g.stages.forEach((s, i) => cols.push({ label: colLabel(s), tip: s, match: (x) => x === s, first: i === 0, group: g.name }));
        else cols.push({ label: "All", tip: `${g.name}: ${g.stages.join(", ")}`, match: (x) => g.stages.includes(x), first: true, group: g.name, total: true });
      }
    } else stages.forEach((s) => {
      cols.push({ label: colLabel(s), tip: s, match: (x) => x === s, toggle: expand && expand.stage === s ? s : null });
      // D-131: an expandable stage shows its parts next to it (e.g. Booking Processing: design pending / design done)
      if (expand && expand.stage === s && openSet.has(s)) expand.parts.forEach(([name, fn]) => cols.push({ label: name, tip: `${s} · ${name}`, item: (x) => stageOf(x) === s && fn(x), sub: true }));
    });
    const pick = (c) => (x) => (c.item ? c.item(x) : c.match(stageOf(x)));
    const table = el("table", { class: `data stage-matrix${gdefs ? " grouped" : ""}` });
    const head = [];
    if (gdefs) {
      const r1 = [el("th", { class: "sticky", rowspan: "2", text: st ? "State" : corner })];
      for (const g of gdefs) {
        if (!g.stages.length) continue;
        const span = openSet.has(g.name) ? g.stages.length : 1, n = items.filter((x) => g.stages.includes(stageOf(x))).length;
        r1.push(el("th", { class: "num grp-head", colspan: String(span), "data-tip": `${g.name} (${fmtInt(n)} ${what}): ${g.stages.join(" → ")}\nClick to ${openSet.has(g.name) ? "fold" : "show"} its stages` }, [
          el("button", { type: "button", class: "grp-toggle", "aria-expanded": String(openSet.has(g.name)), onclick: () => { if (openSet.has(g.name)) openSet.delete(g.name); else openSet.add(g.name); draw(); } },
            [el("span", { class: "grp-caret", text: openSet.has(g.name) ? "▾" : "▸" }), `${g.name} · ${fmtInt(n)}`])]));
      }
      r1.push(el("th", { class: "num", rowspan: "2", text: "All stages" }), ...extra.map((e) => el("th", { class: "num", rowspan: "2", text: e.label, "data-tip": e.tip || null })));
      head.push(el("tr", {}, r1), el("tr", {}, cols.map((c) => el("th", { class: `num${c.first ? " grp-first" : ""}`, text: c.label, "data-tip": c.tip }))));
    } else {
      const th = (c) => (c.toggle
        ? el("th", { class: "num", "data-tip": `${c.tip}
Click to ${openSet.has(c.toggle) ? "fold" : "show"} its parts` }, el("button", { type: "button", class: "grp-toggle", "aria-expanded": String(openSet.has(c.toggle)),
          onclick: () => { if (openSet.has(c.toggle)) openSet.delete(c.toggle); else openSet.add(c.toggle); draw(); } }, [el("span", { class: "grp-caret", text: openSet.has(c.toggle) ? "▾" : "▸" }), c.label]))
        : el("th", { class: `num${c.sub ? " sub-col" : ""}`, text: c.label, "data-tip": c.tip }));
      head.push(el("tr", {}, [el("th", { class: "sticky", text: st ? "State" : corner }), ...cols.map(th), el("th", { class: "num", text: "All stages" }), ...extra.map((e) => el("th", { class: "num", text: e.label, "data-tip": e.tip || null }))]));
    }
    // D-125: fixed column widths (names 190px, every other column 96px; extra room spread evenly)
    table.append(el("colgroup", {}, [el("col", { style: { width: "190px" } }), ...cols.map(() => el("col", { style: { width: "96px" } })), el("col", { style: { width: "96px" } }), ...extra.map(() => el("col", { style: { width: "96px" } }))]));
    table.append(el("thead", {}, head));
    const tb = el("tbody");
    const colTitle = (c) => (c.total ? c.group : c.tip);
    const rowTr = (r, kind) => {
      const on = kind === "top" && smOpen.has(r.g);
      const nameTd = kind === "top" ? el("td", { class: "sticky" }, el("button", { type: "button", class: "row-toggle", "aria-expanded": String(on), "data-tip": `Click to ${on ? "hide" : "show"} its clusters (${r.kids.length})`,
          onclick: () => { if (on) smOpen.delete(r.g); else smOpen.add(r.g); draw(); } }, [el("span", { class: "grp-caret", text: on ? "▾" : "▸" }), r.g]))
        : el("td", { class: "sticky" }, kind === "kid" ? el("span", { class: "sub-row", text: `↳ ${r.g}` }) : r.g);
      return el("tr", { class: kind === "kid" ? "tree-kid" : kind === "top" ? "tree-top" : null }, [nameTd, ...cols.map((c) => cellTd(r.xs.filter(pick(c)), r.g, colTitle(c), `${c.first && gdefs ? " grp-first" : ""}${c.sub ? " sub-col" : ""}`)),
        cellTd(r.xs, `${r.g} · all stages`), ...extra.map((e) => extraTd(e, r.xs, r.g))]);
    };
    if (st) for (const r of stateG) { tb.append(rowTr(r, "top")); if (smOpen.has(r.g)) for (const k of r.kids) tb.append(rowTr(k, "kid")); }
    else for (const r of rowsG) tb.append(rowTr(r, null));
    tb.append(el("tr", { class: "total-row" }, [el("td", { class: "sticky", text: st ? "India" : "All" }), ...cols.map((c) => cellTd(items.filter(pick(c)), "All", colTitle(c), `${c.first && gdefs ? " grp-first" : ""}${c.sub ? " sub-col" : ""}`)),
      cellTd(items, "All · all stages"), ...extra.map((e) => extraTd(e, items, "All"))]));
    table.append(tb);
    holder.replaceChildren(table);
  };
  draw();
  const legend = el("div", { class: "sm-legend" }, [
    el("span", { text: `Shade = share ${lateWord}:` }),
    el("span", {}, [el("i", { style: { background: "var(--surface)" } }), "under 20%"]),
    el("span", {}, [el("i", { style: { background: "var(--bad-soft)" } }), "20–40%"]),
    el("span", {}, [el("i", { style: { background: "color-mix(in srgb, var(--bad) 28%, var(--surface))" } }), "40–60%"]),
    el("span", {}, [el("i", { style: { background: "color-mix(in srgb, var(--bad) 48%, var(--surface))" } }), "60% or more"]),
    el("span", { text: `· big number = ${lateWord}, below it = all ${what} in the cell and the share late · all: ${fmtInt(allLate)} of ${fmtInt(items.length)} (${pctTxt(items.length, allLate)}) · cells under 5 not shaded · ${gdefs ? "click a group heading to show its stages · " : ""}click any cell for its list` }),
  ]);
  return el("div", {}, [legend, ...(treeOk ? [smBar] : []), holder]);
}

// ---------------------------------------------------------------- day charts: last 30 / 60 / 90 days (D-117)
export const DAY_SPANS = [30, 60, 90];
/** How many days the Day view of a trend chart shows (shared state, default 30). */
export const daySpanOf = (state) => (DAY_SPANS.includes(Number(state.daySpan)) ? Number(state.daySpan) : 30);
/** The 30 / 60 / 90 days switch shown next to a trend's grain switch while the Day view is on. */
export function daySpanSwitch(state, setState) {
  return segmented(DAY_SPANS.map((n) => [String(n), `${n} days`]), String(daySpanOf(state)), (v) => setState({ daySpan: Number(v) }), "Days shown");
}

// ---------------------------------------------------------------- cluster picker on a graph (D-125)
let chartCloser = false;
/**
 * A "Clusters" tick list above one graph: it narrows that graph only, inside the top-bar filters, and is remembered per graph
 * (state.chartClusters[key]). `names` = the clusters the graph's rows hold. The choice applies when the list closes, so several
 * clusters can be ticked in one go. Returns { node, keep(clusterName), note } where note describes the choice for the subtitle.
 */
export function chartClusters(state, setState, key, names) {
  const counts = new Map();
  for (const n of names) if (n && n !== "—" && n !== "Not mapped" && n !== "Unknown") counts.set(n, (counts.get(n) || 0) + 1);
  const saved = ((state.chartClusters || {})[key] || []).filter((c) => counts.has(c));
  const sel = new Set(saved);
  let dirty = false;
  const node = facetMenu("Clusters", () => [...counts].sort((a, b) => a[0].localeCompare(b[0])), sel, () => { dirty = true; });
  node.classList.add("chart-cl");
  node.addEventListener("toggle", () => {
    if (node.open || !dirty) return;
    dirty = false;
    setState({ chartClusters: { ...(state.chartClusters || {}), [key]: [...sel] } });
  });
  if (!chartCloser) {  // a click outside an open list closes it (and so applies the choice)
    chartCloser = true;
    document.addEventListener("click", (e) => document.querySelectorAll("details.facet.chart-cl[open]").forEach((d) => { if (!d.contains(e.target)) d.open = false; }));
  }
  const keep = (name) => !sel.size || sel.has(name);
  const note = !sel.size ? "" : sel.size === 1 ? ` · graph: ${[...sel][0]} only` : ` · graph: ${sel.size} clusters`;
  return { node, keep, note };
}

// ---------------------------------------------------------------- filter row for some blocks of a page (D-130)
export const BLOCK_DIMS = [["region", "State"], ["cluster", "Cluster"], ["payment_lane", "Payment mode"]];
/**
 * A row of tick lists that narrows only the blocks that use it (e.g. Order → HOTO table 1 and graph 2), inside the top-bar filters.
 * State → Cluster → Payment mode, multi-select; each list shows only values that fit the lists to its left (clusters of the states
 * ticked). The choice applies when the last open list closes, and is remembered per key (state.blockFilters[key]; a page can have several).
 * Returns { node, keep(row), keepIn(file, ci), note, has(dim) } where note describes the choice for subtitles.
 */
export function blockFilters(state, setState, key, file, rows, { dims = BLOCK_DIMS, title = "Filters" } = {}) {
  const ci = file.ci;
  const lab = (d, x) => label(file, d, x[ci[d]]);
  const saved = (state.blockFilters || {})[key] || {};
  const sel = Object.fromEntries(dims.map(([d]) => [d, new Set(saved[d] || [])]));
  const fitsLeft = (x, d) => { for (const [d2] of dims) { if (d2 === d) return true; if (sel[d2].size && !sel[d2].has(lab(d2, x))) return false; } return true; };
  const optionsFor = (d) => {
    const m = new Map();
    for (const x of rows) {
      if (!fitsLeft(x, d)) continue;
      const v = lab(d, x);
      if (v && !SKIP.has(v)) m.set(v, (m.get(v) || 0) + 1);
    }
    for (const v of sel[d]) if (!m.has(v)) m.set(v, 0);
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  };
  let dirty = false;
  const bar = el("div", { class: "block-filters" });
  const apply = () => {
    // a value no longer inside the lists to its left (a cluster outside the states now ticked) is dropped
    for (const [d] of dims) { const ok = new Set(optionsFor(d).filter(([, n]) => n > 0).map(([v]) => v)); for (const v of [...sel[d]]) if (!ok.has(v)) sel[d].delete(v); }
    setState({ blockFilters: { ...(state.blockFilters || {}), [key]: Object.fromEntries(dims.map(([d]) => [d, [...sel[d]]])) } });
  };
  const menus = dims.map(([d, name]) => {
    const node = facetMenu(name, () => optionsFor(d), sel[d], () => { dirty = true; menus.forEach((mm) => mm !== node && mm.redraw()); });
    node.classList.add("chart-cl");  // closes on a click outside
    node.addEventListener("toggle", () => setTimeout(() => {
      if (node.open || !dirty || bar.querySelector("details[open]")) return;  // moving from one list to the next: wait
      dirty = false; apply();
    }, 0));
    return node;
  });
  if (!chartCloser) {
    chartCloser = true;
    document.addEventListener("click", (e) => document.querySelectorAll("details.facet.chart-cl[open]").forEach((dd) => { if (!dd.contains(e.target)) dd.open = false; }));
  }
  const active = dims.filter(([d]) => sel[d].size);
  bar.append(el("span", { class: "lbl", text: title }), ...menus);
  if (active.length) bar.append(el("button", { type: "button", class: "ms-link", text: "Clear", onclick: () => { dims.forEach(([d]) => sel[d].clear()); apply(); } }));
  const keep = (x) => dims.every(([d]) => !sel[d].size || sel[d].has(lab(d, x)));
  const note = active.map(([d, name]) => ` · ${name}: ${sel[d].size === 1 ? [...sel[d]][0] : `${sel[d].size} picked`}`).join("");
  // keepIn: the same filter for rows of another file that has these dims (e.g. the HOTO pipeline next to installs)
  const keepIn = (file2, ci2) => (x) => dims.every(([d]) => !sel[d].size || (ci2[d] != null && sel[d].has(label(file2, d, x[ci2[d]]))));
  return { node: bar, keep, keepIn, note, has: (d) => !!(sel[d] && sel[d].size) };
}

// ---------------------------------------------------------------- cluster table with a tier switch (D-116)
/**
 * One sortable cluster table with an All / BAU / Expansion switch above it (replaced the BAU / Expansion folds, D-116).
 * The pinned total row and the summary on the right follow the switch. `tier` is the shared state value: "all" | "bau" | "exp".
 * totalOf(rows, name) builds the total row; sumParts(total) the summary spans.
 */
export function tierTable({ rows, cols, totalOf, sumParts = () => [], tier = "all", onTier, sortKey = null, sortDir = -1, id = null }) {
  const t = tier === "bau" || tier === "exp" ? tier : "all";
  const nExp = rows.filter((r) => isExpansion(r.name)).length, nBau = rows.length - nExp;
  const shown = t === "all" ? rows : rows.filter((r) => (t === "exp") === isExpansion(r.name));
  // D-145: State rows by default (each state = its clusters' lists merged, numbers from the page's own total function, so rates
  // and percentiles are the state's own), opening into clusters; the switch gives the flat cluster list. BAU / Expansion filter first.
  const key = id || tableId("tier", cols.map((c) => c.key).join(","));
  const box = el("div", { class: "cl-group cl-flat" });
  const draw = () => {
    const st = rowsByOf(key) === "state";
    const total = totalOf(shown, t === "all" ? (st ? "India" : "All clusters") : t === "bau" ? "BAU" : "Expansion");
    let body;
    if (!shown.length) body = el("div", { class: "empty", text: "No clusters in this tier for the current filters." });
    else if (!st) body = dataTable(cols, shown, { sortKey, sortDir, maxHeight: 560, footer: total });
    else {
      const tops = [...byState(shown)].map(([s, kids]) => ({ ...mergeRows(kids, s), ...totalOf(kids, s), footer: false, name: s, kids }));
      body = dataTable([{ ...cols[0], label: "State", tip: "Click a state for its clusters" }, ...cols.slice(1)], tops,
        { sortKey, sortDir, maxHeight: 560, footer: total, tree: { open: treeOpenOf(key), noun: "clusters" } });
    }
    box.replaceChildren(
      el("div", { class: "cl-head" }, [
        segmented([["all", `All · ${rows.length}`], ["bau", `BAU · ${nBau}`], ["exp", `Expansion · ${nExp}`]], t, onTier, "Cluster tier"),
        rowsBySwitch(key, draw),
        el("span", { class: "cl-sum" }, sumParts(total)),
      ]),
      el("div", { class: "cl-body" }, body));
  };
  draw();
  return box;
}

// ---------------------------------------------------------------- folded cluster table (D-110 / D-111)
/**
 * One collapsible group of a cluster table: a <details> with a summary line (title, cluster count, summary parts) and a
 * sortable table with a pinned subtotal. Not used since D-116 (tierTable replaced the BAU / Expansion and plan-group folds).
 */
export function foldTable(title, rows, cols, total, sumParts = [], { open = true, sortKey = null, sortDir = -1, note = "" } = {}) {
  return el("details", { class: "cl-group", open }, [
    el("summary", {}, [el("span", { text: title }), el("span", { class: "count", text: `${rows.length} ${rows.length === 1 ? "cluster" : "clusters"}${note ? ` · ${note}` : ""}` }), el("span", { class: "cl-sum" }, sumParts)]),
    el("div", { class: "cl-body" }, dataTable(cols, rows, { sortKey, sortDir, maxHeight: 560, footer: total })),
  ]);
}
