# 10WH — `/api/uploads/check` fast path benchmark

Repro: start backend on a port with a seeded dataset, then

```sh
node bench-10wh/bench-uploads.mjs <port> 30 <label>
```

The script runs the same workload before/after: 2 warmups + N sequential
`GET /api/uploads/check` requests, measuring median total latency, TTFB,
response bytes, and event-loop stall (max `/api/health` RTT while the check
request is in flight, probed every 2 ms).

## Results (median of 15–30 runs, same script, port 3990)

| Condition | Metric | Before | After | Factor |
|---|---|---|---|---|
| small (70 entities, valid ref) | latency / stall | 1.69 ms / 1.8 ms | 0.49 ms / 0.5 ms | 3.4x |
| large (6,350 entities, 0 refs) | latency / stall | 28.93 ms / 28.7 ms | 0.51 ms / 0.6 ms | 57x / 48x |
| huge (23,900 entities, 0 refs) | latency / stall | 87.88 ms / 87.5 ms | 0.34 ms / 0.6 ms | 258x / 146x |
| huge + 2 missing refs (1 content, 1 cover) | latency / stall / bytes | — | 0.34 ms / 0.3 ms / 74 B | fast path holds |
| huge 0-ref response | bytes | 14 B | 14 B | identical |

Baseline hunter numbers for reference: huge 97.4 ms median / 88 ms stall,
large 10–15 ms stall. Our baseline run reproduces ~88 ms on huge.

Additional verification:

- SQL prefilter alone (`SELECT content, cover ... WHERE content LIKE
  '%/uploads/%' OR cover LIKE '%/uploads/%'`) was only 61.7 ms on huge — not
  enough, so schema v18 adds the expression index `idx_entities_upload_ref`
  (one-time build ~77 ms on huge, query 0.01–0.02 ms; insert overhead ~0.17 ms).
- Semantics comparison on the same scenario DB (baseline vs fixed output deep
  equal): missing content ref, missing cover ref, missing SVG cover, uppercase
  `/UPLOADS/` ref, trashed row still scanned; valid uploaded file not missing;
  external cover URL and non-image `/uploads/readme.txt` ignored.
- Empty `backend/uploads/` directory with refs present still reports every ref
  as missing (no blind `{missing:[]}`); zero-ref returns `{missing:[]}`.
- Backup `upload_files` embed still captures the referenced jpeg.
