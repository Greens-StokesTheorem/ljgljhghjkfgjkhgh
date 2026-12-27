// 10WH export benchmark — works against both baseline and fixed backends.
// usage: node bench-10wh/export-bench.mjs <baseUrl> <serverPid> [runs=3] [concurrent=3] [outFile]
// Measures GET /api/export: TTFB, total, payload bytes, max /api/health stall
// during the request (event-loop block), server RSS before/after, JSON shape,
// and a concurrent burst (N parallel exports) for coalescing/memory checks.
import fs from "fs";
import http from "node:http";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileP = promisify(execFile);

const base = process.argv[2] || "http://localhost:3992";
const pid = Number(process.argv[3]);
const RUNS = Number(process.argv[4] || 3);
const CONCURRENT = Number(process.argv[5] || 3);
const outFile = process.argv[6] || "";

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (n, d = 1) => +Number(n).toFixed(d);
// Async so sampling ps never blocks the bench event loop (which would show up
// as fake latency in the /api/health stall probe).
const rssMB = async () => {
  try {
    const { stdout } = await execFileP("ps", ["-o", "rss=", "-p", String(pid)]);
    return Math.round(Number(String(stdout).trim()) / 1024);
  } catch {
    return -1;
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startRssSampler() {
  let stop = false;
  let peak = await rssMB();
  const loop = (async () => {
    while (!stop) {
      const v = await rssMB();
      if (v > peak) peak = v;
      await sleep(25);
    }
  })();
  return async () => {
    stop = true;
    await loop;
    return peak;
  };
}

// Raw http GET with a fresh connection per request (undici's fetch serializes
// same-origin requests, which would hide server-side concurrency/coalescing).
function rawGetExport() {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const req = http.request(
      { host: u.hostname, port: u.port, path: "/api/export", agent: false },
      (res) => {
        const ttfb = performance.now() - t0;
        let bytes = 0;
        res.on("data", (c) => (bytes += c.length));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            ttfb: round(ttfb),
            total: round(performance.now() - t0),
            bytes,
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function startStallProbe() {
  let stop = false;
  let max = 0;
  let n = 0;
  let sum = 0;
  const loop = (async () => {
    while (!stop) {
      const t0 = performance.now();
      try {
        const r = await fetch(base + "/api/health", { cache: "no-store" });
        await r.arrayBuffer();
      } catch {}
      const d = performance.now() - t0;
      if (d > max) max = d;
      n++;
      sum += d;
      await sleep(15);
    }
  })();
  return async () => {
    stop = true;
    await loop;
    return { maxHealthMs: round(max), probes: n, avg: round(sum / Math.max(1, n)) };
  };
}

async function fetchExport() {
  const stopRss = await startRssSampler();
  const rssBefore = await rssMB();
  const probe = startStallProbe();
  const t0 = performance.now();
  const res = await fetch(base + "/api/export");
  const ttfb = performance.now() - t0;
  let bytes = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
  }
  const total = performance.now() - t0;
  const stall = await probe();
  const rssPeak = await stopRss();
  const rssAfter = await rssMB();
  return {
    status: res.status,
    contentType: res.headers.get("content-type"),
    contentDisposition: res.headers.get("content-disposition"),
    encoded: res.headers.get("content-encoding"),
    ttfb: round(ttfb),
    total: round(total),
    bytes,
    mb: round(bytes / 1048576, 2),
    stall: stall.maxHealthMs,
    probes: stall.probes,
    healthAvg: stall.avg,
    rssBefore,
    rssPeak,
    rssAfter,
  };
}

const result = { base, pid, runs: RUNS, concurrent: CONCURRENT, node: process.version };

if ((await fetch(base + "/api/health")).ok === false) throw new Error("server unhealthy");

// Warmup run (discarded) + measured runs.
const warmup = await fetchExport();
const runs = [];
for (let i = 0; i < RUNS; i++) runs.push(await fetchExport());
const mb = (k) => median(runs.map((r) => r[k]));
result.single = {
  warmup: { ttfb: warmup.ttfb, total: warmup.total, stall: warmup.stall },
  runs,
  medianTtfb: round(mb("ttfb")),
  medianTotal: round(mb("total")),
  medianMb: round(mb("mb"), 2),
  bytes: runs[0].bytes,
  maxStall: Math.max(...runs.map((r) => r.stall)),
  medianStall: round(mb("stall")),
  rssBefore: runs[0].rssBefore,
  rssPeak: Math.max(...runs.map((r) => r.rssPeak)),
  rssAfter: runs[runs.length - 1].rssAfter,
  contentType: runs[0].contentType,
  contentDisposition: runs[0].contentDisposition,
  encoded: runs[0].encoded,
};

// Shape / parse check (single fresh GET).
{
  const probe = startStallProbe();
  const res = await fetch(base + "/api/export");
  const buf = Buffer.from(await res.arrayBuffer());
  const stall = await probe();
  let parsed = null;
  let parseErr = null;
  try {
    parsed = JSON.parse(buf.toString("utf8"));
  } catch (e) {
    parseErr = e.message;
  }
  result.shape = {
    status: res.status,
    bytes: buf.byteLength,
    parseOk: !!parsed,
    parseErr,
    stall: stall.maxHealthMs,
  };
  if (parsed) {
    result.shape.topLevelKeys = Object.keys(parsed);
    result.shape.entityCount = Array.isArray(parsed.entities)
      ? parsed.entities.length
      : null;
    result.shape.entitiesWithSearchTextKey = parsed.entities.filter((e) =>
      Object.prototype.hasOwnProperty.call(e, "search_text"),
    ).length;
    result.shape.entityKeys = parsed.entities[0]
      ? Object.keys(parsed.entities[0])
      : [];
    result.shape.tables = Object.fromEntries(
      Object.entries(parsed).map(([k, v]) => [
        k,
        Array.isArray(v)
          ? v.length
          : v && typeof v === "object"
            ? Object.keys(v).length
            : typeof v,
      ]),
    );
  }
  parsed = null;
  await sleep(300);
}

// Concurrent burst: N parallel GET /api/export + health probe.
if (CONCURRENT > 0) {
  const stopRss = await startRssSampler();
  const rssBefore = await rssMB();
  const probe = startStallProbe();
  const t0 = performance.now();
  const results = await Promise.all(
    Array.from({ length: CONCURRENT }, () => rawGetExport()),
  );
  const wallMs = performance.now() - t0;
  const stall = await probe();
  const rssPeak = await stopRss();
  const rssAfter = await rssMB();
  await sleep(1000);
  result.concurrentBurst = {
    n: CONCURRENT,
    wallMs: round(wallMs),
    maxStall: stall.maxHealthMs,
    rssBefore,
    rssPeak,
    rssAfter,
    rssIdle1s: await rssMB(),
    responses: results.map((r) => ({
      status: r.status,
      ttfb: r.ttfb,
      total: r.total,
      bytes: r.bytes,
    })),
  };
}

console.log(JSON.stringify(result, null, 2));
if (outFile) fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
