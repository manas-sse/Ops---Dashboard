"""Config-driven stage model (D-43): events + stages from config/seed (the Config Google Sheet of D-54 was never set up).

events.csv  event_id, event_name, type, ref, pick, status, ...
            type = project_field  -> a date column on the project extract (see FIELD_MAP)
                   task_done      -> completion of task key(s); pick first / last
                   greatest_of    -> latest of other events; only when ALL are present (as Q-1529 does for RTI)
                   by_lane        -> a different event per payment lane, ref = "DIRECT=E_X,NBFC=E_Y,PSU=E_Z" (D-61)
                   first_available -> the first event in ref that has a date (D-84: lender RFD, else E004A / E004)
                   milestone_done -> not supported yet (needs Task_Milestones join); returns None
stages.csv  stage_id, section, stage_name, stage_order, start_event, end_event, applies_to, sla_days, ...

An event with an empty ref (status TBC) simply yields no date, so its stage shows as 'definition pending'
until its ref is filled in events.csv. No code change needed.
"""
from __future__ import annotations

import csv
import re
import time
from datetime import date, datetime

from pipeline.common.dates import IST, parse_ts
from pipeline.config import REPO_ROOT
from pipeline.extract.metabase import MetabaseClient
from pipeline.run_sql import strip_comments

SEED = REPO_ROOT / "config" / "seed"
SQL_TASKS = REPO_ROOT / "sql" / "extract" / "task_completions.sql"
FIELD_MAP = {  # project column in events.csv -> column name in sql/extract/project_dim.sql
    "sales_handover_datetime": "hoto_at",
    "order_closure_datetime": "order_at",
    "commissioning_date": "commissioned_at",
}
KEY_RE = re.compile(r"^[A-Za-z0-9]+$")
OBJECT_ID = re.compile(r"^[0-9a-f]{24}$")


def load_events() -> dict[str, dict]:
    out = {}
    for row in csv.DictReader(open(SEED / "events.csv", encoding="utf-8")):
        refs = [x.strip() for x in (row["ref"] or "").split(",") if x.strip()]
        out[row["event_id"]] = {**row, "refs": refs}
    return out


def load_stages(section_prefix: str) -> list[dict]:
    rows = [r for r in csv.DictReader(open(SEED / "stages.csv", encoding="utf-8")) if r["section"].startswith(section_prefix)]
    return sorted(rows, key=lambda r: int(r["stage_order"]))


def needed_keys(events: dict, event_ids: set[str]) -> list[str]:
    keys, todo, seen = set(), list(event_ids), set()
    while todo:
        eid = todo.pop()
        if eid in seen or eid not in events:
            continue
        seen.add(eid)
        ev = events[eid]
        if ev["type"] == "task_done":
            keys.update(ev["refs"])
        elif ev["type"] in ("greatest_of", "first_available"):
            todo.extend(ev["refs"])
        elif ev["type"] == "by_lane":
            todo.extend(r.split("=", 1)[1].strip() for r in ev["refs"] if "=" in r)
    bad = [k for k in keys if not KEY_RE.match(k)]
    if bad:
        raise ValueError(f"invalid task keys in events.csv: {bad}")
    return sorted(keys)


# D-127: one query for every project instead of 1,000-project chunks. Since 27 Nov 2026 each chunk makes the database scan
# the whole task table (~6 s a chunk, ~200 chunks a refresh = ~20 min); one query for all projects takes ~20 s. What it
# returns is kept for the rest of the run, so the next job asking for the same task keys reads it from memory.
_DONE: dict[str, dict[str, tuple]] = {}  # task key -> {project_id: (first_ms, last_ms)}
# D-140: every job's keys, registered by pipeline/run_all.py before the jobs run, so the first job's query fetches them all
# (one pass over the task table instead of one per job). A key's first / last times do not depend on the other keys asked.
_PREFETCH: set[str] = set()


def prefetch_keys(keys) -> None:
    """Fetch these task keys too, the next time any completions are pulled in this process."""
    keys = set(keys)
    bad = [k for k in keys if not KEY_RE.match(k)]
    if bad:
        raise ValueError(f"invalid task keys: {bad}")
    _PREFETCH.update(keys)


def _completions_sql(keys: list[str], project_ids: list[str] | None = None) -> str:
    template = strip_comments(SQL_TASKS.read_text(encoding="utf-8"))
    pivot = ",\n".join(
        f"  min(x.tc) filter (where x.key = '{k}') as \"first_{k}\",\n"
        f"  max(x.tc) filter (where x.key = '{k}') as \"last_{k}\""
        for k in keys)
    key_list = ",".join(f"'{k}'" for k in keys)
    project_filter = "" if project_ids is None else \
        "and t.\"parameters_projectId\" in (" + ",".join(f"'{x}'" for x in project_ids) + ")"
    return template.replace("{pivot_columns}", pivot).replace("{task_keys}", key_list).replace("{project_filter}", project_filter)


def _completions_chunked(client: MetabaseClient, db_id: int, ids: list[str], keys: list[str], chunk: int) -> dict[str, dict]:
    """The old way (one query per 1,000 projects): only used if the one big query fails."""
    out: dict[str, dict] = {}
    for i in range(0, len(ids), chunk):
        for row in client.export_sql(db_id, _completions_sql(keys, ids[i:i + chunk]), cache=False):
            out[row.pop("project_id")] = row
    return out


def extract_completions(client: MetabaseClient, db_id: int, project_ids: list[str], keys: list[str],
                        chunk: int = 1000) -> dict[str, dict]:
    """project_id -> {'first_<key>': epoch_ms, 'last_<key>': epoch_ms, ...} for done tasks.

    Only projects with at least one completion time among the keys are returned (every caller reads it with
    .get(project_id, {}), so a project with no times and a missing project mean the same)."""
    from pipeline.extract.metabase import MetabaseError
    ids = [i for i in project_ids if i and OBJECT_ID.match(i)]
    missing = [k for k in keys if k not in _DONE]
    t0 = time.time()
    if missing:
        rows = None

        def kind(exc) -> str:  # only the error kind: an error page can name the Metabase host, and run logs are public (D-115)
            m = re.search(r"HTTP \d+|cannot reach Metabase|not JSON|export failed", str(exc))
            return m.group(0) if m else "error"

        wider = sorted(set(missing) | (_PREFETCH - set(_DONE)))
        if len(wider) > len(missing):  # D-140: every job's keys in one query; if that fails, this job's keys alone
            try:
                rows = client.export_sql(db_id, _completions_sql(wider), cache=False)
                missing = wider
            except MetabaseError as exc:
                print(f"extract task completions: the query for every job's keys failed ({kind(exc)}); this job's keys only")
                _PREFETCH.clear()
        try:
            if rows is None:
                rows = client.export_sql(db_id, _completions_sql(missing), cache=False)
        except MetabaseError as exc:
            print(f"extract task completions: the one query failed ({kind(exc)}); using 1,000-project chunks instead")
            out = _completions_chunked(client, db_id, ids, keys, chunk)
            print(f"extract task completions: {len(out):,} projects with any of {len(keys)} keys, "
                  f"{(len(ids) + chunk - 1) // chunk} chunks, {time.time() - t0:.1f}s")
            return out
        for k in missing:
            _DONE[k] = {}
        for row in rows:
            pid = row.get("project_id")
            for k in missing:
                f, last = row.get(f"first_{k}"), row.get(f"last_{k}")
                if f is not None or last is not None:
                    _DONE[k][pid] = (f, last)
    out = {}
    for pid in ids:
        hits = {k: _DONE[k][pid] for k in keys if pid in _DONE[k]}
        if hits:
            out[pid] = {}
            for k in keys:
                f, last = hits.get(k, (None, None))
                out[pid][f"first_{k}"] = f
                out[pid][f"last_{k}"] = last
    how = f"one query for {len(missing)} new keys" if missing else "all keys already pulled this run"
    print(f"extract task completions: {len(out):,} of {len(ids):,} projects with any of {len(keys)} keys ({how}), "
          f"{time.time() - t0:.1f}s")
    return out


def _ms_to_dt(v) -> datetime | None:
    if v in (None, ""):
        return None
    return parse_ts(int(float(v)))


def event_datetime(eid: str, project: dict, comp: dict, events: dict, cache: dict) -> datetime | None:
    if eid in cache:
        return cache[eid]
    ev = events.get(eid)
    val = None
    if ev and ev["refs"]:
        if ev["type"] == "project_field":
            val = parse_ts(project.get(FIELD_MAP.get(ev["refs"][0], ev["refs"][0])))
        elif ev["type"] == "task_done":
            pick = ev.get("pick") or "last"
            vals = [_ms_to_dt(comp.get(f"{pick}_{k}")) for k in ev["refs"]]
            vals = [v for v in vals if v]
            val = (min(vals) if pick == "first" else max(vals)) if vals else None
        elif ev["type"] == "greatest_of":
            vals = [event_datetime(r, project, comp, events, cache) for r in ev["refs"]]
            val = max(vals) if vals and all(vals) else None
        elif ev["type"] == "first_available":  # first event in the list that has a date (D-76: lender RFD, else E004A)
            for r in ev["refs"]:
                val = event_datetime(r, project, comp, events, cache)
                if val:
                    break
        elif ev["type"] == "by_lane":
            lanes = dict(r.split("=", 1) for r in ev["refs"] if "=" in r)
            target = lanes.get(project.get("payment_lane") or "")
            val = event_datetime(target.strip(), project, comp, events, cache) if target else None
    cache[eid] = val
    return val


def to_ist_date(dt: datetime | None) -> date | None:
    return dt.astimezone(IST).date() if dt else None


def applies(stage: dict, project: dict, start_dt: datetime | None = None) -> bool:
    """Lane filter from stages.applies_to.

    'LC/NC/PC started' (provisional, OQ-60): LC / NC / PC flagged AND a bill-correction application task exists.
    Needed because in Maharashtra net-metering processes the load change runs inside the NM sanction steps,
    with no LC tasks at all (~10k projects show lc_status 'LC Completed' without P013 / P020).
    """
    rule = (stage.get("applies_to") or "All").strip()
    lane = project.get("payment_lane")
    flagged = any(project.get(k) == "Yes" for k in ("lc", "nc", "pc"))
    if rule == "All":
        return True
    if rule == "LC/NC/PC only":
        return flagged
    if rule == "LC/NC/PC started":
        return flagged and start_dt is not None
    return {"NBFC only": lane == "NBFC", "PSU only": lane == "PSU", "Direct only": lane == "DIRECT"}.get(rule, True)


def defined(stage: dict, events: dict) -> bool:
    """A stage is computable only when both its events have a definition (non-empty ref)."""
    return all(events.get(stage[k], {}).get("refs") for k in ("start_event", "end_event"))
