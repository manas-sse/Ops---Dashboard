// Nakama EWS (D-147): the Ops customer flags sheet ("Nakama - Ops - Customer Flags by FC"), rebuilt from our own data, with no
// dependency on the sheet or its Apps Script. Sites installed since 1 Jan 2025 and not commissioned, and their Nakama chats; the
// rules are in pipeline/jobs/nakama_ews.py (copied from the sheet's script, v6.39). SSE IDs only: no customer names or message
// text on this public page (names come after the move behind SolarSquare sign-in). The sheet stays one click away (button on top).
//  1. What to do today (4 cards).  2. Where to act first (State / Cluster, or Cell).  3. Pending chats by wait.
//  4. What they wrote about.  5. Trend (60 days).  6. Customer list (the sheet's Worklist).  7. Pending commissioning sites.
import { el, dataTable, segmented, projectList, metricCard } from "../ui.js";
import { label, fmtDay, matcher, isoOfDay, dayFromISO } from "../data.js";
import { fmtInt, pct } from "../stats.js";
import { block, blockFilters, openList, treeDataTable, itemsOfKids } from "../layout.js";
import { lineChart } from "../charts.js";

const SHEET_URL = "https://docs.google.com/spreadsheets/d/1O15G6jDW5NmtIlio1JleSWpwqg53i784yYW2IR9TI3s/edit?gid=1827529572#gid=1827529572";
const DAY = 1440;
const box = (kids) => el("div", { class: "card" }, kids);
const two = (n) => String(n).padStart(2, "0");
const fmtMin = (m) => (m == null ? "–" : `${fmtDay(Math.floor(m / DAY)).slice(0, 6)} ${two(Math.floor((m % DAY) / 60))}:${two(m % 60)}`);
const waitTxt = (mins) => (mins == null ? "–" : mins < DAY ? `${Math.floor(mins / 60)} h` : `${Math.floor(mins / DAY)} d ${Math.floor((mins % DAY) / 60)} h`);
const isoTxt = (s) => (s ? `${fmtDay(dayFromISO(s.slice(0, 10))).slice(0, 6)} ${s.slice(11, 16)}` : "–");
const plural = (n, w) => `${fmtInt(n)} ${w}${n === 1 ? "" : "s"}`;
const sg = (n) => (n > 0 ? `+${fmtInt(n)}` : fmtInt(n));

function doFirst(call, harshCall, w24, push, pend) {
  const p = [];
  if (call) p.push(`call ${fmtInt(call)}${harshCall ? ` (${fmtInt(harshCall)} with harsh words)` : ""}`);
  if (w24) p.push(`reply ${fmtInt(w24)} waiting on Nakama`);
  if (push) p.push(`expedite ${plural(push, "stuck project")}`);
  if (!p.length) return pend ? `Reply ${plural(pend, "new chat")} today` : "On track";
  const s = p.join(", then ");
  return s[0].toUpperCase() + s.slice(1);
}

export function render(main, { data, state, setState }) {
  const f = data.nakama;
  if (!f) {
    main.append(block(1, "Nakama EWS", "", box([el("p", { class: "count", text: "The Nakama data isn't published yet. It comes with the next refresh." }),
      el("a", { class: "small-btn", href: SHEET_URL, target: "_blank", rel: "noopener noreferrer", text: "Open the Ops sheet ↗" })])));
    return;
  }
  const c = f.ci, now = f.now_min, W = f.why_bits, B = f.age_buckets, R = f.rules, yAt = f.yesterday_at;
  const [A_BOTH, A_CALL, A_STUCK] = f.actions;
  const lab = (x, d) => label(f, d, x[c[d]]);
  const act = (x) => lab(x, "act"), cl = (x) => lab(x, "cluster");
  const fb = blockFilters(state, setState, "nakama", f, f.facts);
  const rows = f.facts.filter(matcher(f, state.filters, c)).filter(fb.keep);
  const todayDay = Math.floor(now / DAY);
  const fromDay = dayFromISO(state.nkFrom) ?? dayFromISO(f.from_default);
  const fromMin = fromDay * DAY;

  // ---- rules on one site (the pipeline decided open / action / why; the page adds the From date and the wait)
  const isOpen = (x) => !!x[c.open];
  const isCall = (x) => isOpen(x) && (act(x) === A_CALL || act(x) === A_BOTH);
  const isPush = (x) => isOpen(x) && (act(x) === A_STUCK || act(x) === A_BOTH);
  const has = (x, w) => !!(x[c.why] & W[w]);
  const waiting = (x) => !!x[c.wrote] && !x[c.replied];          // no reply after their last message (an "ok" after our reply counts as replied)
  const pendingFrom = (x) => waiting(x) && x[c.last_c] >= fromMin;
  const waitMin = (x) => now - x[c.last_c];
  const over24 = (x) => waitMin(x) >= DAY;
  const bucketOf = (x) => { const h = waitMin(x) / 60, i = B.findIndex(([lim]) => lim == null || h < lim); return i < 0 ? B.length - 1 : i; };
  const instDays = (x) => Math.max(0, Math.floor((now - x[c.inst_min]) / DAY));
  const contactOf = (x) => Math.max(x[c.last_a] ?? -1, x[c.upd_min] ?? -1);
  const yCall = (xs) => xs.filter((x) => x[c.yc] === 1).length;
  const yW24 = (xs) => xs.filter((x) => x[c.yl] != null && x[c.yl] >= fromMin && yAt - x[c.yl] >= DAY).length;

  // ---- lists (SSE IDs, no names or text)
  const whyTxt = (x) => {
    const p = [];
    if (has(x, "replied")) p.push(`Replied ${fmtMin(x[c.last_a])}`);
    if (has(x, "noreply")) p.push("No reply past the time limit");
    if (has(x, "harsh")) p.push("Harsh words");
    if (has(x, "wrote")) p.push(`Wrote ${x[c.wrote_n]} times in 7 days`);
    if (has(x, "installed")) p.push(`Installed ${instDays(x)} days ago`);
    if (has(x, "seeking")) p.push("Seeking cancellation");
    return p.join("; ") || "—";
  };
  const contactBucket = (x) => { const m = contactOf(x); if (m < 0) return "Never contacted"; const d = Math.floor((now - m) / DAY); return d <= 3 ? "0–3 days" : d <= 7 ? "4–7 days" : "Over 7 days"; };
  const instBucket = (d) => (d < 15 ? "Under 15 days" : d <= 20 ? "15–20 days" : d <= 25 ? "21–25 days" : d <= 30 ? "26–30 days" : "Over 30 days");
  const base = (x) => ({ sseid: x[c.sseid], region: lab(x, "region"), cluster: cl(x), cell: lab(x, "cell"), stage: lab(x, "stage"), pay: lab(x, "payment_lane"),
    upd: lab(x, "upd"), updAt: x[c.upd_min], instDays: instDays(x) });
  const custRow = (x) => ({ ...base(x), act: act(x) === "—" ? "Waiting on us (no flag yet)" : act(x), why: whyTxt(x), mtype: lab(x, "mtype"), lastC: x[c.last_c], lastA: x[c.last_a],
    lastFrom: lab(x, "last_from"), owed: waiting(x) ? "Yes" : "No", wait: waiting(x) ? waitMin(x) : null });
  const minCol = (key, lbl, tip) => ({ key, label: lbl, num: true, tip, fmt: (v) => fmtMin(v), csv: (v) => fmtMin(v) });
  const custCols = [
    { key: "sseid", label: "SSE ID" }, { key: "region", label: "State" }, { key: "cluster", label: "Cluster" }, { key: "cell", label: "Cell" },
    { key: "stage", label: "Stage", tip: "OMS stage now" }, { key: "pay", label: "Payment mode" },
    { key: "act", label: "Action" }, { key: "why", label: "Why", width: 220 }, { key: "mtype", label: "Message type", tip: "From their latest real message (a last 'ok' or 'hi' doesn't count)" },
    minCol("lastC", "Last wrote", "Their last message after installation"), { key: "wait", label: "Waiting", num: true, tip: "Since their last message, when no reply came after it", fmt: waitTxt, csv: waitTxt },
    minCol("lastA", "Last reply", "Our last reply on the chat: typed, or a template an agent sent"), { key: "lastFrom", label: "Last word from" },
    { key: "upd", label: "Last update we sent", tip: "The last WhatsApp message we sent (120 days)" }, minCol("updAt", "Update sent at"),
    { key: "owed", label: "Reply owed" }, { key: "instDays", label: "Days since install", num: true },
  ];
  const openL = (title, xs) => openList({ title, sub: `${plural(xs.length, "site")} · as of ${fmtMin(now)}`, cols: custCols, rows: [...xs].sort((a, b) => (b[c.last_c] ?? 0) - (a[c.last_c] ?? 0)).map(custRow),
    noun: "sites", filename: `nakama_${title.replace(/[^A-Za-z0-9]+/g, "_").toLowerCase()}.csv` });
  const btn = (xs, title) => (xs.length ? el("button", { type: "button", class: "link-btn", text: fmtInt(xs.length), onclick: (e) => { e.stopPropagation(); openL(title, xs); } }) : el("span", { class: "count", text: "0" }));

  // ---- one row of the "where to act" table
  const statOf = (name, xs) => {
    const op = xs.filter(isOpen), call = xs.filter(isCall), push = xs.filter(isPush), both = op.filter((x) => act(x) === A_BOTH);
    const harsh = op.filter((x) => has(x, "harsh")), wrote = op.filter((x) => has(x, "wrote"));
    const pend = xs.filter(pendingFrom), w24 = pend.filter(over24);
    const sc = new Map();
    for (const x of push) { const s = lab(x, "stage"); sc.set(s, (sc.get(s) || 0) + 1); }
    const top = [...sc].sort((a, b) => b[1] - a[1])[0];
    const vsy = yAt == null ? "–" : (() => { const d1 = call.length - yCall(xs), d2 = w24.length - yW24(xs); return !d1 && !d2 ? "Same as yesterday" : `Call ${sg(d1)}, waiting ${sg(d2)}`; })();
    return { name, xs, op, call, nCall: call.length, both, nBoth: both.length, push, nPush: push.length, stuck: top ? `${top[0]} (${fmtInt(top[1])})` : "–",
      harsh, nHarsh: harsh.length, wrote, nWrote: wrote.length, pend, nPend: pend.length, w24, nW24: w24.length,
      oldest: pend.length ? Math.floor(Math.max(...pend.map(waitMin)) / DAY) : null,
      doFirst: doFirst(call.length, call.filter((x) => has(x, "harsh")).length, w24.length, push.length, pend.length), vsy,
      score: 3 * call.length + 2 * harsh.length + w24.length + push.length };
  };
  const T = statOf("All clusters", rows);

  // ---------------- top: sheet button, freshness, From date, filters
  const fromIn = el("input", { type: "date", value: isoOfDay(fromDay), max: isoOfDay(todayDay), "aria-label": "Pending chats from",
    onchange: (e) => setState({ nkFrom: e.target.value || null }) });
  main.append(el("section", { class: "section" }, [box([
    el("div", { class: "nk-head" }, [
      el("a", { class: "small-btn", href: SHEET_URL, target: "_blank", rel: "noopener noreferrer", text: "Open the Ops sheet ↗" }),
      el("span", { class: "count", text: `Chats as of ${isoTxt(f.extracted_at)} IST · refreshed every 3 hours, 06:00–21:00` }),
      el("label", { class: "nk-from" }, [el("span", { class: "lbl", text: "Pending chats from" }), fromIn]),
    ]),
    fb.node,
    el("p", { class: "count nk-note", text: `${fmtInt(rows.length)} sites installed since 1 Jan 2025 and not commissioned (not cancelled or on hold) · `
      + `${fmtInt(rows.filter((x) => x[c.wrote]).length)} wrote to us after installation · SSE IDs only: names and messages are in the Ops sheet` }),
  ])]));

  // ---------------- 1 · what to do today
  const dY = (cur, prev) => { if (yAt == null) return null; const d = cur - prev; return { tone: d > 0 ? "bad" : d < 0 ? "good" : "flat", arrow: d > 0 ? "▲" : d < 0 ? "▼" : "•", text: `${sg(d)} vs yesterday` }; };
  const cardVal = (xs, title) => (xs.length ? el("button", { type: "button", class: "link-btn", text: fmtInt(xs.length), onclick: () => openL(title, xs) }) : "0");
  main.append(block(1, "What to do today", `as of ${fmtMin(now)} · click a number for its sites`,
    el("div", { class: "grid metrics" }, [
      metricCard({ label: "Call now", value: cardVal(T.call, "Call now"), delta: dY(T.nCall, yCall(rows)), group: "--bad",
        prevText: `customers · ${fmtInt(T.nBoth)} of them Call + expedite`, foot: "Who: CX / chat team – call or WhatsApp with a real answer" }),
      metricCard({ label: "Expedite stuck projects", value: cardVal(T.push, "Expedite stuck"), group: "--warning",
        prevText: `projects installed over ${R.installed_days} days ago · most stuck at ${T.stuck}`, foot: "Who: Ops cell – clear the step the project is stuck at" }),
      metricCard({ label: "Reply on Nakama", value: cardVal(T.w24, "Waiting over 24 h"), delta: dY(T.nW24, yW24(rows)),
        prevText: `chats waiting over 24 h · oldest ${T.oldest == null ? "–" : `${T.oldest} days`}, ${fmtInt(T.nPend)} pending in all`, foot: "Who: Nakama agents – reply on the chat" }),
      metricCard({ label: "Harsh words", value: cardVal(T.harsh, "Harsh words"), group: "--bad",
        prevText: "customers · call today, before it becomes an escalation", foot: "Who: CX lead / Ops head" }),
    ]),
    el("p", { class: "nk-do" }, [el("b", { text: "Do first: " }), T.doFirst, yAt == null ? "" : ` · vs yesterday (${fmtMin(yAt)}): ${T.vsy}`])));

  // ---------------- 2 · where to act first
  const cnt = (key, xsKey, title, lbl, tip) => ({ key, label: lbl, num: true, tip, fmt: (v, r) => btn(r[xsKey], `${r.name} · ${title}`) });
  const actCols = (first) => [
    { key: "name", label: first },
    cnt("nCall", "call", "call now", "Call now", "Call the customer, or Call + expedite"),
    cnt("nBoth", "both", "call + expedite", "Call + expedite"),
    cnt("nPush", "push", "expedite stuck", "Expedite stuck", `Installed more than ${R.installed_days} days ago and not commissioned (Project stuck, or Call + expedite)`),
    { key: "stuck", label: "Most stuck at", tip: "The stage most of its stuck projects are at" },
    cnt("nHarsh", "harsh", "harsh words", "Harsh words", "A harsh word (refund, cancel, court, fraud, worst…) in the last 7 days"),
    cnt("nWrote", "wrote", `wrote ${R.repeat_times}+ times`, `Wrote ${R.repeat_times}+ times`, `Wrote at ${R.repeat_times} or more separate times (an hour apart) in ${R.repeat_days} days`),
    cnt("nW24", "w24", "waiting over 24 h", "Waiting > 24 h", "Chats from the From date with no reply for over a day"),
    cnt("nPend", "pend", "pending chats", "Pending chats", "Chats from the From date with no reply yet"),
    { key: "oldest", label: "Oldest wait", num: true, fmt: (v) => (v == null ? "–" : `${v} d`) },
    { key: "doFirst", label: "Do first", width: 240 },
    { key: "vsy", label: "vs yesterday", tip: "Call now and waiting > 24 h, against the last refresh of the day before" },
  ];
  const actBy = state.nkActBy === "cell" ? "cell" : "geo";
  const actSw = segmented([["geo", "State / cluster"], ["cell", "Cell"]], actBy, (v) => setState({ nkActBy: v }), "Rows");
  const group = (key) => { const g = new Map(); for (const x of rows) { const k = lab(x, key); if (!g.has(k)) g.set(k, []); g.get(k).push(x); } return g; };
  const live = (r) => r.op.length || r.nPend;
  let actBody;
  if (actBy === "cell") {
    const cRows = [...group("cell")].map(([k, xs]) => ({ ...statOf(k, xs), cl: cl(xs[0]) })).filter(live);
    actBody = el("div", {}, [el("div", { class: "tree-bar" }, [actSw]),
      dataTable([{ key: "name", label: "Cell" }, { key: "cl", label: "Cluster" }, ...actCols("").slice(1)], cRows, { footer: { ...T, name: "All cells", footer: true }, sortKey: "score", sortDir: -1, maxHeight: 520 })]);
  } else {
    const clRows = [...group("cluster")].map(([k, xs]) => statOf(k, xs)).filter(live);
    actBody = treeDataTable("nk-act", (s, kids) => statOf(s, itemsOfKids(kids, rows, cl)))(actCols("Cluster"), clRows,
      { footer: { ...T, footer: true }, sortKey: "score", sortDir: -1, maxHeight: 520, bar: [actSw] });
  }
  main.append(block(2, "Where to act first", "worst first: 3 × call now + 2 × harsh words + waiting > 24 h + expedite stuck · click a count for its sites", box([actBody])));

  // ---------------- 3 · pending chats by wait
  const pStat = (name, xs) => {
    const wrote = xs.filter((x) => x[c.wrote] && x[c.last_c] >= fromMin), rep = wrote.filter((x) => x[c.replied]), pend = xs.filter(pendingFrom);
    const o = { name, xs, n: xs.length, wrote, nWrote: wrote.length, rep, nRep: rep.length, pend, nPend: pend.length };
    const bk = B.map(() => []);
    for (const x of pend) bk[bucketOf(x)].push(x);
    bk.forEach((v, i) => { o[`b${i}`] = v.length; o[`bx${i}`] = v; });
    return o;
  };
  const pCols = [
    { key: "name", label: "Cluster" },
    { key: "n", label: "Installed, not commissioned", num: true },
    { key: "nWrote", label: "Wrote to us", num: true, tip: "Their last message is from the From date on", fmt: (v, r) => btn(r.wrote, `${r.name} · wrote to us`) },
    { key: "nRep", label: "Replied", num: true, fmt: (v, r) => btn(r.rep, `${r.name} · replied`) },
    { key: "nPend", label: "Not replied", num: true, cls: "grp-start nk-nw", fmt: (v, r) => btn(r.pend, `${r.name} · not replied`) },
    ...B.map(([, lbl], i) => ({ key: `b${i}`, label: lbl, num: true, cls: "nk-nw", fmt: (v, r) => btn(r[`bx${i}`], `${r.name} · waiting ${lbl}`) })),
  ];
  const pRows = [...group("cluster")].map(([k, xs]) => pStat(k, xs)).filter((r) => r.nWrote);
  const pTot = { ...pStat("All clusters", rows), footer: true };
  main.append(block(3, "Pending chats", `last message from ${fmtDay(fromDay)} on (change the From date on top) · waiting = since their last message, as of ${fmtMin(now)}`,
    box([treeDataTable("nk-pend", (s, kids) => pStat(s, itemsOfKids(kids, rows, cl)))(pCols, pRows,
      { footer: pTot, sortKey: "nPend", sortDir: -1, maxHeight: 520, groups: [{ label: "", span: 4 }, { label: "Not replied: waiting for", span: B.length + 1, cls: "grp-start" }] })])));

  // ---------------- 4 · what they wrote about
  const tg = new Map();
  for (const x of rows) {
    if (!isOpen(x) && !pendingFrom(x)) continue;
    const t = lab(x, "mtype");
    if (!tg.has(t)) tg.set(t, { name: t, op: [], pend: [], call: [] });
    const g = tg.get(t);
    if (isOpen(x)) g.op.push(x);
    if (pendingFrom(x)) g.pend.push(x);
    if (isCall(x)) g.call.push(x);
  }
  const nOpen = T.op.length;
  const tRows = [...tg.values()].map((g) => ({ ...g, nOp: g.op.length, nPend: g.pend.length, nCall: g.call.length, share: pct(g.op.length, nOpen) }));
  main.append(block(4, "What they wrote about", "message type of their latest real message (a last 'ok' or 'hi' doesn't count), from the word lists in the Ops sheet",
    box([dataTable([
      { key: "name", label: "Message type" },
      { key: "nOp", label: "On the customer list", num: true, fmt: (v, r) => btn(r.op, `${r.name} · on the customer list`) },
      { key: "share", label: "Share of the list", num: true, fmt: (v) => (v == null ? "–" : `${v.toFixed(1)}%`) },
      { key: "nPend", label: "Pending chats", num: true, fmt: (v, r) => btn(r.pend, `${r.name} · pending chats`) },
      { key: "nCall", label: "Call now", num: true, fmt: (v, r) => btn(r.call, `${r.name} · call now`) },
    ], tRows, { sortKey: "nOp", sortDir: -1, footer: { name: "All types", footer: true, op: T.op, nOp: nOpen, share: nOpen ? 100 : null, pend: T.pend, nPend: T.nPend, call: T.call, nCall: T.nCall } })])));

  // ---------------- 5 · trend (stored day by day; follows the State / Cluster picks)
  const geoPicked = fb.has("region") || fb.has("cluster") || ["region", "cluster"].some((d) => [].concat(state.filters?.[d] || []).length);
  const keepCl = geoPicked ? new Set(rows.map(cl)) : null;
  const otherPicked = fb.has("payment_lane") || ["cell", "payment_lane", "lane", "zoh", "soh", "com"].some((d) => [].concat(state.filters?.[d] || []).length);
  const byDay = new Map();
  for (const [d, k, o, ca, ex, w] of f.trend.rows) {
    if (keepCl && !keepCl.has(k)) continue;
    const t = byDay.get(d) || [0, 0, 0, 0];
    t[0] += o; t[1] += ca; t[2] += ex; t[3] += w;
    byDay.set(d, t);
  }
  const days = [...byDay.keys()].sort();
  const series = [["On the customer list", 0, "--series-1"], ["Waiting > 24 h", 3, "--series-2"], ["Expedite stuck", 2, "--series-3"], ["Call now", 1, "--series-4"]]
    .map(([lbl, i, color]) => ({ label: lbl, color, data: days.map((d) => byDay.get(d)[i]) }));
  main.append(block(5, "Trend", `last ${days.length} days · each day as it stood at its end (today: now) · waiting > 24 h counts every chat, not only from the From date${otherPicked ? " · follows the State / Cluster picks only" : ""}`,
    box([days.length ? lineChart(days.map((d) => fmtDay(dayFromISO(d)).slice(0, 6)), series, { yFormat: (v) => fmtInt(v), height: 280 }) : el("p", { class: "count", text: "No trend yet." })])));

  // ---------------- 6 · customer list (the sheet's Worklist)
  const listRows = rows.filter(isOpen).sort((a, b) => (b[c.last_c] ?? 0) - (a[c.last_c] ?? 0)).map(custRow);
  main.append(block(6, "Customer list", `customers on the list now (waiting on us, or replied but the project is stuck) · ${plural(listRows.length, "site")} · names and messages are in the Ops sheet`,
    box([projectList(custCols, listRows, { searchKeys: ["sseid", "cluster", "cell", "stage", "why"], sortKey: "lastC", sortDir: -1, filename: "nakama_customer_list.csv", noun: "sites",
      facets: ["act", "mtype", "lastFrom", "owed", "region", "cluster", "stage", "pay"], placeholder: "Search SSE ID, cluster, cell, stage…" })])));

  // ---------------- 7 · pending commissioning sites
  const ageSel = state.nkAge === "all" ? "all" : "20";
  const ctSel = ["4", "7"].includes(state.nkContact) ? state.nkContact : "all";
  const siteRow = (x) => {
    const m = contactOf(x), dC = m < 0 ? null : Math.floor((now - m) / DAY);
    return { ...base(x), instOn: Math.floor(x[c.inst_min] / DAY), instB: instBucket(instDays(x)), wroteS: x[c.wrote] ? "Yes" : "No", contact: m < 0 ? null : m, dC,
      noContact: dC == null ? 99999 : dC, contactB: contactBucket(x), onList: isOpen(x) ? "Yes" : "No" };
  };
  const siteCols = [
    { key: "sseid", label: "SSE ID" }, { key: "region", label: "State" }, { key: "cluster", label: "Cluster" }, { key: "cell", label: "Cell" },
    { key: "stage", label: "Stage" }, { key: "pay", label: "Payment mode" },
    { key: "instOn", label: "Installed on", num: true, fmt: (v) => fmtDay(v), csv: (v) => fmtDay(v) }, { key: "instDays", label: "Days since install", num: true },
    { key: "instB", label: "Installed" }, { key: "wroteS", label: "Wrote since install" },
    { key: "noContact", label: "Days since contact", num: true, tip: "Since our last reply on the chat or the last WhatsApp update we sent, whichever is later", fmt: (v, r) => (r.dC == null ? "Never" : `${r.dC} d`), csv: (v, r) => (r.dC == null ? "Never" : r.dC) },
    { key: "contactB", label: "Last contact" }, minCol("contact", "Last contact at"),
    { key: "upd", label: "Last update we sent" }, { key: "onList", label: "On the customer list" },
  ];
  const sRows = rows.filter((x) => (ageSel === "all" || instDays(x) > 20)).map(siteRow)
    .filter((r) => ctSel === "all" || r.dC == null || r.dC >= Number(ctSel) + (ctSel === "7" ? 1 : 0))
    .sort((a, b) => b.noContact - a.noContact || b.instDays - a.instDays);
  main.append(block(7, "Pending commissioning sites", `every site waiting on commissioning, longest without contact first · ${plural(sRows.length, "site")}`,
    box([
      el("div", { class: "tree-bar" }, [
        segmented([["20", "Installed over 20 days ago"], ["all", "All"]], ageSel, (v) => setState({ nkAge: v }), "Days since install"),
        segmented([["all", "Any contact"], ["4", "No contact 4+ days"], ["7", "No contact over 7 days"]], ctSel, (v) => setState({ nkContact: v }), "Last contact"),
      ]),
      el("p", { class: "count", text: "No contact 4+ days includes over 7 days; both include sites we never contacted." }),
      projectList(siteCols, sRows, { searchKeys: ["sseid", "cluster", "cell", "stage"], sortKey: "noContact", sortDir: -1, filename: "nakama_pending_sites.csv", noun: "sites",
        facets: ["instB", "wroteS", "contactB", "onList", "stage", "region", "cluster", "pay"] }),
    ])));
}
