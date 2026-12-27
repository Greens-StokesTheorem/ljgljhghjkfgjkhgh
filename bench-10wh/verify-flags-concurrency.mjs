// Config flags + SQLite concurrency checks:
//  - SS_BACKUP_FORCE_STARTUP=1 forces startup snapshot while newest is fresh
//  - SS_BACKUP_DEDUPE_HOURS=0 disables the freshness skip; invalid falls back to 24h
//  - concurrent long write transaction (BEGIN IMMEDIATE held on separate connection)
//    does not block/fail POST /api/backups (WAL read snapshot), and writes recover after
//  - worker busy timeout on an exclusively locked DB copy fails cleanly: no dest/tmp/journal
// Usage: node verify-flags-concurrency.mjs <envDir> <port> [--skip-flags|--skip-concurrency|--skip-busy]
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, "../backend/package.json"));
const Database = require("better-sqlite3");
const [envDirArg, portArg, ...flags] = process.argv.slice(2);
const envDir = path.resolve(envDirArg);
const PORT = Number(portArg);
const skipFlags = flags.includes("--skip-flags");
const skipConcurrency = flags.includes("--skip-concurrency");
const skipBusy = flags.includes("--skip-busy");
const backend = path.join(envDir, "backend");
const backupsDir = path.join(backend, "backups");
const dbPath = path.join(backend, "workspace.db");
const base = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => {
  if (!c) throw new Error("ASSERT: " + m);
};

function allFiles() {
  try {
    return fs.readdirSync(backupsDir);
  } catch {
    return [];
  }
}
function dbFiles() {
  return allFiles().filter((f) => f.startsWith("workspace-") && f.endsWith(".db"));
}
function otherFiles() {
  return allFiles().filter((f) => !(f.startsWith("workspace-") && f.endsWith(".db")));
}
function checkBackup(file) {
  const p = path.join(backupsDir, file);
  assert(fs.existsSync(p), "backup exists " + file);
  const db = new Database(p, { readonly: true });
  try {
    const entities = db.prepare("SELECT COUNT(*) c FROM entities").get().c;
    const quick = db.pragma("quick_check", { simple: true });
    assert(quick === "ok", "quick_check ok for " + file);
    return { file, mb: +(fs.statSync(p).size / 1e6).toFixed(1), entities, quick };
  } finally {
    db.close();
  }
}
async function waitFor(fn, ms = 15000, step = 20) {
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
  return { status: res.status, json };
}
async function settleStartup() {
  const start = performance.now();
  let lastSig = "";
  let stable = 0;
  let quietSince = performance.now();
  while (performance.now() - start < 30000) {
    const files = allFiles();
    const tmps = files.filter((f) => f.includes(".tmp"));
    let sig = "";
    for (const f of files) {
      try {
        sig += `${f}:${fs.statSync(path.join(backupsDir, f)).size}|`;
      } catch {
        sig += `${f}|`;
      }
    }
    if (sig === lastSig) stable++;
    else {
      lastSig = sig;
      stable = 0;
      quietSince = performance.now();
    }
    if (tmps.length === 0) {
      if (dbFiles().length > 0 && stable >= 3) return;
      if (performance.now() - quietSince > 1200) return;
    }
    await sleep(25);
  }
}
async function postBackup() {
  const t = performance.now();
  const res = await req("/api/backups", { method: "POST" });
  return {
    status: res.status,
    file: res.json?.file,
    ms: +(performance.now() - t).toFixed(1),
  };
}

let child = null;
let logs = "";
async function startServer(extraEnv = {}) {
  logs = "";
  child = spawn(process.execPath, ["server.js"], {
    cwd: backend,
    env: { ...process.env, ...extraEnv, PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => (logs += String(d)));
  child.stderr.on("data", (d) => (logs += String(d)));
  const ok = await waitFor(
    async () => {
      try {
        const r = await fetch(base + "/api/health");
        await r.arrayBuffer();
        return r.ok;
      } catch {
        return false;
      }
    },
    20000,
    10,
  );
  assert(ok, "server healthy");
}
async function killServer() {
  if (!child) return;
  const c = child;
  child = null;
  c.kill("SIGKILL");
  await new Promise((r) => c.once("exit", r));
  for (let i = 0; i < 200; i++) {
    try {
      const r = await fetch(base + "/api/health");
      await r.arrayBuffer();
      await sleep(15);
    } catch {
      break;
    }
  }
}

const results = { env: path.basename(envDir) };
try {
  fs.mkdirSync(backupsDir, { recursive: true });

  if (!skipFlags) {
    for (const f of allFiles()) fs.rmSync(path.join(backupsDir, f), { force: true });

    // Baseline cold start: auto snapshot runs because there is no backup yet.
    await startServer();
    const autoOk = await waitFor(() => dbFiles().length === 1 && otherFiles().length === 0, 20000);
    assert(autoOk, "cold start created 1 auto backup");
    checkBackup(dbFiles()[0]);
    await killServer();

    // Default restart with fresh backup: skipped.
    await startServer();
    await sleep(900);
    assert(dbFiles().length === 1, "default restart skipped when fresh");
    assert(logs.includes("auto snapshot skipped"), "skip logged");
    await killServer();

    // SS_BACKUP_FORCE_STARTUP=1: creates a new backup despite fresh newest.
    await startServer({ SS_BACKUP_FORCE_STARTUP: "1" });
    const forcedOk = await waitFor(() => dbFiles().length === 2 && otherFiles().length === 0, 20000);
    assert(forcedOk, "forced startup created a second backup");
    assert(logs.includes("[backup] snapshot →"), "forced snapshot logged");
    const forcedNewest = dbFiles().sort().reverse()[0];
    checkBackup(forcedNewest);
    await killServer();

    // SS_BACKUP_DEDUPE_HOURS=0: skip disabled -> new auto snapshot even when fresh.
    await startServer({ SS_BACKUP_DEDUPE_HOURS: "0" });
    const zeroOk = await waitFor(() => dbFiles().length === 3 && otherFiles().length === 0, 20000);
    assert(zeroOk, "dedupe=0 created a fresh auto backup");
    await killServer();

    // Invalid dedupe value falls back to 24h default -> skip when fresh.
    await startServer({ SS_BACKUP_DEDUPE_HOURS: "not-a-number" });
    await sleep(900);
    assert(dbFiles().length === 3, "invalid dedupe hours falls back to default skip");
    await killServer();

    // Explicit POST still always creates a new backup regardless of env.
    await startServer({ SS_BACKUP_FORCE_STARTUP: "0", SS_BACKUP_DEDUPE_HOURS: "24" });
    await sleep(400);
    const beforeExplicit = dbFiles().length;
    const explicit = await postBackup();
    assert(explicit.status === 201, "explicit POST 201 with env flags");
    assert(dbFiles().length === beforeExplicit + 1, "explicit POST added a file");
    checkBackup(explicit.file);
    await killServer();

    results.flags = {
      coldAuto: 1,
      defaultFreshRestartSkipped: true,
      forcedStartupAdded: true,
      forcedNewest: checkBackup(forcedNewest),
      dedupeZeroAdded: true,
      invalidDedupeFellBackToSkip: true,
      explicitStillAlwaysNew: true,
      backupCountAtEnd: dbFiles().length,
      leftoverFiles: otherFiles(),
    };
  }

  if (!skipConcurrency) {
    await startServer();
    // Let any startup auto snapshot (or freshness skip) settle first.
    await settleStartup();

    const locker = new Database(dbPath, { timeout: 500 });
    const probe = new Database(dbPath, { timeout: 50 });
    let holdStart = 0;
    try {
      locker.exec("BEGIN IMMEDIATE");
      const upd = locker
        .prepare(
          "UPDATE entities SET position = position WHERE rowid = (SELECT rowid FROM entities LIMIT 1)",
        )
        .run();
      assert(upd.changes >= 1, "write txn touched a row");
      holdStart = performance.now();
      // Prove the write lock is active from another connection.
      let lockErr = null;
      try {
        probe.exec("BEGIN IMMEDIATE");
        probe.exec("ROLLBACK");
      } catch (e) {
        lockErr = e.message;
      }
      assert(/SQLITE_BUSY|database is locked/i.test(lockErr || ""), "write lock held (probe busy)");

      const beforeCount = dbFiles().length;
      const job = await postBackup();
      const heldDuringSnapshotMs = +(performance.now() - holdStart).toFixed(1);
      assert(job.status === 201, "backup during write txn returned 201");
      assert(dbFiles().length === beforeCount + 1, "backup during write txn added file");
      const info = checkBackup(job.file);
      // Keep the write transaction open a while longer to cover a long txn.
      await sleep(1200);
      const totalHeldMs = +(performance.now() - holdStart).toFixed(1);
      assert(totalHeldMs >= 1200, "txn was long and held across snapshot");
      results.concurrency = {
        jobMs: job.ms,
        status: job.status,
        backup: info,
        txnHeldDuringSnapshotMs: heldDuringSnapshotMs,
        txnTotalHeldMs: totalHeldMs,
        probeBusyMessage: lockErr,
      };
    } finally {
      try {
        locker.exec("ROLLBACK");
      } catch {}
      locker.close();
      probe.close();
    }

    // Writes recover immediately after the transaction releases.
    const created = await req("/api/entities", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "note", title: `LockTest ${Date.now()}` }),
    });
    assert(created.status === 200 || created.status === 201, "write recovered after rollback");
    if (created.json?.id) {
      await req(`/api/entities/${created.json.id}/permanent`, { method: "DELETE" });
    }
    const health = await req("/api/health");
    assert(health.status === 200, "health ok after concurrency test");
    const after = await postBackup();
    assert(after.status === 201, "post-rollback explicit backup 201");
    checkBackup(after.file);
    assert(otherFiles().length === 0, "no temp files after concurrency test");
    results.concurrency.recoveredWrite = true;
    results.concurrency.postRollbackBackup = true;
    await killServer();
  }

  if (!skipBusy) {
    // Exclusively lock a copy of the workspace DB and verify the worker's
    // 5s busy timeout fails cleanly with no partial dest/tmp/journal left.
    const copyDb = path.join(backend, `.busy-test-${Date.now()}.db`);
    fs.copyFileSync(dbPath, copyDb);
    const holder = new Database(copyDb, { timeout: 500 });
    const dest = path.join(backupsDir, `.busy-dest-${Date.now()}.db`);
    const tmp = path.join(backupsDir, `.busy-${Date.now()}.tmp`);
    try {
      holder.pragma("locking_mode = EXCLUSIVE");
      holder.exec("BEGIN IMMEDIATE");
      holder
        .prepare(
          "UPDATE entities SET position = position WHERE rowid = (SELECT rowid FROM entities LIMIT 1)",
        )
        .run();
      const t = performance.now();
      const msg = await new Promise((resolve, reject) => {
        const w = new Worker(path.join(backend, "backup-worker.js"), {
          workerData: { dbPath: copyDb, backupDir: backupsDir, dest, tmp },
        });
        const timer = setTimeout(() => {
          w.terminate();
          reject(new Error("worker busy test timed out"));
        }, 15000);
        w.once("message", (m) => {
          clearTimeout(timer);
          resolve(m);
        });
        w.once("error", (e) => {
          clearTimeout(timer);
          reject(e);
        });
      });
      const elapsedMs = +(performance.now() - t).toFixed(1);
      assert(msg && msg.ok === false, "locked DB worker returns ok:false");
      assert(
        /BUSY|locked/i.test(msg.error || ""),
        "worker busy timeout error mentions BUSY/locked, got: " + msg.error,
      );
      assert(!fs.existsSync(dest), "no partial dest on worker busy failure");
      assert(!fs.existsSync(tmp), "no tmp on worker busy failure");
      assert(!fs.existsSync(tmp + "-journal"), "no tmp journal on worker busy failure");
      results.busyTimeout = {
        ok: msg.ok,
        error: msg.error,
        elapsedMs,
        partialDest: false,
        partialTmp: false,
        partialJournal: false,
      };
    } finally {
      try {
        holder.exec("ROLLBACK");
      } catch {}
      holder.close();
      for (const s of ["", "-wal", "-shm"]) {
        try {
          fs.unlinkSync(copyDb + s);
        } catch {}
      }
    }
  }

  console.log(JSON.stringify({ ok: true, ...results }, null, 2));
} catch (err) {
  console.log(
    JSON.stringify(
      { ok: false, error: err.message, env: path.basename(envDir), results, logs: logs.slice(-2000) },
      null,
      2,
    ),
  );
  process.exitCode = 1;
} finally {
  await killServer();
}
