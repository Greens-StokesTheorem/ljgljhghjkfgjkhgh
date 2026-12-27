// Direct import round-trip verification for an env copy's backend.
// usage: node bench-10wh/verify-import.mjs <envDir> <payload.json> [--no-snapshot] [--reexport-out=file]
// Loads the env's own db/database.js + routes/export.js, snapshots search_text
// and FTS state, runs performImport(payload), then asserts search_text/FTS are
// recomputed identically and a fresh buildBackupPayload() matches the input.
import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import { pathToFileURL } from "url";

const envDir = process.argv[2];
const payloadPath = process.argv[3];
const snapshotBefore = !process.argv.includes("--no-snapshot");
const reexportOutArg = process.argv.find((a) => a.startsWith("--reexport-out="));
const backend = path.join(envDir, "backend");

const { default: db } = await import(
  pathToFileURL(path.join(backend, "db", "database.js")).href
);
const { performImport, buildBackupPayload } = await import(
  pathToFileURL(path.join(backend, "routes", "export.js")).href
);

function stats() {
  const entityCount = db.prepare("SELECT count(*) c FROM entities").get().c;
  const searchBytes = db
    .prepare("SELECT coalesce(sum(length(search_text)),0) s FROM entities")
    .get().s;
  const h = createHash("sha256");
  for (const r of db
    .prepare("SELECT id, coalesce(search_text,'') st FROM entities ORDER BY id")
    .iterate()) {
    h.update(r.id);
    h.update("\0");
    h.update(r.st);
    h.update("\0");
  }
  let ftsIntegrity = "ok";
  try {
    db.prepare(
      "INSERT INTO entities_fts(entities_fts) VALUES('integrity-check')",
    ).run();
  } catch (e) {
    ftsIntegrity = e.message;
  }
  const longest = db
    .prepare(
      "SELECT search_text FROM entities WHERE length(search_text) > 50 ORDER BY length(search_text) DESC LIMIT 1",
    )
    .get();
  let token = null;
  let ftsMatches = null;
  if (longest) {
    const m = /[A-Za-z]{5,}/.exec(longest.search_text || "");
    if (m) {
      token = m[0];
      try {
        ftsMatches = db
          .prepare("SELECT count(*) c FROM entities_fts WHERE entities_fts MATCH ?")
          .get(`"${token}"`).c;
      } catch (e) {
        ftsMatches = `err:${e.message}`;
      }
    }
  }
  return {
    entityCount,
    searchBytes,
    searchHash: h.digest("hex"),
    ftsIntegrity,
    token,
    ftsMatches,
  };
}

const payload = JSON.parse(fs.readFileSync(payloadPath, "utf8"));
const hasSearchTextKey =
  Array.isArray(payload.entities) &&
  payload.entities.some((e) => Object.prototype.hasOwnProperty.call(e, "search_text"));

const before = stats();
const inputJson = JSON.stringify(payload);
const t0 = performance.now();
const result = performImport(payload, { snapshotBefore });
const importMs = Math.round(performance.now() - t0);
const after = stats();

const reexport = buildBackupPayload();
const reexportJson = JSON.stringify(reexport);
const roundtripIdentical = reexportJson === inputJson;
if (reexportOutArg) {
  fs.writeFileSync(reexportOutArg.slice("--reexport-out=".length), reexportJson);
}
let firstDiff = null;
if (!roundtripIdentical) {
  const minLen = Math.min(reexportJson.length, inputJson.length);
  for (let i = 0; i < minLen; i++) {
    if (reexportJson[i] !== inputJson[i]) {
      firstDiff = {
        index: i,
        input: inputJson.slice(Math.max(0, i - 60), i + 80),
        output: reexportJson.slice(Math.max(0, i - 60), i + 80),
      };
      break;
    }
  }
  if (!firstDiff)
    firstDiff = { index: minLen, inputLen: inputJson.length, outputLen: reexportJson.length };
}

const summary = {
  envDir,
  payloadBytes: Buffer.byteLength(inputJson),
  entitiesInPayload: payload.entities?.length,
  hasSearchTextKey,
  importMs,
  result,
  before,
  after,
  searchRecomputedIdentical:
    before.searchHash === after.searchHash &&
    before.searchBytes === after.searchBytes &&
    before.entityCount === after.entityCount,
  ftsRecomputedIdentical:
    before.ftsIntegrity === "ok" &&
    after.ftsIntegrity === "ok" &&
    before.ftsMatches === after.ftsMatches &&
    before.ftsMatches !== null,
  roundtripIdentical,
  reexportHasSearchTextKey: reexport.entities.some((e) =>
    Object.prototype.hasOwnProperty.call(e, "search_text"),
  ),
  reexportBytes: Buffer.byteLength(reexportJson),
  firstDiff,
  ok:
    !hasSearchTextKey &&
    before.searchHash === after.searchHash &&
    before.searchBytes === after.searchBytes &&
    before.entityCount === after.entityCount &&
    after.ftsIntegrity === "ok" &&
    before.ftsMatches === after.ftsMatches &&
    reexport.entities.every(
      (e) => !Object.prototype.hasOwnProperty.call(e, "search_text"),
    ),
};
console.log(JSON.stringify(summary, null, 2));
db.close();
process.exit(summary.ok ? 0 : 1);
