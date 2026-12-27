// Measure POST /api/backups latency + /api/health stall while the backup runs.
// Also optionally fires concurrent POSTs and validates backup file integrity.
// Usage: node backup-bench.mjs <envDir> <port> [--concurrent] [--keep-server?]
//        (spawns its own server, runs job, validates file, kills server)
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, "../backend/package.json"));
const Database = require("better-sqlite3");

const [envDirArg, portArg, ...flags] = process.argv.slice(2);
const envDir = path.resolve(envDirArg);
const PORT = Number(portArg);
const concurrent = flags.includes("--concurrent");
const clearBefore = flags.includes("--clear-before");
const backend = path.join(envDir, "backend");
const backupsDir = path.join(backend, "backups");
const base = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (clearBefore) {
  try {
    for (const f of fs.readdirSync(backupsDir))
      fs.rmSync(path.join(backupsDir, f), { force: true });
  } catch {}
}

function listBackups() {
  try {
    return fs
      .readdirSync(backupsDir)
      .filter((f) => f.startsWith("workspace-") && f.endsWith(".db"))
      .map((f) => ({
        f,
        size: fs.statSync(path.join(backupsDir, f)).size,
        mtime: fs.statSync(path.join(backupsDir, f)).mtimeMs,
      }));
  } catch {
    return [];
  }
}
function allFiles() {
  try {
    return fs.readdirSync(backupsDir);
  } catch {
    return [];
  }
}
async function waitHealth(timeout = 30000) {
  const t0 = performance.now();
  while (performance.now() - t0 < timeout) {
    try {
      const res = await fetch(base + "/api/health");
      if (res.ok) {
        await res.arrayBuffer();
        return;
      }
      await res.arrayBuffer();
    } catch {}
    await sleep(10);
  }
  throw new Error("server did not become healthy");
}
async function timed(pathname, opts = {}) {
  const t = performance.now();
  let status = 0;
  let bytes = 0;
  let json = null;
  try {
    const res = await fetch(base + pathname, { cache: "no-store", ...opts });
    status = res.status;
    const text = await res.text();
    bytes = Buffer.byteLength(text);
    try {
      json = JSON.parse(text);
    } catch {}
  } catch {
    status = -1;
  }
  return { ms: +(performance.now() - t).toFixed(1), status, bytes, json };
}

const beforeFiles = listBackups();
const beforeNames = new Set(beforeFiles.map((x) => x.f));
const child = spawn(process.execPath, ["server.js"], {
  cwd: backend,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});
const logs = [];
child.stdout.on("data", (d) => logs.push(String(d).trim()));
child.stderr.on("data", (d) => logs.push("ERR " + String(d).trim()));
await waitHealth();
// Let any startup auto snapshot finish before measuring explicit POST.
{
  const t = performance.now();
  let noNewSince = performance.now();
  while (performance.now() - t < 30000) {
    const files = allFiles();
    const newDbs = listBackups().filter((x) => !beforeNames.has(x.f));
    const tmps = files.filter(
      (f) => !(f.startsWith("workspace-") && f.endsWith(".db")),
    );
    if (newDbs.length > 0 && tmps.length === 0) break;
    if (newDbs.length === 0 && tmps.length === 0) {
      if (performance.now() - noNewSince > 1200) break;
    } else {
      noNewSince = performance.now();
    }
    await sleep(50);
  }
  await sleep(150);
}

// Warm baseline health
const baselineHealth = await timed("/api/health");

const jobStart = performance.now();
let done = false;
const jobPromise = (async () => {
  if (concurrent) {
    const [a, b] = await Promise.all([
      timed("/api/backups", { method: "POST" }),
      timed("/api/backups", { method: "POST" }),
    ]);
    return { concurrent: true, a, b };
  }
  return { concurrent: false, a: await timed("/api/backups", { method: "POST" }) };
})().then((r) => {
  done = true;
  return r;
});
await sleep(20);
const probes = [];
while (!done && performance.now() - jobStart < 120000) {
  const at = Math.round(performance.now() - jobStart);
  const r = await timed("/api/health");
  probes.push({ at, ms: r.ms, status: r.status });
  if (!done) await sleep(40);
}
const jobRes = await jobPromise;
const jobMs = +(performance.now() - jobStart).toFixed(1);
for (let i = 0; i < 3; i++) {
  const r = await timed("/api/health");
  probes.push({ at: -1, ms: r.ms, status: r.status });
  await sleep(20);
}
const during = probes.filter((x) => x.at >= 0);
const max = during.reduce((a, b) => (b.ms > a.ms ? b : a), { ms: 0, at: 0 });
const sorted = during.map((x) => x.ms).sort((a, b) => a - b);
const p50 = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;

const afterFiles = listBackups();
const newFiles = afterFiles.filter((x) => !beforeNames.has(x.f));
const leftover = allFiles().filter((f) => !f.endsWith(".db"));
const results = concurrent ? [jobRes.a, jobRes.b] : [jobRes.a];

// Validate newest backup file generated by the job
let integrity = null;
const target = newFiles[newFiles.length - 1]
  ? path.join(backupsDir, newFiles[newFiles.length - 1].f)
  : null;
if (target) {
  try {
    const checkDb = new Database(target, { readonly: true });
    const entities = checkDb.prepare("SELECT COUNT(*) AS c FROM entities").get().c;
    let uploadFiles = null;
    let uploadBytes = null;
    try {
      const u = checkDb
        .prepare("SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(data)), 0) AS b FROM upload_files")
        .get();
      uploadFiles = u.c;
      uploadBytes = u.b;
    } catch {}
    const quick = checkDb.pragma("quick_check", { simple: true });
    checkDb.close();
    integrity = {
      file: path.basename(target),
      mb: +(fs.statSync(target).size / 1e6).toFixed(1),
      entities,
      uploadFiles,
      uploadBytes,
      quick_check: quick,
    };
  } catch (e) {
    integrity = { file: path.basename(target), error: e.message };
  }
}

child.kill("SIGKILL");
await new Promise((res) => child.once("exit", res));
const rec = {
  env: path.basename(envDir),
  concurrent,
  baselineHealthMs: baselineHealth.ms,
  jobMs,
  jobStatuses: results.map((r) => r.status),
  jobResponses: results.map((r) => r.json),
  jobFileNames: results.map((r) => r.json?.file),
  probes: during.length,
  maxHealthStallMs: max.ms,
  maxHealthAtMs: max.at,
  healthP50Ms: p50,
  healthOver100: during.filter((x) => x.ms > 100).length,
  healthOver500: during.filter((x) => x.ms > 500).length,
  newBackupFiles: newFiles.map((x) => x.f),
  newBackupMB: +(
    newFiles.reduce((a, b) => a + b.size, 0) / 1e6
  ).toFixed(1),
  leftoverUnknownFiles: leftover,
  integrity,
  logs,
};
console.log(JSON.stringify(rec, null, 2));
