// 10WH write-path benchmark: PUT response payload, FTS trigger on metadata
// updates, reorder write amplification, version-history growth.
// usage: node bench-10wh/write-path-bench.mjs <envName> <label> [--port 3972]
// Runs against $WH/envs/<envName> (recreate the env from a fresh dataset copy
// before each run). Spawns the backend, drives it over HTTP, then stops it and
// microbenches single-row metadata UPDATEs directly on the SQLite file.
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const WH =
  process.env.WH ||
  "/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh";
const envName = process.argv[2];
const label = process.argv[3] || envName;
const portArgIdx = process.argv.indexOf("--port");
const PORT = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) : 3972;
if (!envName) {
  console.error("usage: node write-path-bench.mjs <envName> <label> [--port N]");
  process.exit(1);
}
const backendDir = path.join(WH, "envs", envName, "backend");
const dbPath = path.join(backendDir, "workspace.db");
const Database = createRequire(
  "/Users/autumn/Documents/syncedspace/backend/package.json",
)("better-sqlite3");

const outDir = path.join(process.cwd(), "bench-10wh", "results");
fs.mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return +(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2).toFixed(2);
};
const pct = (a, p) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return +s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))].toFixed(2);
};
const sum = (a) => a.reduce((x, y) => x + y, 0);

const results = {
  env: envName,
  label,
  dataset: path.basename(dbPath),
  port: PORT,
  initialDbBytes: fs.statSync(dbPath).size,
  target: {},
};

// ---- inspect dataset (read-only) before starting the server
{
  const db = new Database(dbPath, { readonly: true });
  const master = db
    .prepare(
      "SELECT id, title, length(content) len FROM entities WHERE title = 'Huge Master Note' AND deleted_at IS NULL",
    )
    .get();
  const longNote = db
    .prepare(
      `SELECT id, title, length(content) len FROM entities
       WHERE type = 'note' AND deleted_at IS NULL
         AND title NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
       ORDER BY length(content) DESC LIMIT 1`,
    )
    .get();
  const versionCount = (id) =>
    db
      .prepare(
        "SELECT COUNT(*) c, COALESCE(SUM(length(content)),0) bytes FROM entity_versions WHERE entity_id = ?",
      )
      .get(id);
  const targets = [];
  if (master) {
    targets.push({ role: "bignote", ...master, before: versionCount(master.id) });
  } else if (longNote) {
    targets.push({ role: "long", ...longNote, before: versionCount(longNote.id) });
  }
  if (master && longNote && longNote.id !== master.id) {
    targets.push({ role: "long", ...longNote, before: versionCount(longNote.id) });
  }
  const todoTasks = db
    .prepare(
      "SELECT id FROM entities WHERE type = 'task' AND status = 'todo' AND deleted_at IS NULL ORDER BY position ASC, rowid ASC",
    )
    .all()
    .map((r) => r.id);
  const triggerSql = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='entities_au'")
    .get()?.sql;
  const counts = {
    entities: db.prepare("SELECT COUNT(*) c FROM entities").get().c,
    versions: db.prepare("SELECT COUNT(*) c FROM entity_versions").get().c,
    todoTasks: todoTasks.length,
  };
  for (const t of targets) {
    const raw = db.prepare("SELECT content FROM entities WHERE id = ?").get(t.id).content;
    t.rawContent = raw;
  }
  results.target = {
    counts,
    targets: targets.map(({ rawContent, ...t }) => t),
    todoTaskCount: todoTasks.length,
  };
  results.triggerBefore = triggerSql;
  db.close();
  globalThis.__targets = targets;
  globalThis.__todoTasks = todoTasks;
}
const targets = globalThis.__targets;
const todoTasks = globalThis.__todoTasks;

// ---- spawn backend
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
  if (performance.now() - tStart > 90000)
    throw new Error("server did not start: " + srvOut);
  await sleep(10);
}
results.startupMs = +(performance.now() - tStart).toFixed(1);

async function hit(method, url, body) {
  const t0 = performance.now();
  const res = await fetch(base + url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ttfb = performance.now() - t0;
  const buf = Buffer.from(await res.arrayBuffer());
  const total = performance.now() - t0;
  return { status: res.status, ttfb, total, bytes: buf.byteLength, buf };
}

async function hitWithHealth(method, url, body, delayMs = 1) {
  const p = hit(method, url, body);
  await sleep(delayMs);
  const h0 = performance.now();
  try {
    const r = await fetch(base + "/api/health");
    await r.arrayBuffer();
  } catch {}
  const healthMs = performance.now() - h0;
  const r = await p;
  return { ...r, healthMs: +healthMs.toFixed(2) };
}

async function bench(name, method, url, bodyFn, runs = 9, opts = {}) {
  const ttfb = [], total = [], bytes = [];
  let status, json = null, firstErr = null;
  // warm-up
  try {
    const w = await hit(method, url, bodyFn(0));
    status = w.status;
  } catch (e) {
    firstErr = e.message;
  }
  for (let i = 0; i < runs; i++) {
    const r = await hit(method, url, bodyFn(i + 1));
    if (r.status !== status)
      console.error(`  status changed ${name}: ${status} -> ${r.status}`);
    ttfb.push(r.ttfb);
    total.push(r.total);
    bytes.push(r.bytes);
    if (opts.parseJson && i === 0) {
      try {
        json = JSON.parse(r.buf.toString("utf8"));
      } catch {}
    }
  }
  let healthMs = null;
  if (opts.health) {
    const h = await hitWithHealth(method, url, bodyFn(999), 1);
    healthMs = h.healthMs;
  }
  const rec = {
    name,
    method,
    url,
    status,
    runs,
    ttfbMedian: median(ttfb),
    ttfbP95: pct(ttfb, 0.95),
    ttfbMax: Math.max(...ttfb).toFixed(2),
    totalMedian: median(total),
    bytes: bytes[0],
    bytesMedian: median(bytes),
    healthDuringMs: healthMs,
  };
  if (opts.parseJson && json !== null) {
    rec.responseKeys = Object.keys(json).slice(0, 20);
    rec.responseJsonBytes = JSON.stringify(json).length;
    if (name.includes("409")) rec.conflictCurrentKeys = json.current ? Object.keys(json.current).slice(0, 30) : null;
  }
  if (firstErr) rec.error = firstErr;
  results[opts.group || "benches"] ||= {};
  results[opts.group || "benches"][name] = rec;
  console.error(
    `${label} ${name.padEnd(34)} status=${status} ttfb=${rec.ttfbMedian}ms p95=${rec.ttfbP95} bytes=${(rec.bytes / 1024).toFixed(1)}KB health=${healthMs}`,
  );
  return rec;
}

// ---- HTTP benchmarks
for (const t of targets) {
  const id = t.id;
  const g = `put_${t.role}`;
  await bench(
    "favorite",
    "PUT",
    `/api/entities/${id}`,
    (i) => ({ favorited: i % 2 }),
    9,
    { group: g, health: true, parseJson: true },
  );
  await bench(
    "completed",
    "PUT",
    `/api/entities/${id}`,
    (i) => ({ completed: i % 2 }),
    9,
    { group: g },
  );
  await bench(
    "props",
    "PUT",
    `/api/entities/${id}`,
    (i) => ({ props: { Bench: String(i), Role: t.role } }),
    9,
    { group: g },
  );
  await bench(
    "tags",
    "PUT",
    `/api/entities/${id}`,
    (i) => ({ tags: ["bench", `tag-${i}`] }),
    9,
    { group: g },
  );
  // 409 conflict body shape/size (content unchanged)
  await bench(
    "409-conflict",
    "PUT",
    `/api/entities/${id}`,
    () => ({ title: "should-conflict", ifUpdatedAt: "1970-01-01T00:00:00.000Z" }),
    3,
    { group: g, parseJson: true },
  );
}

// reorder (todo lane) — large 729 / huge 2897
{
  const g = "reorder";
  const n = todoTasks.length;
  const makeOrder = (i) => {
    const shift = i % n;
    return todoTasks.slice(shift).concat(todoTasks.slice(0, shift));
  };
  let healthProbe = null;
  try {
    // dedicated health-during-reorder probe (fires health 1ms after request)
    const h = await hitWithHealth(
      "POST",
      "/api/entities/reorder",
      { orderedIds: makeOrder(7), status: "todo" },
      1,
    );
    healthProbe = h.healthMs;
  } catch (e) {
    healthProbe = `err:${e.message}`;
  }
  const rec = await bench(
    "reorder-todo",
    "POST",
    "/api/entities/reorder",
    (i) => ({ orderedIds: makeOrder(i), status: "todo" }),
    7,
    { group: g, parseJson: true },
  );
  rec.healthDuringMs = healthProbe;
  rec.taskCount = n;
}

// ---- version-history amplification: 300 sequential content saves
for (const t of targets) {
  const g = `content_${t.role}`;
  const raw = t.rawContent;
  const suffix = raw.trimEnd().endsWith("}")
    ? (i) => raw.trimEnd().slice(0, -1) + `,"wpBench":${i}}`
    : (i) => raw + `\n<!--wpBench:${i}-->`;
  const ttfb = [], total = [], bytes = [];
  const runs = 300;
  let status = null;
  for (let i = 0; i < runs; i++) {
    const r = await hit("PUT", `/api/entities/${t.id}`, { content: suffix(i) });
    status = r.status;
    ttfb.push(r.ttfb);
    total.push(r.total);
    bytes.push(r.bytes);
  }
  // single health-during-save probe
  let healthMs = null;
  {
    const h = await hitWithHealth(
      "PUT",
      `/api/entities/${t.id}`,
      { content: suffix(9999) },
      1,
    );
    healthMs = h.healthMs;
  }
  results[g] = {
    status,
    runs,
    requestBytes: JSON.stringify({ content: suffix(0) }).length,
    responseBytes: bytes[0],
    ttfbMedian: median(ttfb),
    ttfbP95: pct(ttfb, 0.95),
    ttfbMean: +(sum(ttfb) / ttfb.length).toFixed(2),
    ttfbLast50Median: median(ttfb.slice(-50)),
    totalMedian: median(total),
    totalLast50Median: median(total.slice(-50)),
    healthDuringMs: healthMs,
    versionStatsBefore: t.before,
  };
}

// stop server cleanly for DB inspection
child.kill("SIGTERM");
const exited = await new Promise((resolve) => {
  const to = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {}
    resolve(false);
  }, 5000);
  child.on("exit", () => {
    clearTimeout(to);
    resolve(true);
  });
});
await sleep(150);

// ---- direct DB inspection + microbench
{
  const db = new Database(dbPath);
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.pragma("wal_autocheckpoint = 1000");
  // version stats after
  for (const t of targets) {
    const st = db
      .prepare(
        "SELECT COUNT(*) c, COALESCE(SUM(length(content)),0) bytes FROM entity_versions WHERE entity_id = ?",
      )
      .get(t.id);
    const cg = `content_${t.role}`;
    results[cg].versionStatsAfter = st;
    // listing via HTTP would need server; just note DB count here.
  }
  results.dbAfterBytes = fs.statSync(dbPath).size;
  results.dbGrowthBytes = results.dbAfterBytes - results.initialDbBytes;
  results.dbGrowthAfterCheckpoint = results.dbAfterBytes;
  results.pageCount = db.pragma("page_count", { simple: true });
  results.pageSize = db.pragma("page_size", { simple: true });
  results.triggerAfter = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='entities_au'")
    .get()?.sql;

  // microbench: single-row metadata UPDATE on the largest target
  const mbTarget = targets[0];
  if (mbTarget) {
    const upd = db.prepare("UPDATE entities SET favorited = ? WHERE id = ?");
    const micro = [];
    // warm
    upd.run(0, mbTarget.id);
    const N = 200;
    for (let i = 0; i < N; i++) {
      const t0 = performance.now();
      upd.run(i % 2, mbTarget.id);
      micro.push(performance.now() - t0);
    }
    // also a position-only update (reorder shape)
    const updPos = db.prepare("UPDATE entities SET position = ?, updated_at = ? WHERE id = ?");
    const microPos = [];
    updPos.run(0, new Date().toISOString(), mbTarget.id);
    for (let i = 0; i < N; i++) {
      const t0 = performance.now();
      updPos.run(i, new Date().toISOString(), mbTarget.id);
      microPos.push(performance.now() - t0);
    }
    results.microbench = {
      target: mbTarget.role,
      entityId: mbTarget.id,
      favoritedUpdate: {
        n: N,
        medianMs: median(micro),
        p95Ms: pct(micro, 0.95),
        meanMs: +(sum(micro) / N).toFixed(4),
        totalMs: +sum(micro).toFixed(1),
      },
      positionUpdate: {
        n: N,
        medianMs: median(microPos),
        p95Ms: pct(microPos, 0.95),
        meanMs: +(sum(microPos) / N).toFixed(4),
        totalMs: +sum(microPos).toFixed(1),
      },
    };
    db.pragma("wal_checkpoint(TRUNCATE)");
  }
  db.close();
}

const outFile = path.join(outDir, `${label}.json`);
fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
console.log(`RESULT ${outFile}`);
console.log(
  JSON.stringify(
    {
      label,
      startupMs: results.startupMs,
      initialDbBytes: results.initialDbBytes,
      dbAfterBytes: results.dbAfterBytes,
      dbGrowthBytes: results.dbGrowthBytes,
      microbench: results.microbench,
    },
    null,
    2,
  ),
);
