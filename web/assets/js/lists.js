// Project lists behind the numbers (D-94 drill-down): one column set per published source.
// Each returns {cols, row}: cols for projectList(), row(x) turns a fact row into a display object. SSE IDs only, no customer fields.
import { label, fmtDay } from "./data.js";

const dim = (f, c, k) => (x) => label(f, k, x[c[k]]);
const day = { fmt: fmtDay, csv: fmtDay };
const base = [{ key: "sseid", label: "SSE ID" }, { key: "cluster", label: "Cluster" }, { key: "cell", label: "Cell" }, { key: "lane", label: "Lane" }, { key: "com", label: "COM" }, { key: "zoh", label: "ZOH" }];
const baseRow = (f, c, x) => ({ sseid: x[c.sseid], cluster: dim(f, c, "cluster")(x), cell: dim(f, c, "cell")(x), lane: dim(f, c, "lane")(x), com: dim(f, c, "com")(x), zoh: dim(f, c, "zoh")(x) });

export function p1FactList(f, installStage) {
  const c = f.ci;
  return {
    cols: [...base, { key: "hoto", label: "HOTO", ...day }, { key: "installed", label: "Installed", ...day }, { key: "state", label: "Project state" }],
    row: (x) => { const d = installStage ? x[c[installStage]] : null; return { ...baseRow(f, c, x), hoto: x[c.hoto_day], installed: d != null && d >= 0 ? x[c.hoto_day] + d : null, state: dim(f, c, "state")(x) }; },
  };
}
export function p2FactList(f) {
  const c = f.ci;
  return {
    cols: [...base, { key: "hoto", label: "HOTO", ...day }, { key: "installed", label: "Installed", ...day }, { key: "commissioned", label: "Commissioned", ...day },
      { key: "tat", label: "Install → comm. days", num: true },
      ...(c.kw != null ? [{ key: "kw", label: "kW", num: true }, { key: "ic", label: "IC" }, { key: "vendor", label: "Vendor" }] : [])],  // D-129
    row: (x) => ({ ...baseRow(f, c, x), hoto: x[c.hoto_day], installed: x[c.installed_day], commissioned: x[c.commissioned_day], tat: x[c.tat_days],
      kw: c.kw != null ? x[c.kw] : null, ic: c.ic != null ? dim(f, c, "ic")(x) : "", vendor: c.vendor != null ? dim(f, c, "vendor")(x) : "" }),
  };
}
export function p1PendingList(f) {
  const c = f.pci;
  return {
    cols: [...base, { key: "hoto", label: "HOTO", ...day }, { key: "days", label: "Days since HOTO", num: true }, { key: "next", label: "Waiting for" },
      ...(c.status != null ? [{ key: "oms", label: "OMS status" }] : []), { key: "state", label: "Project state" }],
    row: (x) => ({ ...baseRow(f, c, x), hoto: x[c.hoto_day], days: x[c.days_since_hoto], next: label(f, "next_stage", x[c.next_stage]),
      oms: c.status != null ? label(f, "status", x[c.status]) : "", state: label(f, "state", x[c.state]) }),
  };
}
export function p2PendingList(f) {
  const c = f.pci;
  return {
    cols: [...base, { key: "installed", label: "Installed", ...day }, { key: "days", label: "Days since install", num: true }, { key: "step", label: "Current step" }, { key: "reason", label: "CT reason" }],
    row: (x) => ({ ...baseRow(f, c, x), installed: x[c.installed_day], days: x[c.aging_days], step: label(f, "substage", x[c.substage]), reason: label(f, "ct_reason", x[c.ct_reason]) }),
  };
}
export function qhseSiteList(f) {
  const c = f.ci;
  return {
    cols: [...base, { key: "ic", label: "IC" }, { key: "vendor", label: "Vendor" }, { key: "audit", label: "Audited", ...day }, { key: "open", label: "Open points", num: true }, { key: "mech", label: "Open Z+H mech.", num: true }],
    row: (x) => ({ ...baseRow(f, c, x), ic: dim(f, c, "ic")(x), vendor: dim(f, c, "vendor")(x), audit: x[c.audit_day], open: x[c.n_open], mech: x[c.open_mech] }),
  };
}
export function escTicketList(f) {
  const c = f.ci;
  return {
    cols: [{ key: "ticket", label: "Ticket" }, ...base, { key: "level", label: "Level" }, { key: "created", label: "Created", ...day }, { key: "status", label: "Status" }, { key: "age", label: "Days open", num: true }],
    row: (x) => ({ ticket: x[c.ticket_id], ...baseRow(f, c, x), level: dim(f, c, "level")(x), created: x[c.created_day], status: dim(f, c, "status")(x), age: x[c.is_open] ? null : x[c.closure_tat] }),
  };
}
// D-122: NBFC / PSU cases waiting for the next loan step. Lender and step only: no bank or loan-amount fields.
export function nbfcList(f, asOf) {
  const c = f.ci;
  return {
    cols: [...base, { key: "lender", label: "Lender" }, { key: "step", label: "Lender step" }, { key: "tag", label: "EMI tag" }, { key: "tag2", label: "Sub-reason" },
      { key: "hoto", label: "HOTO", ...day }, { key: "days", label: "Days since HOTO", num: true }, { key: "inStep", label: "Days in step", num: true }],
    row: (x) => ({ ...baseRow(f, c, x), lender: dim(f, c, "lender")(x), step: dim(f, c, "step")(x), tag: dim(f, c, "tag")(x), tag2: dim(f, c, "tag2")(x),
      hoto: x[c.hoto_day], days: x[c.hoto_day] == null ? null : asOf - x[c.hoto_day], inStep: x[c.step_day] == null ? null : asOf - x[c.step_day] }),
  };
}
export function psuList(f, asOf) {
  const c = f.ci;
  return {
    cols: [...base, { key: "lender", label: "Bank" }, { key: "step", label: "Waiting for" }, { key: "hoto", label: "HOTO", ...day },
      { key: "days", label: "Days since HOTO", num: true }, { key: "inStep", label: "Days in step", num: true },
      { key: "rfd", label: "RFD", ...day }, { key: "d70", label: "70% received", ...day }, { key: "inst", label: "Installed", ...day }],
    row: (x) => ({ ...baseRow(f, c, x), lender: dim(f, c, "lender")(x), step: dim(f, c, "step")(x), hoto: x[c.hoto_day],
      days: x[c.hoto_day] == null ? null : asOf - x[c.hoto_day], inStep: x[c.step_day] == null ? null : asOf - x[c.step_day],
      rfd: x[c.rfd_day], d70: x[c.d70_day], inst: x[c.installed_day] }),
  };
}
// D-124: orders (lead with an order date). SSE ID once the project exists; RM and welcome-call result; no customer fields.
/** D-131: days an open order has been in its current lead stage (stage history); no entry in the history -> days since the order.
 *  Blank for orders that are not open (design_done is only filled for open orders). */
export function orderStageAge(f, asOf) {
  const c = f.ci;
  // never below 0: a stage entered after the data's as-of day (other files refreshed earlier) counts as today
  return (x) => (c.stage_day != null && x[c.stage_day] != null ? Math.max(0, asOf - x[c.stage_day])
    : c.design_done != null && x[c.design_done] != null && x[c.order_day] != null ? Math.max(0, asOf - x[c.order_day]) : null);
}
export function orderList(f, asOf) {
  const c = f.ci, verdict = (v) => (v == null ? "–" : v ? "GTG" : "NGTG"), inStage = orderStageAge(f, asOf);
  return {
    cols: [...base, { key: "rm", label: "RM" }, { key: "stage", label: "Lead stage" }, { key: "inStage", label: "Days in stage", num: true }, { key: "order", label: "Order", ...day },
      { key: "days", label: "Days order → HOTO (or to today)", num: true }, { key: "hoto", label: "HOTO", ...day }, { key: "first", label: "First call" },
      { key: "attempts", label: "Calls", num: true }],
    row: (x) => ({ ...baseRow(f, c, x), rm: dim(f, c, "rm")(x), stage: dim(f, c, "stage")(x), inStage: inStage(x), order: x[c.order_day],
      days: x[c.order_day] == null ? null : (x[c.hoto_day] ?? asOf) - x[c.order_day], hoto: x[c.hoto_day], first: verdict(x[c.first_gtg]), attempts: x[c.attempts] }),
  };
}
export function subsidyList(f, asOf) {
  const c = f.ci;
  return {
    cols: [...base, { key: "stage", label: "Stage" }, { key: "days", label: "Days in stage", num: true }, { key: "comm", label: "Commissioned", ...day }],
    row: (x) => ({ ...baseRow(f, c, x), stage: dim(f, c, "stage")(x), days: x[c.stage_day] == null ? null : asOf - x[c.stage_day], comm: x[c.comm_day] }),
  };
}
