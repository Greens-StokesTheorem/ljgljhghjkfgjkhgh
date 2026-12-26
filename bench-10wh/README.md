# 10WH backup-startup benchmarks

Reproduce baseline vs fixed in scratch envs (never the canonical app dir):

```sh
WH=/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh
W=$WH/worktrees/backup-startup
for ds in small large huge bignote; do
  $WH/tools/new-env-from-tree.sh fix-backup-base-$ds "$W" $ds   # run on baseline tree
  $WH/tools/new-env-from-tree.sh fix-backup-fix-$ds  "$W" $ds   # run on fixed tree
done
$WH/tools/new-env-from-tree.sh fix-backup-fix-uploads "$W" large
node $WH/envs/bghunt-main/bench/make-uploads.mjs "$WH/envs/fix-backup-fix-uploads" 50 1.5
```

Scripts (all spawn their own server on the port given and kill it):

- `startup-bench.mjs <env> <port> <repeats> [--clear-each|--keep] [--max-wait=ms]`
  - spawn → `/api/health`, then probes health every ~40 ms while the background snapshot finishes; records new backup files/MB, leftover tmp files.
- `backup-bench.mjs <env> <port> [--concurrent] [--clear-before]`
  - times `POST /api/backups` while polling `/api/health`; checks SQLite `quick_check`, entities count, `upload_files` rows/bytes.
- `verify-backup.mjs <env> <port>` — repeated-start dedupe, explicit always-new, restore round-trip, concurrent coalescing, failure cleanup (chmod backups dir), prune to 30.
- `verify-uploads.mjs <env> <port>` — 50 referenced uploads (~78.7 MB) embedded + restore re-materializes deleted files.
- `verify-import-snapshot.mjs <env> <port>` — `POST /api/export` import still makes the synchronous safety snapshot.
- `verify-hardening.mjs <env> <port> [--skip-kill|--only-kill]` — worker missing → sync fallback 201 + next POST uses worker again; unwritable dir → 500 then recovery 201; sequential snapshots distinct/no temp leaks; SIGKILL mid-snapshot leaves no partial `.db`, prior backup intact, stale `.tmp` + `-journal` swept on next start, auto+explicit backups recover.
- `verify-flags-concurrency.mjs <env> <port> [--skip-flags|--skip-concurrency|--skip-busy]` — `SS_BACKUP_FORCE_STARTUP=1` forces startup snapshot, `SS_BACKUP_DEDUPE_HOURS=0` disables skip, invalid falls back to 24h, explicit POST always creates new; backup succeeds while another connection holds a long `BEGIN IMMEDIATE` write transaction (`database is locked` probe proves lock held); worker on an exclusively locked DB copy times out ~5s with `ok:false`, no dest/tmp/journal.
- `embed-micro.mjs <env>` — baseline all-rows JS embed scan vs fixed `embedUploadsInto` (empty uploads dir / prefiltered SQL / uploads-heavy).

Raw outputs from the final run are in `bench-10wh/results/`. Notes on measurements:

- Host was shared with other agents (load avg ~5–7 on 8 cores), so absolute `POST /api/backups` latency varied with disk cache/load; the event-loop stall and spawn→health numbers are the stable metrics. A controlled 3-POST run on warm huge: baseline 0.89/0.89/1.09 s vs fixed 1.94 s cold then 0.72/0.75 s warm.
- Baseline startup runs in `results/base-startup-*.txt`; fixed in `fix-startup-*.txt`.
- Explicit POST before/after: `base-backup-*.json` vs `fix-backup-warm-*.json` / `fix-backup-concurrent-*.json`.
- Dedupe: baseline `base-startup-huge-repeat.txt` adds 1 backup (286.3 MB) per restart; fixed `fix-startup-huge-repeat.txt` adds 0.
