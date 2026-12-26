import {
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
  existsSync,
} from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import Database from "better-sqlite3";
import {
  listUploadFiles,
  scanUploadRefs,
  scanCoverRef,
  readUpload,
} from "./uploads-store.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export const BACKUP_DIR = join(__dirname, "backups");
export const MAX_BACKUPS = 30; // keep ~1 month of daily snapshots
export const AUTO_SNAPSHOT_INTERVAL_MS = 24 * 60 * 60 * 1000;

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

export function newestBackup() {
  return listBackups()[0] || null;
}

// Reserve a unique final name plus a hidden temp name in the same directory.
// Snapshots are built in the temp file and renamed into place only once whole,
// so a failed/killed snapshot can never leave a partial .db in the list.
export function makeBackupPaths() {
  mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23);
  let dest = join(BACKUP_DIR, `workspace-${stamp}.db`);
  // Avoid same-millisecond collisions (VACUUM INTO refuses to overwrite).
  let i = 1;
  while (existsSync(dest))
    dest = join(BACKUP_DIR, `workspace-${stamp}-${i++}.db`);
  const tmp = join(BACKUP_DIR, `.workspace-${stamp}.${process.pid}-${i}.tmp`);
  return { dest, tmp };
}

const TMP_ARTIFACT_RE =
  /^(\.workspace-.+\.(\d+)-\d+\.tmp)(?:-(?:journal|wal|shm))?$/;

// Remove a temp snapshot plus any SQLite sidecar journals SQLite may have
// created beside it (e.g. `.tmp-journal` when VACUUM INTO is interrupted).
export function removeTempFiles(tmp) {
  if (!tmp) return;
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    try {
      unlinkSync(tmp + suffix);
    } catch {}
  }
}

// Remove hidden temp files (+ sidecar journals) left by a previous process
// that was killed while a snapshot was running. Temps owned by a live pid are
// left alone.
export function cleanupStaleTemps() {
  let entries;
  try {
    entries = readdirSync(BACKUP_DIR);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const f of entries) {
    const m = TMP_ARTIFACT_RE.exec(f);
    if (!m) continue;
    const pid = Number(m[2]);
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {}
    if (alive) continue;
    try {
      unlinkSync(join(BACKUP_DIR, f));
      removed++;
    } catch {}
  }
  return removed;
}

export function pruneBackups(max = MAX_BACKUPS) {
  const removed = [];
  for (const file of listBackups().slice(max)) {
    try {
      unlinkSync(join(BACKUP_DIR, file.file));
      removed.push(file.file);
    } catch {}
  }
  return removed;
}

// Embed referenced uploads into a freshly vacuumed backup file so a single
// .db is self-contained (images survive restore). Skips the entity scan when
// there are no upload files on disk and prefilters rows in SQL so only notes
// that actually mention /uploads/ are read into JS.
export function embedUploadsInto(backupPath) {
  if (listUploadFiles().length === 0) return 0;
  const backupDb = new Database(backupPath);
  try {
    const rows = backupDb
      .prepare(
        "SELECT content, cover FROM entities WHERE content LIKE '%/uploads/%' OR cover LIKE '%/uploads/%'",
      )
      .all();
    if (rows.length === 0) return 0;
    const refs = new Set();
    for (const row of rows) {
      for (const f of scanUploadRefs(row.content)) refs.add(f);
      const coverRef = scanCoverRef(row.cover);
      if (coverRef) refs.add(coverRef);
    }
    if (refs.size === 0) return 0;
    backupDb.exec(
      "CREATE TABLE IF NOT EXISTS upload_files (name TEXT PRIMARY KEY, data BLOB)",
    );
    const ins = backupDb.prepare(
      "INSERT OR REPLACE INTO upload_files (name, data) VALUES (?, ?)",
    );
    let embedded = 0;
    for (const name of refs) {
      const buf = readUpload(name);
      if (buf) {
        ins.run(name, buf);
        embedded++;
      }
    }
    return embedded;
  } finally {
    backupDb.close();
  }
}
