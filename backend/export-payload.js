// Pure JSON backup payload builder shared by the main thread (buildBackupPayload)
// and the export worker (export-worker.js). Sync + heavy so callers that care
// about event-loop latency must run it off the main thread via the worker.
import {
  scanUploadRefs,
  scanCoverRef,
  readUpload,
} from "./uploads-store.js";

// Every persisted entity column except the derived `search_text` column.
// `search_text` is rebuilt by both import paths (performImport and the .db
// backup restore) with extractSearchText(content), so shipping it in the JSON
// payload only inflated exports by ~36% (67 MB on a 24k-entity workspace).
export const ENTITY_EXPORT_COLUMNS = [
  "id",
  "type",
  "title",
  "content",
  "status",
  "position",
  "completed",
  "due_date",
  "category_id",
  "created_at",
  "updated_at",
  "deleted_at",
  "recurrence",
  "tags",
  "parent_id",
  "favorited",
  "icon",
  "cover",
  "color",
  "remind_at",
];

const ENTITY_SELECT = `SELECT ${ENTITY_EXPORT_COLUMNS.join(", ")} FROM entities`;

function optionalAll(db, sql) {
  try {
    return db.prepare(sql).all();
  } catch {
    return [];
  }
}

// Read every exported table + base64 upload blobs in one consistent read
// transaction, then hand back the exact same payload shape as before.
export function buildPayloadFromDb(db, { readUploadFile = readUpload } = {}) {
  const readTables = db.transaction(() => {
    const entities = db.prepare(ENTITY_SELECT).all();

    // Embed referenced uploads (base64) so the payload is self-contained.
    // Covers live in the `cover` column, not in content — include both.
    const refs = new Set();
    for (const e of entities) {
      for (const f of scanUploadRefs(e.content)) refs.add(f);
      const coverRef = scanCoverRef(e.cover);
      if (coverRef) refs.add(coverRef);
    }

    return {
      refs,
      tables: {
        entities,
        categories: db.prepare("SELECT * FROM categories").all(),
        columns: db.prepare("SELECT * FROM kanban_columns").all(),
        links: db.prepare("SELECT * FROM entity_links").all(),
        versions: db.prepare("SELECT * FROM entity_versions").all(),
        props: db.prepare("SELECT * FROM entity_props").all(),
        cards: optionalAll(db, "SELECT * FROM cards"),
        reviews: optionalAll(db, "SELECT * FROM reviews"),
        saved_views: optionalAll(db, "SELECT * FROM saved_views"),
        focus_sessions: optionalAll(db, "SELECT * FROM focus_sessions"),
        daily_timeline: optionalAll(db, "SELECT * FROM daily_timeline"),
        settings: db.prepare("SELECT * FROM settings").all(),
        templates: db.prepare("SELECT * FROM templates").all(),
      },
    };
  });

  const { refs, tables } = readTables();

  // File reads happen after the read transaction commits so the snapshot lock
  // is released before touching disk.
  const uploads = {};
  for (const name of refs) {
    const buf = readUploadFile(name);
    if (buf) uploads[name] = buf.toString("base64");
  }

  return { ...tables, uploads };
}
