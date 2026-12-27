// Median one-time v18 index build cost: copies the dataset once, then repeats
// drop-all-9-indexes + time the shipped CREATE INDEX block N times.
//   node bench-10wh/migration-bench.mjs large [runs]
//   node bench-10wh/migration-bench.mjs huge [runs]
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WH = "/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh";
const tree = path.resolve(__dirname, "..");
const Database = createRequire(path.join(tree, "backend/package.json"))("better-sqlite3");
const dataset = process.argv[2] || "large";
const runs = Number(process.argv[3] || 5);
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
const src = path.join(WH, "datasets", `${dataset}.db`);
const scratchDir = path.join(__dirname, "scratch");
fs.mkdirSync(scratchDir, { recursive: true });
const dst = path.join(scratchDir, `${dataset}-mb.db`);
for (const s of ["", "-wal", "-shm"]) {
  try {
    fs.unlinkSync(dst + s);
  } catch {}
}
fs.copyFileSync(src, dst);
const db = new Database(dst);
// warm the table pages so we measure index build, not first-touch disk I/O
db.prepare("SELECT COUNT(*), SUM(length(title)) FROM entities").get();
const dbSrc = fs.readFileSync(path.join(tree, "backend/db/database.js"), "utf8");
const m = dbSrc.match(/db\.exec\(`(\s*CREATE INDEX IF NOT EXISTS[\s\S]*?)`\);/);
if (!m) throw new Error("v18 index block not found");
const INDEX_SQL = m[1];
const times = [];
for (let i = 0; i < runs; i++) {
  for (const n of INDEXES) db.exec(`DROP INDEX IF EXISTS ${n}`);
  const t = performance.now();
  const tx = db.transaction(() => db.exec(INDEX_SQL));
  tx();
  times.push(performance.now() - t);
}
db.pragma("wal_checkpoint(TRUNCATE)");
const sorted = [...times].sort((a, b) => a - b);
const med = sorted.length % 2 ? sorted[sorted.length >> 1] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
console.log(
  JSON.stringify({
    dataset,
    runs,
    medianMs: +med.toFixed(1),
    minMs: +sorted[0].toFixed(1),
    maxMs: +sorted[sorted.length - 1].toFixed(1),
    allMs: times.map((x) => +x.toFixed(1)),
    dbBytes: fs.statSync(dst).size,
  }),
);
db.close();
