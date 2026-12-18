"""Nakama EWS light refresh (D-147): only the Nakama EWS tab, between the two daily full refreshes.

The workflow runs it at 06:07, 09:07, 12:07, 15:07 and 21:07 IST:  python -m pipeline.run_nakama
  1. Copies the other pages' data files from the live site (SITE_URL) into web/data/ unchanged; meta.json too, so the backup
     runs still see when the last full refresh was.
  2. Extracts the Nakama chats (2 Metabase queries, about a minute) and publishes web/data/nakama.json; its trend and
     "vs yesterday" flags carry forward from the live nakama.json.
If the live files can't be read it stops without publishing (publish=false in GITHUB_OUTPUT) and the site keeps what it has.
If the Nakama extract fails the run fails, and nothing is published. Locally (no SITE_URL) it uses the files already in web/data/.
The log shows counts only (the repo and its run logs are public).
"""
from __future__ import annotations

import json
import os
import sys
import urllib.request

from pipeline.common.dates import today_ist
from pipeline.config import REPO_ROOT
from pipeline.jobs import nakama_ews
from pipeline.publish import web_data
from pipeline.tools.build_site import DATA_FILES

OUT = REPO_ROOT / "web" / "data"


def _output(**kv) -> None:
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            for k, v in kv.items():
                print(f"{k}={v}", file=f)


def copy_live(site: str) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for n in DATA_FILES:
        req = urllib.request.Request(f"{site}/data/{n}.json", headers={"Cache-Control": "no-cache", "User-Agent": "daily-refresh"})
        with urllib.request.urlopen(req, timeout=60) as r:
            body = r.read()
        json.loads(body)  # a whole JSON file, or stop
        (OUT / f"{n}.json").write_bytes(body)
    print(f"Copied {len(DATA_FILES)} data files from the live site (unchanged).")


def main(argv: list[str] | None = None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except AttributeError:
        pass
    site = os.environ.get("SITE_URL", "").rstrip("/")
    if site:
        try:
            copy_live(site)
        except Exception as e:
            print(f"Nakama light run: could not copy the live data files ({type(e).__name__}); nothing published.")
            _output(publish="false")
            return 0
    elif not (OUT / "p2.json").exists():
        print("No web/data/p2.json: run `python -m pipeline.run_all` first.")
        return 1
    try:
        nakama_ews.main([])
        info = web_data.publish_nakama(today_ist())
    except Exception as e:  # nothing published; the cause as a public run annotation
        print(f"::error::Nakama EWS light run failed: {nakama_ews.error_kind(e)}")
        _output(publish="false")
        return 1
    print(f"Nakama EWS published: {info['rows']:,} sites, generated {info['generated_at']}.")
    _output(publish="true", generated=info["generated_at"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
