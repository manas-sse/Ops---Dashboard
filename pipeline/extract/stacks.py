"""Stacked extracts (D-140): one Metabase query standing in for several, in a full refresh.

`sql/extract/projects_stack.sql` returns every column that project_dim.sql, hoto_mismatch.sql and subsidy_projects.sql
return, one row per live project, with flags (k_*) for each file's own row filter. `register_projects_stack()` tells the
Metabase client that those three SQL texts (exactly as the jobs send them) are answered from that one query: the first job
that asks for any of them runs it once, each file's rows are rebuilt with the file's own column names and order, and
every later request gets its own copy. The jobs do not change, and if the stacked query fails, each file runs on its own.

The rebuilt rows match what each file returns on its own (checked row by row when D-140 was built); the three files stay
the definitions, so a change to one of them must be made in projects_stack.sql too. p2_installed_projects.sql and
qhse_project_extra.sql stay separate: with them, the one query passed the 120-second limit in front of Metabase.
"""
from __future__ import annotations

from pipeline.config import REPO_ROOT
from pipeline.extract import metabase
from pipeline.run_sql import strip_comments

SQL = REPO_ROOT / "sql" / "extract"

# (output column, stacked column) per file, in each file's own column order
SHARED_HEAD = ["sseid", "project_id", "project_state", "project_status", "city", "cluster", "region", "legal_state",
               "cell_id", "cell_name", "com", "spo", "soh", "zoh"]
PROJECT_DIM = [(c, c) for c in SHARED_HEAD] + [(c, c) for c in (
    "project_size_kw", "payment_lane", "lc", "nc", "pc", "subsidy_type", "project_type")] + [
    ("order_at", "pd_order_at"), ("hoto_at", "pd_hoto_at"), ("commissioned_at", "pd_commissioned_at"),
    ("cancellation_ts", "cancellation_ts"), ("hold_ts", "hold_ts")]
MISMATCH_FLAGS = [
    "finance_mode_mismatch", "project_timeline_mismatch", "site_status_mismatch", "payment_terms_mismatch",
    "bill_correction_scope_mismatch", "phase_change_mismatch", "name_change_mismatch", "load_change_mismatch",
    "structure_table_mismatch", "number_of_modules_mismatch", "module_make_mismatch", "address_mismatch",
    "customer_first_name_mismatch", "customer_last_name_mismatch", "aadhar_card_front_mismatch", "aadhar_card_back_mismatch",
    "pan_card_mismatch", "property_tax_mismatch", "cancelled_cheque_mismatch", "customer_photo_mismatch", "property_document_mismatch"]
HOTO_MISMATCH = [("project_id", "project_id")] + [(c, c) for c in MISMATCH_FLAGS]
SUBSIDY = [("project_id", "project_id"), ("subsidy_type", "subsidy_type"), ("subsidy_status", "sub_subsidy_status"),
           ("project_state", "project_state"), ("commissioned_at", "sub_commissioned_at")]


def _pick(row: dict, cols: list[tuple[str, str]]) -> dict:
    return {out: row.get(src) for out, src in cols}


def split_projects(rows: list[dict]) -> dict[str, list[dict]]:
    """Each file's rows from the stacked result, keyed by file name."""
    out = {"project_dim.sql": [], "hoto_mismatch.sql": [], "subsidy_projects.sql": []}
    for r in rows:
        out["project_dim.sql"].append(_pick(r, PROJECT_DIM))
        if r.get("k_hoto"):
            out["hoto_mismatch.sql"].append(_pick(r, HOTO_MISMATCH))
        if r.get("k_sub"):
            out["subsidy_projects.sql"].append(_pick(r, SUBSIDY))
    return out


def read(name: str) -> str:
    return strip_comments((SQL / name).read_text(encoding="utf-8"))


def register_projects_stack() -> None:
    """Answer the three project-level files from projects_stack.sql for the rest of this process."""
    members = {read(name): name for name in ("project_dim.sql", "hoto_mismatch.sql", "subsidy_projects.sql")}
    metabase.register_stack(read("projects_stack.sql"), members, split_projects)
