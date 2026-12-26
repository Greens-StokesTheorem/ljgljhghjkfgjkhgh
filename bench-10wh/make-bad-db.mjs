// Bad-condition fixture: adds N (default 3500) distinct tag names to live
// entities of a dataset copy, so GET /api/tags must return a multi-thousand-tag
// payload instead of the 10 tags in the stock datasets.
//
// Usage: node bench-10wh/make-bad-db.mjs <path/to/workspace.db> [distinct=3500]
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, "../backend/package.json"));
const Database = require("better-sqlite3");

const dbPath = process.argv[2];
const distinct = Number(process.argv[3] || 3500);
if (!dbPath) {
  console.error("usage: node make-bad-db.mjs <workspace.db> [distinct]");
  process.exit(1);
}

const db = new Database(dbPath);
db.pragma("journal_mode = WAL");

function parseTags(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const shared = ["study", "work", "exam", "personal"];
const rows = db
  .prepare(
    "SELECT id, tags FROM entities WHERE deleted_at IS NULL ORDER BY id LIMIT ?",
  )
  .all(distinct);
if (rows.length < distinct) {
  throw new Error(`dataset only has ${rows.length} live entities`);
}

const update = db.prepare("UPDATE entities SET tags = ? WHERE id = ?");
const t0 = performance.now();
const run = db.transaction(() => {
  rows.forEach((row, i) => {
    const tags = parseTags(row.tags);
    const tag = `topic-area-${String(i).padStart(4, "0")}`;
    if (!tags.includes(tag)) tags.push(tag);
    if (i % 3 === 0) tags.push(shared[i % shared.length]);
    if (i % 11 === 0) tags.push("study");
    update.run(JSON.stringify(tags), row.id);
  });
});
run();
db.pragma("wal_checkpoint(TRUNCATE)");
const counts = db
  .prepare(
    "SELECT count(*) AS entities, sum(deleted_at IS NULL) AS live FROM entities",
  )
  .get();
db.close();
console.log(
  `injected ${distinct} distinct tags into ${dbPath} in ${(performance.now() - t0).toFixed(0)}ms (live=${counts.live}/${counts.entities})`,
);
