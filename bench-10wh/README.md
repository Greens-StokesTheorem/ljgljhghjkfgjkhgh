# bench-10wh — reminder poll benchmarks

Scripts used to measure `GET /api/entities` (old reminder poll) vs
`GET /api/reminders` (new endpoint).

## Scripts

- `reminders-bench.mjs <port> <label> <path> [--runs N] [--check]`
  Warm-run endpoint latency / wire bytes / raw bytes / rows, an event-loop
  stall probe (pings `/api/health` every 15 ms while one request is in flight),
  and with `--check` verifies that every entity the hook's JS logic would fire
  on in `/api/entities` is present in `<path>`'s response with exactly the five
  fields.
- `reminders-browser-probe.mjs <baseURL> <label> [seconds=66]`
  Loads the built app in Chromium with `Notification.permission = 'granted'`
  (stubbed Notification + service worker) and reminders enabled in settings,
  waits for the hook's first check, then records every `/api` request (wire
  bytes via CDP `encodedDataLength`) for the window, catching one 60 s poll
  tick. Also reports notifications fired on first enable vs during the window.
- `reminders-reload-check.mjs <baseURL> <label>`
  Fires the first check, reloads, and counts notifications fired again after
  reload (baseline trimmed `ss-reminders-notified` to 200 keys → duplicates).
- `results/` — raw JSON output from the runs below.

## How to reproduce

```sh
WH=/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh
$WH/tools/new-env-from-tree.sh fix-reminders-before-large $WH/base large
$WH/tools/new-env-from-tree.sh fix-reminders-before-huge  $WH/base huge
cd <worktree>/frontend && npx vite build
$WH/tools/new-env-from-tree.sh fix-reminders-after-large <worktree> large
$WH/tools/new-env-from-tree.sh fix-reminders-after-huge  <worktree> huge
# start each env's backend on its own port (PORT=3969..3972 node server.js)
node reminders-bench.mjs 3969 before-large /api/entities --runs 5
node reminders-bench.mjs 3970 after-large  /api/reminders --runs 5 --check
node reminders-bench.mjs 3971 before-huge  /api/entities --runs 3
node reminders-bench.mjs 3972 after-huge   /api/reminders --runs 5 --check
```

See `results/SUMMARY.md` for the numbers.
