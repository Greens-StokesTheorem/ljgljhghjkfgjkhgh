# 10WH picker-endpoint benchmarks

All scripts spawn the backend from `$WH/envs/<env>/backend` on `--port` (3986),
run their measurements, permanently delete any temporary notes they created,
and kill the server. Raw JSON for every run is in `results/`.

```sh
WH=/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh
WT=$WH/worktrees/picker-endpoint

# Baseline envs copy the untouched 10wh/base tree; fixed envs copy the worktree
# (run `cd $WT/frontend && npx vite build` first so dist is present).
for ds in small large huge; do
  $WH/tools/new-env-from-tree.sh fix-picker-base-$ds $WH/base $ds
  $WH/tools/new-env-from-tree.sh fix-picker-fix-$ds $WT $ds
done

# API endpoint latency / bytes / event-loop stall (5 runs after 1 warm-up)
for ds in small large huge; do
  node bench-10wh/api-bench.mjs --env fix-picker-base-$ds --label before-$ds --port 3986 --runs 5 --out bench-10wh/results/api-before-$ds.json
  node bench-10wh/api-bench.mjs --env fix-picker-fix-$ds  --label after-$ds  --port 3986 --runs 5 --out bench-10wh/results/api-after-$ds.json
done

# Browser picker flows: palette, emiss, link, mention
for ds in small large huge; do
  node bench-10wh/browser-bench.mjs --env fix-picker-base-$ds --label before-$ds --port 3986 --out bench-10wh/results/browser-before-$ds.json
  node bench-10wh/browser-bench.mjs --env fix-picker-fix-$ds  --label after-$ds  --port 3986 --out bench-10wh/results/browser-after-$ds.json
done

# Bad conditions: 4x CPU palette open
for ds in small large huge; do
  node bench-10wh/browser-bench.mjs --env fix-picker-base-$ds --label before-$ds-cpu4 --port 3986 --flows palette --cpu 4 --out bench-10wh/results/cpu4-before-$ds.json
  node bench-10wh/browser-bench.mjs --env fix-picker-fix-$ds  --label after-$ds-cpu4  --port 3986 --flows palette --cpu 4 --out bench-10wh/results/cpu4-after-$ds.json
done

# Bad conditions: 10 Mbps / 150 ms RTT palette open (throttle applied after page settle)
for ds in large huge; do
  node bench-10wh/browser-bench.mjs --env fix-picker-base-$ds --label before-$ds-10mbps --port 3986 --flows palette --throttle 10 --latency 150 --out bench-10wh/results/net10-before-$ds.json
  node bench-10wh/browser-bench.mjs --env fix-picker-fix-$ds  --label after-$ds-10mbps  --port 3986 --flows palette --throttle 10 --latency 150 --out bench-10wh/results/net10-after-$ds.json
done

# Correctness checks against a fixed env (temp entities cleaned up)
node bench-10wh/correctness.mjs --env fix-picker-fix-small --port 3986
```

## Measured results (median; raw JSON in `results/`)

### API endpoint (`/api/entities` vs `/api/entities/picker`, warm server, 5 runs)

| Dataset | `/api/entities` bytes | picker bytes | Bytes factor | `/api/entities` total | picker total | Time factor | `/api/entities` stall | picker stall |
|---|---|---|---|---|---|---|---|---|
| small (70 entities, 7 live non-daily) | 4,213 B | 1,327 B | 3.2× | 0.7 ms | 0.8 ms | ~1× | 0.6 ms | 1.0 ms |
| large (6,350 entities) | 53,294,840 B | 1,975,550 B | **27.0×** | 367.8 ms | 30.4 ms | **12.1×** | 316.7 ms | 4.4 ms |
| huge (23,900 entities) | 160,975,374 B | 7,720,611 B | **20.8×** | 1,417.3 ms | 129.2 ms | **11.0×** | 1,268.7 ms | 103.0 ms |

### Browser picker flows (CDP raw body bytes, in-page ready time, main-thread long tasks)

| Dataset / flow | Entity-list bytes before → after | Bytes factor | Request ms before → after | Ready ms before → after | Long task ms before → after |
|---|---|---|---|---|---|
| small palette | 5,469 → 1,833 | 3.0× | 3.2 → 3.9 | 48.3 → 52.0 | 0 → 0 |
| large palette | 53,296,096 → 1,976,056 | 27.0× | 419.7 → 42.7 | 589.6 → 159.1 | 200 → 66 |
| huge palette | 160,976,630 → 7,721,117 | 20.8× | 1,472.4 → 137.6 | 1,985.0 → 388.2 | 641 → 205 |
| large `:e` miss (2 fetches) | 106,592,192 → 3,952,112 | 27.0× | 1,574.2 → 81.3 | 1,623.0 → 247.4 | 344 → 66 |
| huge `:e` miss (2 fetches) | 321,953,260 → 15,442,234 | 20.8× | 5,522.8 → 407.7 | 4,225.6 → 777.5 | 1,327 → 350 |
| large link popover | 53,296,096 → 1,976,056 | 27.0× | 351.4 → 38.7 | 1,033.8 → 249.9 | 193 → 58 |
| huge link popover | 160,976,630 → 7,721,117 | 20.8× | 1,195.9 → 131.5 | 2,652.7 → 1,413.3 | 1,166 → 774 |
| large mention | 53,296,096 → 1,976,056 | 27.0× | 370.1 → 45.5 | 857.2 → 341.1 | 75 → 0 |
| huge mention | 160,976,630 → 7,721,117 | 20.8× | 1,131.5 → 117.1 | 2,236.7 → 434.2 | 434 → 0 |

### Bad conditions

- **Huge account**: covered above (23,900 entities / 274 MB DB): picker returns 7.72 MB in 129 ms vs 161 MB in 1,417 ms; palette opens in 388 ms vs 1,985 ms; `:e` miss 778 ms vs 4,226 ms.
- **4× CPU (CDP `Emulation.setCPUThrottlingRate`, palette open)**:
  - large: ready 1,213.7 → 491.3 ms (2.5×), long task 815 → 231 ms (3.5×), entity-list request 580 → 36 ms.
  - huge: ready 3,700.6 → 1,408.3 ms (2.6×), long task 2,433 → 828 ms (2.9×), entity-list request 1,868 → 251 ms.
  - small: 127.2 → 132.6 ms (dominated by typing/UI, tiny payload either way).
- **Slow network** (actual, throttle applied after page settle: 10 Mbps / 150 ms RTT, palette open):
  - large: 41,187 → 1,752 ms (**23.5×**); entity-list transfer 41,010 → 1,668 ms.
  - huge: 124,462 → 6,306 ms (**19.7×**); entity-list transfer 123,933 → 6,050 ms.
  - Slow 3G estimate (200 kbps ≈ 25.6 KB/s, payload transfer only): large 34.7 min → 77 s (27×); huge 104.8 min → 5.0 min (20.8×); small 0.21 s → 0.07 s.
- **Link popover residual**: on huge, rendering all ~23k `<div class="link-dropdown-item">` rows still takes ~0.8–1.3 s of main-thread time even though the network payload is 20.8× smaller; capping/virtualizing that list is a separate follow-up (left out to keep this change low-risk).
