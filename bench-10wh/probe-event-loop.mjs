// Event-loop responsiveness probe: while one large response is transferred,
// hammer /api/health in parallel and report latency distribution.
// Usage: node bench-10wh/probe-event-loop.mjs <baseUrl> <path> <encoding> [label]
import http from "node:http";
import zlib from "node:zlib";

const BASE = new URL(process.argv[2] || "http://localhost:3966");
const TARGET = process.argv[3] || "/api/entities";
const ENC = process.argv[4] || "br";
const LABEL = process.argv[5] || `${ENC}`;

function get(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const r = http.request(
      { hostname: BASE.hostname, port: BASE.port, path, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const body = Buffer.concat(chunks);
          let decoded = body;
          try {
            if (res.headers["content-encoding"] === "gzip") decoded = zlib.gunzipSync(body);
            else if (res.headers["content-encoding"] === "br") decoded = zlib.brotliDecompressSync(body);
          } catch {}
          resolve({
            status: res.statusCode,
            headers: res.headers,
            wire: body.length,
            decodedLen: decoded.length,
            ms: performance.now() - t0,
          });
        });
      },
    );
    r.on("error", reject);
    r.end();
  });
}

const lat = [];
let done = false;
let big = null;
const t0 = performance.now();
const bigP = get(TARGET, { "Accept-Encoding": ENC }).then((r) => {
  done = true;
  big = r;
  return r;
});
const probes = [];
while (!done) {
  const p = get("/api/health", { "Accept-Encoding": "identity" }).then((r) => {
    lat.push(r.ms);
    probes.push({ at: Math.round(performance.now() - t0), ms: +r.ms.toFixed(1) });
  });
  await new Promise((r) => setTimeout(r, 25));
  if (performance.now() - t0 > 30000) break;
}
await bigP;
await Promise.allSettled([]);
const sorted = [...lat].sort((a, b) => a - b);
const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
const out = {
  label: LABEL,
  target: TARGET,
  encoding: ENC,
  status: big.status,
  wire: big.wire,
  decodedLen: big.decodedLen,
  ce: big.headers["content-encoding"] || "",
  bigMs: +big.ms.toFixed(1),
  probes: lat.length,
  probeP50: +pct(0.5).toFixed(1),
  probeP95: +pct(0.95).toFixed(1),
  probeMax: +(sorted[sorted.length - 1] ?? 0).toFixed(1),
  slowestProbes: probes.sort((a, b) => b.ms - a.ms).slice(0, 3),
};
console.log(JSON.stringify(out));
