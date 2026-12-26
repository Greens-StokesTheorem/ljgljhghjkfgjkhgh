# 10WH due-filter benchmarks

Reproducible before/after scripts for `GET /api/entities?due=1` and the
due-oriented frontend views (`/calendar`, `/agenda`, `/daily`).

## Setup

```sh
WH=/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh
$WH/tools/new-env-from-tree.sh fix-due-base-large $WH/base large
$WH/tools/new-env-from-tree.sh fix-due-fix-large <worktree> large
# same for huge; build <worktree>/frontend first if frontend changed
```

## Run (one server at a time on port 3983)

```sh
cd $WH/envs/fix-due-base-large/backend && PORT=3983 node server.js &
node bench-10wh/api-due-bench.mjs http://localhost:3983 base-large --runs 5
node bench-10wh/ui-due-bench.mjs  http://localhost:3983 ui-base-large --runs 3
node bench-10wh/ui-due-bench.mjs  http://localhost:3983 ui-base-large-cpu4 --runs 3 --cpu 4
# repeat with fix-due-fix-large / fix-due-base-huge / fix-due-fix-huge
```

- `api-due-bench.mjs` checks correctness (`due=1` ids + order vs. the unfiltered
  listing filtered client-side, combined `type`/`tag`/`q`/FTS/`includeDaily`,
  invalid values ignored) and measures payload bytes, TTFB, and `/api/health`
  event-loop stall while the request runs.
- `ui-due-bench.mjs` drives Chromium with CDP Network/Performance; fresh
  contexts, waits for the view selector plus API quiet time, and reports API
  bytes/requests by endpoint, wall time, JS heap, and task/script time.
- Slow-network numbers in the PR are computed from measured API bytes at
  200 KB/s + 150 ms per API request (Slow-3G-ish), because the Sidebar's full
  list still dominates a real throttled cold page on the huge dataset.
- `results/` holds the JSON + text outputs used in the report. Baseline is
  `$WH/base` (feature absent, so `due=1` returned the full list).
