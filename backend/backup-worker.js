import { parentPort, workerData } from "worker_threads";
import {
  existsSync,
  unlinkSync,
  renameSync,
  mkdirSync,
} from "fs";
import Database from "better-sqlite3";
import { embedUploadsInto, pruneBackups } from "./backup-util.js";

const { dbPath, backupDir, dest, tmp } = workerData;
let liveDb = null;
let renamed = false;

function cleanupTmp() {
  try {
    if (existsSync(tmp)) unlinkSync(tmp);
  } catch {}
}

try {
  mkdirSync(backupDir, { recursive: true });
  cleanupTmp();

  liveDb = new Database(dbPath, { timeout: 5000 });
  // VACUUM INTO produces a consistent snapshot even in WAL mode (a plain
  // file copy can miss recent committed writes still sitting in the -wal).
  liveDb.prepare("VACUUM INTO ?").run(tmp);
  liveDb.close();
  liveDb = null;

  let embedded = 0;
  try {
    embedded = embedUploadsInto(tmp);
  } catch (err) {
    console.error("[backup] embedding uploads failed:", err.message);
  }

  renameSync(tmp, dest);
  renamed = true;

  let pruned = [];
  try {
    pruned = pruneBackups();
  } catch (err) {
    console.error("[backup] prune failed:", err.message);
  }

  parentPort.postMessage({ ok: true, dest, embedded, pruned });
} catch (err) {
  try {
    if (liveDb) liveDb.close();
  } catch {}
  if (!renamed) {
    cleanupTmp();
  } else {
    try {
      if (existsSync(dest)) unlinkSync(dest);
    } catch {}
  }
  parentPort.postMessage({
    ok: false,
    error: err && err.message ? err.message : String(err),
  });
}
