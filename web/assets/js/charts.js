// Chart.js wrappers that follow the dataviz specs: 2px lines, >=8px markers with a surface ring,
// bars up to 24-30px (4px rounded end on unstacked bars), hairline recessive grid, one y-axis except barLinesChart
// (right axis, D-139), legend for >=2 series,
// index tooltip (crosshair) on lines. Colours come from CSS variables, so light / dark both work.
import { el, dataTable } from "./ui.js";

const charts = new WeakMap();

export function token(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function baseOptions(yFormat, legend) {
  const text2 = token("--text-2"), muted = token("--muted"), grid = token("--grid"), axis = token("--axis");
  return {
    responsive: true, maintainAspectRatio: false, animation: false,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { display: legend, position: "top", align: "start", labels: { color: text2, boxWidth: 14, boxHeight: 2, usePointStyle: false, font: { family: token("--font") } } },
      tooltip: {
        backgroundColor: token("--surface"), titleColor: token("--text"), bodyColor: token("--text"), borderColor: token("--border"), borderWidth: 1,
        padding: 10, boxWidth: 12, boxHeight: 2, usePointStyle: false,
        callbacks: { label: (c) => ` ${yFormat(c.parsed.y ?? c.parsed.x)}  ${c.dataset.label}` },
      },
    },
    scales: {
      x: { grid: { display: false }, border: { color: axis }, ticks: { color: muted, font: { family: token("--font") } } },
      y: { beginAtZero: true, grid: { color: grid, lineWidth: 1 }, border: { display: false }, ticks: { color: muted, callback: (v) => yFormat(v), font: { family: token("--font") } } },
    },
  };
}

const crosshair = {
  id: "crosshair",
  afterDraw(chart) {
    const a = chart.tooltip?.getActiveElements?.();
    if (!a || !a.length || chart.config.type !== "line") return;
    const x = a[0].element.x, { top, bottom } = chart.chartArea, ctx = chart.ctx;
    ctx.save(); ctx.strokeStyle = token("--axis"); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke(); ctx.restore();
  },
};

// D-133: a small value above a bar (or above a stack), from dataset.textOf(i); muted ink, never the series colour
const barText = {
  id: "barText",
  afterDatasetsDraw(chart) {
    const sets = chart.data.datasets;
    if (!sets.some((d) => d.textOf)) return;
    const ctx = chart.ctx;
    ctx.save(); ctx.fillStyle = token("--text-2"); ctx.font = `600 11px ${token("--font") || "sans-serif"}`; ctx.textAlign = "center"; ctx.textBaseline = "bottom";
    sets.forEach((ds, di) => {
      if (!ds.textOf || !chart.isDatasetVisible(di)) return;
      chart.getDatasetMeta(di).data.forEach((bar, i) => { const t = ds.textOf(i); if (t) ctx.fillText(t, bar.x, Math.min(bar.y, bar.base) - 3); });
    });
    ctx.restore();
  },
};

// D-133: click on one bar (not the whole index group) -> onBar(datasetIndex, index)
function clickable(opts, onBar) {
  if (!onBar) return;
  const hit = (e, chart) => chart.getElementsAtEventForMode(e, "nearest", { intersect: true }, false);
  opts.onClick = (e, _els, chart) => { const h = hit(e, chart); if (h.length) onBar(h[0].datasetIndex, h[0].index); };
  opts.onHover = (e, _els, chart) => { chart.canvas.style.cursor = hit(e, chart).length ? "pointer" : "default"; };
}

const withAlpha = (hex, a) => (/^#[0-9a-f]{6}$/i.test(hex) ? hex + Math.round(a * 255).toString(16).padStart(2, "0") : hex);

function mount(canvas, config) {
  const prev = charts.get(canvas);
  if (prev) prev.destroy();
  const chart = new window.Chart(canvas, { ...config, plugins: [crosshair, barText] });
  charts.set(canvas, chart);
  return chart;
}

// series: [{label, data, color: '--series-1'}]
export function lineChart(labels, series, { yFormat = (v) => v, height = 260 } = {}) {
  const canvas = el("canvas", { role: "img", "aria-label": series.map((s) => s.label).join(", ") });
  const box = el("div", { class: "chart-box", style: `height:${height}px` }, canvas);
  const surface = token("--surface");
  requestAnimationFrame(() => mount(canvas, {
    type: "line",
    data: {
      labels,
      datasets: series.map((s) => ({
        label: s.label, data: s.data, borderColor: token(s.color), backgroundColor: token(s.color),
        borderWidth: 2, pointRadius: 4, pointHoverRadius: 6, pointBorderColor: surface, pointBorderWidth: 2,
        tension: 0, spanGaps: true,
      })),
    },
    options: baseOptions(yFormat, series.length > 1),
  }));
  return box;
}

// D-133 options: tip(datasetIndex, i) -> tooltip line; values(datasetIndex, i) -> small text above the bar; onBar(datasetIndex, i) on click
export function barChart(labels, series, { yFormat = (v) => v, height = 260, horizontal = false, tip = null, values = null, onBar = null } = {}) {
  const canvas = el("canvas", { role: "img", "aria-label": series.map((s) => s.label).join(", ") });
  const box = el("div", { class: "chart-box", style: `height:${height}px` }, canvas);
  requestAnimationFrame(() => {
    const opts = baseOptions(yFormat, series.length > 1);
    opts.interaction = { mode: "index", intersect: true };
    if (tip) opts.plugins.tooltip.callbacks.label = (c) => ` ${tip(c.datasetIndex, c.dataIndex)}`;
    clickable(opts, onBar);
    if (values) opts.layout = { padding: { top: 16 } };  // room for the value above the tallest bar
    if (horizontal) {
      opts.indexAxis = "y";
      [opts.scales.x, opts.scales.y] = [opts.scales.y, opts.scales.x];
    }
    mount(canvas, {
      type: "bar",
      data: {
        labels,
        datasets: series.map((s) => ({
          label: s.label, data: s.data, backgroundColor: s.light ? withAlpha(token(s.color), 0.5) : token(s.color), hoverBackgroundColor: s.light ? withAlpha(token(s.color), 0.5) : token(s.color),
          maxBarThickness: 24, borderRadius: 4, borderSkipped: "start",
          borderColor: token("--surface"), borderWidth: series.length > 1 ? { top: 0, right: 2, left: 0, bottom: 0 } : 0,
          textOf: values ? (i) => values(series.indexOf(s), i) : null,
        })),
      },
      options: opts,
    });
  });
  return box;
}

/** Bars for one series plus an optional dashed line for a second on the same axis: a target (MOP / install plan, D-110)
 *  or a related flow (raised vs closed, orders vs HOTO). */
export function comboChart(labels, bar, line, { yFormat = (v) => v, height = 280 } = {}) {
  const canvas = el("canvas", { role: "img", "aria-label": `${bar.label} vs ${line ? line.label : ""}` });
  const box = el("div", { class: "chart-box", style: `height:${height}px` }, canvas);
  requestAnimationFrame(() => {
    const opts = baseOptions(yFormat, !!line);
    const datasets = [{ type: "bar", label: bar.label, data: bar.data, backgroundColor: token(bar.color), hoverBackgroundColor: token(bar.color), maxBarThickness: 26, borderRadius: 4, borderSkipped: "start", order: 2 }];
    if (line) datasets.push({ type: "line", label: line.label, data: line.data, borderColor: token(line.color), backgroundColor: token(line.color), borderWidth: 2, borderDash: [5, 4],
      pointRadius: 3, pointHoverRadius: 5, pointBorderColor: token("--surface"), pointBorderWidth: 2, tension: 0, spanGaps: false, order: 1 });
    mount(canvas, { type: "bar", data: { labels, datasets }, options: opts });
  });
  return box;
}

/** D-139: bars on the left axis (counts) and lines on a right axis with its own scale (asked for on QHSE graph 3, a share of the
 *  bars). lines: [{label, data, color, dash: [..], point: 'circle' | 'triangle' | ...}] - dash and point shape tell lines apart
 *  without colour. Both axes are titled so the two scales can't be mixed up. */
export function barLinesChart(labels, bar, lines, { yFormat = (v) => v, y2Format = (v) => v, height = 280, yTitle = "", y2Title = "" } = {}) {
  const canvas = el("canvas", { role: "img", "aria-label": [bar.label, ...lines.map((l) => l.label)].join(", ") });
  const box = el("div", { class: "chart-box", style: `height:${height}px` }, canvas);
  requestAnimationFrame(() => {
    const opts = baseOptions(yFormat, true), muted = token("--muted"), font = { family: token("--font") };
    if (yTitle) opts.scales.y.title = { display: true, text: yTitle, color: muted, font };
    opts.scales.y2 = { position: "right", display: lines.length > 0, beginAtZero: true, grid: { display: false }, border: { display: false },
      ticks: { color: muted, callback: (v) => y2Format(v), font }, title: { display: !!y2Title, text: y2Title, color: muted, font } };
    opts.plugins.tooltip.callbacks.label = (c) => ` ${(c.dataset.yAxisID === "y2" ? y2Format : yFormat)(c.parsed.y)}  ${c.dataset.label}`;
    opts.plugins.legend.labels.usePointStyle = false;
    const datasets = [{ type: "bar", label: bar.label, data: bar.data, yAxisID: "y", backgroundColor: token(bar.color), hoverBackgroundColor: token(bar.color),
      maxBarThickness: 26, borderRadius: 4, borderSkipped: "start", order: 2 }];
    for (const l of lines) datasets.push({ type: "line", label: l.label, data: l.data, yAxisID: "y2", borderColor: token(l.color), backgroundColor: token(l.color),
      borderWidth: l.width || 2, borderDash: l.dash || [], pointStyle: l.point || "circle", pointRadius: 4, pointHoverRadius: 6,
      pointBorderColor: token("--surface"), pointBorderWidth: 1.5, tension: 0, spanGaps: false, order: 1 });
    mount(canvas, { type: "bar", data: { labels, datasets }, options: opts });
  });
  return box;
}

/** D-133: stacked bars. series: [{label, data, color, stack, light, legend}] (light = same colour, paler; legend: false hides it from the legend).
 *  top(stack, i) -> text above each stack; tip(datasetIndex, i) -> tooltip line; max = y-axis top (e.g. 100 for shares). */
export function stackedBarChart(labels, series, { yFormat = (v) => v, height = 280, tip = null, top = null, max = null, onBar = null } = {}) {
  const canvas = el("canvas", { role: "img", "aria-label": series.filter((s) => s.legend !== false).map((s) => s.label).join(", ") });
  const box = el("div", { class: "chart-box", style: `height:${height}px` }, canvas);
  requestAnimationFrame(() => {
    const opts = baseOptions(yFormat, series.filter((s) => s.legend !== false).length > 1);
    opts.interaction = { mode: "index", intersect: true };
    opts.scales.x.stacked = true; opts.scales.y.stacked = true;
    if (max != null) opts.scales.y.max = max;
    if (top) opts.layout = { padding: { top: 18 } };  // room for the total above the tallest stack
    opts.plugins.legend.labels.filter = (item) => series[item.datasetIndex].legend !== false;
    if (tip) opts.plugins.tooltip.callbacks.label = (c) => ` ${tip(c.datasetIndex, c.dataIndex)}`;
    clickable(opts, onBar);
    const lastOf = new Map(); series.forEach((s, di) => lastOf.set(s.stack || "s", di));
    const surface = token("--surface");
    mount(canvas, {
      type: "bar",
      data: {
        labels,
        datasets: series.map((s, di) => {
          const c = s.light ? withAlpha(token(s.color), 0.45) : token(s.color);
          return { label: s.label, data: s.data, stack: s.stack || "s", backgroundColor: c, hoverBackgroundColor: c, maxBarThickness: 30,
            borderColor: surface, borderWidth: { top: 2, right: 0, left: 0, bottom: 0 }, borderSkipped: "start",
            textOf: top && lastOf.get(s.stack || "s") === di ? (i) => top(s.stack || "s", i) : null };
        }),
      },
      options: opts,
    });
  });
  return box;
}

// "Show table" toggle: every chart's numbers stay reachable without hovering.
export function withTable(chartNode, columns, rows) {
  const holder = el("div");
  const tableNode = dataTable(columns, rows, { limit: 100, maxHeight: 260 });
  let showing = false;
  const btn = el("button", { class: "small-btn", type: "button", text: "Show table" });
  btn.addEventListener("click", () => {
    showing = !showing;
    btn.textContent = showing ? "Show chart" : "Show table";
    holder.replaceChildren(showing ? tableNode : chartNode);
  });
  holder.append(chartNode);
  return { node: holder, button: btn };
}
