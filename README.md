# Ops Dashboard

Tracking dashboard for SolarSquare Ops leadership: HOTO → installation → commissioning, TAT breaches, QHSE, escalations, subsidy and finance cases.

**Status:** V3 dashboard (Overview, # of HOTOs, Yesterday, Needs action and every module page), refreshed and published twice a day, at 03:47 and 18:11 IST with backup runs at 06:17 and 19:41 IST, by `.github/workflows/daily-refresh.yml` on GitHub Pages (D-114, D-115, D-119, D-121). The Nakama EWS tab alone also refreshes every 3 hours from 06:07 to 21:07 IST (D-147). The link is public with privacy guards: the build stops if any email or phone number is in the data.

> **This GitHub repo is a temporary public copy** (D-115) until the dashboard moves to SolarSquare's own repo and domain. It holds only what the daily job runs on (`pipeline/`, `sql/extract/`, `config/seed/`, `web/`). The handover docs linked below (`CONTEXT.md`, `docs/`, `CHANGELOG.md`) and the reference SQL are kept in the full project copy and move with it.

## Start here

1. [`CONTEXT.md`](CONTEXT.md): what we're building, for whom, the rules agreed so far, glossary
2. [`docs/requirements/v1-scope.md`](docs/requirements/v1-scope.md): every metric, its cuts, and which data covers it
3. [`docs/stage-mapping/`](docs/stage-mapping/README.md): task → stage analysis and the draft stage model
4. [`docs/data-sources/`](docs/data-sources/README.md): every source studied, column by column
5. [`docs/open-questions.md`](docs/open-questions.md): what is still unknown
6. [`docs/decisions.md`](docs/decisions.md): what has been decided, and by whom
7. [`CHANGELOG.md`](CHANGELOG.md): history of changes

## Setup

Requires **Python 3.10+**. No packages to install: the pipeline uses the standard library only (the two Excel builders in
`pipeline/tools/`, config template and logic review, need `pip install openpyxl`).

1. Copy `.env.example` to `.env` (a fresh clone has none).
2. Fill in `METABASE_URL` and `METABASE_API_KEY`. `.env` is git-ignored; never commit it.

## Probe Metabase

Checks access and pulls each saved question's definition, SQL and a sample of rows:

```bash
python -m pipeline.probe_metabase 2259 5896
```

It uses `METABASE_API_KEY`, so it reads only the questions that key's Metabase user can open.

| Output | What | In git? |
|---|---|---|
| `sql/metabase/q<ID>_<name>.sql` | SQL behind each question (native, or compiled from a GUI question) | No (local only while the repo is public, D-115) |
| `data/raw/metabase/q<ID>_card.json` | Full question definition | No |
| `data/raw/metabase/q<ID>_sample.json` | Columns + up to 2,000 sample rows | No (customer data) |
| `data/raw/metabase/probe_summary.json` | Summary of the run | No |

## Dashboard (local)

```bash
python -m pipeline.run_all
```

```bash
python -m pipeline.tools.serve --port 8765
```

- `run_all` runs every job and publishes `web/data/` (add `--reuse` to skip Metabase).
- `serve` serves `web/` without caching, so a reload shows the latest files. Then open http://localhost:8765.
- Details, data contract and how to add the next metric: [`docs/dashboard/README.md`](docs/dashboard/README.md).

## Share a single file (snapshot)

```bash
python -m pipeline.run_all
```

```bash
python -m pipeline.tools.build_share
```

- Writes `dist/Ops_Dashboard_<published time>.html` (about 35 MB with December 2026 data; it grows with the data): one file with the code, styles and data inside. It opens by double-click in Chrome or Edge, with no server.
- It needs internet only for the font and Chart.js. It is a frozen snapshot: the sidebar shows "Data as of".
- **Internal only:** it has SSE IDs and staff names and no login. Share inside SolarSquare only. `dist/` is git-ignored.

## Run a dashboard section

```bash
python -m pipeline.jobs.p2_install_to_commissioning
```

```bash
python -m pipeline.jobs.p1_hoto_to_install
```

- Each extracts from Metabase, computes its section and writes `data/marts/p2/` or `data/marts/p1/` (git-ignored), in a few
  minutes. Other sections: `pipeline.jobs.qhse`, `escalations`, `subsidy`, `loans`, `orders`; `pipeline.run_all` runs them all.
- Add `--reuse` to recompute from the last raw extract without querying Metabase.
- Definitions and reconciliation: [`docs/metrics/p2-install-to-commissioning.md`](docs/metrics/p2-install-to-commissioning.md), [`docs/metrics/p1-hoto-to-install.md`](docs/metrics/p1-hoto-to-install.md).
- What else can be built: [`docs/requirements/coverage-matrix.md`](docs/requirements/coverage-matrix.md).

## Config sheet template

```bash
python -m pipeline.tools.build_config_template
```

This builds `config/template/Ops_Dashboard_Config_v0.1.xlsx` from `config/seed/` (needs openpyxl and a P2 raw extract). The
Config sheet (D-44 / D-54) was never set up: the pipeline reads `config/seed/` directly, so edit those files. Spec:
[`docs/config-sheet/README.md`](docs/config-sheet/README.md) (local only, D-115).

## Explore the database

```bash
python -m pipeline.explore_schema usertasks project cell
```

```bash
python -m pipeline.run_sql sql/exploration/01_usertasks_status_mix.sql
```

- `explore_schema` prints a table's columns from Metabase's metadata. No data is queried.
- `run_sql` runs one read-only SELECT per file and saves results to `data/raw/exploration/` (git-ignored). The client refuses anything that isn't SELECT / WITH.
- Exploration queries live in `sql/exploration/`, each with a comment saying why it exists (in the full local copy only, D-115).

## Repo layout

```
pipeline/            Python, standard library: extract → compute → publish web/data
  run_all.py         the one command the daily job runs (every job, then publish)
  config.py          reads settings from env / .env
  common/            dates, stats, dims (region, cluster, lane), stage_model (events / stages), privacy (contact scan)
  extract/           metabase.py (API client), stacks.py (D-140 combined project query), run_extracts.py
  jobs/              p1_hoto_to_install, p2_install_to_commissioning, qhse, escalations, subsidy, loans, orders
  publish/web_data.py  writes web/data/*.json
  tools/             build_site (daily build), serve, build_share, reconcile_qhse, Excel builders
  probe_metabase.py, explore_schema.py, explore_collections.py, run_sql.py   discovery helpers
sql/extract/         production extract queries (commented, no customer fields)
config/seed/         seeds the pipeline reads: events, stages, task maps, Install Plan, HOTO MOP, CT reasons
web/                 static dashboard; web/data/ is generated and git-ignored
.github/workflows/   daily-refresh.yml
data/raw/, data/marts/, dist/   generated, git-ignored
Local only (D-115 block): docs/, CONTEXT.md, CHANGELOG.md, HANDOVER.md, sql/metabase/, sql/exploration/, config/template/
```
