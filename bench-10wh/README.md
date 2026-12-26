# 10WH — GET /api/graph payload projection (before/after)

Fix: `backend/routes/graph.js` now selects `e.id, e.title, e.type, e.status, e.tags`
instead of `e.*` + the per-row `entity_props` JSON subquery. `GraphView.jsx`
only reads those five node fields (`id, title, type, status, tags`) — `content`,
`search_text`, and `props` were never used by the client.

## Reproduce

```sh
WH=/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh
WT=$WH/worktrees/graph-api
CAN=/Users/autumn/Documents/syncedspace

# env copies (before = canonical source, after = this worktree)
for ds in graph large huge; do
  $WH/tools/new-env-from-tree.sh fix-graph-api-before-$ds $CAN $ds
  $WH/tools/new-env-from-tree.sh fix-graph-api-$ds $WT $ds
done

# HTTP bench: TTFB median (7 runs + warm-up), bytes, JSON parse, health stall,
# and direct SQL/JSON split (better-sqlite3 read-only on the env DB).
node $WT/bench-10wh/graph-bench.mjs --env $WH/envs/fix-graph-api-before-huge --port 3962 --label before --tag exam --runs 7
node $WT/bench-10wh/graph-bench.mjs --env $WH/envs/fix-graph-api-huge        --port 3961 --label after  --tag exam --runs 7

# semantic parity (ids, edges, per-node fields, exclusions) before vs after
node $WT/bench-10wh/graph-parity.mjs $WH/envs/fix-graph-api-before-huge 3971 $WH/envs/fix-graph-api-huge 3972 exam
```

Tag per dataset: `graph` → `work`, `large` → `reference`, `huge` → `exam`.

## Results (all recorded in `results/`)

| dataset | metric | before | after | factor |
|---|---|---|---|---|
| graph (3,000 nodes / 5,830 links) | `/api/graph` TTFB median (ms) | 60.8 | 10.6 | 5.7× |
| graph | `/api/graph` bytes | 12,892,944 (12.89 MB) | 988,874 (0.99 MB) | 13.0× |
| graph | `/api/graph` total median (ms) | 71.7 | 11.6 | 6.2× |
| graph | health stall during request (median max ms) | 35.1 | 1.3 | 27× |
| graph | `?tag=work` TTFB (ms) / bytes | 9.7 / 884,015 | 4.5 / 35,738 | 2.2× / 24.7× |
| large (5,135 nodes) | `/api/graph` TTFB median (ms) | 260.6 | 36.7 | 7.1× |
| large | `/api/graph` bytes | 53,221,015 (53.22 MB) | 1,009,371 (1.01 MB) | 52.7× |
| large | `/api/graph` total median (ms) | 310.9 | 37.8 | 8.2× |
| large | health stall during request (median max ms) | 279.4 | 2.6 | 107× |
| large | `?tag=reference` TTFB (ms) / bytes | 43.2 / 4,463,635 | 21.1 / 33,798 | 2.0× / 132× |
| huge (20,270 nodes / 7,631 links) | `/api/graph` TTFB median (ms) | 889.3 | 83.0 | 10.7× |
| huge | `/api/graph` bytes | 160,341,838 (160.34 MB) | 3,427,261 (3.43 MB) | 46.8× |
| huge | `/api/graph` total median (ms) | 1011.6 | 85.7 | 11.8× |
| huge | health stall during request (median max ms) | 817.3 | 59.7 | 13.7× |
| huge | `?tag=exam` TTFB (ms) / bytes | 100.8 / 12,195,622 | 51.6 / 222,834 | 2.0× / 54.7× |
| huge | SQL-only median, all nodes (ms) | 266–285 | 60–75 | ~4× |
| huge | JSON.stringify + edge prune median (ms) | 410–440 | 11–13 | ~35× |

SQL/JSON split numbers vary slightly between the before/after env copies
(~5% run-to-run); the endpoint numbers are on different env copies of the
same dataset, so both prebuilt-dist copies were made from the same dataset.

Parity (`results/parity-*.txt`, `PARITY OK` for all three datasets): node
counts, sorted `(id, title, type, status, tags)` tuples, and edge sets are
identical before vs after, both unfiltered and `?tag=`; the after payload's
only node keys are `id, title, type, status, tags`; no daily/event nodes.

## E2E

- `e2e/10wh-perf.spec.js` (2 tests): API projection + exclusions + tag filter,
  and GraphView render → tag filter → select → Open. Both pass
  (`results/e2e-10wh-perf.log`, `results/e2e-isolated-focused.log`); every
  created entity is permanently deleted.
- Full suite notes are in the PR / final report. The worktree DB for the full
  run was seeded from `datasets/small.db` with `backend/uploads` populated
  (a fresh empty DB shows the onboarding overlay, which blocks unrelated
  specs' pointer clicks — see `results/e2e-full-empty-db.log`).
- The only non-green spec is `calendar-scroll.spec.js:244` ("day and week
  views render a 24h clock grid"): it expects "October 2026" after returning
  to month view and gets "November 2026" on Dec 26, 2026. It reproduces
  identically on unmodified canonical source in `envs/fix-graph-api-basecheck`
  (`results/e2e-base-calendar-check.log`). Calendar code is untouched here.
