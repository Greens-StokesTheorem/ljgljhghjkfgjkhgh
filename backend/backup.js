import { mkdirSync, readdirSync, statSync, unlinkSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import Database from "better-sqlite3";
import db from "./db/database.js";
import {
  scanUploadRefs,
  scanCoverRef,
  readUpload,
} from "./uploads-store.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const BACKUP_DIR = join(__dirname, "backups");
const MAX_BACKUPS = 30; // keep ~1 month of daily snapshots

export function listBackups() {
  try {
    return readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith("workspace-") && f.endsWith(".db"))
      .map((f) => {
        const st = statSync(join(BACKUP_DIR, f));
        return { file: f, size: st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

function snapshot() {
  try {
    mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23);
    let dest = join(BACKUP_DIR, `workspace-${stamp}.db`);
    // Avoid same-millisecond collisions (VACUUM INTO refuses to overwrite).
    let i = 1;
    while (existsSync(dest))
      dest = join(BACKUP_DIR, `workspace-${stamp}-${i++}.db`);
    // VACUUM INTO produces a consistent snapshot even in WAL mode (a plain
    // file copy can miss recent committed writes still sitting in the -wal).
    db.prepare("VACUUM INTO ?").run(dest);

    // Embed referenced uploads into the backup so a single .db file is
    // self-contained (images survive restore).
    try {
      const backupDb = new Database(dest);
      try {
        backupDb.exec(
          "CREATE TABLE IF NOT EXISTS upload_files (name TEXT PRIMARY KEY, data BLOB)",
        );
        const refs = new Set();
        for (const row of backupDb
          .prepare("SELECT content, cover FROM entities")
          .all()) {
          for (const f of scanUploadRefs(row.content)) refs.add(f);
          const coverRef = scanCoverRef(row.cover);
          if (coverRef) refs.add(coverRef);
        }
        const ins = backupDb.prepare(
          "INSERT OR REPLACE INTO upload_files (name, data) VALUES (?, ?)",
        );
        for (const name of refs) {
          const buf = readUpload(name);
          if (buf) ins.run(name, buf);
        }
      } finally {
        backupDb.close();
      }
    } catch (err) {
      console.error("[backup] embedding uploads failed:", err.message);
    }

    // Prune old backups, keep newest MAX_BACKUPS
    const files = readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith("workspace-") && f.endsWith(".db"))
      .map((f) => ({ f, mtime: statSync(join(BACKUP_DIR, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);

    for (const file of files.slice(MAX_BACKUPS)) {
      try {
        unlinkSync(join(BACKUP_DIR, file.f));
      } catch {}
    }
    return dest;
  } catch (err) {
    console.error("[backup] snapshot failed:", err.message);
    return null;
  }
}

export function initBackup() {
  // Snapshot on startup
  snapshot();
  // Snapshot daily (every 24h)
  setInterval(snapshot, 24 * 60 * 60 * 1000);
  console.log(`[backup] auto-backup enabled → ${BACKUP_DIR}`);
}

export default snapshot;

export { BACKUP_DIR };
