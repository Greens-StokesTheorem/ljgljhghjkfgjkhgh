// Schema v18 migration verification + timing.
//   node bench-10wh/migration-test.mjs <dataset>        # e.g. large | huge | small | empty
//
// 1. Times the one-time v18 index build on a v17 copy of the dataset.
// 2. Verifies EXPLAIN QUERY PLAN for the hot queries uses the new indexes.
// 3. Verifies idempotency: running the startup index block again is a no-op.
// 4. Verifies never-downgrade: a copy at user_version 19 with indexes dropped
//    gets every index on startup and keeps user_version 19.
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WH = "/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh";
const tree = path.resolve(__dirname, "..");
const Database = createRequire(path.join(tree, "backend/package.json"))("better-sqlite3");
const dataset = process.argv[2] || "large";
const scratchDir = path.join(__dirname, "scratch");
fs.mkdirSync(scratchDir, { recursive: true });

const INDEXES = [
  "idx_entities_parent",
  "idx_entities_note_title",
  "idx_entity_links_target",
  "idx_entity_versions_entity",
  "idx_daily_timeline_entity",
  "idx_cards_entity",
  "idx_reviews_reviewed_at",
  "idx_entities_completed_updated",
  "idx_entities_note_created",
];
// Pull the exact startup index block out of backend/db/database.js so this test
// exercises the shipped SQL, not a copy.
const dbSrc = fs.readFileSync(path.join(tree, "backend/db/database.js"), "utf8");
const m = dbSrc.match(/db\.exec\(`(\s*CREATE INDEX IF NOT EXISTS[\s\S]*?)`\);/);
if (!m) throw new Error("could not locate v18 CREATE INDEX block in database.js");
const INDEX_SQL = m[1];

function copyDataset(src, dst) {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      fs.unlinkSync(dst + suffix);
    } catch {}
  }
  fs.copyFileSync(src, dst);
}
function indexNames(db) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%' ORDER BY name")
    .all()
    .map((r) => r.name);
}
function sizeOf(p) {
  let n = 0;
  for (const suffix of ["", "-wal"]) {
    try {
      n += fs.statSync(p + suffix).size;
    } catch {}
  }
  return n;
}
function runIndexBlock(db) {
  const tx = db.transaction(() => {
    db.exec(INDEX_SQL);
    if (db.pragma("user_version", { simple: true }) < 18) {
      db.pragma("user_version = 18");
    }
  });
  tx();
}

const src = dataset === "empty" ? null : path.join(WH, "datasets", `${dataset}.db`);
console.log(`== dataset: ${dataset}`);
if (src) {
  // ---- 1. one-time index build on a v17 copy
  const c1 = path.join(scratchDir, `${dataset}-v17.db`);
  copyDataset(src, c1);
  let db = new Database(c1);
  const before = { version: db.pragma("user_version", { simple: true }), idx: indexNames(db), bytes: sizeOf(c1) };
  console.log(`before: user_version=${before.version} existing idx_*=${before.idx.length} size=${(before.bytes / 1048576).toFixed(1)}MB`);
  const t0 = performance.now();
  runIndexBlock(db);
  const buildMs = performance.now() - t0;
  db.pragma("wal_checkpoint(TRUNCATE)");
  const after = { version: db.pragma("user_version", { simple: true }), idx: indexNames(db), bytes: sizeOf(c1) };
  const added = INDEXES.filter((n) => after.idx.includes(n));
  console.log(`one-time v18 index build: ${buildMs.toFixed(1)}ms, user_version ${before.version}->${after.version}, indexes added=${added.length}/${INDEXES.length}, size ${(before.bytes / 1048576).toFixed(1)}MB -> ${(after.bytes / 1048576).toFixed(1)}MB (+${((after.bytes - before.bytes) / 1048576).toFixed(1)}MB)`);
  if (after.version !== Math.max(18, before.version)) throw new Error("wrong user_version after build");
  if (added.length !== INDEXES.length) throw new Error("missing indexes: " + INDEXES.filter((n) => !added.includes(n)));

  // ---- 2. re-run startup block (idempotent no-op)
  const t1 = performance.now();
  runIndexBlock(db);
  const againMs = performance.now() - t1;
  console.log(`idempotent re-run (indexes already present): ${againMs.toFixed(2)}ms, user_version=${db.pragma("user_version", { simple: true })}, idx_*=${indexNames(db).length}`);
  if (db.pragma("user_version", { simple: true }) !== after.version) throw new Error("user_version changed on re-run");
  if (indexNames(db).length !== after.idx.length) throw new Error("index count changed on re-run");
  db.close();

  // ---- 3. never downgrade: user_version 19 + no v18 indexes -> all indexes, stays 19
  const c2 = path.join(scratchDir, `${dataset}-v19.db`);
  copyDataset(src, c2);
  db = new Database(c2);
  db.pragma("user_version = 19");
  for (const n of INDEXES) db.exec(`DROP INDEX IF EXISTS ${n}`);
  console.log(`v19-without-indexes before: user_version=${db.pragma("user_version", { simple: true })} idx_*=${indexNames(db).length}`);
  const t2 = performance.now();
  runIndexBlock(db);
  const repairMs = performance.now() - t2;
  const repaired = INDEXES.filter((n) => indexNames(db).includes(n));
  console.log(`v19-without-indexes after: user_version=${db.pragma("user_version", { simple: true })} indexes restored=${repaired.length}/${INDEXES.length} in ${repairMs.toFixed(1)}ms`);
  if (db.pragma("user_version", { simple: true }) !== 19) throw new Error("user_version was downgraded from 19");
  if (repaired.length !== INDEXES.length) throw new Error("v19 DB did not get all indexes");
  db.close();
} else {
  // Fresh/empty DB: build the base schema by running the shipped database.js in a temp dir.
  const freshDir = path.join(scratchDir, "fresh-v18");
  fs.rmSync(freshDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(freshDir, "db"), { recursive: true });
  fs.copyFileSync(path.join(tree, "backend/db/database.js"), path.join(freshDir, "db/database.js"));
  fs.copyFileSync(path.join(tree, "backend/search-text.js"), path.join(freshDir, "search-text.js"));
  fs.writeFileSync(path.join(freshDir, "package.json"), JSON.stringify({ type: "module" }));
  fs.symlinkSync(fs.realpathSync(path.join(tree, "backend/node_modules")), path.join(freshDir, "node_modules"));
  const t0 = performance.now();
  const mod = await import(path.join(freshDir, "db/database.js") + `?t=${Date.now()}`);
  const ms = performance.now() - t0;
  const db = mod.default;
  const idx = indexNames(db);
  console.log(`fresh DB init (full schema v1→v18): ${ms.toFixed(1)}ms, user_version=${db.pragma("user_version", { simple: true })}, indexes=${idx.length}/${INDEXES.length}`);
  if (db.pragma("user_version", { simple: true }) !== 18) throw new Error("fresh DB not at v18");
  if (INDEXES.some((n) => !idx.includes(n))) throw new Error("fresh DB missing indexes");
  db.close();
}

// ---- 4. query plans on the migrated v17 copy (or fresh DB)
const planDbPath = src ? path.join(scratchDir, `${dataset}-v17.db`) : path.join(scratchDir, "fresh-v18/workspace.db");
const pdb = new Database(planDbPath, { readonly: true });
const plans = [
  ["daily find-or-create", "SELECT * FROM entities WHERE title = ? AND type = 'note' AND deleted_at IS NULL", ["2026-12-26"]],
  ["daily days + EXISTS", "SELECT e.title as date, e.id, e.content, e.created_at, e.updated_at, EXISTS(SELECT 1 FROM daily_timeline dt WHERE dt.entity_id = e.id) AS has_timeline FROM entities e WHERE e.type='note' AND e.deleted_at IS NULL AND e.title GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' ORDER BY e.title DESC", []],
  ["page children", "SELECT e.* FROM entities e WHERE e.parent_id = ? AND e.deleted_at IS NULL ORDER BY e.position ASC, e.updated_at DESC", ["x"]],
  ["backlinks", "SELECT e.* FROM entities e JOIN entity_links el ON el.target_id = ? AND el.source_id = e.id WHERE e.deleted_at IS NULL ORDER BY el.rowid", ["x"]],
  ["versions", "SELECT * FROM entity_versions WHERE entity_id = ? ORDER BY created_at DESC", ["x"]],
  ["timeline", "SELECT * FROM daily_timeline WHERE entity_id = ? ORDER BY position ASC, created_at ASC", ["x"]],
  ["timeline max", "SELECT MAX(position) as m FROM daily_timeline WHERE entity_id = ?", ["x"]],
  ["cards by entity", "SELECT * FROM cards WHERE entity_id = ? ORDER BY created_at ASC", ["x"]],
  [
    "insights completedPerDay",
    "SELECT date(updated_at) AS day, COUNT(*) AS count FROM entities WHERE completed = 1 AND deleted_at IS NULL AND julianday(updated_at) >= julianday('now', '-13 days') GROUP BY date(updated_at)",
    [],
  ],
  [
    "insights completedInRange",
    "SELECT COUNT(*) AS c FROM entities WHERE completed = 1 AND deleted_at IS NULL AND julianday(updated_at) >= julianday('now', ?) AND julianday(updated_at) < julianday('now', ?)",
    ["-13 days", "-6 days"],
  ],
  [
    "insights notesCreated",
    "SELECT COUNT(*) AS c FROM entities WHERE type = 'note' AND deleted_at IS NULL AND julianday(created_at) >= julianday('now', ?) AND julianday(created_at) < julianday('now', ?)",
    ["-13 days", "-6 days"],
  ],
  [
    "insights reviews30",
    "SELECT COUNT(*) AS c FROM reviews WHERE julianday(reviewed_at) >= julianday('now', '-30 days')",
    [],
  ],
  [
    "insights correct30",
    "SELECT COUNT(*) AS c FROM reviews WHERE grade >= 2 AND julianday(reviewed_at) >= julianday('now', '-30 days')",
    [],
  ],
];
let ok = true;
for (const [label, sql, params] of plans) {
  const rows = pdb.prepare("EXPLAIN QUERY PLAN " + sql).all(...params);
  const detail = rows.map((r) => r.detail).join(" | ");
  const usesIdx = /USING (COVERING )?INDEX idx_/.test(detail);
  console.log(`${usesIdx ? "OK  " : "FAIL"} plan ${label.padEnd(28)} ${detail}`);
  if (!usesIdx) ok = false;
}
if (src) {
  const all = pdb.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%'").get().c;
  console.log(`total idx_* indexes: ${all}`);
}
pdb.close();
if (!ok) process.exit(1);
