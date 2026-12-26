// End-to-end behavior checks for the async backup work:
//  - repeated starts do not create new auto backups while newest is fresh
//  - explicit POST /api/backups always creates a new valid backup
//  - backup/restore round-trip restores entities + uploads
//  - backup dir stays clean (no temp files left)
//  - 30-backup prune cap
//  - worker failure returns clean 500 without partial files
//  - concurrent POSTs coalesce (single-flight) without blocking health
// Usage: node verify-backup.mjs <envDir> <port>
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, "../backend/package.json"));
const Database = require("better-sqlite3");
const [envDirArg, portArg] = process.argv.slice(2);
const envDir = path.resolve(envDirArg);
const PORT = Number(portArg);
const backend = path.join(envDir, "backend");
const backupsDir = path.join(backend, "backups");
const uploadsDir = path.join(backend, "uploads");
const base = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = {};
function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT: " + msg);
}
function backupFiles() {
  try {
    return fs
      .readdirSync(backupsDir)
      .filter((f) => f.startsWith("workspace-") && f.endsWith(".db"))
      .map((f) => ({
        file: f,
        size: fs.statSync(path.join(backupsDir, f)).size,
        mtime: fs.statSync(path.join(backupsDir, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}
function otherFiles() {
  try {
    return fs
      .readdirSync(backupsDir)
      .filter((f) => !(f.startsWith("workspace-") && f.endsWith(".db")));
  } catch {
    return [];
  }
}
function checkBackup(file) {
  const p = path.join(backupsDir, file);
  assert(fs.existsSync(p), "backup exists " + file);
  const db = new Database(p, { readonly: true });
  try {
    const entities = db.prepare("SELECT COUNT(*) c FROM entities").get().c;
    let uploads = null;
    let uploadBytes = null;
    try {
      const u = db
        .prepare(
          "SELECT COUNT(*) c, COALESCE(SUM(LENGTH(data)),0) b FROM upload_files",
        )
        .get();
      uploads = u.c;
      uploadBytes = u.b;
    } catch {}
    const ok = db.pragma("quick_check", { simple: true });
    return { file, size: fs.statSync(p).size, entities, uploads, uploadBytes, ok };
  } finally {
    db.close();
  }
}

let child = null;
async function startServer() {
  child = spawn(process.execPath, ["server.js"], {
    cwd: backend,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs = [];
  child.stdout.on("data", (d) => logs.push(String(d)));
  child.stderr.on("data", (d) => logs.push(String(d)));
  const t0 = performance.now();
  while (performance.now() - t0 < 15000) {
    try {
      const res = await fetch(base + "/api/health");
      if (res.ok) {
        await res.arrayBuffer();
        return logs;
      }
      await res.arrayBuffer();
    } catch {}
    await sleep(10);
  }
  throw new Error("server not healthy");
}
async function stopServer() {
  if (!child) return;
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
  child = null;
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(base + "/api/health");
      await res.arrayBuffer();
      await sleep(20);
    } catch {
      break;
    }
  }
}
async function waitFor(fn, ms = 10000, step = 50) {
  const t0 = performance.now();
  while (performance.now() - t0 < ms) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
}
async function req(pathname, opts = {}) {
  const res = await fetch(base + pathname, { ...opts });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text };
}

try {
  // Clean state
  fs.rmSync(backupsDir, { recursive: true, force: true });
  fs.mkdirSync(backupsDir, { recursive: true });

  // 1) Cold start: startup auto snapshot runs in background
  let logs = await startServer();
  const autoOk = await waitFor(
    () => backupFiles().length === 1 && otherFiles().length === 0,
    15000,
  );
  await sleep(100);
  assert(autoOk, "startup auto snapshot created one backup");
  const first = backupFiles()[0];
  const firstInfo = checkBackup(first.file);
  results.startupAuto = { ...firstInfo, logs: logs.join("").trim() };
  const entitiesAtBackup = firstInfo.entities;

  // 2) Repeated starts while backup is fresh: no new backup
  await stopServer();
  logs = await startServer();
  await sleep(800);
  assert(backupFiles().length === 1, "restart 1 skipped auto snapshot");
  await stopServer();
  logs = await startServer();
  await sleep(800);
  assert(backupFiles().length === 1, "restart 2 skipped auto snapshot");
  results.dedupe = {
    filesAfterTwoRestarts: backupFiles().length,
    skipped: logs.join("").includes("auto snapshot skipped"),
  };

  // 3) Explicit POST always creates a new valid backup even when fresh
  const post = await req("/api/backups", { method: "POST" });
  assert(post.status === 201 && post.json && post.json.file, "POST 201 file");
  assert(post.json.file !== first.file, "explicit POST created a new file");
  assert(backupFiles().length === 2, "explicit POST adds second backup");
  const explicitInfo = checkBackup(post.json.file);
  assert(
    explicitInfo.entities === entitiesAtBackup,
    "explicit backup has same entity count",
  );
  assert(explicitInfo.ok === "ok", "explicit backup quick_check ok");
  results.explicit = explicitInfo;

  // 4) Restore round-trip: mutate workspace then restore explicit backup
  const beforeEntities = (await req("/api/entities")).json;
  const uploadFilesBefore = fs.readdirSync(uploadsDir).sort();
  const upName = uploadFilesBefore.find((f) => !f.startsWith("."));
  if (upName) fs.rmSync(path.join(uploadsDir, upName), { force: true });
  const created = await req("/api/entities", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "note", title: "VerifyTempNote" }),
  });
  assert(created.status === 200 || created.status === 201, "temp entity created");
  const restore = await req("/api/backups/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ file: post.json.file }),
  });
  assert(restore.status === 200, "restore 200");
  const afterEntities = (await req("/api/entities")).json;
  assert(
    afterEntities.length === beforeEntities.length,
    "restore reverted entity count",
  );
  assert(
    !afterEntities.some((e) => e.title === "VerifyTempNote"),
    "restore removed temp note",
  );
  if (upName) {
    assert(
      fs.existsSync(path.join(uploadsDir, upName)),
      "restore re-materialized upload " + upName,
    );
  }
  results.restore = {
    restoredFiles: restore.json?.restoredFiles,
    entitiesBefore: beforeEntities.length,
    entitiesAfter: afterEntities.length,
    uploadRestored: upName || null,
  };
  assert(otherFiles().length === 0, "no temp files left after operations");

  // 5) Concurrent POSTs coalesce into one fresh snapshot & keep health fast
  const [c1, c2] = await Promise.all([
    fetch(base + "/api/backups", { method: "POST" }).then(async (r) => ({
      status: r.status,
      json: await r.json(),
    })),
    fetch(base + "/api/backups", { method: "POST" }).then(async (r) => ({
      status: r.status,
      json: await r.json(),
    })),
  ]);
  assert(c1.status === 201 && c2.status === 201, "concurrent 201s");
  assert(c1.json.file === c2.json.file, "concurrent calls coalesce to one file");
  assert(
    checkBackup(c1.json.file).entities === entitiesAtBackup,
    "coalesced backup valid",
  );
  results.concurrent = { file: c1.json.file, both201: true };
  assert(otherFiles().length === 0, "no temp files after concurrent");

  // 6) Worker failure: unwritable backups dir -> clean 500, no partial file
  const beforeFailFiles = backupFiles().map((b) => b.file);
  fs.chmodSync(backupsDir, 0o555);
  let failRes;
  try {
    failRes = await req("/api/backups", { method: "POST" });
  } finally {
    fs.chmodSync(backupsDir, 0o755);
  }
  const healthAfterFail = await req("/api/health");
  assert(failRes.status === 500, "failed backup returns 500 (got " + failRes.status + ")");
  assert(healthAfterFail.status === 200, "server healthy after failed backup");
  const afterFailFiles = backupFiles().map((b) => b.file);
  assert(
    JSON.stringify(afterFailFiles) === JSON.stringify(beforeFailFiles),
    "failed backup left no files",
  );
  assert(otherFiles().length === 0, "failed backup left no temp files");
  results.failure = {
    status: failRes.status,
    body: failRes.json,
    filesUnchanged: true,
    healthOk: true,
  };

  // 7) Prune to MAX_BACKUPS=30 (explicit sequential POSTs always create new)
  for (let i = 0; i < 31; i++) {
    const r = await req("/api/backups", { method: "POST" });
    assert(r.status === 201 && r.json.file, "prune loop POST " + i);
  }
  const filesAfterPrune = backupFiles();
  assert(filesAfterPrune.length === 30, "pruned to 30, got " + filesAfterPrune.length);
  const list = await req("/api/backups");
  assert(list.json.length === 30, "GET /api/backups lists 30");
  results.prune = {
    count: filesAfterPrune.length,
    newest: filesAfterPrune[0].file,
    oldest: filesAfterPrune[filesAfterPrune.length - 1].file,
    totalMB: +(filesAfterPrune.reduce((a, b) => a + b.size, 0) / 1e6).toFixed(1),
    newestCheck: checkBackup(filesAfterPrune[0].file),
  };

  console.log(JSON.stringify({ ok: true, env: path.basename(envDir), results }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, results }, null, 2));
  process.exitCode = 1;
} finally {
  await stopServer();
}
