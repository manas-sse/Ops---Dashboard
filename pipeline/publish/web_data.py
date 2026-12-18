"""Publish compact, PII-free fact files for the web dashboard (web/data/*.json).

The browser aggregates these facts itself, so every filter combination (region x cell x lane x people)
works without pre-computing each one. Metric *definitions* (events, stage dates, TAT, pending rules)
stay in Python (pipeline/jobs/*); the browser only counts, filters and takes percentiles.

Encoding (keeps files small):
  - dates  -> integer day numbers since 2020-01-01 (IST dates)
  - labels -> index into a per-file dictionary  ("dims": {"region": [...], ...})
  - rows   -> arrays; column order listed in "cols"

Usage (from the repo root, after the jobs have run):
    python -m pipeline.publish.web_data
Reads the raw extracts (no Metabase calls). Writes web/data/meta.json, p1.json, p2.json, ... nbfc.json, psu.json (git-ignored).
"""
from __future__ import annotations

import json
import os
import sys
import urllib.request
from collections import Counter
from datetime import date, datetime, timedelta

from pipeline.common.dates import IST, add_months, fy_label, history_start, ist_date, previous_windows, today_ist, windows
from pipeline.common.dims import PLAN_LANES
from pipeline.common.privacy import safe_id, scan_for_contacts
from pipeline.config import REPO_ROOT
from pipeline.jobs import p1_hoto_to_install as p1
from pipeline.jobs import p2_install_to_commissioning as p2
from pipeline.jobs import escalations, loans, nakama_ews, orders, qhse, subsidy

OUT = REPO_ROOT / "web" / "data"
EPOCH = date(2020, 1, 1)


def day(d: date | None) -> int | None:
    return (d - EPOCH).days if d else None


def kw_num(v) -> float | None:
    """Project size as a number (the project field is text, e.g. '3.78'); anything else -> None (D-129)."""
    try:
        x = round(float(str(v).strip()), 2)
    except (TypeError, ValueError):
        return None
    return x if 0 < x < 1000 else None


class Dict:
    """Label -> index dictionaries per dimension."""

    def __init__(self):
        self.values: dict[str, list[str]] = {}
        self.index: dict[str, dict[str, int]] = {}

    def __call__(self, dim: str, value) -> int:
        v = value if value not in (None, "") else "—"
        idx = self.index.setdefault(dim, {})
        if v not in idx:
            idx[v] = len(idx)
            self.values.setdefault(dim, []).append(v)
        return idx[v]


def write(name: str, obj) -> int:
    hits = scan_for_contacts(obj)  # D-92: the site is public, so no email / phone may ever be published
    if hits:
        raise SystemExit(f"{name}: {len(hits)} email / phone values found (e.g. {hits[:3]}); not published. "
                         "Clean the field before publishing (pipeline/common/privacy.py).")
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / name
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return path.stat().st_size


def read_mop() -> dict:
    """HOTO plan (MOP) per month and cluster (D-72), from config/seed/hoto_mop.csv until the Config sheet reader exists."""
    import csv
    path = REPO_ROOT / "config" / "seed" / "hoto_mop.csv"
    out: dict = {}
    if path.exists():
        for r in csv.DictReader(path.open(encoding="utf-8")):
            out.setdefault(r["month"], {})[r["cluster"]] = int(r["mop_hotos"])
    return out


def publish_plan() -> dict:
    """D-95 / D-98: the monthly Install Plan (base = target, aggressive = stretch), its daily cumulative curve, the HOTO plan (MOP)
    and the plan's lane mix / conversion rates, from config/seed/ until the Config sheet reader exists."""
    import csv
    seed = REPO_ROOT / "config" / "seed"
    num = lambda v: (float(v) if "." in v else int(v)) if v not in ("", None) else None
    months: dict = {}
    for r in csv.DictReader((seed / "install_plan.csv").open(encoding="utf-8")):
        months.setdefault(r["month"], {"clusters": {}})["clusters"][r["cluster"]] = {
            "group": r["group"], **{k: num(r[k]) for k in r if k not in ("month", "cluster", "group")}, "lanes": {}}
    for line in (seed / "install_plan_daily.csv").open(encoding="utf-8"):
        if line.startswith("#") or line.startswith("month,"):
            continue
        parts = line.strip().split(",")
        c = months.get(parts[0], {}).get("clusters", {}).get(parts[1])
        if c is not None:
            c[parts[2]] = [num(v) for v in parts[3:]]
    for r in csv.DictReader((seed / "plan_lane_mix.csv").open(encoding="utf-8")):
        c = months.get(r["month"], {}).get("clusters", {}).get(r["cluster"])
        if c is not None:
            c["lanes"][r["lane"]] = {k: num(r[k]) for k in r if k not in ("month", "cluster", "lane")}
    size = write("plan.json", {"section": "plan", "source": "Install Plan sheet (Nov26_Install_Plan_v3) via config/seed", "lanes": PLAN_LANES,
                               "target": "base", "months": months})
    return {"months": list(months), "bytes": size}


def publish_p2(today: date, since: date) -> dict:
    rows, tasks, extracted_at = p2.load_raw()
    projects, dq = p2.transform(rows, today)
    steps, _ = p2.current_steps(tasks)
    _, listing = p2.pending_metrics(projects, steps)
    D = Dict()
    cols = ["region", "cluster", "cell", "lane", "payment_lane", "com", "soh", "zoh", "installed_day", "commissioned_day", "tat_days", "hoto_day", "sseid",
            "kw", "ic", "vendor"]  # D-129
    facts = []
    for p in projects:
        inst, comm = p["installed_on"], p["commissioned_on"]
        if not ((inst and inst >= since) or (comm and comm >= since)):
            continue
        facts.append([D("region", p["region"]), D("cluster", p["cluster"]), D("cell", p["cell"]), D("lane", p["lane"]),
                      D("payment_lane", p["payment_lane"]), D("com", p["com"]), D("soh", p["soh"]), D("zoh", p["zoh"]),
                      day(inst), day(comm), p["tat_days"], day(p.get("hoto_on")), safe_id(p.get("sseid")),
                      kw_num(p.get("project_size_kw")), D("ic", p["ic"]), D("vendor", p["vendor"])])
    pcols = ["sseid", "state", "region", "cluster", "cell", "lane", "payment_lane", "com", "soh", "zoh", "installed_day",
             "aging_days", "substage", "current_task", "task_since_day", "dependency", "sub_dependency", "ct_reason", "kw"]
    pending = []
    for r in listing:
        pending.append([safe_id(r["sseid"]), D("state", r["project_state"]), D("region", r["region"]), D("cluster", r["cluster"]),
                        D("cell", r["cell"]), D("lane", r["lane"]), D("payment_lane", r["payment_lane"]), D("com", r["com"]),
                        D("soh", r["soh"]), D("zoh", r["zoh"]), day(date.fromisoformat(r["installed_on"])) if r.get("installed_on") else None,
                        r["aging_days"], D("substage", r["current_substage"]), r.get("current_task"),
                        day(date.fromisoformat(r["current_task_since"])) if r.get("current_task_since") else None,
                        D("dependency", r.get("dependency") or "None tagged"), r.get("sub_dependency"),
                        D("ct_reason", r.get("ct_sub_reason") or "No CT reason"), r.get("project_size_kw")])
    size = write("p2.json", {"section": "p2", "extracted_at": extracted_at, "dims": D.values,
                             "cols": cols, "facts": facts, "pending_cols": pcols, "pending": pending,
                             "aging_buckets": [[lo, hi, label] for lo, hi, label in p2.AGING_BUCKETS],
                             "data_quality": dq})
    return {"rows": len(facts), "pending": len(pending), "bytes": size, "extracted_at": extracted_at}


def publish_p1(today: date, since: date) -> dict:
    projects, comp, extracted_at = p1.load_raw()
    rows, stages, dq = p1.transform(projects, comp, today)
    D = Dict()
    stage_ids = [s["stage_id"] for s in stages]
    cols = ["region", "cluster", "cell", "lane", "payment_lane", "com", "soh", "zoh", "state", "later_cancelled", "hoto_day", "mismatch", "rm"] + stage_ids + ["sseid", "cx_design_day", "sanction_day", "permits"]
    facts, pending = [], []
    ev_keys = p1.DISPLAY_EVENTS
    pcols = ["sseid", "state", "status", "region", "cluster", "cell", "lane", "payment_lane", "com", "soh", "zoh",
             "hoto_day", "days_since_hoto", "next_stage", "kw"] + ev_keys + ["permits", "cell_alloc_day"]
    # D-143: open task 004 (Manual Cell Allocation), from the P2 job's open-tasks query: the day the oldest open one was created
    cell_open: dict[str, int] = {}
    cell_path = p2.RAW / "open_cell_alloc_tasks.json"
    if cell_path.exists():
        for t in json.load(open(cell_path, encoding="utf-8"))["rows"]:
            sid, d = t.get("sseid"), day(ist_date(t.get("task_created_at")))
            if sid and d is not None and (sid not in cell_open or d < cell_open[sid]):
                cell_open[sid] = d
    for r in rows:
        enc = []
        for sid in stage_ids:
            s = r["stages"][sid]
            if not s.get("defined") or not s.get("applies"):
                enc.append(None)          # not defined / not applicable
            elif not s.get("reached"):
                enc.append(-1)            # applicable, not reached yet
            else:
                enc.append(s["tat"] if s.get("tat") is not None else -2)  # reached; -2 = reached but bad date
        base = [D("region", r["region"]), D("cluster", r["cluster"]), D("cell", r["cell"]), D("lane", r["lane"]),
                D("payment_lane", r["payment_lane"]), D("com", r["com"]), D("soh", r["soh"]), D("zoh", r["zoh"]),
                D("state", r["project_state"])]
        if r["hoto_on"] >= since:
            facts.append(base + [1 if r["later_cancelled"] else 0, day(r["hoto_on"]), r.get("mismatch") or 0, r.get("rm")] + enc + [safe_id(r["sseid"]),
                          day(r["event_dates"].get("E_CX_DESIGN")), day(r["event_dates"].get("E_SANCTION")),  # D-100 TAT stages
                          D("permits", r.get("permits") or "None")])  # D-110 permits split
        if r["pending_install"]:
            pending.append([safe_id(r["sseid"]), D("state", r["project_state"]), D("status", r["project_status"]), *base[:8],
                            day(r["hoto_on"]), r["days_since_hoto"], D("next_stage", r["next_pending_stage"]), r["project_size_kw"]]
                           + [day(r["event_dates"][e]) for e in ev_keys]
                           + [D("permits", r.get("permits") or "None"), cell_open.get(r["sseid"])])  # D-143 Yesterday cards
    stage_meta = [{"id": s["stage_id"], "name": s["stage_name"].replace("HOTO to ", ""), "start": s["start_event"],
                   "end": s["end_event"], "applies_to": s["applies_to"], "status": s["status"], "decision": s["decision"],
                   "notes": s["notes"]} for s in stages]
    size = write("p1.json", {"section": "p1", "extracted_at": extracted_at, "dims": D.values, "stages": stage_meta,
                             "cols": cols, "facts": facts, "pending_cols": pcols, "pending": pending,
                             "aging_buckets": [[lo, hi, label] for lo, hi, label in p1.HOTO_AGING],
                             "event_labels": {e: e.replace("E_", "").replace("_", " ").title() for e in ev_keys},
                             "mismatch_flags": [f.replace("_", " ").capitalize() for f in p1.MISMATCH_FLAGS], "mop": read_mop(),
                             "rm_sections": [label for _, label in p1.RM_SECTIONS],
                             "data_quality": dq})
    return {"rows": len(facts), "pending": len(pending), "bytes": size, "extracted_at": extracted_at}


def publish_qhse(today: date, since: date) -> dict:
    """QHSE facts (D-71): one row per site in scope + one row per punch point. No customer fields."""
    projects, pps, extra, comps, extracted_at = qhse.load_raw()
    sites, dq = qhse.transform(projects, pps, extra, comps, today)
    D = Dict()
    cols = ["sseid", "region", "cluster", "cell", "lane", "payment_lane", "com", "soh", "zoh", "ic", "vendor", "inspection", "state",
            "install_day", "audit_day", "rect_day", "revisit_day", "closure_tat", "n_pp", "n_open", "zt", "zh",
            "open_mech", "open_nonmech", "open_lm", "n_pp_all", "zt_all", "zh_all", "ic_audit_day", "be_audit_day", "audit_req"]  # D-139
    pp_cols = ["site", "code", "severity", "status", "flag", "component", "issue", "source", "aud"]  # aud: 1 physical, 2 IC fail, 4 backend No
    facts, pp_rows = [], []
    for s in sites:
        i = len(facts)
        facts.append([safe_id(s["sseid"]), D("region", s["region"]), D("cluster", s["cluster"]), D("cell", s["cell"]), D("lane", s["lane"]),
                      D("payment_lane", s["payment_lane"]), D("com", s["com"]), D("soh", s["soh"]), D("zoh", s["zoh"]),
                      D("ic", s["ic"]), D("vendor", s["vendor"]), D("inspection", s["inspection"]), D("state", s["state"]),
                      day(s["installed_on"]), day(s["audited_on"]), day(s["rectified_on"]), day(s["revisited_on"]), s["closure_tat"],
                      s["n_pp"], s["n_open"], 1 if s["has_zt"] else 0, 1 if s["has_zh"] else 0,
                      s["open_mech"], s["open_nonmech"], s["open_lm"],
                      s["n_pp_all"], 1 if s["has_zt_all"] else 0, 1 if s["has_zh_all"] else 0,
                      day(s["ic_audited_on"]), day(s["backend_audited_on"]), D("audit_req", s["audit_required"])])
        for pp in s["pps"]:
            pp_rows.append([i, D("code", pp["code"]), D("severity", pp["severity"]), D("status", pp["status"]), D("flag", pp["flag"]),
                            D("component", pp["component"]), D("issue", pp["issue"]), D("source", pp["source"]), pp["aud"]])
    size = write("qhse.json", {"section": "qhse", "extracted_at": extracted_at, "dims": D.values, "cols": cols, "facts": facts,
                               "pp_cols": pp_cols, "pps": pp_rows,
                               "aging_buckets": [[lo, hi, label] for lo, hi, label in qhse.OPEN_AGING], "data_quality": dq})
    return {"rows": len(facts), "pps": len(pp_rows), "bytes": size, "extracted_at": extracted_at}


def publish_escalations(today: date, since: date) -> dict:
    """Escalation tickets (D-75): one row per ticket. Ticket id + SSE ID + categories; no subject or customer fields."""
    projects, tickets, extracted_at = escalations.load_raw()
    rows, dq = escalations.transform(projects, tickets, today)
    D = Dict()
    cols = ["ticket_id", "sseid", "region", "cluster", "cell", "lane", "payment_lane", "com", "soh", "zoh", "level", "true_esc", "group",
            "source", "issue_type", "issue_detail", "status", "created_day", "closed_day", "closure_tat", "is_open"]
    facts = [[r["ticket_id"], safe_id(r["sseid"]), D("region", r["region"]), D("cluster", r["cluster"]), D("cell", r["cell"]), D("lane", r["lane"]),
              D("payment_lane", r["payment_lane"]), D("com", r["com"]), D("soh", r["soh"]), D("zoh", r["zoh"]), D("level", r["level"]),
              1 if r["true_escalation"] else 0, D("group", r["group"]), D("source", r["source"]), D("issue_type", r["issue_type"]),
              D("issue_detail", r["issue_detail"]), D("status", r["status"]), day(r["created_on"]), day(r["closed_on"]), r["closure_tat"],
              1 if r["is_open"] else 0] for r in rows]
    size = write("escalations.json", {"section": "escalations", "extracted_at": extracted_at, "dims": D.values, "cols": cols, "facts": facts,
                                      "levels": escalations.LEVELS, "aging_buckets": [[lo, hi, label] for lo, hi, label in escalations.AGING],
                                      "data_quality": dq})
    return {"rows": len(facts), "bytes": size, "extracted_at": extracted_at}


NAKAMA_EPOCH = datetime(2020, 1, 1)   # Nakama times: whole minutes since 2020-01-01 00:00 IST


def _mins(t: datetime | None) -> int | None:
    return int((t - NAKAMA_EPOCH).total_seconds() // 60) if t else None


def previous_nakama(prefer_local: bool = False) -> dict | None:
    """The last published nakama.json: the live site's (SITE_URL, set by the workflow), else the local copy. It carries the trend
    and the 'vs yesterday' flags forward from run to run (D-147)."""
    url = os.environ.get("SITE_URL", "").rstrip("/")
    local = OUT / "nakama.json"
    if url and not prefer_local:
        try:
            req = urllib.request.Request(url + "/data/nakama.json", headers={"Cache-Control": "no-cache", "User-Agent": "daily-refresh"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception as e:  # first run, or the site is down: fall back
            print(f"Nakama EWS: could not read the live nakama.json ({type(e).__name__}); using the local copy or the seed")
    if local.exists():
        try:
            return json.loads(local.read_text(encoding="utf-8"))
        except ValueError:
            return None
    return None


def publish_nakama(today: date, prefer_local: bool = False) -> dict:
    """Nakama EWS (D-147): one row per site waiting on commissioning (SSE ID + dims + chat flags and times; no names, no message
    text), the trend by day and cluster, and yesterday's call / waiting flags for 'vs yesterday'. State, cluster, cell, payment mode
    and people come from the commissioning file (p2.json) by SSE ID, so the filters match the other pages."""
    N = nakama_ews
    prev = previous_nakama(prefer_local)
    site_rows, msg_rows, extracted_at = N.load_raw()
    sites = N.build_sites(site_rows, msg_rows)
    now = datetime.now(IST).replace(tzinfo=None, microsecond=0)
    p2d = json.loads((OUT / "p2.json").read_text(encoding="utf-8"))
    dims_p2 = p2d["dims"]
    look: dict[str, dict] = {}
    for rows, cols in ((p2d["facts"], p2d["cols"]), (p2d["pending"], p2d["pending_cols"])):
        ix = {c: i for i, c in enumerate(cols)}
        for r in rows:
            look[r[ix["sseid"]]] = {d: dims_p2[d][r[ix[d]]] for d in ("region", "cluster", "cell", "lane", "payment_lane", "com", "soh", "zoh")}
    dim_of = lambda s: look.get(s.sseid) or {"region": "Unknown", "cluster": s.cluster_raw, "cell": s.cell or "No cell"}
    cluster_of = lambda s: dim_of(s)["cluster"]

    # yesterday's flags (the sheet saves them every night): the previous file's own flags when it is from an earlier day,
    # else the yesterday flags it carried
    y_at, y_flags = None, {}
    if prev and prev.get("cols") and prev.get("generated_at"):
        pc = {c: i for i, c in enumerate(prev["cols"])}
        pact = prev["dims"].get("act", [])
        gen = datetime.fromisoformat(prev["generated_at"]).astimezone(IST).replace(tzinfo=None)
        if gen.date() < today:
            y_at = gen
            for r in prev["facts"]:
                act = pact[r[pc["act"]]] if r[pc["act"]] is not None else ""
                call = 1 if r[pc["open"]] and act in (N.ACT_CALL, N.ACT_BOTH) else 0
                pending = r[pc["wrote"]] and not r[pc["replied"]]
                y_flags[r[pc["sseid"]]] = (call, r[pc["last_c"]] if pending else None)
        elif prev.get("yesterday_at") is not None:
            y_at = NAKAMA_EPOCH + timedelta(minutes=prev["yesterday_at"])
            for r in prev["facts"]:
                y_flags[r[pc["sseid"]]] = (r[pc["yc"]], r[pc["yl"]])

    D = Dict()
    cols = ["sseid", "region", "cluster", "cell", "lane", "payment_lane", "com", "soh", "zoh", "stage", "seeking", "inst_min", "wrote", "last_c",
            "last_a", "replied", "open", "act", "why", "wrote_n", "mtype", "last_from", "upd", "upd_min", "yc", "yl"]
    facts = []
    for s in sorted(sites.values(), key=lambda x: x.sseid):
        st, dm = N.state_at(s, now), dim_of(s)
        why = sum(N.WHY_BITS[w] for w in st["why"])
        yc, yl = y_flags.get(s.sseid, (None, None))
        facts.append([safe_id(s.sseid), *(D(d, dm.get(d)) for d in ("region", "cluster", "cell", "lane", "payment_lane", "com", "soh", "zoh")),
                      D("stage", s.stage or "(no stage)"), 1 if s.state in N.STUCK_STATES else 0, _mins(s.inst), 1 if st["wrote"] else 0,
                      _mins(st["last_c"]), _mins(st["last_a"]), 1 if st["replied"] else 0, 1 if st["open"] else 0, D("act", st["act"]), why,
                      st["wrote_n"], D("mtype", st["mtype"] or "—"), D("last_from", st["last_from"] or "—"), D("upd", s.upd or "—"), _mins(s.upd_at),
                      yc, yl])

    # trend: the seed (one-off backfill), then what the previous files carried, then today's point (replaced at every run)
    rows: dict[tuple[str, str], list] = {}
    seed = REPO_ROOT / "config" / "seed" / "nakama_trend_seed.json"
    sources = [json.loads(seed.read_text(encoding="utf-8")).get("rows", [])] if seed.exists() else []
    if prev and prev.get("trend"):
        sources.append(prev["trend"].get("rows", []))
    for src in sources:
        for r in src:
            rows[(r[0], r[1])] = r
    tday = today.isoformat()
    for k in [k for k in rows if k[0] == tday]:
        del rows[k]
    for r in N.trend_point(sites, cluster_of, today, now):
        rows[(tday, r[0])] = [tday, *r]
    first = (today - timedelta(days=N.TREND_DAYS)).isoformat()
    trend = sorted((r for r in rows.values() if r[0] > first), key=lambda r: (r[0], r[1]))

    obj = {"section": "nakama", "generated_at": datetime.now(IST).isoformat(timespec="seconds"), "extracted_at": extracted_at,
           "now_min": _mins(now), "yesterday_at": _mins(y_at), "from_default": "2026-10-01", "epoch": "2020-01-01T00:00+05:30",
           "age_buckets": [[None if lim == float("inf") else lim, lab] for lim, lab in N.AGE_BUCKETS], "wait24_bucket": N.WAIT24_BUCKET,
           "why_bits": N.WHY_BITS, "actions": [N.ACT_BOTH, N.ACT_CALL, N.ACT_STUCK, N.ACT_REPLY],
           "rules": {"installed_days": N.INSTALLED_DAYS, "repeat_times": N.REPEAT_TIMES, "repeat_days": N.REPEAT_DAYS, "reply_hours": N.REPLY_HOURS},
           "dims": D.values, "cols": cols, "facts": facts, "trend": {"cols": ["day", "cluster", "open", "call", "expedite", "wait24"], "rows": trend}}
    size = write("nakama.json", obj)
    return {"rows": len(facts), "bytes": size, "extracted_at": extracted_at, "generated_at": obj["generated_at"]}


def publish_subsidy(today: date, since: date) -> dict:
    """Subsidy (D-87): one row per National DBT project in scope. SSE ID + stage + dates; no customer fields."""
    projects, subs, hist, extracted_at = subsidy.load_raw()
    rows, dq = subsidy.transform(projects, subs, hist, today)
    D = Dict()
    cols = ["sseid", "region", "cluster", "cell", "lane", "payment_lane", "com", "soh", "zoh", "stage", "state",
            "comm_day", "stage_day", "disbursed_day", "comm_to_disbursed", "in_backlog", "old_no_status"]
    facts = [[safe_id(r["sseid"]), D("region", r["region"]), D("cluster", r["cluster"]), D("cell", r["cell"]), D("lane", r["lane"]),
              D("payment_lane", r["payment_lane"]), D("com", r["com"]), D("soh", r["soh"]), D("zoh", r["zoh"]), D("stage", r["stage"]),
              D("state", r["state"]), day(r["commissioned_on"]), day(r["stage_since"]), day(r["disbursed_on"]), r["comm_to_disbursed"],
              1 if r["in_backlog"] else 0, 1 if r["old_no_status"] else 0] for r in rows]
    size = write("subsidy.json", {"section": "subsidy", "extracted_at": extracted_at, "dims": D.values, "cols": cols, "facts": facts,
                                  "stages": subsidy.STAGES, "aging_buckets": [[lo, hi, label] for lo, hi, label in subsidy.AGING],
                                  "history_reliable_from": "2026-10-01", "vsp_from": subsidy.VSP_FROM.isoformat(), "old_no_status_label": subsidy.OLD_NO_STATUS, "data_quality": dq})
    return {"rows": len(facts), "bytes": size, "extracted_at": extracted_at}


def publish_loans(today: date, since: date) -> tuple[dict, dict]:
    """NBFC and PSU cases (D-122): one row per NBFC / PSU project in scope, in two files. SSE ID, lender, steps and dates only:
    no customer, bank or loan-amount fields."""
    projects, comps, journey, extracted_at = loans.load_raw()
    rows, dq = loans.transform(projects, comps, journey, today)
    base_cols = ["sseid", "region", "cluster", "cell", "lane", "payment_lane", "com", "soh", "zoh", "state", "later_cancelled", "lender", "step"]
    base = lambda D, r: [safe_id(r["sseid"]), D("region", r["region"]), D("cluster", r["cluster"]), D("cell", r["cell"]), D("lane", r["lane"]),
                         D("payment_lane", r["payment_lane"]), D("com", r["com"]), D("soh", r["soh"]), D("zoh", r["zoh"]), D("state", r["state"]),
                         1 if r["state"] in ("cancelled", "on-hold", "seeking-cancellation") else 0, D("lender", r["lender"]), D("step", r["step"])]
    # NBFC
    D = Dict()
    ncols = base_cols + ["tag", "tag2", "rfd_src", "hoto_day", "rfd_day", "installed_day", "approved_day", "enach_day", "predisb_day",
                         "disbursed_day", "pap_day", "step_day"]
    nf = [base(D, r) + [D("tag", r["tag"] or "No tag"), D("tag2", r["tag2"] or "—"), D("rfd_src", r["rfd_src"] or "—"),
                        day(r["hoto_on"]), day(r["rfd_on"]), day(r["installed_on"]), day(r["approved_on"]), day(r["enach_on"]),
                        day(r["predisb_on"]), day(r["disbursed_on"]), day(r["pap_on"]), day(r["step_since"])]
          for r in rows if r["payment_lane"] == "NBFC"]
    n_size = write("nbfc.json", {"section": "nbfc", "extracted_at": extracted_at, "dims": D.values, "cols": ncols, "facts": nf,
                                 "steps": loans.NBFC_STEPS, "portal_from": "2026-06-01",
                                 "data_quality": {k: v for k, v in dq.items() if k.startswith("NBFC") or k == "no_hoto_date"}})
    # PSU
    D = Dict()
    pcols = base_cols + ["hoto_day", "rfd_day", "d70_day", "d30_day", "installed_day", "step_day"] + [f"e{i}" for i in range(len(loans.PSU_STEPS))]
    pf = [base(D, r) + [day(r["hoto_on"]), day(r["rfd_on"]), day(r["d70_on"]), day(r["d30_on"]), day(r["installed_on"]), day(r["step_since"])]
          + [day(d) for d in r["entries"]] for r in rows if r["payment_lane"] == "PSU"]
    p_size = write("psu.json", {"section": "psu", "extracted_at": extracted_at, "dims": D.values, "cols": pcols, "facts": pf,
                                "steps": [label for _, label in loans.PSU_STEPS], "extra_steps": loans.PSU_EXTRA, "portal_from": "2026-06-01",
                                "data_quality": {k: v for k, v in dq.items() if k.startswith("PSU") or k == "no_hoto_date"}})
    return ({"rows": len(nf), "bytes": n_size, "extracted_at": extracted_at}, {"rows": len(pf), "bytes": p_size, "extracted_at": extracted_at})


def publish_orders(today: date, since: date) -> dict:
    """Order -> HOTO (D-124): one row per order (lead with an order date). SSE ID, place, stage, RM and welcome-call results only:
    no customer name, phone, email, address or free-text comment."""
    projects, rows_in, extracted_at = orders.load_raw()
    rows, dq = orders.transform(projects, rows_in, today)
    # the page needs 13 months (trend, month on month) plus every order still waiting: keeps the file small
    trend_from = add_months(date(today.year, today.month, 1), -12)
    rows = [r for r in rows if r["order_on"] >= trend_from or (r["hoto_on"] and r["hoto_on"] >= trend_from) or r["status"] == "Waiting"]
    D = Dict()
    cols = ["sseid", "region", "cluster", "cell", "lane", "payment_lane", "com", "soh", "zoh", "status", "stage", "oa", "rm",
            "order_day", "hoto_day", "sc008_day", "call_day", "attempts", "first_gtg", "ngtg_bits", "reasons", "stage_day", "design_done"]
    b = lambda v: None if v is None else (1 if v else 0)
    facts = [[safe_id(r["sseid"]) if r["sseid"] else None, D("region", r["region"]), D("cluster", r["cluster"]), D("cell", r["cell"]), D("lane", r["lane"]),
              D("payment_lane", r["payment_lane"]), D("com", r["com"]), D("soh", r["soh"]), D("zoh", r["zoh"]), D("status", r["status"]),
              D("stage", r["stage"]), b(r["oa"]), D("rm", r["rm"]), day(r["order_on"]), day(r["hoto_on"]), day(r["sc008_on"]), day(r["call_on"]),
              r["attempts"], b(r["first_gtg"]), r["ngtg_bits"],
              ",".join(str(D("reason", x)) for x in r["reasons"]) or None, day(r["stage_on"]), b(r["design_done"])] for r in rows]
    size = write("orders.json", {"section": "orders", "extracted_at": extracted_at, "dims": D.values, "cols": cols, "facts": facts,
                                 "wait_stages": orders.WAIT_STAGES, "rm_sections": [label for _, label in p1.RM_SECTIONS], "data_quality": dq})
    return {"rows": len(facts), "bytes": size, "extracted_at": extracted_at}


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except AttributeError:
        pass
    today = today_ist()
    since = history_start(today)  # last FY start or 13 months back, whichever is earlier, minus 30 days (D-63 YTD vs last year, D-67)
    trend_from = add_months(date(today.year, today.month, 1), -12)
    info_p2 = publish_p2(today, since)
    info_p1 = publish_p1(today, since)
    info_qhse = publish_qhse(today, since)
    info_esc = publish_escalations(today, since)
    info_sub = publish_subsidy(today, since)
    info_nbfc, info_psu = publish_loans(today, since)
    info_orders = publish_orders(today, since)
    info_plan = publish_plan()
    try:  # D-147: the Nakama EWS tab never stops the rest of the refresh
        info_nakama = publish_nakama(today)
    except Exception as e:
        kind = nakama_ews.error_kind(e)
        print(f"::warning::Nakama EWS not published: {kind}")  # a public run annotation: the cause shows without a log-in
        info_nakama = {"error": kind}
        last = previous_nakama()  # keep the last published file, so the tab doesn't go blank
        if last:
            write("nakama.json", last)
            info_nakama = {"rows": len(last.get("facts", [])), "extracted_at": last.get("extracted_at"), "kept": True}
    # The dashboard's "as of" day = the oldest extract among the sections, so month-to-date is never compared with
    # more days of last month than the data actually covers (e.g. one section refreshed today, another yesterday).
    extracted = [datetime.fromisoformat(i["extracted_at"]).astimezone(IST).date() for i in (info_p1, info_p2, info_qhse, info_esc, info_sub, info_nbfc, info_orders) if i.get("extracted_at")]
    data_day = min(extracted + [today])
    wins = {k: [day(a), day(b)] for k, (a, b) in windows(today).items()}
    meta = {
        "generated_at": datetime.now(IST).isoformat(timespec="seconds"), "as_of_day": day(data_day), "as_of": data_day.isoformat(),
        "epoch": EPOCH.isoformat(), "fy": fy_label(today), "since_day": day(since), "trend_from_day": day(trend_from), "windows": wins,
        "windows_prev": {k: [day(a), day(b)] for k, (a, b) in previous_windows(today).items()},
        "sections": {"p1": info_p1, "p2": info_p2, "qhse": info_qhse, "escalations": info_esc, "subsidy": info_sub, "nbfc": info_nbfc, "psu": info_psu, "orders": info_orders, "nakama": info_nakama}, "plan": info_plan,
        "lanes": PLAN_LANES,
        "rules": {"timezone": "IST", "tat": "calendar days", "percentile": "inclusive (Sheets PERCENTILE)",
                  "windows": "MTD; L3M / L6M = last complete months; YTD = financial year"},
    }
    write("meta.json", meta)
    print(f"published web/data: p1 {info_p1['rows']:,} facts + {info_p1['pending']:,} pipeline ({info_p1['bytes']/1e6:.1f} MB); "
          f"p2 {info_p2['rows']:,} facts + {info_p2['pending']:,} pending ({info_p2['bytes']/1e6:.1f} MB); "
          f"qhse {info_qhse['rows']:,} sites + {info_qhse['pps']:,} punch points ({info_qhse['bytes']/1e6:.1f} MB); "
          f"escalations {info_esc['rows']:,} tickets ({info_esc['bytes']/1e6:.1f} MB); subsidy {info_sub['rows']:,} projects ({info_sub['bytes']/1e6:.1f} MB); "
          f"nbfc {info_nbfc['rows']:,} ({info_nbfc['bytes']/1e6:.1f} MB); psu {info_psu['rows']:,} ({info_psu['bytes']/1e6:.1f} MB); "
          f"orders {info_orders['rows']:,} ({info_orders['bytes']/1e6:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
