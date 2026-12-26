// Prints the before/after comparison tables from bench-10wh/results/*.json.
// usage: node bench-10wh/summarize.mjs
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "results");
const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
const mb = (n) => +(n / 1048576).toFixed(2);
const pct = (b, a) => (b && a ? +(b / a).toFixed(1) : null);
const ratio = (b, a) => (b && a ? +(b / a).toFixed(2) : null);

console.log("== API (median of 5) ==");
for (const ds of ["large", "huge"]) {
  const b = read(`before-${ds}-api.json`);
  const a = read(`after-${ds}-api.json`);
  console.log(`\n[${ds}] startupMs before=${b.startupMs} after=${a.startupMs} (one-time v19 backfill in after)`);
  for (let i = 0; i < b.results.length; i++) {
    const br = b.results[i];
    const ar = a.results[i];
    console.log(
      `${br.name.padEnd(36)} | bytes ${String(br.bytes).padStart(10)} → ${String(ar.bytes).padStart(9)} (${ratio(br.bytes, ar.bytes)}×) | gzip ${String(br.gzipBytes).padStart(9)} → ${String(ar.gzipBytes).padStart(8)} (${ratio(br.gzipBytes, ar.gzipBytes)}×) | ttfb ${String(br.ttfbMedian).padStart(7)} → ${String(ar.ttfbMedian).padStart(6)} ms (${ratio(br.ttfbMedian, ar.ttfbMedian)}×) | total ${String(br.totalMedian).padStart(7)} → ${String(ar.totalMedian).padStart(6)} ms (${ratio(br.totalMedian, ar.totalMedian)}×) | healthDuring ${br.healthDuringMs} → ${ar.healthDuringMs} ms`,
    );
  }
}

console.log("\n== Browser (Playwright, fresh context, external fonts blocked) ==");
const scenarios = [
  ["cold", "large", "normal"],
  ["cpu4", "large", "4× CPU throttle"],
  ["net", "large", "10 Mbps / 150ms RTT"],
  ["cold", "huge", "normal (huge workspace)"],
];
for (const [sc, ds, label] of scenarios) {
  const b = read(`before-${ds}-${sc}.json`);
  const a = read(`after-${ds}-${sc}.json`);
  for (let i = 0; i < 2; i++) {
    const br = b.results[i];
    const ar = a.results[i];
    console.log(
      `[${ds}/${label}] ${br.route.padEnd(6)} | total ${br.totalMB} → ${ar.totalMB} MiB (${ratio(br.totalBytes, ar.totalBytes)}×) | api ${br.apiMB} → ${ar.apiMB} MiB | req ${br.requests} → ${ar.requests} | content ${br.contentMs} → ${ar.contentMs} ms (${ratio(br.contentMs, ar.contentMs)}×) | heap ${br.metrics.jsHeapMB} → ${ar.metrics.jsHeapMB} MB | task ${br.metrics.taskSec} → ${ar.metrics.taskSec}s`,
    );
  }
}
for (const ds of ["large"]) {
  const b = read(`before-${ds}-fanout.json`).results[0];
  const a = read(`after-${ds}-fanout.json`).results[0];
  console.log(
    `[${ds}/save fan-out] | total ${b.totalMB} → ${a.totalMB} MiB (${ratio(b.totalBytes, a.totalBytes)}×) | GET /api/entities maxMs ${b.top["GET /api/entities"]?.ms} → ${a.top["GET /api/entities"]?.ms} | saved ${b.savedMs} → ${a.savedMs} ms | health req maxMs ${b.top["GET /api/health"]?.ms} → ${a.top["GET /api/health"]?.ms}`,
  );
}
