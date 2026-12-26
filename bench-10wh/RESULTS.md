# 10WH bench: frontend startup work (QuickNote deferral, lowlight trim, raw-toggle save)

Reproducible Playwright bench: `bench-10wh/startup-perf.mjs`

```sh
# canonical baseline env (read-only source copy) and fixed worktree env, prod build
$WH/tools/new-env-from-tree.sh fix-bundle-base-large  /Users/autumn/Documents/syncedspace large
$WH/tools/new-env-from-tree.sh fix-bundle-after-large <WORKTREE> large
(cd <env>/backend && PORT=3967 node server.js)

node bench-10wh/startup-perf.mjs --base http://localhost:3967 --ds large \
  --reps 3 --only fast,cpu,notes,quicknote --out before-large-fast.json
node bench-10wh/startup-perf.mjs --base http://localhost:3967 --ds large --reps 3 --only slow3g --out before-large-slow3g.json
# bignote env: --ds bignote --only fast,cpu,raw / slow3g / ask (4x CPU, /ask isolates the 1.2-1.5s window)
```

- Fresh Chromium context per run; external font traffic aborted (deterministic); cold cache.
- CPU throttle: CDP `Emulation.setCPUThrottlingRate {rate:4}`.
- Slow 3G: CDP `Network.emulateNetworkConditions {latency:150, downloadThroughput:25.6KB/s, uploadThroughput:12.8KB/s}`.
- Slow 3G `contentMs` = first main-content visible (the loading shell on `/`);
  on large `/api/entities` is ~53 MB so waiting for the populated dashboard over Slow 3G is not meaningful.
  `jsTransfer` = JS bytes that finished transferring inside the measurement window; the baseline editor chunk
  (588,460 B raw) is requested at ~19.3 s but not finished inside the 30 s window.
- `large/cpu` window 1.1-1.6 s is polluted by Workspace processing the 53 MB entity list; `bignote/cpu` and
  `bignote/ask` (light page) isolate the QuickNote timer/editor mount cleanly.

## Build chunk sizes

| Chunk | Before (raw / gzip -9) | After (raw / gzip -9) | Delta |
| --- | --- | --- | --- |
| `editor-*.js` | 588,460 B / 184,126 B | 484,399 B / 153,899 B | -104,061 B (-17.7%) / -30,227 B (-16.4%) |
| `index-*.js` | 88,858 B / 24,826 B | 89,235 B / 24,924 B | +377 B (QuickNote launcher) |
| `QuickNotePanel-*.js` | — | 1,407 B / 826 B | lazy, first open only |

## Results (median of 3 runs; after build = final worktree build)

| Condition | Metric | Before | After | Result |
| --- | --- | --- | --- | --- |
| large `/` cold, fast net | JS bytes | 899,825 B | 309,453 B | -65.6% (-590,372 B) |
| large `/` cold, fast net | `editor-*.js` requested | 3/3 @ 1,258 ms | 0/3 | eliminated from startup |
| large `/` cold, fast net | requests / FCP / content | 21 / 60 ms / 2,230 ms | 18 / 60 ms / 2,052 ms | content 1.09x (noisy wall clock) |
| large `/` 4x CPU | editor chunk | requested @ 1,354 ms | not requested | eliminated |
| large `/` 4x CPU | total long-task ms | 2,328 ms | 2,259 ms | Workspace processing dominates on large |
| large `/notes` cold | JS bytes | 902,044 B | 311,672 B | -65.4% (-590,372 B) |
| large `/notes` cold | `editor-*.js` requested | 3/3 @ 1,251 ms | 0/3 | eliminated from /notes too |
| large `/` Slow 3G | FCP / content | 18,144 / 18,557 ms | 18,148 / 18,560 ms | same (shell-bound) |
| large `/` Slow 3G | editor chunk requested | 3/3 @ 19,335 ms (588,460 B more, unfinished at 30 s) | 0/3 | 590 KB not fetched after load |
| large `/` Slow 3G | requests in window | 25 | 18 | -7 requests |
| bignote `/` cold, fast net | JS bytes | 899,825 B | 309,453 B | -65.6% |
| bignote `/` cold, fast net | `editor-*.js` requested | 3/3 @ 1,253 ms | 0/3 | eliminated |
| bignote `/` 4x CPU | long tasks in 1.1-1.6 s | 1 task, 60 ms @ 1.33-1.37 s | 0 tasks, 0 ms | QuickNote editor mount gone |
| bignote `/` 4x CPU | total long-task ms | 274 ms | 212 ms | -22.6% |
| bignote `/ask` 4x CPU | long tasks 1.0-1.7 s | 117 ms total / 64 ms max | 0 ms / 0 ms | timer + editor mount gone |
| bignote `/ask` 4x CPU | total long-task ms | 387 ms | 277 ms | -28.4% |
| bignote `/` Slow 3G | FCP / content | 18,148 / 18,560 ms | 18,164 / 18,581 ms | same (shell-bound) |
| bignote `/` Slow 3G | editor chunk requested | 3/3 @ 19,345 ms | 0/3 | 588 KB not fetched after load |
| bignote, Alt+P raw toggle, no edits | PUT `/api/entities/:id` on enter raw | 1 per toggle (3/3) | 0 (3/3) | no-op save gone |
| bignote, Alt+P raw toggle, no edits | PUT on exit raw unchanged | 1 per toggle (3/3) | 0 (3/3) | no-op save gone |
| bignote, raw edit then exit | PUT + persisted | 1 + persisted (3/3) | 1 + persisted (3/3) | unchanged behavior |

QuickNote functional check (fast net, 3/3 runs each): baseline fetched the editor chunk before open; after build
`editorBeforeOpen=false`, `editorAfterOpen=true`, opens in ~158 ms, accepts typed text, Alt+Enter shows
"Note saved", panel closes, reopens empty; created note verified via API and permanently deleted (cleanup 3/3).
