// 10WH benchmark for GET /api/uploads/check (same script before & after).
// usage: node bench-uploads.mjs <port> [runs] [label]
// Measures endpoint latency (median), response bytes, and event-loop stall
// (max /api/health RTT while the check request is in flight).
const PORT = Number(process.argv[2] || 3990);
const RUNS = Number(process.argv[3] || 15);
const LABEL = process.argv[4] || "";
const base = `http://localhost:${PORT}`;

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

let probing = false;
let maxHealth = 0;
const probeLoop = (async () => {
  while (!probing) await new Promise((r) => setTimeout(r, 1));
  while (probing) {
    const t0 = performance.now();
    try {
      const r = await fetch(base + "/api/health", { cache: "no-store" });
      await r.arrayBuffer();
    } catch {}
    const d = performance.now() - t0;
    if (d > maxHealth) maxHealth = d;
    await new Promise((r) => setTimeout(r, 2));
  }
})();

async function once() {
  maxHealth = 0;
  probing = true;
  await new Promise((r) => setTimeout(r, 2));
  const t0 = performance.now();
  const res = await fetch(base + "/api/uploads/check", { cache: "no-store" });
  const ttfb = performance.now() - t0;
  const buf = Buffer.from(await res.arrayBuffer());
  const total = performance.now() - t0;
  // let any health probe queued behind the synchronous scan finish
  await new Promise((r) => setTimeout(r, 40));
  probing = false;
  return {
    status: res.status,
    ttfb: +ttfb.toFixed(2),
    total: +total.toFixed(2),
    stall: +maxHealth.toFixed(1),
    bytes: buf.byteLength,
    body: buf.toString("utf8").slice(0, 200),
  };
}

await fetch(base + "/api/health");
// warmup
await once();
await once();
const runs = [];
for (let i = 0; i < RUNS; i++) runs.push(await once());
probing = false;
await probeLoop;
const out = {
  label: LABEL,
  port: PORT,
  runs: RUNS,
  medianMs: +median(runs.map((r) => r.total)).toFixed(2),
  medianTtfbMs: +median(runs.map((r) => r.ttfb)).toFixed(2),
  medianStallMs: +median(runs.map((r) => r.stall)).toFixed(1),
  maxStallMs: Math.max(...runs.map((r) => r.stall)),
  bytes: runs[0].bytes,
  status: runs[0].status,
  body: runs[0].body,
};
console.log(JSON.stringify(out, null, 2));
