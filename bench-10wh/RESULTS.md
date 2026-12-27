# 10WH — HTTP compression + immutable asset caching + service-worker cache fix

Reproducible measurements taken Dec 26, 2026 on scratch envs created with
`$WH/tools/new-env-from-tree.sh`:

| env | source | dataset | port |
|---|---|---|---|
| `fix-compress-base-large` | canonical (baseline) | `large.db` | 3976 |
| `fix-compress-large` | worktree `10wh/compression` | `large.db` | 3966 |
| `fix-compress-base-bignote` | canonical (baseline) | `bignote.db` | 3978 |
| `fix-compress-bignote` | worktree `10wh/compression` | `bignote.db` | 3977 |
| `fix-compress-huge` / `fix-compress-base-huge` | worktree / canonical | `huge.db` | 3979 / 3980 (memory spot-check only) |

Scripts (all in `bench-10wh/`):

- `test-compress.mjs` — 19 unit/edge-case tests for `backend/compress.js` (no deps; plain `node:http`).
- `measure-http.mjs <baseUrl> <label> <large|bignote>` — raw HTTP wire sizes (median of 3), headers, decode/JSON validity, 304/HEAD/Range/SPA/uploads checks.
- `probe-event-loop.mjs <baseUrl> <path> <encoding> [label]` — `/api/health` latency while `/api/entities` streams.
- `event-loop-compress.mjs` — middleware-only event-loop lag on a pre-built 12.7 MB response (no JSON.stringify/ETag involved).
- `bench-browser.mjs <baseUrl> <label> <large|bignote> [scenarios]` — Playwright scenarios: `cold` (fresh context, `Network.setCacheDisabled`, SW blocked), `warm-nosw` (HTTP cache only), `warm-sw`, `offline`, `slow3g` (CDP latency 150 ms, 200 kbps down / 100 kbps up), `api` (browser `fetch` create → read → update → search → permanent delete).
- `run-all.sh <baseUrl> <label> <large|bignote> [slow3gCapMs]` — runs everything above and writes `results/`.

Note: external Google Fonts hosts are blocked with CDP `Network.setBlockedURLs`
(never `context.route`, which disables Chromium's HTTP cache and would mask
the caching results). The baseline env serves canonical's prebuilt dist; the
fixed env serves the worktree's built dist. Local timings were taken on a
busy shared machine (load average 11–15 from other agents' Playwright runs),
so sub-100 ms differences are noise; wire bytes and CDP/network-emulated
numbers are deterministic. Each run used 3 repetitions (median in
`measure-http.mjs`).

## 1. HTTP wire bytes & compression (`measure-http.mjs`, `results/http-*.json`)

All responses decode back to the identity SHA-256 and JSON bodies parse for
every encoding (`decodeOk=true`, `jsonValid=true` in the JSON results).
Baseline serves identity for every `Accept-Encoding` (no `Content-Encoding`,
no `Vary`).

### large.db

| Endpoint | raw | baseline wire (gz/br/id) | fixed gzip | fixed br | br ratio | baseline → fixed br median ms |
|---|---:|---:|---:|---:|---:|---|
| `GET /` (index.html) | 2.2 KB | 2.2 KB | 0.8 KB | 0.7 KB | 3.2× | 0.8 → 2.0 ms |
| `GET /assets/index-*.js` | 86.8 KB | 86.8 KB | 24.3 KB | 22.6 KB | 3.8× | 1.0 → 5.7 ms |
| `GET /assets/react-*.js` | 162.6 KB | 162.6 KB | 53.1 KB | 50.0 KB | 3.3× | 0.8 → 9.6 ms |
| `GET /assets/lucide-*.js` | 27.3 KB | 27.3 KB | 5.7 KB | 5.3 KB | 5.2× | 0.6 → 2.6 ms |
| `GET /assets/editor-*.js` | 574.7 KB | 574.7 KB | 180.6 KB | 157.3 KB | 3.7× | 1.0 → 27.2 ms |
| `GET /assets/index-*.css` | 163.2 KB | 163.2 KB | 25.6 KB | 22.9 KB | 7.1× | 0.9 → 6.5 ms |
| `GET /api/entities` | 52,045.7 KB | 52,045.7 KB | 4,654.0 KB | 1,144.1 KB | **45.5×** | 353 → 799 ms |
| `GET /api/graph` | 51,973.6 KB | 51,973.6 KB | 4,811.8 KB | 1,288.5 KB | **40.3×** | 263 → 800 ms |
| `GET /api/entities/:hub` | 21,858.7 KB | 21,858.7 KB | 1,900.0 KB | 540.9 KB | **40.4×** | 118 → 289 ms |
| `GET /api/export` | 67,329.9 KB | 67,329.9 KB | 7,282.2 KB | 2,353.9 KB | **28.6×** | 387 → 1,333 ms |
| `GET /api/entities?q=lattice` | 3,839.7 KB | 3,839.7 KB | 124.5 KB | 57.0 KB | 67.4× | 41 → 53 ms |
| `GET /api/cards/due` | 32.7 KB | 32.7 KB | 7.2 KB | 6.7 KB | 4.9× | 3.4 → 4.8 ms |
| `GET /api/health` | 0.02 KB | 0.02 KB | identity | identity | 1× | 0.6 → 0.6 ms |

### bignote.db

| Endpoint | raw | baseline wire | fixed gzip | fixed br | br ratio |
|---|---:|---:|---:|---:|---:|
| `GET /api/entities` | 3,298.2 KB | 3,298.2 KB | 340.3 KB | 132.3 KB | 24.9× |
| `GET /api/entities/:huge-master-note` | 2,050.4 KB | 2,050.4 KB | 205.8 KB | 80.4 KB | 25.5× |
| `GET /api/entities/:id/versions` | 40,840.4 KB | 40,840.4 KB | 6,027.2 KB | 25.9 KB | **1,575×** |
| `GET /api/export` | 44,700.9 KB | 44,700.9 KB | 6,455.4 KB | 184.9 KB | **242×** |
| `GET /api/entities?q=lattice` | 897.0 KB | 897.0 KB | 99.9 KB | 41.4 KB | 21.7× |

### Header / behaviour checks (`results/http-fixed-*.json` → `checks`)

- Hashed assets: `Cache-Control: public, max-age=31536000, immutable`, `Content-Encoding: br` (or gzip/identity), `Vary: Accept-Encoding`, no `Content-Length`, chunked.
- `index.html`, `/sw.js`, `/manifest.webmanifest`, SPA fallback (`/notes` → index.html): `Cache-Control: no-cache`, compressed when ≥ 1 KB, `Vary: Accept-Encoding`.
- `If-None-Match` on asset and `/` → `304`, wire 0 bytes, no `Content-Encoding`.
- `HEAD` on asset → `200`, wire 0, no `Content-Encoding`.
- `Range: bytes=0-99` on asset → `206`, 100 bytes, `Content-Range: bytes 0-99/88858`, no `Content-Encoding`.
- `Accept-Encoding` negotiation: `identity`/`deflate`/missing → identity; `gzip` → gzip; `br`, `gzip, br`, `*` → br; `br;q=0.5, gzip;q=1` → gzip; `br;q=0, gzip` → gzip.
- `/uploads/*.jpeg` → untouched (`image/jpeg`, Content-Length, no `Content-Encoding`, no `Vary`); `GET /api/backups/workspace-*.db` (101 MB, `application/octet-stream`) → untouched; Anki TSV export → gzip; markdown export → br.
- Small bodies (`/api/health`, manifest 0.6 KB) stay identity but still carry `Vary: Accept-Encoding`.
- `test-compress.mjs`: all 19 edge cases pass (negotiation, 1 KB threshold, chunked unknown length above/below threshold, known Content-Length across writes, already-encoded, `no-transform`, image skipped without Vary, 204/304/HEAD, 301 body, existing Vary merged, 206 Range, 6.5 MB streamed round-trip, client abort mid-stream, direct `writeHead`, double-mounted middleware, 500 error body).

## 2. Browser before/after (`bench-browser.mjs`, `results/browser-*.json`)

### large.db (`/` = Workspace dashboard)

| Scenario | Metric | Baseline | Fixed | Factor |
|---|---|---:|---:|---:|
| Cold `/`, cache disabled, SW blocked | total wire bytes | 157,186.8 KB | 3,708.9 KB | **42.4×** |
| | JS wire | 879.2 KB | 245.9 KB | 3.6× |
| | CSS wire | 163.5 KB | 23.3 KB | 7.0× |
| | HTML wire | 2.5 KB | 1.1 KB | 2.3× |
| | API wire | 156,141.6 KB | 3,438.6 KB | **45.4×** |
| | requests | 22 | 22 | — |
| | FCP | 60 ms | 48 ms | ~ |
| | content ready | 2,092 ms | 2,189 ms | ~ (local CPU trade; see note) |
| Repeat visit, HTTP cache only (SW blocked) | total wire | 156,142.6 KB | 2.6 KB | **60,000×** |
| | asset wire / 304s / disk-cache hits | 2.3 KB / 8 / 0 | 0.0 KB / 0 / 8 | — |
| | server hits | 20 | 12 | — |
| | content ready | 3,480 ms | 1,016 ms | 3.4× |
| Repeat visit with SW | total wire | 156,142.5 KB | 2.4 KB | **65,000×** |
| | hashed assets served by SW | 0/8 | 8/8 | — |
| | cache entries (`caches`) | 2 (`v1`) | 23 (`v2`) | — |
| | content ready | 2,899 ms | 1,295 ms | 2.2× |
| Offline reload after one online visit | `#root` children | 0 | 2 | — |
| | failed `/assets/*` requests | 4 | 0 | — |
| | rendered shell | blank | sidebar + `Loading workspace…` | — |
| Slow 3G (150 ms, 200 kbps) `/` | load event | 18,115 ms | 4,462 ms | **4.1×** |
| | FCP | 18,140 ms | 4,492 ms | **4.0×** |
| | content ready (no "Loading") | never ≤ 75 s | 54,455 ms | > 75 s cap |
| | API bytes to content | (would need 159 MB ≈ 106 min) | 1,145 KB (other 2 `/api/entities` revalidate 304) | — |
| API round-trip via browser fetch | create/read/update/search/delete | 201/200/200/1 found/200, gone 404 | identical | — |

Why cold content is ~2.1–2.2 s on both: the dashboard fires `GET /api/entities`
three times on boot (mount + two `entity-changed` events), so fixed compresses
3 × 53 MB while baseline serializes 3 × 53 MB. On a real network the 45× byte
reduction dominates (see Slow 3G); locally the server CPU adds ~0.1 s. Deduping
those 3 calls is a separate follow-up win outside this change.

### bignote.db

| Scenario | Metric | Baseline | Fixed | Factor |
|---|---|---:|---:|---:|
| Cold `/`, cache disabled, SW blocked | total wire | 10,943.8 KB | 671.7 KB | **16.3×** |
| | API wire | 9,898.6 KB | 401.4 KB | 24.7× |
| | JS / CSS / HTML wire | 879.2 / 163.5 / 2.5 KB | 245.9 / 23.3 / 1.1 KB | 3.6× / 7.0× / 2.3× |
| | FCP / content ready | 60 / 242 ms | 80 / 350 ms | ~ |
| Repeat visit, HTTP cache only | total wire | 4.2 KB | 2.4 KB | 1.8× |
| | asset wire / 304s / disk-cache hits | 1.7 KB / 6 / 0 | 0.0 KB / 0 / 6 | — |
| Repeat visit with SW | total wire | 3.9 KB | 2.2 KB | 1.8× |
| | hashed assets served by SW | 0/6 | 6/6 | — |
| Offline reload after one online visit | `#root` children / failed assets | 0 / 4 | 2 / 0 | — |
| Slow 3G `/` | load event | 18,116 ms | 4,460 ms | **4.1×** |
| | FCP | 18,144 ms | 4,488 ms | **4.0×** |
| | content ready | never ≤ 75 s | 11,549 ms | > 6.5× (vs 75 s cap; baseline needs ≈ 6.7 min for 3 × 3.37 MB) |
| | API bytes to content | 0 KB (bodies still pending) | 132.7 KB + two 304s | — |
| API round-trip via browser fetch | all steps + cleanup | ok | ok | — |

Note: fixed Slow 3G `/` runs here have the service worker blocked (to isolate
the first-load network waterfall); the SW install precache happens after
`window.load` and caches the remaining lazy chunks in the background.

## 3. Event-loop stall

### Middleware-only (`event-loop-compress.mjs`, 12.7 MB pre-built buffer, 3 runs)

| Encoding | wire | ratio | TTFB | total | max event-loop lag (5 ms timer) |
|---|---:|---:|---:|---:|---:|
| identity | 12,746,671 B | 1× | 7.4–7.8 ms | 14.8–15.8 ms | 0.3–0.6 ms |
| gzip L6 | 546,138 B | 23.3× | 3.4–3.6 ms | 39.1–41.6 ms | 0.2–0.4 ms |
| br q9 | 157,097 B | 81.1× | 49.1–51.6 ms | 75.8–79.3 ms | 0.7–1.3 ms |

zlib runs in the libuv threadpool: compression adds ~1 ms of event-loop lag at
most; first brotli bytes need ~50 ms of encoder warm-up on 12.7 MB.

### Real `GET /api/entities` on large.db (`probe-event-loop.mjs`, `/api/health` every 25 ms)

| Env / encoding | body wire | request time | health p50 | health p95 | health max |
|---|---:|---:|---:|---:|---:|
| baseline, identity (also br/gzip requests get this) | 52,045.7 KB | 363–432 ms | 165–170 ms | 328–352 ms | 342–352 ms |
| fixed, identity | 52,045.7 KB | 820 ms | 396 ms | 742 ms | 769 ms |
| fixed, br | 1,144.1 KB | 735 ms | 1.5 ms | 302 ms | 327 ms |
| fixed, gzip | 4,654.0 KB | 1,265 ms | 1.6 ms | 313 ms | 366 ms |

The stall on this endpoint is pre-existing: Express `res.json` serializes and
ETags 53 MB synchronously. With brotli the blocking window is ~0.3 s (vs
~0.35 s baseline); the rest of the transfer streams without blocking health
checks (p50 1.5 ms).

### huge.db memory spot-check (3 concurrent `GET /api/entities`, 160,975,374 B raw)

| Env / encoding | RSS before → after burst | TTFB (3 concurrent) | total | wire per response |
|---|---|---:|---:|---:|
| baseline identity | 232 MB → 1,272 MB | 1.26 / 2.53 / 3.68 s | 3.75 s | 161.0 MB |
| fixed br q9 | 235 MB → 1,355 MB | 2.58 / 3.80 / 3.92 s | 5.59 s | 4.53 MB (**35.6×**) |
| fixed gzip L6 | (same env) | 2.50 / 3.66 / 3.66 s | 6.00 s | 14.54 MB (11.1×) |

Single request: baseline TTFB 1.20 s / total 1.25 s; fixed br TTFB 1.36 s /
total 3.10 s. Peak RSS increase from brotli itself is ~85 MB over baseline for
three simultaneous 161 MB streams (the 1.2–1.3 GB spike is pre-existing
JSON/Buffer serialization).

## 4. Compatibility

- Browser fetch/`<script type=module>`/CSS/`index.html` decoded correctly in
  Chromium/Playwright for both `br` and `gzip`; no error console logs.
- `service worker` registers on production build only (as before); dev/E2E
  unaffected.
- No new npm dependencies (`zlib` built-in).
