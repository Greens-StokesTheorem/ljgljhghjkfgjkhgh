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

## Results — interleaved A/B, median of 5 (final runs with exact expression indexes)

`results/ab-large.json`, `results/ab-huge.json`. Payload bytes are identical before/after for every endpoint; `compare.mjs` reports **ALL IDENTICAL** (Insights included).

### huge (23,900 entities, 7,631 links, 2,500 versions, 4,312 timeline rows, 5,000 cards, 40,000 reviews)

| Endpoint | before | after | speedup | event-loop stall before → after |
| --- | ---: | ---: | ---: | --- |
| `GET /api/daily/days` | 172.25 ms | 8.13 ms | 21.2× | 115.9 ms → 2.4 ms |
| `GET /api/daily/streak/current` | 88.46 ms | 3.23 ms | 27.4× | 76.3 ms → 0.5 ms |
| `GET /api/daily/2026-12-26?create=0` | 13.55 ms | 0.75 ms | 18.1× | 7.6 ms → 0.6 ms |
| `GET /api/daily/1999-01-01?create=0` (virtual) | 16.84 ms | 0.55 ms | 30.6× | 10.7 ms → 0.5 ms |
| `GET /api/insights` | 143.38 ms | 3.52 ms | 40.7× | 131.4 ms → 0.5 ms |
| `GET /api/entities/<maxchildren 7>/children` | 18.65 ms | 0.66 ms | 28.3× | 13.8 ms → 0.4 ms |
| `GET /api/entities/<hub 1200 bl>` (65 MB JSON) | 337.03 ms | 387.51 ms | ~1× (serialization-bound, noisy) | — |
| `GET /api/entities/<versions 125>/versions` | 2.50 ms | 2.12 ms | 1.2× | — |
| `GET /api/entities/<timeline 13>/timeline` | 0.54 ms | 0.33 ms | 1.6× | — |
| `GET /api/cards/due` | 7.67 ms | 8.13 ms | 1.0× | — |
| `GET /api/graph?tag=exam` (12 MB) | 91.70 ms | 98.15 ms | ~1× (unchanged) | — |

### large (6,350 entities, 3,298 links, 700 versions, 2,371 timeline rows, 2,000 cards, 12,000 reviews)

| Endpoint | before | after | speedup | event-loop stall before → after |
| --- | ---: | ---: | ---: | --- |
| `GET /api/daily/days` | 24.78 ms | 2.26 ms | 11.0× | 16.5 ms → 0.7 ms |
| `GET /api/daily/streak/current` | 22.19 ms | 1.50 ms | 14.8× | 36.7 ms → 2.4 ms |
| `GET /api/daily/2026-12-26?create=0` | 4.11 ms | 2.17 ms | 1.9× | — |
| `GET /api/daily/1999-01-01?create=0` (virtual) | 5.23 ms | 1.40 ms | 3.7× | — |
| `GET /api/insights` | 51.69 ms | 2.19 ms | 23.6× | 25.9 ms → 0.6 ms |
| `GET /api/entities/<maxchildren 5>/children` | 2.02 ms | 0.74 ms | 2.7× | — |

## Correctness

`compare.mjs` on the A/B dumps (large + huge) → **ALL IDENTICAL** for all 11 probed responses, including `daily/days`, `daily/streak/current`, `daily/<date>?create=0`, virtual daily, children, versions, timeline, cards/due, graph, hub entity (backlinks pinned with `ORDER BY el.rowid`) and `insights.json`.

Insights keeps the original `julianday()` predicates verbatim; v18 backs them with SQLite expression indexes (`entities(julianday(updated_at)) WHERE completed=1 AND deleted_at IS NULL`, `entities(julianday(created_at)) WHERE type='note' AND deleted_at IS NULL`, covering `reviews(julianday(reviewed_at), grade)`), so ISO-8601 `T` and SQLite `datetime()` timestamps are compared identically — no boundary-day drift. Pre-existing behavior preserved: `completedInRange(6, -1)` / `notesCreated(6, -1)` pass modifier `--1 days` → NULL, so `tasksCompletedLast7` and `notesCreatedThisWeek` are 0 in both before and after.

## Migration / startup cost

`results/migration-test.log`, `results/startup-cost.log`:

- v17 → v18 one-time index build (median of 5, warm cache): **36.2 ms** large, **121.2 ms** huge; DB grows +1.1 MB / +3.0 MB.
- Fresh DB full schema v1→v18 init: **10.2 ms**, `user_version=18`, 9/9 indexes.
- Idempotent re-run with indexes already present: **0.05–0.06 ms**, `user_version` unchanged.
- **v19 with all `idx_*` dropped**: startup `CREATE INDEX IF NOT EXISTS` restores 9/9 indexes and leaves `user_version = 19` (never downgrades).
- In-process `database.js` open warm (indexes present) adds ~1 ms on a quiet machine (11.9 vs 11.1 ms huge; 12.6 vs 11.1 ms large); server cold-start numbers in `ab-*.json` are dominated by the synchronous startup auto-backup (`VACUUM INTO`) and vary with shared disk load, not by the indexes.
- `EXPLAIN QUERY PLAN` for all 13 hot queries uses the new `idx_*` indexes, including `(<expr>>?)` range scans on the `julianday()` expression indexes (see `results/migration-test.log`).

## E2E

`e2e/10wh-perf.spec.js` (3 tests): schema v18 + all 9 indexes present; daily days/streak/`create=0` + timeline/content filtering + cleanup; completing a task increments today's Insights bucket.

After the expression-index switch, `e2e-isolated.sh $PWD e2e/10wh-perf.spec.js --reporter=line` on a fresh worktree DB → `3 passed (3.2s)` (`results/e2e-10wh-perf.log`).

Earlier full isolated suite on the worktree DB seeded from `datasets/small.db` (+ dummy gitignored `backend/ai-config.json`, needed because unconfigured AI fails the pre-existing empty-deck test; a truly empty DB shows the Onboarding overlay that blocks unrelated pointer tests) → `results/e2e-isolated-full.log`: **77 passed, 3 failed** (all pre-existing/flaky, none touched by this change):
- `calendar-scroll.spec.js:244` day/week views expect "October 2026" after returning to month view (date-rotted test; also fails on baseline seeded DB).
- `calendar-scroll.spec.js:459` backspace delete on selected event (also failed on baseline seeded DB in this sandbox).
- `smoke.spec.js:1487` `:e shows a live preview` — keyboard-focus race under load; passes alone (`1 passed (3.7s)`).

`results/e2e-isolated-focused.log`: `e2e/10wh-perf.spec.js` + `e2e/smoke.spec.js` → 61 passed, 4 failed (3 command-palette focus races that pass on rerun + the same `:e` preview flake).
