# 10WH vault export/import benchmarks (`fix-vault`)

Scripts used to measure `POST /api/vault/export` (and `/import`) before/after the
`backend/routes/vault.js` optimization. All runs used scratch env copies of the
shared datasets (`small`, `large`, `bignote`, and a derived bad-condition DB);
no user workspace was touched.

## Reproduce

```sh
WH=/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh
# baseline env (canonical-equivalent route) and fixed env, e.g. large:
$WH/tools/new-env-from-tree.sh fix-vault-base-large <base-tree> large
$WH/tools/new-env-from-tree.sh fix-vault-large <fixed-tree> large
# bad conditions: 1,200 duplicate-title notes + 200 special-char titles +
# 25 props x ~126 chars on 400 entities (~7,750 entities, 11,469 props)
node bench-10wh/make-bad-db.mjs $WH/datasets/large.db /tmp/bad.db
# then copy /tmp/bad.db over backend/workspace.db of a large env

# start each env on port 3991 (one at a time) and run:
node bench-10wh/bench.mjs http://localhost:3991 bench-10wh/results \
  --runs 3 --label base-large --manifest bench-10wh/results/manifest-base-large.txt
# import mode (needs a vault dir; --src <dir with .md files>):
node bench-10wh/bench.mjs http://localhost:3991 bench-10wh/results \
  --runs 3 --mode import --src <vault-dir> --label fixed-large
```

`bench.mjs` does one untimed warmup export, then N timed runs (clearing the
vault dir between runs outside the timed window), probes `GET /api/health`
every 10 ms during each request to measure the event-loop stall, and hashes
every written file (`sha256` over sorted `name\tbytes\tsha256` lines) to prove
baseline/fixed output is byte-identical.

## Results (median of runs; stall = max `/api/health` latency during request)

| Condition | Metric | Baseline | Fixed | Factor |
| --- | --- | --- | --- | --- |
| **large** (6,350 entities, 4,000 notes / 1,500 tasks / 700 events / 150 folders) | latency | 632.0 ms | 338.4 ms | 1.87× faster |
| | latency stall (max / median) | 632.1 / 619.0 ms | 3.5 / 2.5 ms | 180× / 248× lower |
| | files / bytes | 6,350 / 22.78 MB | same | digest `88c130ad…669c91` identical |
| **bignote** (1,171 entities, 350 KB master note) | latency | 104.6 ms | 61.0 ms | 1.71× faster |
| | stall (max / median) | 97.0 / 93.5 ms | 2.8 / 1.3 ms | 35× / 72× lower |
| | files / bytes | 1,171 / 1.41 MB | same | digest `48e52382…5558dd` identical |
| **small** (14 entities) | latency | 3.6 ms | 2.4 ms | 1.5× faster |
| | stall (max / median) | 1.3 / 1.2 ms | 1.3 / 1.0 ms | ~same |
| | files / bytes | 14 / 1,519 B | same | digest `cf590e56…daa839` identical |
| **bad** (7,750 entities: large + 1,200 duplicate titles + 200 special-char titles + 10,000 large props, 25.69 MB) | latency | 849.1 ms | 579.4 ms | 1.47× faster |
| | stall (max / median) | 853.1 / 837.6 ms | 9.9 / 7.4 ms | 86× / 113× lower |
| | files / bytes | 7,750 / 25.69 MB | same | digest `bf31bd29…1826c` identical |

Import (`POST /api/vault/import`, 6,350 `.md` files):
- Baseline: **HTTP 500** `{"error":"18 values for 17 columns"}` after ~6 ms —
  `db.prepare(ins)` threw before reading a single file, so vault import was
  completely broken.
- Fixed: **HTTP 200** `{"imported":0,"updated":6350}`, median **1,198.7 ms**
  (runs: 1487.4, 1182.0, 1198.7 ms), with creates covered by the e2e spec.

Raw per-run JSON (including warm-run/stall probe counts) is in `results/`.
Baseline runs used 3 timed runs; fixed runs used 5.
