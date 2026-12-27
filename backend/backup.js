import { unlinkSync, renameSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { Worker } from "worker_threads";
import db from "./db/database.js";
import {
  BACKUP_DIR,
  AUTO_SNAPSHOT_INTERVAL_MS,
  listBackups,
  newestBackup,
  makeBackupPaths,
  pruneBackups,
  cleanupStaleTemps,
  embedUploadsInto,
  removeTempFiles,
} from "./backup-util.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(__dirname, "workspace.db");
const AUTO_CHECK_INTERVAL_MS = 60 * 60 * 1000;

function envFlag(name) {
  const v = process.env[name];
  return typeof v === "string" && /^(1|true|yes|on)$/i.test(v.trim());
}

// SS_BACKUP_DEDUPE_HOURS tunes the automatic-snapshot freshness window
// (default 24h; 0 disables the skip so startup/every hourly check snapshots).
function autoSnapshotIntervalMs() {
  const raw = process.env.SS_BACKUP_DEDUPE_HOURS;
  if (raw === undefined || String(raw).trim() === "") {
    return AUTO_SNAPSHOT_INTERVAL_MS;
  }
  const hours = Number(raw);
  if (!Number.isFinite(hours) || hours < 0) return AUTO_SNAPSHOT_INTERVAL_MS;
  return hours * 60 * 60 * 1000;
}

export { BACKUP_DIR, listBackups };

// Synchronous snapshot on the main connection. Kept for the import safety net
// (performImport snapshots before wiping) and for callers that must block.
function snapshot() {
  try {
    cleanupStaleTemps();
    const { dest, tmp } = makeBackupPaths();
    try {
      // VACUUM INTO produces a consistent snapshot even in WAL mode (a plain
      // file copy can miss recent committed writes still sitting in the -wal).
      db.prepare("VACUUM INTO ?").run(tmp);

      // Embed referenced uploads into the backup so a single .db file is
      // self-contained (images survive restore).
      try {
        embedUploadsInto(tmp);
      } catch (err) {
        console.error("[backup] embedding uploads failed:", err.message);
      }

      renameSync(tmp, dest);
    } catch (err) {
      removeTempFiles(tmp);
      throw err;
    }

    pruneBackups();
    return dest;
  } catch (err) {
    console.error("[backup] snapshot failed:", err.message);
    return null;
  }
}

function runWorkerSnapshot() {
  return new Promise((resolve, reject) => {
    const { dest, tmp } = makeBackupPaths();
    let settled = false;
    const cleanup = () => {
      removeTempFiles(tmp);
      try {
        if (dest) unlinkSync(dest);
      } catch {}
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    let worker;
    try {
      worker = new Worker(new URL("./backup-worker.js", import.meta.url), {
        workerData: { dbPath: DB_PATH, backupDir: BACKUP_DIR, dest, tmp },
      });
    } catch (err) {
      fail(err);
      return;
    }
    worker.once("message", (msg) => {
      if (settled) return;
      if (msg && msg.ok && msg.dest) {
        settled = true;
        resolve(msg.dest);
      } else {
        fail(new Error(msg && msg.error ? msg.error : "Backup failed"));
      }
    });
    worker.once("error", (err) => fail(err));
    worker.once("exit", (code) => {
      if (!settled) fail(new Error(`Backup worker exited with code ${code}`));
    });
  });
}

// Run a snapshot in the worker, falling back to the synchronous main-thread
// path if the worker fails to start or dies unexpectedly. The fallback blocks
// the event loop (as backups used to), but it guarantees a broken worker can
// never leave the app unable to take a backup; a worker that fails normally
// and whose sync fallback also fails (e.g. unwritable backups dir) still
// surfaces as a clean error/500.
function runSnapshotWithFallback() {
  return runWorkerSnapshot().catch((err) => {
    console.error(
      "[backup] worker snapshot failed, falling back to sync snapshot:",
      err && err.message ? err.message : err,
    );
    const dest = snapshot();
    if (dest) return dest;
    throw err instanceof Error ? err : new Error("Backup failed");
  });
}

let running = null; // { kind: "auto" | "explicit", promise }
let queuedExplicit = null;

function startRun(kind) {
  const p = runSnapshotWithFallback().finally(() => {
    if (running && running.promise === p) running = null;
  });
  running = { kind, promise: p };
  return p;
}

// Explicit snapshot: ALWAYS creates a fresh backup (never freshness-skipped).
// Overlapping explicit callers share the running explicit snapshot; if an
// automatic snapshot is in flight, wait for it and then take a fresh one
// (waiting callers coalesce into that single fresh run).
export function snapshotAsync() {
  if (running && running.kind === "explicit") return running.promise;
  if (!running) return startRun("explicit");
  if (queuedExplicit) return queuedExplicit;
  const prev = running.promise;
  const q = (async () => {
    try {
      await prev;
    } catch {}
    return startRun("explicit");
  })().finally(() => {
    if (queuedExplicit === q) queuedExplicit = null;
  });
  queuedExplicit = q;
  return q;
}

// Automatic snapshot (startup + daily): skipped when the newest backup is
// already fresh (< 24h old by default, tunable via SS_BACKUP_DEDUPE_HOURS), so
// repeated restarts don't pile up full copies. `force` is used by
// SS_BACKUP_FORCE_STARTUP to take a startup snapshot even when fresh.
// Overlaps with any in-flight snapshot by coalescing onto it.
export function autoSnapshot({ force = false } = {}) {
  const newest = newestBackup();
  if (!force && newest && Date.now() - newest.mtime < autoSnapshotIntervalMs()) {
    return Promise.resolve(null);
  }
  if (running) return running.promise;
  if (queuedExplicit) return queuedExplicit;
  return startRun("auto");
}

export function initBackup() {
  // Sweep temp files left behind if a previous process died mid-snapshot.
  cleanupStaleTemps();
  const forceStartup = envFlag("SS_BACKUP_FORCE_STARTUP");
  // Startup snapshot runs off the main event loop, after listen().
  autoSnapshot({ force: forceStartup })
    .then((dest) => {
      if (dest) console.log(`[backup] snapshot → ${dest}`);
      else console.log("[backup] auto snapshot skipped (newest backup is fresh)");
    })
    .catch((err) => console.error("[backup] auto snapshot failed:", err.message));
  // Hourly check; autoSnapshot() only runs when the newest backup is >= 24h old.
  const timer = setInterval(() => {
    autoSnapshot()
      .then((dest) => {
        if (dest) console.log(`[backup] snapshot → ${dest}`);
      })
      .catch((err) =>
        console.error("[backup] auto snapshot failed:", err.message),
      );
  }, AUTO_CHECK_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
  console.log(`[backup] auto-backup enabled → ${BACKUP_DIR}`);
}

export default snapshot;
