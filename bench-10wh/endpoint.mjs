// Endpoint-level latency/payload/correctness harness for GET /api/tags (after)
// and GET /api/entities (before TagEditor fetch).
//
// Usage:
//   node bench-10wh/endpoint.mjs --base http://localhost:3987 --path /api/tags \
//     --label after-huge --db /path/to/workspace.db --mode tags --n 15 \
//     [--out bench-10wh/results/endpoint-after-huge.json]
//
// --db + --mode computes the expected unique tag set straight from SQLite
// (mode=tags: all live entities; mode=entities: legacy getEntities listing,
// which hides YYYY-MM-DD daily notes) and compares it with the API response.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, "../backend/package.json"));
const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  args[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
}
const BASE = args.base || "http://localhost:3987";
const URL_PATH = args.path || "/api/tags";
const LABEL = args.label || "endpoint";
const N = Number(args.n || 15);
const DB = args.db;
const MODE = args.mode || "tags";
const OUT =
  args.out || path.join(__dirname, "results", `endpoint-${LABEL}.json`);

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

function expectedFromDb(dbPath, mode) {
  const Database = require("better-sqlite3");
  const db = new Database(dbPath, { readonly: true });
  let rows;
  if (mode === "entities") {
    rows = db
      .prepare(
        `SELECT tags FROM entities
         WHERE deleted_at IS NULL
           AND title NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`,
      )
      .all();
  } else {
    rows = db
      .prepare("SELECT tags FROM entities WHERE deleted_at IS NULL")
      .all();
  }
  const set = new Set();
  for (const r of rows) {
    for (const t of parseTags(r.tags)) {
      if (typeof t === "string" && t.trim()) set.add(t.trim());
    }
  }
  db.close();
  return [...set].sort();
}

const times = [];
let bytes = 0;
let lastStatus = 0;
let compare = null;
for (let i = 0; i < N; i++) {
  const t0 = performance.now();
  const res = await fetch(`${BASE}${URL_PATH}`);
  const text = await res.text();
  const ms = performance.now() - t0;
  lastStatus = res.status;
  bytes = Buffer.byteLength(text);
  times.push(ms);
  if (i === 0) {
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {}
    if (Array.isArray(parsed)) {
      let tagList = null;
      if (parsed.every((x) => typeof x === "string")) {
        tagList = parsed;
      } else if (MODE === "entities" && parsed.every((x) => x && typeof x === "object")) {
        const set = new Set();
        for (const e of parsed) {
          for (const t of parseTags(e.tags)) {
            if (typeof t === "string" && t.trim()) set.add(t.trim());
          }
        }
        tagList = [...set].sort();
      }
      if (tagList) {
        const sorted = [...tagList].sort();
        const isSorted = JSON.stringify(tagList) === JSON.stringify(sorted);
        const unique = new Set(tagList).size;
        compare = {
          responseCount: parsed.length,
          count: tagList.length,
          unique,
          sorted: isSorted,
          first: tagList[0],
          last: tagList[tagList.length - 1],
        };
        if (DB) {
          const expected = expectedFromDb(DB, MODE);
          const actual = [...new Set(tagList)].sort();
          const actualSet = new Set(actual);
          const expectedSet = new Set(expected);
          const missing = expected.filter((t) => !actualSet.has(t));
          const extra = actual.filter((t) => !expectedSet.has(t));
          compare.expectedCount = expected.length;
          compare.matchesExpectedSet = missing.length === 0 && extra.length === 0;
          compare.missingSample = missing.slice(0, 5);
          compare.extraSample = extra.slice(0, 5);
        }
      }
    }
  }
}
const sortedTimes = [...times].sort((a, b) => a - b);
const result = {
  label: LABEL,
  url: `${BASE}${URL_PATH}`,
  status: lastStatus,
  bytes,
  runs: N,
  medianMs: +sortedTimes[Math.floor(N / 2)].toFixed(2),
  minMs: +sortedTimes[0].toFixed(2),
  maxMs: +sortedTimes[N - 1].toFixed(2),
  firstMs: +times[0].toFixed(2),
  compare,
  when: new Date().toISOString(),
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
