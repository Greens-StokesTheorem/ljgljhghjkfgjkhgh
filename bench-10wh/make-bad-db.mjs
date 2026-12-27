// Derive a "bad conditions" vault dataset from large.db:
//   + 1,200 duplicate-titled notes (same title -> filenames -2..-1200)
//   + 200 special-character titles (sanitize collisions)
//   + large props: 25 props x ~120 chars on 400 entities (10,000 rows)
// usage: node make-bad-db.mjs <large.db> <out.db>
import fs from "fs";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const Database = require("/Users/autumn/Documents/syncedspace/backend/node_modules/better-sqlite3");

const src = process.argv[2];
const out = process.argv[3];
if (!src || !out) {
  console.error("usage: node make-bad-db.mjs <large.db> <out.db>");
  process.exit(1);
}
fs.copyFileSync(src, out);
const db = new Database(out);
const now = new Date().toISOString();

const doc = (marker) =>
  JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: `Bad-condition note ${marker}. ` + "lorem ipsum ".repeat(80) }] },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Details" }] },
      { type: "bulletList", content: [1, 2, 3].map((i) => ({ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: `item ${i} of ${marker}` }] }] })) },
    ],
  });

const ins = db.prepare(
  "INSERT INTO entities (id, type, title, content, created_at, updated_at, search_text) VALUES (?, 'note', ?, ?, ?, ?, ?)",
);
const insProp = db.prepare("INSERT INTO entity_props (entity_id, key, value) VALUES (?, ?, ?)");
const tx = db.transaction(() => {
  for (let i = 0; i < 1200; i++) {
    ins.run(`10wh-dup-${String(i).padStart(4, "0")}`, "10wh Duplicate Note", doc(`dup-${i}`), now, now, `bad duplicate ${i}`);
  }
  for (let i = 0; i < 200; i++) {
    ins.run(`10wh-special-${String(i).padStart(3, "0")}`, `10wh / Special: note #${i}? <x> | "q" %`, doc(`special-${i}`), now, now, `special ${i}`);
  }
  const entities = db.prepare("SELECT id FROM entities WHERE deleted_at IS NULL AND id NOT LIKE '10wh-%' ORDER BY rowid LIMIT 400").all();
  const longVal = "value-✓-" + "abcdefghij".repeat(12); // ~126 chars
  for (const e of entities) {
    for (let k = 1; k <= 25; k++) {
      const key = `BigProp ${String(k).padStart(2, "0")}`;
      insProp.run(e.id, key, `${longVal} #${k}`);
    }
  }
});
tx();
console.log(
  JSON.stringify({
    out,
    entities: db.prepare("SELECT count(*) c FROM entities WHERE deleted_at IS NULL").get().c,
    props: db.prepare("SELECT count(*) c FROM entity_props").get().c,
    propsBytes: db.prepare("SELECT sum(length(value)) s FROM entity_props").get().s,
  }),
);
db.close();
