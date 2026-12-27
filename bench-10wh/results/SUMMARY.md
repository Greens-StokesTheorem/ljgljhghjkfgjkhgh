# Reminder poll before/after (Dec 26, 2026)

Condition: reminders enabled + `Notification.permission === 'granted'`; the hook
checks immediately on enable and then every 60 s. Baseline envs built from
`$WH/base` (canonical source), fixed envs from this worktree, each with the
`large` / `huge` dataset copy. API numbers = 5 runs (3 for before-huge) after a
warm-up, median; event-loop stall = 1 additional request probed with
`/api/health` every 15 ms. Wire bytes = HTTP response bytes on the wire (gzip
for the new endpoint when >1 KB; baseline has no compression).

| Dataset | Metric | Before (`GET /api/entities`) | After (`GET /api/reminders`) | Factor |
|---|---|---:|---:|---:|
| small | rows returned | 7 | 2 | 3.5x fewer |
| small | wire bytes / poll | 4,213 | 269 | 15.7x |
| small | 10-min wire bytes (10 polls) | 42.1 KB | 2.7 KB | 15.7x |
| small | median latency / poll | 2.1 ms | 1.6 ms | 1.3x |
| large | rows returned | 5,985 | 764 | 7.8x fewer |
| large | wire bytes / poll | 53,294,840 | 22,694 | 2,348x |
| large | 10-min wire bytes (10 polls) | 532.9 MB | 226.9 KB | 2,348x |
| large | raw JSON bytes / poll | 53,294,840 | 104,138 | 512x |
| large | median latency / poll | 520 ms | 7.3 ms | 71x |
| large | event-loop stall (`/api/health` max during request) | 436.3 ms (job 476.6 ms) | 0 probes in flight (job 6.0 ms) | — |
| huge | rows returned | 23,170 | 2,880 | 8.0x fewer |
| huge | wire bytes / poll | 160,975,374 | 81,793 | 1,968x |
| huge | 10-min wire bytes (10 polls) | 1.61 GB | 817.9 KB | 1,968x |
| huge | raw JSON bytes / poll | 160,975,374 | 394,303 | 408x |
| huge | median latency / poll | 5,880.1 ms | 32.4 ms | 182x |
| huge | event-loop stall (`/api/health` max during request) | 3,167.1 ms (job 3,506.3 ms) | 17.7 ms (job 29.9 ms) | — |

## Browser probe (real app, reminders enabled, Chromium)

One hook fetch captured per dataset (full `/api/entities` XHR vs `/api/reminders`
XHR, CDP `encodedDataLength`):

| Dataset | Before | After | Factor |
|---|---:|---:|---:|
| large (60 s poll tick) | 53,295,118 B | 23,038 B | 2,313x |
| huge (first check while page loads) | 160,975,653 B | 82,138 B | 1,960x |

Notifications fired on first enable (fresh browser): 764 (large) / 2,880 (huge)
in both builds — all of those entities are actually overdue. On the next 60 s
tick: 0 new notifications in both builds.

## Reload duplicate-notification check (`reminders-reload-check.mjs`, large)

| Build | First-load notifications | Stored keys | Notifications after reload |
|---|---:|---:|---:|
| before | 764 | 200 (`.slice(-200)` cap) | 564 |
| after | 764 | 764 | 0 |

## Correctness (`reminders-bench.mjs --check`)

Compared `/api/reminders` against filtering `/api/entities` with the original
`useReminders` JS logic:

| Dataset | Old logic would fire | New rows | Fire rows missing from new | Extra rows not due/remind candidates | Bad-field rows | Completed rows |
|---|---:|---:|---:|---:|---:|---:|
| large | 764 | 764 | 0 | 0 | 0 | 0 |
| huge | 2,880 | 2,880 | 0 | 0 | 0 | 0 |

Every response row has exactly the five keys `id, title, due_date, remind_at,
completed`.

## Notes

- Huge warm latency (~32 ms, of which gzip is negligible: identity requests
  measured ~29–50 ms warm) is a full SQLite `SCAN entities` (no index); the
  first request on a cold/contended cache took up to ~1.9 s while touching the
  274 MB table. Building partial indexes on the huge dataset took 3–11 s at
  startup in a scratch test (and SQLite's OR optimization did not pick them up
  without rewriting the query), so no index was added for this PR.
- Raw JSON for huge is 394 KB (2,880 overdue rows); wire is 82 KB gzip. Clients
  that do not advertise gzip get the 394 KB identity body (still 408x smaller
  than `/api/entities`).
