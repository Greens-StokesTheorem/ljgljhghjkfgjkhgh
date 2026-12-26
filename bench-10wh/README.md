# 10WH — schema v18 indexes + daily / insights query rewrites

Backend-only perf work. All scripts reproduce the measurements in the PR.

## Scripts

| Script | What it does |
| --- | --- |
| `bench.mjs` | Single-server HTTP benchmark (endpoint medians, payload bytes, event-loop stall via `/api/health` probe, full response dumps). `--env <envName> --port 3963 --label <label> [--runs 5]` |
| `ab.mjs` | **Interleaved A/B** benchmark: spawns baseline + fixed backends on two ports and alternates requests so shared machine load hits both sides equally; dumps both responses. `--before <env> --after <env> --port-before 3963 --port-after 3964 --label large --runs 5` |
| `compare.mjs` | Deep JSON diff of two dump directories. `node compare.mjs <beforeDumps> <afterDumps>` |
| `migration-test.mjs` | Verifies v18 on a v17 copy (one-time build, `EXPLAIN QUERY PLAN` for all 13 hot queries), idempotent re-run, **v19-with-indexes-dropped** repair (indexes restored, `user_version` stays 19), and fresh-DB init. `large`, `huge`, `empty`. |
| `migration-bench.mjs` | Median one-time build of the 9 indexes: drop + rebuild 5× on one copy. `large|huge [runs]` |
| `open-bench.mjs` | In-process `database.js` import cost (fresh node per run): v17→v18 upgrade vs warm open with indexes present. `large|huge <beforeEnv> [runs]` |

Environment creation (from the worktree, never the canonical app dir's DB):

```sh
WH=/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh
TREE=$WH/worktrees/indexes-daily
$WH/tools/new-env-from-tree.sh fix-indexes-before-large /Users/autumn/Documents/syncedspace large
$WH/tools/new-env-from-tree.sh fix-indexes-after-large  $TREE large
$WH/tools/new-env-from-tree.sh fix-indexes-before-huge  /Users/autumn/Documents/syncedspace huge
$WH/tools/new-env-from-tree.sh fix-indexes-after-huge   $TREE huge
node bench-10wh/ab.mjs --before fix-indexes-before-large --after fix-indexes-after-large --label large --runs 5
node bench-10wh/ab.mjs --before fix-indexes-before-huge  --after fix-indexes-after-huge  --label huge  --runs 5
node bench-10wh/compare.mjs bench-10wh/dumps/ab-large-before bench-10wh/dumps/ab-large-after
node bench-10wh/compare.mjs bench-10wh/dumps/ab-huge-before  bench-10wh/dumps/ab-huge-after
```

`dumps/` and `scratch/` are gitignored; regenerate them with the scripts.

## Results — interleaved A/B, median of 5 (final runs)

`results/ab-large.json`, `results/ab-huge.json`. Payload bytes are identical before/after for every endpoint.

### huge (23,900 entities, 7,631 links, 2,500 versions, 4,312 timeline rows, 5,000 cards, 40,000 reviews)

| Endpoint | before | after | speedup | event-loop stall before → after |
| --- | ---: | ---: | ---: | --- |
| `GET /api/daily/days` | 101.28 ms | 4.68 ms | 21.6× | 104.1 ms → 3.6 ms |
| `GET /api/daily/streak/current` | 93.24 ms | 3.29 ms | 28.3× | 79.3 ms → 0.6 ms |
| `GET /api/daily/2026-12-26?create=0` | 18.52 ms | 0.80 ms | 23.2× | 14.1 ms → 0.7 ms |
| `GET /api/daily/1999-01-01?create=0` (virtual) | 23.92 ms | 0.80 ms | 29.9× | 18.6 ms → 0.7 ms |
| `GET /api/insights` | 148.03 ms | 2.23 ms | 66.4× | 141.5 ms → 0.6 ms |
| `GET /api/entities/<maxchildren 7>/children` | 18.94 ms | 0.71 ms | 26.7× | 13.7 ms → 0.6 ms |
| `GET /api/entities/<hub 1200 bl>` (65 MB JSON) | 321.56 ms | 379.85 ms | ~1× (serialization-bound, noisy) | — |
| `GET /api/entities/<versions 125>/versions` | 2.74 ms | 2.25 ms | 1.2× | — |
| `GET /api/entities/<timeline 13>/timeline` | 0.52 ms | 0.33 ms | 1.6× | — |
| `GET /api/cards/due` | 7.42 ms | 7.38 ms | 1.0× | — |
| `GET /api/graph?tag=exam` (12 MB) | 98.29 ms | 104.99 ms | ~1× (unchanged) | — |

### large (6,350 entities, 3,298 links, 700 versions, 2,371 timeline rows, 2,000 cards, 12,000 reviews)

| Endpoint | before | after | speedup | event-loop stall before → after |
| --- | ---: | ---: | ---: | --- |
| `GET /api/daily/days` | 21.67 ms | 2.18 ms | 9.9× | 15.6 ms → 0.6 ms |
| `GET /api/daily/streak/current` | 20.98 ms | 1.51 ms | 13.9× | 14.7 ms → 0.5 ms |
| `GET /api/daily/2026-12-26?create=0` | 0.89 ms | 0.52 ms | 1.7× (already fast on large) | — |
| `GET /api/daily/1999-01-01?create=0` (virtual) | 0.80 ms | 0.36 ms | 2.2× | — |
| `GET /api/insights` | 33.36 ms | 1.23 ms | 27.1× | 29.2 ms → 0.6 ms |
| `GET /api/entities/<maxchildren 5>/children` | 0.89 ms | 0.41 ms | 2.2× | — |

Earlier single-server runs (non-interleaved, `bench.mjs`, same datasets) agreed in magnitude (large: days 24.7→3.2 ms, streak 23.1→2.4 ms, insights 36.8→4.6 ms; huge: days 91.1→6.4 ms, streak 88.6→3.7 ms, lookup 15.9→0.47 ms, insights 157.5→13.8 ms before the covering `reviews(reviewed_at, grade)` index cut Insights further to ~2 ms).

## Correctness

`compare.mjs` on the A/B dumps (large + huge):

- **Identical**: `daily/days`, `daily/streak/current`, `daily/<date>?create=0`, virtual daily, children, versions, timeline, cards/due, graph, hub entity incl. backlinks (thanks to `ORDER BY el.rowid` preserving insertion order).
- **`insights`**: `completedPerDay`, `tasksCompletedLast7`, `notesCreatedThisWeek`, `notesCreatedPrevWeek` and payload shape identical. Only boundary-day rows differ:
  - large: `tasksCompletedPrev7` 176→164, `reviews30` 11984→12000, `correct30` 7923→7936
  - huge: `tasksCompletedPrev7` 682→640, `reviews30` 39950→40000, `correct30` 26342→26384
  - Why: timestamps in the datasets (and entities written by the app) are ISO-8601 `YYYY-MM-DDTHH:MM:SS.sssZ`; `T` sorts after a space, so against the space-format `datetime('now', ?)` threshold the whole boundary calendar day lands on one side (lower edge included in full, upper edge excluded). Max drift is sub-day at the two window edges.
  - Pre-existing behavior preserved: `completedInRange(6, -1)` / `notesCreated(6, -1)` pass modifier `--1 days`, which SQLite evaluates as NULL (so `tasksCompletedLast7` and `notesCreatedThisWeek` are 0 in both before and after). Fixing that is out of scope for this perf change.

## Migration / startup cost

`results/migration-test.log`, `results/startup-cost.log`:

- v17 → v18 one-time index build (median of 5, warm cache): **34.2 ms** large, **159.5 ms** huge (noisier shared-machine re-run: 66.8 / 194.5 ms; DB grows +1.3 MB / +3.8 MB).
- Fresh DB full schema v1→v18 init: **9.3 ms**, `user_version=18`, 9/9 indexes.
- Idempotent re-run with indexes already present: **0.05–0.18 ms**, `user_version` unchanged.
- **v19 with all `idx_*` dropped**: startup `CREATE INDEX IF NOT EXISTS` restores 9/9 indexes and leaves `user_version = 19` (never downgrades).
- In-process `database.js` open: v17→v18 upgrade 50.1 ms (large) / 147.3 ms (huge) vs baseline 12.9 / 12.4 ms; warm open 12.6 vs 11.1 ms (large), 11.9 vs 11.1 ms (huge) → no-op index checks add ~1 ms. Server cold-start numbers in `ab-*.json` are dominated by the synchronous startup auto-backup (`VACUUM INTO`) and vary with shared disk load, not by the indexes.
- `EXPLAIN QUERY PLAN` for all 13 hot queries uses the new `idx_*` indexes (see `results/migration-test.log`).

## E2E

`e2e/10wh-perf.spec.js` (3 tests): schema v18 + all 9 indexes present; daily days/streak/`create=0` + timeline/content filtering + cleanup; completing a task increments today's Insights bucket.

Run with the isolated runner on the worktree DB seeded from `datasets/small.db` (a truly empty DB shows the Onboarding overlay that blocks unrelated pointer tests) and a dummy `backend/ai-config.json` (ignored; unconfigured AI fails the pre-existing empty-deck test):

```sh
$WH/tools/e2e-isolated.sh $PWD --reporter=line
```

Results: `results/e2e-isolated-full.log` — **77 passed, 3 failed** (all 3 pre-existing/flaky, none touched by this change):
- `calendar-scroll.spec.js:244` day/week views expect "October 2026" after returning to month view (date-rotted test; also fails on baseline seeded DB).
- `calendar-scroll.spec.js:459` backspace delete on selected event (also failed on baseline seeded DB in this sandbox).
- `smoke.spec.js:1487` `:e shows a live preview` — keyboard-focus race under load; passes alone (`1 passed (3.7s)`).

`results/e2e-isolated-focused.log`: `e2e/10wh-perf.spec.js` + `e2e/smoke.spec.js` → 61 passed, 4 failed (3 command-palette focus races that pass on rerun + the same `:e` preview flake).
