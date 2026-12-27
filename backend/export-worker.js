// Worker thread: builds the JSON backup payload + JSON.stringify off the main
// event loop using its own read-only SQLite connection, then transfers the
// UTF-8 bytes back as a zero-copy Buffer/ArrayBuffer.
import { parentPort, workerData } from "worker_threads";
import { createHash } from "crypto";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import Database from "better-sqlite3";
import { buildPayloadFromDb } from "./export-payload.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const dbPath = workerData?.dbPath || join(__dirname, "workspace.db");

let db = null;
try {
  db = new Database(dbPath, { readonly: true, fileMustExist: true });
  db.pragma("busy_timeout = 5000");
  db.pragma("query_only = ON");

  let payload = buildPayloadFromDb(db);
  db.close();
  db = null;

  const json = JSON.stringify(payload);
  payload = null;
  const buf = Buffer.from(json, "utf8");

  // Large strings get a dedicated ArrayBuffer we can transfer without a copy;
  // tiny payloads come from Node's shared Buffer pool, so copy them out first.
  let out = buf;
  if (buf.byteOffset !== 0 || buf.byteLength !== buf.buffer.byteLength) {
    out = Buffer.allocUnsafeSlow(buf.byteLength);
    buf.copy(out);
  }
  // Compute the weak ETag here too (same format Express's res.json emits) so
  // the main thread doesn't have to SHA-1 a 100+ MB body before sending it.
  const hash = createHash("sha1")
    .update(out)
    .digest("base64")
    .substring(0, 27);
  const etag = `W/"${out.length.toString(16)}-${hash}"`;
  parentPort.postMessage({ ok: true, buffer: out, etag }, [out.buffer]);
} catch (err) {
  try {
    if (db) db.close();
  } catch {}
  parentPort.postMessage({ ok: false, error: err?.message || String(err) });
}
