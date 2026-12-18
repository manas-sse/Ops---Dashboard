"""Nakama EWS (D-147): the Ops customer flags sheet, rebuilt in our pipeline (no dependency on the sheet or its Apps Script).

Usage (from the repo root):
    python -m pipeline.jobs.nakama_ews             # extract fresh data from Metabase (2 queries, about 15 s)
    python -m pipeline.jobs.nakama_ews --reuse     # recompute from the last raw extract
    python -m pipeline.jobs.nakama_ews --backfill  # one-off: rebuild the last 60 days of the trend (also sites commissioned since,
                                                   # a ~2 minute query) into config/seed/nakama_trend_seed.json

Population (as Metabase question 5886, the sheet's feed): installed since 1 Jan 2025, not commissioned, not cancelled or on hold,
no test-user chat (sql/extract/nakama_sites.sql). Chats: Nakama messages matched to projects with question 5886's link
(sql/extract/nakama_messages.sql).

Rules copied from the Apps Script (v6.39, 16 Dec 2026):
  - Waiting on us: the customer wrote after installation and no agent reply (typed, or a template an agent sent) came after their
    last message. A last message that only acknowledges ("ok", "thanks", a thumbs-up) after our reply doesn't reopen the chat.
  - Reasons to step in: harsh words in the last 7 days (latest 10 messages), wrote at 3+ separate times (1 hour apart) in 7 days,
    installed more than 45 days ago and not commissioned, project state seeking-cancellation, no reply within 8 working hours
    (Mon-Sat 09:30-18:30) for a last message at most 1 day old (unless a journey update went out after it).
  - A replied chat closes, except when the project is stuck (installed 45+ days ago, or seeking cancellation): it stays open.
  - Action: harsh words / wrote 3+ / seeking cancellation = Call the customer; installed 45+ days = Project stuck - expedite; both =
    Call + expedite; only the late reply = Reply in Nakama.
  - Message type: the first word list that matches the latest real message (config/seed/nakama_words.json).
Customer text is read only to tag each message (harsh words, acknowledgement, message type) and is dropped right away: the raw
extract and the published data hold the tags, never the text. No customer or agent names are read.
Writes data/raw/extract/nakama_sites.json and nakama_messages.json (git-ignored); pipeline/publish/web_data.py publishes them.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
import traceback
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta

from pipeline.common.dates import IST, today_ist
from pipeline.config import REPO_ROOT, require
from pipeline.extract.metabase import MetabaseClient
from pipeline.probe_metabase import write_json
from pipeline.run_sql import strip_comments

DB_ID = 2
SQL = REPO_ROOT / "sql" / "extract"
RAW = REPO_ROOT / "data" / "raw" / "extract"
SEED = REPO_ROOT / "config" / "seed"
WORDS = json.loads((SEED / "nakama_words.json").read_text(encoding="utf-8"))
PENDING_ONLY = "2999-01-01"     # {commissioned_since} in a refresh: sites not yet commissioned only
TREND_DAYS = 60

# fixed rules from the Apps Script's CONFIG
INSTALLED_DAYS = 45             # INTERVENE.installedDays
REPEAT_TIMES, REPEAT_DAYS = 3, 7  # INTERVENE.repeat
OVERDUE_MAX_AGE_DAYS = 1        # INTERVENE.overdueMaxAgeDays
REPLY_HOURS = 8                 # LIMIT_HOURS.P2 (the feed sends no priority, so every row is P2)
WORK_START, WORK_END, WORK_DAYS = (9, 30), (18, 30), {0, 1, 2, 3, 4, 5}   # Mon-Sat (Python weekday: Mon = 0)
STUCK_STATES = {"seeking-cancellation"}
AGE_BUCKETS = [(4, "0–4 h"), (8, "4–8 h"), (16, "8–16 h"), (24, "16–24 h"), (48, "1–2 days"), (120, "2–5 days"), (168, "5–7 days"),
               (math.inf, "7+ days")]
WAIT24_BUCKET = 4               # "24 hr to 2 days" and older = waiting > 24 h

ACT_BOTH, ACT_CALL, ACT_STUCK, ACT_REPLY = "Call + expedite", "Call the customer", "Project stuck – expedite", "Reply in Nakama"
WHY_BITS = {"harsh": 1, "wrote": 2, "installed": 4, "seeking": 8, "noreply": 16, "replied": 32}
LAST_FROM = {"c": "Customer", "a": "Agent (typed)", "t": "Agent (template)", "b": "Bot / template"}

TEXT_HIDDEN = "(text hidden in metabase)"
_REDACTED = re.compile(r'\{\s*"content"\s*:\s*"\[REDACTED\]"\s*\}|\[REDACTED\]', re.I)
_CONTENT = re.compile(r'\{\s*"content"\s*:\s*"((?:[^"\\]|\\.)*)"\s*\}')
_NON_WORD = re.compile(r"[^a-z0-9؀-ۿऀ-෿]+")
TRIVIAL = re.compile(WORDS["trivial"])
ACK, FILLER = set(WORDS["ack_words"]), set(WORDS["ack_filler"])


def norm(t: str | None) -> str:
    return _NON_WORD.sub(" ", str(t or "").lower()).strip()


RISK = [norm(w) for w in WORDS["risk_words"]]
TYPES = [(name, [w for w in (re.sub(r"\s+", " ", re.sub(r"[^a-z0-9*؀-ۿऀ-෿ ]+", " ", x.lower())).strip()
                             for x in words.split(",")) if w and w != "*"]) for name, words in WORDS["msg_types"]]


def unwrap(s: str | None) -> str:
    """Nakama's text as Metabase gives it: '[REDACTED]' -> a marker (no word list can match it); {"content": "..."} unwrapped."""
    s = _REDACTED.sub(TEXT_HIDDEN, str(s or ""))

    def inner(m):
        try:
            return json.loads('"' + m.group(1) + '"')
        except ValueError:
            return m.group(1)
    return _CONTENT.sub(inner, s)


def is_ack(raw: str) -> bool:
    raw = raw.strip()
    if not raw:
        return False                      # a photo or voice note: may be a real issue
    words = [w for w in norm(raw).split(" ") if w]
    if not words:
        return True                       # emoji or punctuation only
    if len(words) > 10:
        return False
    return any(w in ACK for w in words) and all(w in ACK or w in FILLER for w in words)


def msg_type(raw: str) -> str:
    if TEXT_HIDDEN in raw.lower():
        return "Text hidden"
    n = norm(raw)
    if not n:
        return "Photo, voice or no text"
    if TRIVIAL.fullmatch(n):
        return "Greeting only"
    t = f" {n} "
    hit = lambda w: (f" {w[:-1]}" in t) if w.endswith("*") else (f" {w} " in t)
    for name, ws in TYPES:
        if any(hit(w) for w in ws):
            return name
    return "Other"


def tag(txt: str | None) -> dict:
    """The tags the rules need from one customer message; the text itself goes no further."""
    raw = unwrap(txt)
    n = norm(raw.lower().replace(TEXT_HIDDEN, " "))
    t = f" {n} "
    hits = [w for w in RISK if f" {w} " in t]
    return {"harsh": bool(hits), "ack": is_ack(raw), "trivial": bool(TRIVIAL.fullmatch(norm(raw))), "type": msg_type(raw)}


def parse_ts(s: str | None) -> datetime | None:
    if not s:
        return None
    try:
        return datetime.strptime(s[:19], "%Y-%m-%d %H:%M:%S")
    except ValueError:
        try:
            return datetime.strptime(s[:16], "%Y-%m-%d %H:%M")
        except ValueError:
            return None


def error_kind(e: BaseException) -> str:
    """A failure in words safe for the public run log (D-147): the error type, a known Metabase kind, and the file / line it
    failed at. Never the message itself (it can name the Metabase host or hold data)."""
    m = re.search(r"HTTP \d+|cannot reach Metabase|not JSON|export failed|timed out", str(e))
    tb = traceback.extract_tb(e.__traceback__)
    where = f" at {tb[-1].filename.replace(chr(92), '/').rsplit('/', 1)[-1]}:{tb[-1].lineno} {tb[-1].name}" if tb else ""
    extra = f" {e.filename.replace(chr(92), '/').rsplit('/', 1)[-1]}" if isinstance(e, FileNotFoundError) and e.filename else ""
    return f"{type(e).__name__}{extra}{(' (' + m.group(0) + ')') if m else ''}{where}"


# ---------------------------------------------------------------- extract
def _sql(name: str, commissioned_since: str) -> str:
    return strip_comments((SQL / name).read_text(encoding="utf-8")).replace("{commissioned_since}", commissioned_since)


def extract(commissioned_since: str = PENDING_ONLY, suffix: str = "") -> tuple[list, list, str]:
    client = MetabaseClient(require("METABASE_URL"), require("METABASE_API_KEY"), timeout=600)
    sites = client.export_sql(DB_ID, _sql("nakama_sites.sql", commissioned_since))
    raw_msgs = client.export_sql(DB_ID, _sql("nakama_messages.sql", commissioned_since))
    msgs = []
    for r in raw_msgs:
        row = {"sseid": r.get("sseid"), "at": r.get("at"), "role": r.get("role")}
        if r.get("role") == "c":
            row.update(tag(r.get("txt")))
        msgs.append(row)          # txt is not copied: no customer text is kept
    del raw_msgs
    print(f"extract: {len(sites):,} sites, {len(msgs):,} chat messages "
          f"({sum(1 for m in msgs if m['role'] == 'c'):,} from customers)")
    at = datetime.now(IST).isoformat(timespec="seconds")
    write_json(RAW / f"nakama_sites{suffix}.json", {"extracted_at": at, "rows": sites})
    write_json(RAW / f"nakama_messages{suffix}.json", {"extracted_at": at, "rows": msgs})
    return sites, msgs, at


def load_raw(suffix: str = "") -> tuple[list, list, str]:
    s = json.load(open(RAW / f"nakama_sites{suffix}.json", encoding="utf-8"))
    m = json.load(open(RAW / f"nakama_messages{suffix}.json", encoding="utf-8"))
    return s["rows"], m["rows"], s.get("extracted_at", "")


# ---------------------------------------------------------------- rules
def add_working_hours(start: datetime, hours: float) -> datetime:
    """The Apps Script's addWorkingHours_: Mon-Sat 09:30-18:30, no holidays."""
    t, left = start, hours * 60
    at = lambda d, hm: d.replace(hour=hm[0], minute=hm[1], second=0, microsecond=0)
    for _ in range(400):
        day_start, day_end = at(t, WORK_START), at(t, WORK_END)
        if t.weekday() not in WORK_DAYS or t >= day_end:
            t = at(t + timedelta(days=1), WORK_START)
            continue
        if t < day_start:
            t = day_start
        avail = (day_end - t).total_seconds() / 60
        if left <= avail:
            return t + timedelta(minutes=left)
        left -= avail
        t = at(t + timedelta(days=1), WORK_START)
    return t


def age_bucket(last: datetime, now: datetime) -> int:
    h = math.ceil((now - last).total_seconds() / 360) / 10
    for i, (lim, _) in enumerate(AGE_BUCKETS):
        if h < lim:
            return i
    return len(AGE_BUCKETS) - 1


def write_times(ts: list[datetime]) -> int:
    n, last = 0, None
    for t in sorted(ts):
        if last is None or (t - last).total_seconds() > 3600:
            n += 1
        last = t
    return n


def action_for(why: list[str]) -> str:
    parts = [w for w in why if w != "replied"]
    stuck = "installed" in parts
    call = any(w not in ("installed", "noreply") for w in parts)
    reply = "noreply" in parts
    return ACT_BOTH if call and stuck else ACT_CALL if call else ACT_STUCK if stuck else ACT_REPLY if reply else ""


def event_label(ev: str) -> str:
    if not ev:
        return ""
    if ev in WORDS["event_labels"]:
        return WORDS["event_labels"][ev]
    t = re.sub(r"^journey_\d+_", "", ev)
    t = re.sub(r"_\d+$", "", t).replace("_", " ").strip()
    t = re.sub(r"\b(\w+)( \1\b)+", r"\1", t)   # "subsidy_subsidy_..." -> "subsidy ..."
    return t[:1].upper() + t[1:] if t else ev


class Site:
    __slots__ = ("sseid", "cluster_raw", "cell", "inst", "comm", "stage", "state", "upd", "upd_at", "tpl_code", "msgs")

    def __init__(self, r: dict):
        self.sseid = (r.get("sseid") or "").strip()
        self.cluster_raw = r.get("cluster_raw") or "(blank)"
        self.cell = r.get("cell") or ""
        self.inst = parse_ts(r.get("installed_at"))
        self.comm = date.fromisoformat(r["commissioned_on"]) if r.get("commissioned_on") else None
        self.stage = r.get("stage") or ""
        self.state = (r.get("state") or "").strip().lower()
        ev, ds = r.get("last_update") or "", (r.get("last_update_delivery") or "").lower()
        self.tpl_code = ev
        self.upd = event_label(ev) + (" (not delivered)" if ds in ("error", "failed") else " (queued)" if ds == "queue" else "") if ev else ""
        self.upd_at = parse_ts(r.get("last_update_at"))
        self.msgs = []           # (ts, role, tags) sorted by time


def build_sites(site_rows: list, msg_rows: list) -> dict[str, Site]:
    sites = {s.sseid: s for s in (Site(r) for r in site_rows) if s.sseid and s.inst}
    for m in msg_rows:
        s = sites.get((m.get("sseid") or "").strip())
        ts = parse_ts(m.get("at"))
        if s and ts:
            s.msgs.append((ts, m.get("role"), m))
    for s in sites.values():
        s.msgs.sort(key=lambda x: x[0])
    return sites


def state_at(s: Site, now: datetime) -> dict:
    """The sheet's view of one site at `now`: worklist row (open / closed), reasons, action, pending chat and its wait."""
    msgs = [m for m in s.msgs if m[0] <= now]
    cust = [m for m in msgs if m[1] == "c" and m[0] >= s.inst]
    agent = [m[0] for m in msgs if m[1] in ("a", "t")]
    last_reply = agent[-1] if agent else None
    visible = msgs[-1][1] if msgs else None
    out = {"wrote": bool(cust), "last_c": None, "last_a": last_reply, "replied": False, "open": False, "why": [], "act": "",
           "wrote_n": 0, "mtype": "", "last_from": LAST_FROM.get(visible, ""), "bucket": None}
    if not cust:
        return out
    last = cust[-1]
    flagged, hist = last[0], cust[-10:]
    out["last_c"] = flagged
    acked = None
    if last_reply and last[2].get("ack"):
        real = [m[0] for m in hist if not m[2].get("ack")]
        if real and last_reply > max(real):
            acked = last_reply
    replied_at = last_reply if (last_reply and last_reply > flagged) else acked
    shown = last if not last[2].get("trivial") else next((m for m in reversed(hist) if not m[2].get("trivial")), last)
    out["mtype"] = shown[2].get("type") or ""
    week = [m for m in hist if m[0] >= now - timedelta(days=REPEAT_DAYS)]
    n_times = write_times([m[0] for m in week])
    out["wrote_n"] = n_times
    inst_days = max(0, (now - s.inst).days)

    def reasons(answered: bool) -> list[str]:
        r = []
        if (now - flagged).days <= OVERDUE_MAX_AGE_DAYS and not answered and now > add_working_hours(flagged, REPLY_HOURS):
            r.append("noreply")
        if any(m[2].get("harsh") for m in week) or last[2].get("harsh"):
            r.append("harsh")
        if n_times >= REPEAT_TIMES:
            r.append("wrote")
        if inst_days > INSTALLED_DAYS:
            r.append("installed")
        if s.state in STUCK_STATES:
            r.append("seeking")
        return r

    if replied_at:
        out["replied"] = True
        keep = [w for w in reasons(True) if w in ("installed", "seeking")]
        if keep:
            out["open"], out["why"] = True, ["replied"] + keep
    else:
        upd = bool(s.upd_at and s.upd_at > flagged and s.tpl_code in WORDS["progress_templates"])
        out["open"], out["why"] = True, reasons(upd)
        out["bucket"] = age_bucket(flagged, now)
    out["act"] = action_for(out["why"]) if out["open"] else ""
    return out


def pending_at(s: Site, day: date) -> bool:
    """Installed by the end of `day` and not commissioned on or before it."""
    return s.inst.date() <= day and (s.comm is None or s.comm > day)


def trend_point(sites: dict[str, Site], cluster_of, day: date, now: datetime) -> list[list]:
    """[cluster, open, call, expedite, waiting > 24 h] for the sites pending on `day`, as the chat stood at `now`."""
    agg: dict[str, list[int]] = defaultdict(lambda: [0, 0, 0, 0])
    for s in sites.values():
        if not pending_at(s, day):
            continue
        st = state_at(s, now)
        if not st["open"] and st["bucket"] is None:
            continue
        a = agg[cluster_of(s)]
        if st["open"]:
            a[0] += 1
            if st["act"] in (ACT_CALL, ACT_BOTH):
                a[1] += 1
            if st["act"] in (ACT_STUCK, ACT_BOTH):
                a[2] += 1
        if st["bucket"] is not None and st["bucket"] >= WAIT24_BUCKET:
            a[3] += 1
    return [[cl, *v] for cl, v in sorted(agg.items())]


def backfill() -> int:
    """One-off: the last TREND_DAYS days of the trend, from a wider pull (sites commissioned in that time too)."""
    since = (today_ist() - timedelta(days=TREND_DAYS + 2)).isoformat()
    site_rows, msg_rows, _ = extract(since, suffix="_backfill")
    sites = build_sites(site_rows, msg_rows)
    p2 = json.load(open(REPO_ROOT / "web" / "data" / "p2.json", encoding="utf-8"))
    ci, dims = {c: i for i, c in enumerate(p2["cols"])}, p2["dims"]
    cl_of = {r[ci["sseid"]]: dims["cluster"][r[ci["cluster"]]] for r in p2["facts"]}
    pci = {c: i for i, c in enumerate(p2["pending_cols"])}
    cl_of.update({r[pci["sseid"]]: dims["cluster"][r[pci["cluster"]]] for r in p2["pending"]})
    cluster_of = lambda s: cl_of.get(s.sseid) or s.cluster_raw
    rows = []
    today = today_ist()
    for k in range(TREND_DAYS, 0, -1):
        d = today - timedelta(days=k)
        end = datetime(d.year, d.month, d.day, 23, 59, 59)
        rows += [[d.isoformat(), *r] for r in trend_point(sites, cluster_of, d, end)]
    out = {"_about": "Nakama EWS trend backfill (D-147): per day (IST) and cluster, the open rows, call now, expedite stuck and waiting > 24 h "
                     "at the end of the day, rebuilt from Nakama message times. Seeds the trend until the published file carries it.",
           "made": datetime.now(IST).isoformat(timespec="seconds"), "cols": ["day", "cluster", "open", "call", "expedite", "wait24"], "rows": rows}
    (SEED / "nakama_trend_seed.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"backfill: {len(rows):,} day x cluster rows over {TREND_DAYS} days -> config/seed/nakama_trend_seed.json")
    return 0


def main(argv: list[str] | None = None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except AttributeError:
        pass
    ap = argparse.ArgumentParser(description="Nakama EWS: extract the chats behind the Nakama EWS tab")
    ap.add_argument("--reuse", action="store_true")
    ap.add_argument("--backfill", action="store_true")
    args = ap.parse_args(argv)
    if args.backfill:
        return backfill()
    site_rows, msg_rows, at = load_raw() if args.reuse else extract()
    sites = build_sites(site_rows, msg_rows)
    now = datetime.now(IST).replace(tzinfo=None)
    states = [state_at(s, now) for s in sites.values()]
    c = Counter(st["act"] for st in states if st["open"])
    print(f"Nakama EWS: {len(sites):,} sites, {sum(st['wrote'] for st in states):,} wrote after installation, "
          f"{sum(st['open'] for st in states):,} open ({c[ACT_CALL] + c[ACT_BOTH]:,} call, {c[ACT_STUCK] + c[ACT_BOTH]:,} expedite, "
          f"{c[ACT_REPLY]:,} reply); {sum(1 for st in states if st['bucket'] is not None):,} waiting on us")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
