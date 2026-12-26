// 10WH picker-endpoint API benchmark.
// Spawns the backend for an env copy on --port, measures GET /api/entities
// (baseline full list) vs GET /api/entities/picker (fixed lightweight list):
// payload bytes, TTFB, total latency, and backend event-loop stall (a
// concurrent /api/health ping fired while the list query is running).
//
// Usage:
//   node bench-10wh/api-bench.mjs --env fix-picker-base-small --label before-small \
//     --port 3986 --runs 5 --out bench-10wh/results/api-before-small.json
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WH =
  process.env.WH ||
  "/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh";
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i].startsWith("--")) {
    const k = process.argv[i].replace(/^--/, "");
    const next = process.argv[i + 1];
    if (next === undefined || next.startsWith("--")) args[k] = true;
    else {
      args[k] = next;
      i++;
    }
  }
}
const ENV = args.env;
const LABEL = args.label || ENV;
const PORT = Number(args.port || 3986);
const RUNS = Number(args.runs || 5);
const OUT = args.out || path.join(__dirname, "results", `api-${LABEL}.json`);
if (!ENV) {
  console.error("--env <envName> required");
  process.exit(1);
}

const backendDir = path.join(WH, "envs", ENV, "backend");
const base = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(process.execPath, ["server.js"], {
  cwd: backendDir,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});
let srvOut = "";
child.stdout.on("data", (d) => (srvOut += d));
child.stderr.on("data", (d) => (srvOut += d));
let childExited = false;
child.on("exit", () => (childExited = true));

async function waitHealth(timeout = 90000) {
  const t0 = performance.now();
  for (;;) {
    if (childExited) throw new Error("server exited: " + srvOut);
    try {
      const r = await fetch(base + "/api/health");
      if (r.ok) return performance.now() - t0;
    } catch {}
    if (performance.now() - t0 > timeout)
      throw new Error("server did not start: " + srvOut);
    await sleep(25);
  }
}

async function hit(urlPath) {
  const t0 = performance.now();
  const res = await fetch(base + urlPath);
  const ttfb = performance.now() - t0;
  const buf = Buffer.from(await res.arrayBuffer());
  const total = performance.now() - t0;
  return {
    status: res.status,
    bytes: buf.length,
    ttfb: +ttfb.toFixed(1),
    total: +total.toFixed(1),
  };
}

// Start the main request, then probe /api/health 25ms later while the list
// query/serialization blocks the single JS thread. The health latency above
// an idle baseline (~1ms) is the event-loop stall.
async function hitWithStall(urlPath) {
  const healthP = (async () => {
    await sleep(25);
    const h0 = performance.now();
    const r = await fetch(base + "/api/health");
    await r.arrayBuffer();
    return +(performance.now() - h0).toFixed(1);
  })();
  const main = await hit(urlPath);
  const healthMs = await healthP;
  return { ...main, healthMs };
}

function median(nums) {
  const a = [...nums].sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
function summarize(rows) {
  const med = (k) => +median(rows.map((r) => r[k])).toFixed(1);
  return {
    runs: rows.length,
    status: rows[0]?.status,
    bytes: rows[0]?.bytes,
    ttfbMs: med("ttfb"),
    totalMs: med("total"),
    healthStallMs: med("healthMs"),
    raw: rows,
  };
}

const results = { label: LABEL, env: ENV, port: PORT, runs: RUNS };
try {
  results.startupMs = +(await waitHealth()).toFixed(0);
  const idle = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    const r = await fetch(base + "/api/health");
    await r.arrayBuffer();
    idle.push(performance.now() - t0);
  }
  results.idleHealthMs = +median(idle).toFixed(2);

  for (const p of ["/api/entities", "/api/entities/picker"]) {
    // One warm-up (primes sqlite page cache) then measured runs.
    await hit(p);
    const rows = [];
    for (let i = 0; i < RUNS; i++) rows.push(await hitWithStall(p));
    results[p] = summarize(rows);
    console.log(
      `${LABEL} ${p}: status=${results[p].status} bytes=${results[p].bytes} ttfb=${results[p].ttfbMs}ms total=${results[p].totalMs}ms stall=${results[p].healthStallMs}ms`,
    );
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log("wrote", OUT);
} finally {
  try {
    child.kill("SIGTERM");
  } catch {}
  await sleep(200);
  try {
    if (!childExited) child.kill("SIGKILL");
  } catch {}
}
