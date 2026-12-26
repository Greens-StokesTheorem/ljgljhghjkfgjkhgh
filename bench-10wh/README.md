# 10WH tag-editor benchmark

Reproducible scripts/evidence for replacing TagEditor's `GET /api/entities`
workspace download with `GET /api/tags`.

## Scripts

- `bench.mjs` — Playwright + CDP capture of direct `/entity/<id>` and
  open-from-Notes flows (request counts, payload bytes, request ms, suggestions).
- `endpoint.mjs` — N-run endpoint latency/payload check plus expected tag-set
  comparison against SQLite (`--db`, `--mode tags|entities`).
- `make-bad-db.mjs` — injects 3,500 distinct tags into live rows of a dataset
  copy for the multi-thousand-tag bad condition.
- `results/` — raw JSON from the runs below.

## Example

```sh
# after env (worktree build), on a free port
cd $WH/envs/fix-tags-after-large/backend && PORT=3987 node server.js &
node bench-10wh/bench.mjs --base http://localhost:3987 --label after-large \
  --entity 912ff31b-2fdb-437e-996f-5487d133350b --title "Page 0004 consectetur" \
  --flows direct,notes
node bench-10wh/endpoint.mjs --base http://localhost:3987 --path /api/tags \
  --label after-large --db $WH/envs/fix-tags-after-large/backend/workspace.db \
  --mode tags --n 15

# bad condition (identical copy for before/after)
node bench-10wh/make-bad-db.mjs $WH/envs/fix-tags-after-badhuge/backend/workspace.db 3500
```

## Key results (warm server, headless Chromium, service workers blocked)

| Dataset | TagEditor request before -> after | Bytes before -> after | Notes open-delta bytes | Direct load total bytes |
|---|---|---|---|---|
| small | GET /api/entities -> GET /api/tags | 4,213 B -> 2 B | 6.0 KB -> 1.9 KB (api) | 1,334 KB -> 1,337 KB |
| large | GET /api/entities -> GET /api/tags | 53,294,840 B -> 101 B | 52,182.7 KB -> 137.4 KB (52,052.6 -> 6.9 KB api) | 157,355.8 KB -> 105,310.4 KB |
| huge | GET /api/entities -> GET /api/tags | 160,975,374 B -> 101 B | (Notes click stalls on huge list renders; one request per mount) | 472,824.8 KB -> 315,622.6 KB |
| huge + 3,500 tags | GET /api/entities -> GET /api/tags | 161,055,919 B -> 63,101 B | estimated delta: 161 MB -> 63.1 KB | 473,063.8 KB -> 315,844.6 KB |

Endpoint medians (`endpoint.mjs`): before `/api/entities` 6.94 ms (small),
1,106.75 ms (large), 3,681.2 ms (huge), 4,797.79 ms (badhuge); after
`/api/tags` 1.88 ms (small), 7.26 ms (large), 2.63 ms (huge), 12.87 ms
(badhuge). All response tag sets matched the SQLite-expected live unique sets.

Notes: total direct-load bytes still include the other `GET /api/entities`
calls (Sidebar, App onboarding check) outside TagEditor's scope. On large the
TagEditor request was 33% of direct-load API bytes and 99.7% of the
open-from-Notes delta; after the fix it is 101 B (cached per session).
