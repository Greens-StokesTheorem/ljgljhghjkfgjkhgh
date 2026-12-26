// 10WH list-projection API benchmark.
// usage: node api-bench.mjs <envDir> <port> <outJson> [--runs 5]
// Spawns <envDir>/backend/server.js on <port>, measures GET /api/entities
// variants (median of N runs: TTFB, total, raw bytes, gzip bytes, event-loop
// stall via /api/health probe), then kills the server.
import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import zlib from "zlib";
import { createRequire } from "module";

const [envDir, portArg, outJson] = process.argv.slice(2);
const rest = process.argv.slice(5);
const RUNS = Number(rest.includes("--runs") ? rest[rest.indexOf("--runs") + 1] : 5);
const PORT = Number(portArg || 3965);
const backendDir = path.join(envDir, "backend");
const dbPath = path.join(backendDir, "workspace.db");

const Database = createRequire(path.join(backendDir, "package.json"))("better-sqlite3");
const db = new Database(dbPath, { readonly: true, fileMustExist: true });
const q1 = (sql, ...p) => db.prepare(sql).get(...p);

const hubRow = q1(
  "SELECT target_id id, COUNT(*) c FROM entity_links GROUP BY target_id ORDER BY c DESC LIMIT 1",
);
const longNote = q1(
  "SELECT id, title, length(content) len FROM entities WHERE type='note' AND title NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' ORDER BY length(content) DESC LIMIT 1",
);
const tagRow = q1(
  "SELECT tags, COUNT(*) c FROM entities WHERE tags != '[]' AND tags IS NOT NULL GROUP BY tags ORDER BY c DESC LIMIT 1",
);
const tag = tagRow ? JSON.parse(tagRow.tags)[0] : "work";
const ftSearchTerm = (() => {
  const t = longNote.title.split(/\s+/).find((w) => /^[a-zA-Z]{4,}$/.test(w)) || "note";
  return t.toLowerCase();
})();
const totalEntities = q1("SELECT COUNT(*) c FROM entities").c;
const totalBytes = q1("SELECT SUM(length(content)) s FROM entities").s;
// a short, ordinary note for the save fan-out test
const smallNote = q1(
  "SELECT id, title, length(content) len FROM entities WHERE type='note' AND deleted_at IS NULL AND title NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND length(content) BETWEEN 100 AND 800 AND title NOT LIKE '%Master%' ORDER BY updated_at DESC LIMIT 1",
);
db.close();

const child = spawn(process.execPath, ["server.js"], {
  cwd: backendDir,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});
let srvOut = "";
child.stdout.on("data", (d) => (srvOut += d));
child.stderr.on("data", (d) => (srvOut += d));
const base = `http://localhost:${PORT}`;
const tStart = performance.now();
for (;;) {
  try {
    const r = await fetch(base + "/api/health");
    if (r.ok) break;
  } catch {}
  if (performance.now() - tStart > 180000) throw new Error("server did not start: " + srvOut);
  await new Promise((r) => setTimeout(r, 20));
}
const startupMs = performance.now() - tStart;

async function hit(url, timeout = 300000) {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), timeout);
  const t0 = performance.now();
  try {
    const res = await fetch(base + url, { signal: ctrl.signal });
    const ttfb = performance.now() - t0;
    const buf = Buffer.from(await res.arrayBuffer());
    const total = performance.now() - t0;
    return { status: res.status, ttfb, total, bytes: buf.byteLength, buf };
  } finally {
    clearTimeout(to);
  }
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

async function bench(name, url, runs = RUNS) {
  let warm;
  try {
    warm = await hit(url);
  } catch (e) {
    return { name, url, error: e.message };
  }
  if (warm.status !== 200) return { name, url, status: warm.status, error: `HTTP ${warm.status}` };
  const ttfb = [];
  const total = [];
  let bytes = 0;
  let gzipBytes = 0;
  let sample = null;
  for (let i = 0; i < runs; i++) {
    const x = await hit(url);
    ttfb.push(x.ttfb);
    total.push(x.total);
    bytes = x.bytes;
    sample = x.buf;
    if (i === 0) {
      try {
        gzipBytes = zlib.gzipSync(x.buf, { level: 6 }).length;
      } catch {}
    }
  }
  // Event-loop stall: fire the request, wait 40ms, time a /api/health probe.
  const p = hit(url).catch(() => null);
  await new Promise((r) => setTimeout(r, 40));
  const h0 = performance.now();
  let healthDuringMs = -1;
  try {
    const hr = await fetch(base + "/api/health", { signal: AbortSignal.timeout(120000) });
    await hr.text();
    healthDuringMs = +(performance.now() - h0).toFixed(1);
  } catch {}
  if (p) await p;
  let shape = null;
  try {
    const parsed = JSON.parse(sample.toString("utf8"));
    if (Array.isArray(parsed)) {
      shape = {
        rows: parsed.length,
        hasContent: Object.prototype.hasOwnProperty.call(parsed[0] || {}, "content"),
        hasSearchText: Object.prototype.hasOwnProperty.call(parsed[0] || {}, "search_text"),
        hasExcerpt: Object.prototype.hasOwnProperty.call(parsed[0] || {}, "excerpt"),
        hasFirstImage: Object.prototype.hasOwnProperty.call(parsed[0] || {}, "first_image"),
      };
    }
  } catch {}
  const rec = {
    name,
    url,
    status: warm.status,
    ttfbMedian: +median(ttfb).toFixed(1),
    totalMedian: +median(total).toFixed(1),
    ttfbMin: +Math.min(...ttfb).toFixed(1),
    ttfbMax: +Math.max(...ttfb).toFixed(1),
    bytes,
    gzipBytes,
    healthDuringMs,
    runs,
    shape,
  };
  console.error(
    `${name.padEnd(40)} ttfb=${String(rec.ttfbMedian).padStart(7)}ms total=${String(rec.totalMedian).padStart(7)}ms bytes=${String(bytes).padStart(10)} gzip=${String(gzipBytes).padStart(9)} healthDuring=${healthDuringMs}ms shape=${JSON.stringify(shape)}`,
  );
  return rec;
}

const cases = [
  ["GET /api/entities", "/api/entities"],
  ["GET /api/entities?type=note", "/api/entities?type=note"],
  ["GET /api/entities?tag=" + tag, `/api/entities?tag=${encodeURIComponent(tag)}`],
  ["GET /api/entities?q=" + ftSearchTerm, `/api/entities?q=${encodeURIComponent(ftSearchTerm)}`],
  ["GET /api/entities?q=type:note", "/api/entities?q=type%3Anote"],
  ["GET /api/entities?include=content", "/api/entities?include=content"],
  ["GET /api/entities?limit=1", "/api/entities?limit=1"],
  ["GET /api/entities/<small note>", `/api/entities/${smallNote.id}`],
];
const results = [];
for (const [name, url] of cases) {
  const r = await bench(name, url);
  results.push(r);
}
const summary = {
  envDir,
  dataset: {
    totalEntities,
    totalBytes,
    tag,
    ftSearchTerm,
    longNote,
    smallNote,
  },
  startupMs: +startupMs.toFixed(1),
  results,
};
if (outJson) fs.writeFileSync(outJson, JSON.stringify(summary, null, 1));

child.kill("SIGTERM");
await new Promise((r) => {
  const to = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {}
    r();
  }, 3000);
  child.on("exit", () => {
    clearTimeout(to);
    r();
  });
});
if (outJson) console.error("wrote", outJson);
