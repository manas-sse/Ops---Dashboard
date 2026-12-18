"""Refresh everything: run every section job, then publish the dashboard data.

Usage (from the repo root):
    python -m pipeline.run_all            # fresh extracts from Metabase (~5-9 min since D-127 / D-140; it was ~30 min on 27 Nov 2026)
    python -m pipeline.run_all --reuse    # recompute from the last raw extracts (no Metabase calls)

The daily refresh runs this, then pipeline.tools.build_site (.github/workflows/daily-refresh.yml, D-114). With fresh extracts it ends
with the Metabase time per extract file (D-127), so a slow query shows up in the run log.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import sys
import time

from pipeline.config import REPO_ROOT
from pipeline.common import stage_model
from pipeline.extract import metabase, stacks
from pipeline.jobs import escalations, loans, nakama_ews, orders, p1_hoto_to_install, p2_install_to_commissioning, qhse, subsidy
from pipeline.publish import web_data
from pipeline.run_sql import strip_comments

SQL = REPO_ROOT / "sql" / "extract"
# Extracts several jobs read: pulled once per run (D-127). project_dim feeds six jobs, the lender RFD two.
SHARED_SQL = ("project_dim.sql", "nbfc_lender_rfd.sql")


def timing_summary() -> None:
    """Seconds, rows and MB per extract file, from every Metabase export of this run. Counts only, never rows (the run
    logs are public, D-115)."""
    heads = []
    for f in SQL.glob("*.sql"):
        head = strip_comments(f.read_text(encoding="utf-8")).split("{")[0].strip()[:400]
        if head:
            heads.append((head, f.stem))
    heads.sort(key=lambda h: -len(h[0]))
    agg: dict[str, dict] = {}
    for st in metabase.STATS:
        name = next((n for h, n in heads if st["sql"].strip().startswith(h)), "other")
        a = agg.setdefault(name, {"calls": 0, "reused": 0, "seconds": 0.0, "rows": 0, "wire": 0})
        a["reused" if st["cached"] else "calls"] += 1
        a["seconds"] += st["seconds"]
        a["rows"] += 0 if st["cached"] else st["rows"]
        a["wire"] += st["wire"]
    print("\n===== Metabase time per extract =====")
    for name, a in sorted(agg.items(), key=lambda kv: -kv[1]["seconds"]):
        reuse = f", reused {a['reused']}x" if a["reused"] else ""
        print(f"  {name:26} {a['seconds']:6.0f}s  {a['calls']:3} quer{'y' if a['calls'] == 1 else 'ies'}{reuse}  "
              f"{a['rows']:>9,} rows  {a['wire'] / 1e6:6.1f} MB")
    total = sum(a["seconds"] for a in agg.values())
    print(f"  {'all extracts':26} {total:6.0f}s  {sum(a['calls'] for a in agg.values()):3} queries  "
          f"{sum(a['wire'] for a in agg.values()) / 1e6:6.1f} MB on the wire")


JOBS = [("P2 Install -> Commissioning", p2_install_to_commissioning.main),
        ("P1 HOTO -> Install", p1_hoto_to_install.main),
        ("QHSE", qhse.main),
        ("Escalations", escalations.main),
        ("Subsidy", subsidy.main),
        ("NBFC and PSU cases", loans.main),
        ("Order -> HOTO", orders.main),
        ("Nakama EWS", lambda argv: _soft(nakama_ews.main, argv))]


def _soft(job, argv) -> int:
    """D-147: the Nakama EWS tab never stops the other pages from publishing; a failure keeps its last data."""
    try:
        return job(argv) and 0
    except Exception as e:  # counts only in the public log: no page bodies
        print(f"::warning::Nakama EWS skipped: {nakama_ews.error_kind(e)}. The tab keeps its last data.")
        return 0


def main(argv: list[str] | None = None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except AttributeError:
        pass
    ap = argparse.ArgumentParser(description="Run all jobs + publish dashboard data")
    ap.add_argument("--reuse", action="store_true")
    args = ap.parse_args(argv)
    t0 = time.time()
    if args.reuse:
        # measure ages on the date the saved extracts were pulled (the oldest section), not today
        import json
        import os
        from datetime import datetime as _dt
        raw = Path(__file__).resolve().parent.parent / "data" / "raw" / "extract"
        stamps = []
        for f in raw.glob("*.json"):
            try:
                with open(f, encoding="utf-8") as fh:
                    head = fh.read(200)
                i = head.find('"extracted_at"')
                if i >= 0:
                    v = head[i:].split('"')[3]
                    stamps.append(_dt.fromisoformat(v.replace("Z", "+00:00")))
            except (OSError, ValueError, IndexError):
                continue
        if stamps:
            from pipeline.common.dates import IST
            os.environ["OPS_AS_OF"] = min(s.astimezone(IST) if s.tzinfo else s for s in stamps).date().isoformat()
            print(f"--reuse: ages measured as of {os.environ['OPS_AS_OF']} (extract date)")
    if not args.reuse:
        metabase.enable_cache([strip_comments((SQL / f).read_text(encoding="utf-8")) for f in SHARED_SQL])
        # D-140: one query for the three project-level files, and one task-completions query for every job's keys
        stacks.register_projects_stack()
        stage_model.prefetch_keys(set(p1_hoto_to_install.task_keys()) | set(qhse.KEYS) | set(loans.task_keys()))
    for name, job in JOBS:
        print(f"\n===== {name} =====")
        t_job = time.time()
        code = job(["--reuse"] if args.reuse else [])
        print(f"({name}: {time.time() - t_job:.0f}s)")
        if code:
            print(f"FAILED: {name} (exit {code}); dashboard data not published")
            return code
    print("\n===== Publish web data =====")
    web_data.main()
    if not args.reuse:
        timing_summary()
    print(f"\nDone in {time.time() - t0:.0f}s. Open the dashboard: python -m pipeline.tools.serve --port 8765")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
