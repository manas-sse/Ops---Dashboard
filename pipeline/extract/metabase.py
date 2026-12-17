"""Minimal Metabase API client.

Standard library only (urllib), so it needs no installs and runs on any host.
Auth uses a Metabase API key sent as the `X-API-KEY` header (Metabase v0.49+).
"""
from __future__ import annotations

import gzip
import json
import re
import time
import urllib.error
import urllib.request
from typing import Any

READ_ONLY_PREFIXES = ("select", "with")

# Speed-ups for a full refresh (D-127). pipeline/run_all.py switches the cache on for the extracts several jobs share
# (the project extract is read by six jobs): each is pulled once per run instead of once per job, and every caller gets
# its own copy of the rows (jobs add fields to them). STATS records every export (seconds, rows, bytes on the wire) for
# the timing summary at the end of the run log.
_CACHE: dict[str, list[dict]] = {}
_CACHEABLE: set[str] = set()
STATS: list[dict] = []

# D-140: stacked extracts. One query answers several extract files (pipeline/extract/stacks.py): member SQL text ->
# its stack. The stack runs once, the first time any member is asked for; if it fails, each member runs on its own.
_STACK_OF: dict[str, dict] = {}


def enable_cache(sqls: list[str]) -> None:
    """Cache these exact SQL texts (as the jobs send them) for the rest of the process."""
    _CACHEABLE.update(sqls)


def register_stack(stack_sql: str, members: dict[str, str], split) -> None:
    """Answer each member SQL text (as the jobs send it) from one stacked query for the rest of the process.
    `members` maps member SQL -> its name; `split(rows)` returns {name: rows} for every member."""
    stack = {"sql": stack_sql, "members": members, "split": split, "rows": None, "failed": False}
    for sql in members:
        _STACK_OF[sql] = stack


class MetabaseError(RuntimeError):
    """Raised when Metabase returns an error or cannot be reached."""


class MetabaseClient:
    def __init__(self, base_url: str, api_key: str, timeout: int = 180) -> None:
        self.base_url = base_url.rstrip("/")
        self._api_key = api_key
        self.timeout = timeout

    # -- low level ---------------------------------------------------------
    def _request(self, method: str, path: str, body: dict | None = None, auth: bool = True) -> Any:
        url = f"{self.base_url}/api/{path.lstrip('/')}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        # gzip: Cloudflare in front of Metabase compresses JSON ~7x when asked (D-127)
        headers = {"Content-Type": "application/json", "Accept": "application/json", "Accept-Encoding": "gzip"}
        if auth:
            headers["X-API-KEY"] = self._api_key
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                body = resp.read()
                self.last_wire_bytes = len(body)
                if (resp.headers.get("Content-Encoding") or "").lower() == "gzip":
                    body = gzip.decompress(body)
                raw = body.decode("utf-8")
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:400]
            # run logs are public: an error page (e.g. the proxy's 524) can name the Metabase host, so mask hosts and URLs (D-134)
            detail = re.sub(r"https?://\S+", "<url>", detail)
            detail = re.sub(r"\b[\w-]+(?:\.[\w-]+)*\.(?:com|in|net|io|org|app|co|cloud|dev)\b", "<host>", detail)
            raise MetabaseError(f"{method} /api/{path} -> HTTP {exc.code}: {detail}") from None
        except urllib.error.URLError as exc:
            raise MetabaseError(f"{method} /api/{path} -> cannot reach Metabase ({exc.reason})") from None
        if not raw:
            return None
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            raise MetabaseError(f"{method} /api/{path} -> response was not JSON (check METABASE_URL)") from None

    # -- endpoints ---------------------------------------------------------
    def version(self) -> str:
        """Metabase version tag. Public endpoint, no key needed."""
        props = self._request("GET", "session/properties", auth=False) or {}
        return (props.get("version") or {}).get("tag", "unknown")

    def current_user(self) -> dict:
        """The user the API key acts as. Confirms the key works."""
        return self._request("GET", "user/current")

    def databases(self) -> list[dict]:
        res = self._request("GET", "database")
        return res.get("data", []) if isinstance(res, dict) else (res or [])

    def card(self, card_id: int) -> dict:
        """A saved question's definition (name, query, columns, parameters)."""
        return self._request("GET", f"card/{card_id}")

    def compile_to_sql(self, dataset_query: dict) -> str:
        """SQL that Metabase generates for a GUI (MBQL) question."""
        res = self._request("POST", "dataset/native", body=dataset_query) or {}
        return res.get("query", "")

    def tables(self, db_id: int) -> list[dict]:
        """Tables Metabase has synced for a database (metadata only, no DB query)."""
        return [t for t in (self._request("GET", "table") or []) if t.get("db_id") == db_id]

    def table_fields(self, table_id: int) -> dict:
        """A table's columns with types, from Metabase's synced metadata (no DB query)."""
        return self._request("GET", f"table/{table_id}/query_metadata")

    def run_sql(self, db_id: int, sql: str) -> dict:
        """Run an ad-hoc native SQL query. Returns at most 2,000 rows (Metabase ad-hoc limit).

        Only ever pass read-only SELECT statements.
        """
        _guard_read_only(sql)
        body = {"database": db_id, "type": "native", "native": {"query": sql}}
        return self._request("POST", "dataset", body=body)

    def export_sql(self, db_id: int, sql: str, cache: bool = True) -> list[dict]:
        """Run a read-only query and return ALL rows (Metabase export, up to ~1M rows).

        Rows come back as dicts keyed by column name, with unformatted values.
        Sent as a JSON body: a form-encoded body is blocked by the Cloudflare WAF in
        front of SolarSquare's Metabase (HTTP 403 "Attention Required").
        """
        _guard_read_only(sql)
        stack = _STACK_OF.get(sql) if cache else None
        if stack is not None and not stack["failed"]:
            if stack["rows"] is None:
                try:
                    stack["rows"] = stack["split"](self.export_sql(db_id, stack["sql"], cache=False))
                except MetabaseError as exc:
                    # only the error kind: an error page can name the Metabase host, and the run logs are public (D-115)
                    kind = re.search(r"HTTP \d+|cannot reach Metabase|not JSON|export failed", str(exc))
                    print(f"  stacked extract failed ({kind.group(0) if kind else 'error'}); running its "
                          f"{len(stack['members'])} files one by one", flush=True)
                    stack["failed"] = True
            if not stack["failed"]:
                rows = stack["rows"][stack["members"][sql]]
                STATS.append({"sql": sql, "seconds": 0.0, "rows": len(rows), "wire": 0, "cached": True})
                return [dict(r) for r in rows]
        cache_key = f"{db_id}\n{sql}"
        use_cache = cache and sql in _CACHEABLE
        if use_cache and cache_key in _CACHE:
            STATS.append({"sql": sql, "seconds": 0.0, "rows": len(_CACHE[cache_key]), "wire": 0, "cached": True})
            return [dict(r) for r in _CACHE[cache_key]]
        query = {"database": db_id, "type": "native", "native": {"query": sql}}
        started = time.time()
        for attempt in (1, 2):  # D-134: one retry when the proxy gives up (a busy Metabase can pass its 120 s read limit)
            try:
                res = self._request("POST", "dataset/json", body={"query": query, "format_rows": False})
                break
            except MetabaseError as exc:
                code = next((c for c in (502, 503, 504, 524) if f"HTTP {c}" in str(exc)), None)
                if attempt == 2 or code is None:
                    raise
                print(f"  Metabase gateway error HTTP {code}; retrying this extract once in 20 s", flush=True)
                time.sleep(20)
        if isinstance(res, dict) and (res.get("error") or res.get("status") == "failed"):
            raise MetabaseError(f"export failed: {str(res.get('error'))[:400]}")
        rows = res or []
        STATS.append({"sql": sql, "seconds": time.time() - started, "rows": len(rows),
                      "wire": getattr(self, "last_wire_bytes", 0), "cached": False})
        if use_cache:
            _CACHE[cache_key] = rows
            return [dict(r) for r in rows]
        return rows

    def collections(self) -> list[dict]:
        """Every collection the key can see (flat list; `location` holds the parent path, e.g. "/12/34/")."""
        res = self._request("GET", "collection")
        return res.get("data", []) if isinstance(res, dict) else (res or [])

    def collection_items(self, collection_id: int) -> list[dict]:
        """Direct children of a collection: questions (card), models (dataset), metrics, dashboards, sub-collections."""
        res = self._request("GET", f"collection/{collection_id}/items")
        return res.get("data", []) if isinstance(res, dict) else (res or [])

    def dashboard(self, dashboard_id: int) -> dict:
        """A dashboard's definition: its cards (dashcards), filters (parameters), tabs. No data."""
        return self._request("GET", f"dashboard/{dashboard_id}")

    def run_card(self, card_id: int) -> dict:
        """Run a saved question with its default parameters.

        This endpoint returns at most 2,000 rows (Metabase's ad-hoc limit), so it is for
        sampling and checks. Full extracts use export_sql (the export endpoint, all rows).
        """
        return self._request("POST", f"card/{card_id}/query", body={"parameters": []})


def _guard_read_only(sql: str) -> None:
    """Refuse anything that is not a plain SELECT / WITH query."""
    if not sql.lstrip().lower().startswith(READ_ONLY_PREFIXES):
        raise MetabaseError("only SELECT / WITH queries are allowed")
