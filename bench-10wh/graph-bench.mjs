// Reproducible GET /api/graph benchmark.
// usage: node bench-10wh/graph-bench.mjs --env <envDir> --port 3961 --label after --tag exam [--runs 7] [--out file.json]
// Spawns the backend from <envDir>/backend on --port, measures TTFB/bytes/JSON parse for
// /api/graph and /api/graph?tag=, concurrent /api/health stall, and the SQL vs JSON split
// directly against <envDir>/backend/workspace.db (read-only), then kills the server.
import { spawn } from "child_process";
import { createRequire } from "module";
import fs from "fs";
import path from "path";

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
};
const ENV_DIR = arg("--env");
const PORT = Number(arg("--port", "3961"));
const LABEL = arg("--label", "after");
const TAG = arg("--tag", "work");
const RUNS = Number(arg("--runs", "7"));
const OUT = arg("--out", "");
if (!ENV_DIR) throw new Error("--env <envDir> required");
const backendDir = path.join(ENV_DIR, "backend");
const dbPath = path.join(backendDir, "workspace.db");

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (n, d = 2) => +Number(n).toFixed(d);
const mb = (b) => round(b / 1e6, 2);

// ---------- SQL / JSON split (pure DB, no server) ----------
const Database = createRequire(path.join(backendDir, "package.json"))(
  "better-sqlite3",
);
const db = new Database(dbPath, { readonly: true, fileMustExist: true });
const FILTER =
  "e.deleted_at IS NULL AND e.type IN ('note', 'task') AND e.title NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'";
const OLDPROPS =
  "(SELECT json_group_object(key, value) FROM entity_props p WHERE p.entity_id = e.id) AS props";
const NODES = "SELECT e.id, e.title, e.type, e.status, e.tags FROM entities e WHERE ";

function split(label, sql, params, parseProps) {
  const stmt = db.prepare(sql);
  const sqlMs = [];
  const jsonMs = [];
  let bytes = 0;
  let count = 0;
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    const rows = stmt.all(...params);
    sqlMs.push(performance.now() - t0);
    const t1 = performance.now();
    if (parseProps) {
      for (const e of rows) {
        try {
          e.props = e.props ? JSON.parse(e.props) : {};
        } catch {
          e.props = {};
        }
      }
    }
    const ids = new Set(rows.map((e) => e.id));
    const links = allLinks.filter(
      (l) => ids.has(l.source_id) && ids.has(l.target_id),
    );
    const body = JSON.stringify({ nodes: rows, edges: links });
    jsonMs.push(performance.now() - t1);
    bytes = Buffer.byteLength(body);
    count = rows.length;
  }
  return {
    label,
    nodes: count,
    sqlMedianMs: round(median(sqlMs)),
    jsonStringifyMedianMs: round(median(jsonMs)),
    bytes,
    mb: mb(bytes),
  };
}
const allLinks = db.prepare("SELECT source_id, target_id FROM entity_links").all();
const sqlSplit = [
  split(
    "old e.* + props (all)",
    `SELECT e.*, ${OLDPROPS} FROM entities e WHERE ${FILTER}`,
    [],
    true,
  ),
  split(
    "projected (all)",
    `${NODES}${FILTER}`,
    [],
    false,
  ),
  split(
    "old e.* + props (?tag)",
    `SELECT e.*, ${OLDPROPS} FROM entities e WHERE ${FILTER} AND e.tags LIKE ?`,
    [`%"${TAG}"%`],
    true,
  ),
  split(
    "projected (?tag)",
    `${NODES}${FILTER} AND e.tags LIKE ?`,
    [`%"${TAG}"%`],
    false,
  ),
];
db.close();

// ---------- HTTP benchmark ----------
const child = spawn(process.execPath, ["server.js"], {
  cwd: backendDir,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});
let srvOut = "";
child.stdout.on("data", (d) => (srvOut += d));
child.stderr.on("data", (d) => (srvOut += d));
const base = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tStart = performance.now();
for (;;) {
  try {
    const r = await fetch(base + "/api/health");
    if (r.ok) break;
  } catch {}
  if (performance.now() - tStart > 60000)
    throw new Error("server did not start: " + srvOut);
  await sleep(10);
}
const startupMs = performance.now() - tStart;

async function hit(url, timeout = 180000) {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), timeout);
  const t0 = performance.now();
  try {
    const res = await fetch(base + url, { signal: ctrl.signal });
    const ttfb = performance.now() - t0;
    const buf = Buffer.from(await res.arrayBuffer());
    const total = performance.now() - t0;
    return { status: res.status, ttfb, total, bytes: buf.length, buf };
  } finally {
    clearTimeout(to);
  }
}

async function benchEndpoint(name, url) {
  // warm-up discarded
  const first = await hit(url);
  if (first.status !== 200) throw new Error(`${name}: HTTP ${first.status}`);
  const keys = Object.keys(JSON.parse(first.buf.toString()).nodes[0] || {});
  const ttfb = [];
  const total = [];
  let bytes = 0;
  let shape = null;
  for (let i = 0; i < RUNS; i++) {
    const r = await hit(url);
    ttfb.push(r.ttfb);
    total.push(r.total);
    bytes = r.bytes;
    if (i === 0) {
      const parsed = JSON.parse(r.buf.toString());
      shape = {
        nodes: parsed.nodes.length,
        edges: parsed.edges.length,
        nodeKeys: keys,
        hasContent: parsed.nodes.some((n) => "content" in n),
        hasSearchText: parsed.nodes.some((n) => "search_text" in n),
        hasProps: parsed.nodes.some((n) => "props" in n),
      };
    }
  }
  return {
    name,
    url,
    runs: RUNS,
    ttfbMedianMs: round(median(ttfb), 1),
    ttfbMinMs: round(Math.min(...ttfb), 1),
    ttfbMaxMs: round(Math.max(...ttfb), 1),
    totalMedianMs: round(median(total), 1),
    bytes,
    mb: mb(bytes),
    ...shape,
  };
}

async function stallOnce(url) {
  const job = hit(url);
  await sleep(25);
  const probes = [];
  let done = false;
  job.then(
    () => (done = true),
    () => (done = true),
  );
  while (!done) {
    const t0 = performance.now();
    try {
      const r = await fetch(base + "/api/health");
      await r.arrayBuffer();
    } catch {}
    probes.push(performance.now() - t0);
    if (!done) await sleep(20);
  }
  await job;
  return {
    maxHealthProbeMs: round(Math.max(0, ...probes), 1),
    probes: probes.length,
    over100ms: probes.filter((p) => p > 100).length,
    over500ms: probes.filter((p) => p > 500).length,
  };
}

const graph = await benchEndpoint("GET /api/graph", "/api/graph");
const graphTag = await benchEndpoint(
  `GET /api/graph?tag=${TAG}`,
  `/api/graph?tag=${encodeURIComponent(TAG)}`,
);

const stallRuns = [];
for (let i = 0; i < 3; i++) stallRuns.push(await stallOnce("/api/graph"));
const healthDuring = {
  runs: 3,
  medianMaxMs: round(median(stallRuns.map((s) => s.maxHealthProbeMs)), 1),
  worstMaxMs: round(Math.max(...stallRuns.map((s) => s.maxHealthProbeMs)), 1),
  over100ms: stallRuns.map((s) => s.over100ms),
  over500ms: stallRuns.map((s) => s.over500ms),
};

child.kill("SIGTERM");
await new Promise((r) => child.once("exit", r));

const result = {
  label: LABEL,
  env: ENV_DIR,
  dataset: path.basename(dbPath),
  tag: TAG,
  startupMs: round(startupMs, 0),
  endpoints: [graph, graphTag],
  healthDuringGraph: healthDuring,
  sqlSplit,
};
if (OUT) fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
