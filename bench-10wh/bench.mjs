// 10WH indexes-daily benchmark: HTTP endpoint latency + payload + event-loop stall,
// with full JSON dumps for before/after correctness comparison.
//
// usage:
//   node bench-10wh/bench.mjs --env <envName> --port 3963 --label before-large \
//        [--runs 5] [--out bench-10wh/results/before-large.json] [--dump bench-10wh/dumps/before-large]
//
// Spawns the backend from $WH/envs/<envName>/backend on the given port, waits for
// /api/health, runs every endpoint (1 warm-up + N timed runs), writes JSON results
// + raw response bodies (for compare.mjs), then kills the server.
import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WH = "/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh";
const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
};
const envName = arg("--env");
const backendDir = arg("--backend") || path.join(WH, "envs", envName, "backend");
const PORT = Number(arg("--port", "3963"));
const LABEL = arg("--label", envName || path.basename(path.dirname(backendDir)));
const RUNS = Number(arg("--runs", "5"));
const OUT = arg("--out", path.join(__dirname, "results", `${LABEL}.json`));
const DUMP = arg("--dump", path.join(__dirname, "dumps", LABEL));
const DB_PATH = path.join(backendDir, "workspace.db");

if (!fs.existsSync(DB_PATH)) {
  console.error("missing db:", DB_PATH);
  process.exit(1);
}

const req = createRequire(path.join(backendDir, "package.json"));
const Database = req("better-sqlite3");
const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
const q1 = (sql, ...p) => db.prepare(sql).get(...p);
const dbInfo = {
  userVersion: db.pragma("user_version", { simple: true }),
  entities: q1("SELECT COUNT(*) c FROM entities").c,
  links: q1("SELECT COUNT(*) c FROM entity_links").c,
  versions: q1("SELECT COUNT(*) c FROM entity_versions").c,
  timeline: q1("SELECT COUNT(*) c FROM daily_timeline").c,
  cards: q1("SELECT COUNT(*) c FROM cards").c,
  reviews: q1("SELECT COUNT(*) c FROM reviews").c,
  dbBytes: fs.statSync(DB_PATH).size,
};
db.close();

// ---- discover ids from the dataset (read-only)
const rdb = new Database(DB_PATH, { readonly: true, fileMustExist: true });
const rq1 = (sql, ...p) => rdb.prepare(sql).get(...p);
const hubRow = rq1(
  "SELECT target_id id, COUNT(*) c FROM entity_links GROUP BY target_id ORDER BY c DESC LIMIT 1",
);
const hubId = hubRow?.id || rq1("SELECT id FROM entities ORDER BY length(content) DESC LIMIT 1").id;
const childEnt = rq1(
  "SELECT parent_id id, COUNT(*) c FROM entities WHERE parent_id IS NOT NULL GROUP BY parent_id ORDER BY c DESC LIMIT 1",
);
const versionEnt = rq1(
  "SELECT entity_id id, COUNT(*) c FROM entity_versions GROUP BY entity_id ORDER BY c DESC LIMIT 1",
);
const dailyRow = rq1(
  "SELECT e.id, e.title FROM entities e WHERE e.type='note' AND e.deleted_at IS NULL AND e.title GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' ORDER BY e.title DESC LIMIT 1",
);
const timelineEnt = rq1(
  "SELECT entity_id id, COUNT(*) c FROM daily_timeline GROUP BY entity_id ORDER BY c DESC LIMIT 1",
);
const dailyCount = rq1(
  "SELECT COUNT(*) c FROM entities WHERE type='note' AND deleted_at IS NULL AND title GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'",
).c;
const missingDaily = rq1(
  "SELECT COUNT(*) c FROM entities WHERE title = '1999-01-01' AND type='note' AND deleted_at IS NULL",
).c
  ? "1998-12-31"
  : "1999-01-01";
const tagRow = rq1(
  "SELECT tags, COUNT(*) c FROM entities WHERE tags != '[]' AND tags IS NOT NULL GROUP BY tags ORDER BY c DESC LIMIT 1",
);
const tag = tagRow ? JSON.parse(tagRow.tags)[0] : "work";
rdb.close();

// ---- spawn server, measure cold startup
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
  await new Promise((r) => setTimeout(r, 5));
}
const startupMs = +(performance.now() - tStart).toFixed(1);
console.error(`[${LABEL}] server up in ${startupMs}ms (port ${PORT})`);

async function hit(method, url, body, timeout = 180000) {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), timeout);
  const t0 = performance.now();
  try {
    const res = await fetch(base + url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const ttfb = performance.now() - t0;
    const buf = Buffer.from(await res.arrayBuffer());
    const total = performance.now() - t0;
    return { status: res.status, ttfb, total, bytes: buf.byteLength, text: buf.toString("utf8") };
  } finally {
    clearTimeout(to);
  }
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.mkdirSync(DUMP, { recursive: true });

const results = [];
const dumps = [];
async function bench(name, url, opts = {}) {
  const runs = opts.runs || RUNS;
  let r;
  try {
    r = await hit("GET", url);
  } catch (e) {
    console.error("FAIL", name, e.message);
    results.push({ name, url, error: e.message });
    return;
  }
  if (r.status !== 200) {
    console.error("HTTP", r.status, name, r.text.slice(0, 200));
    results.push({ name, url, status: r.status, error: `HTTP ${r.status}` });
    return;
  }
  // keep the first successful response body for correctness comparison
  const fname = name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() + ".json";
  fs.writeFileSync(path.join(DUMP, fname), r.text);
  dumps.push({ name, url, status: r.status, file: fname, bytes: r.bytes });
  const ttfb = [];
  const total = [];
  let bytes = r.bytes;
  for (let i = 0; i < runs; i++) {
    const x = await hit("GET", url);
    if (x.status !== r.status) console.error(`  warning: status changed ${r.status} -> ${x.status}`);
    ttfb.push(x.ttfb);
    total.push(x.total);
    bytes = x.bytes;
  }
  // event-loop stall probe: fire request, wait 5ms, probe /api/health while it runs
  // (health shares the event loop, so it queues behind the synchronous SQLite work)
  let healthDuringMs = null;
  {
    const p = hit("GET", url).catch(() => null);
    await new Promise((res) => setTimeout(res, 5));
    const h0 = performance.now();
    try {
      const hr = await fetch(base + "/api/health", { signal: AbortSignal.timeout(30000) });
      await hr.text();
      healthDuringMs = +(performance.now() - h0).toFixed(1);
    } catch {
      healthDuringMs = -1;
    }
    await p;
  }
  const rec = {
    name,
    url,
    status: r.status,
    ttfbMedian: +median(ttfb).toFixed(2),
    ttfbMin: +Math.min(...ttfb).toFixed(2),
    ttfbMax: +Math.max(...ttfb).toFixed(2),
    totalMedian: +median(total).toFixed(2),
    bytes,
    healthDuringMs,
    runs,
  };
  results.push(rec);
  console.error(
    `${name.padEnd(40)} ttfb=${String(rec.ttfbMedian).padStart(7)}ms (min ${rec.ttfbMin}/max ${rec.ttfbMax}) total=${String(rec.totalMedian).padStart(7)}ms bytes=${bytes} healthDuring=${healthDuringMs}ms`,
  );
}

const cases = [
  ["daily/days", "/api/daily/days"],
  ["daily/streak/current", "/api/daily/streak/current"],
  [`daily/${dailyRow.title}?create=0`, `/api/daily/${dailyRow.title}?create=0`],
  [`daily/${missingDaily}?create=0 (virtual)`, `/api/daily/${missingDaily}?create=0`],
  ["insights", "/api/insights"],
  [`entities/<hub ${hubRow?.c || 0} bl>`, `/api/entities/${hubId}`],
  [`entities/<maxchildren ${childEnt?.c || 0}>/children`, childEnt ? `/api/entities/${childEnt.id}/children` : null],
  [`entities/<versions ${timelineEnt ? versionEnt.c : 0}>/versions`, versionEnt ? `/api/entities/${versionEnt.id}/versions` : null],
  [`entities/<max timeline ${timelineEnt?.c || 0}>/timeline`, timelineEnt ? `/api/entities/${timelineEnt.id}/timeline` : null],
  ["cards/due", "/api/cards/due"],
  [`graph?tag=${tag}`, `/api/graph?tag=${encodeURIComponent(tag)}`],
].filter((c) => c[1]);

for (const [name, url] of cases) await bench(name, url);

// ---- kill server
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

const summary = {
  label: LABEL,
  envName: envName || null,
  backendDir,
  dataset: { ...dbInfo, dailyCount, hubId, hubBacklinks: hubRow?.c || 0, maxChildren: childEnt?.c || 0, tag, dailyDate: dailyRow.title },
  startupMs,
  results,
  dumps,
};
fs.writeFileSync(OUT, JSON.stringify(summary, null, 1));
console.error("wrote", OUT, "dumps:", dumps.length, "→", DUMP);
