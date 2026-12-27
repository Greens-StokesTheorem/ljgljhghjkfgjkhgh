import Database from "better-sqlite3";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { extractSearchText, extractPreviewInfo } from "../search-text.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const dbPath = join(__dirname, "..", "workspace.db");
const db = new Database(dbPath);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

const version = db.pragma("user_version", { simple: true });

if (version < 1) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      color TEXT
    );

    CREATE TABLE IF NOT EXISTS entities (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '{}',
      status TEXT,
      position INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      due_date TEXT,
      category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS entity_links (
      source_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
      target_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
      PRIMARY KEY (source_id, target_id)
    );

    CREATE TABLE IF NOT EXISTS kanban_columns (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      position INTEGER NOT NULL
    );
  `);

  const seedCols = db.prepare(
    "INSERT OR IGNORE INTO kanban_columns (id, name, position) VALUES (?, ?, ?)",
  );
  seedCols.run("todo", "To Do", 0);
  seedCols.run("in_progress", "In Progress", 1);
  seedCols.run("done", "Done", 2);

  db.pragma("user_version = 1");
}

if (db.pragma("user_version", { simple: true }) < 2) {
  try {
    db.exec(
      `ALTER TABLE entities ADD COLUMN completed INTEGER NOT NULL DEFAULT 0`,
    );
  } catch {}
  db.exec(
    `UPDATE entities SET completed = 1, status = NULL WHERE status = 'done'`,
  );
  db.pragma("user_version = 2");
}

db.exec(`CREATE TABLE IF NOT EXISTS kanban_columns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  position INTEGER NOT NULL
)`);

if (db.pragma("user_version", { simple: true }) < 3) {
  try {
    db.exec(
      `ALTER TABLE entities ADD COLUMN position INTEGER NOT NULL DEFAULT 0`,
    );
  } catch {}
  // backfill positions per status based on created_at
  try {
    const statuses = db
      .prepare(`SELECT DISTINCT status FROM entities WHERE type='task'`)
      .all();
    for (const row of statuses) {
      const status = row.status;
      const tasks =
        status === null
          ? db
              .prepare(
                `SELECT id FROM entities WHERE type='task' AND status IS NULL ORDER BY datetime(created_at) ASC, rowid ASC`,
              )
              .all()
          : db
              .prepare(
                `SELECT id FROM entities WHERE type='task' AND status = ? ORDER BY datetime(created_at) ASC, rowid ASC`,
              )
              .all(status);
      const upd = db.prepare(`UPDATE entities SET position = ? WHERE id = ?`);
      tasks.forEach((t, idx) => upd.run(idx, t.id));
    }
  } catch {}
  db.pragma("user_version = 3");
}

if (db.pragma("user_version", { simple: true }) < 4) {
  try {
    db.exec(`ALTER TABLE entities ADD COLUMN deleted_at TEXT`);
  } catch {}
  try {
    db.exec(`ALTER TABLE entities ADD COLUMN recurrence TEXT`);
  } catch {}
  db.exec(`CREATE TABLE IF NOT EXISTS entity_versions (
    id TEXT PRIMARY KEY,
    entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    title TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  db.pragma("user_version = 4");
}

if (db.pragma("user_version", { simple: true }) < 5) {
  try {
    db.exec(`ALTER TABLE entities ADD COLUMN tags TEXT DEFAULT '[]'`);
  } catch {}
  db.pragma("user_version = 5");
}

if (db.pragma("user_version", { simple: true }) < 6) {
  db.exec(`CREATE TABLE IF NOT EXISTS entity_props (
    entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT,
    PRIMARY KEY (entity_id, key)
  )`);
  db.pragma("user_version = 6");
}

if (db.pragma("user_version", { simple: true }) < 7) {
  try {
    db.exec(
      `ALTER TABLE entities ADD COLUMN parent_id TEXT REFERENCES entities(id) ON DELETE CASCADE`,
    );
  } catch {}
  db.pragma("user_version = 7");
}

if (db.pragma("user_version", { simple: true }) < 8) {
  try {
    db.exec(
      `ALTER TABLE entities ADD COLUMN favorited INTEGER NOT NULL DEFAULT 0`,
    );
  } catch {}
  db.pragma("user_version = 8");
}

if (db.pragma("user_version", { simple: true }) < 9) {
  try {
    db.exec(`ALTER TABLE entities ADD COLUMN icon TEXT`);
  } catch {}
  try {
    db.exec(`ALTER TABLE entities ADD COLUMN cover TEXT`);
  } catch {}
  db.pragma("user_version = 9");
}

if (db.pragma("user_version", { simple: true }) < 10) {
  // Plain-text search column + FTS5 index, settings, and templates.
  try {
    db.exec(`ALTER TABLE entities ADD COLUMN search_text TEXT`);
  } catch {}
  // Drop + recreate so a previously half-applied migration self-heals.
  db.exec(`
    DROP TRIGGER IF EXISTS entities_ai;
    DROP TRIGGER IF EXISTS entities_ad;
    DROP TRIGGER IF EXISTS entities_au;
    DROP TABLE IF EXISTS entities_fts;
    CREATE VIRTUAL TABLE entities_fts USING fts5(title, search_text, tags);
    CREATE TRIGGER IF NOT EXISTS entities_ai AFTER INSERT ON entities BEGIN
      INSERT INTO entities_fts(rowid, title, search_text, tags) VALUES (new.rowid, new.title, COALESCE(new.search_text,''), COALESCE(new.tags,'[]'));
    END;
    CREATE TRIGGER IF NOT EXISTS entities_ad AFTER DELETE ON entities BEGIN
      DELETE FROM entities_fts WHERE rowid = old.rowid;
    END;
    CREATE TRIGGER IF NOT EXISTS entities_au AFTER UPDATE OF title, search_text, tags ON entities BEGIN
      DELETE FROM entities_fts WHERE rowid = old.rowid;
      INSERT INTO entities_fts(rowid, title, search_text, tags) VALUES (new.rowid, new.title, COALESCE(new.search_text,''), COALESCE(new.tags,'[]'));
    END;
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      icon TEXT,
      content TEXT NOT NULL DEFAULT '{"type":"doc","content":[]}',
      props TEXT,
      category_id TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);
  // Backfill search_text for existing rows (triggers keep FTS in sync).
  const rows = db.prepare("SELECT id, content FROM entities").all();
  const upd = db.prepare("UPDATE entities SET search_text = ? WHERE id = ?");
  const txn = db.transaction(() => {
    for (const r of rows) {
      upd.run(extractSearchText(r.content), r.id);
    }
  });
  txn();
  db.pragma("user_version = 10");
}

if (db.pragma("user_version", { simple: true }) < 11) {
  try {
    db.exec(`ALTER TABLE entities ADD COLUMN remind_at TEXT`);
  } catch {}
  db.pragma("user_version = 11");
}

if (db.pragma("user_version", { simple: true }) < 12) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
      front TEXT NOT NULL,
      back TEXT NOT NULL,
      due TEXT NOT NULL,
      interval INTEGER NOT NULL DEFAULT 0,
      ease REAL NOT NULL DEFAULT 2.5,
      reps INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      grade INTEGER NOT NULL,
      reviewed_at TEXT DEFAULT (datetime('now'))
    );
  `);
  db.pragma("user_version = 12");
}

if (db.pragma("user_version", { simple: true }) < 13) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS saved_views (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      query TEXT NOT NULL DEFAULT '{}',
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS focus_sessions (
      id TEXT PRIMARY KEY,
      entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      seconds INTEGER NOT NULL DEFAULT 0
    );
  `);
  db.pragma("user_version = 13");
}

// Daily-note timeline entries — isolated from entity_props so timeline writes
// never bump the daily note's updated_at (which would 409 the editor's
// autosave conflict detection).
if (db.pragma("user_version", { simple: true }) < 14) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_timeline (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
      t TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);
  db.pragma("user_version = 14");
}

// Day-planner mode: entries become checkable plan items (done toggle stays
// struck in place, ordered by time).
if (db.pragma("user_version", { simple: true }) < 15) {
  const cols = db.prepare("PRAGMA table_info(daily_timeline)").all();
  if (!cols.some((c) => c.name === "done")) {
    db.exec(
      "ALTER TABLE daily_timeline ADD COLUMN done INTEGER NOT NULL DEFAULT 0",
    );
  }
  db.pragma("user_version = 15");
}

if (db.pragma("user_version", { simple: true }) < 16) {
  const cols = db.prepare("PRAGMA table_info(daily_timeline)").all();
  if (!cols.some((c) => c.name === "position")) {
    db.exec("ALTER TABLE daily_timeline ADD COLUMN position REAL");
  }
  if (!cols.some((c) => c.name === "kind")) {
    db.exec("ALTER TABLE daily_timeline ADD COLUMN kind TEXT DEFAULT 'timed'");
  }
  // Backfill position for existing rows from their t (minutes)
  try {
    db.exec(`
      UPDATE daily_timeline
      SET position = CAST(substr(t,1,2) AS INTEGER)*60 + CAST(substr(t,4,2) AS INTEGER),
          kind = 'timed'
      WHERE position IS NULL
    `);
  } catch {}
  db.pragma("user_version = 16");
}

// Per-entity color (calendar events + any entity): stored as an HSL string —
// only the hue is meaningful at render time (S/L are pinned by the theme).
if (db.pragma("user_version", { simple: true }) < 17) {
  const cols = db.prepare("PRAGMA table_info(entities)").all();
  if (!cols.some((c) => c.name === "color")) {
    db.exec("ALTER TABLE entities ADD COLUMN color TEXT");
  }
  db.pragma("user_version = 17");
}

// Schema v18 — indexes for the hot read paths: daily-note find-or-create and
// date-title lookup, nested-page children, backlinks, version history, the
// day-planner timeline, flashcards, 30-day review stats and the insights
// dashboard aggregates. The date-range indexes are expression indexes over
// julianday(col) (with partial predicates matching each query's WHERE clause)
// so Insights keeps its exact julianday() comparisons — ISO-8601 'T' and
// SQLite datetime() timestamps are normalised identically, no boundary drift.
// reviews(julianday(reviewed_at), grade) is covering, so both the all-reviews
// and grade>=2 counts are index-only. CREATE INDEX IF NOT EXISTS runs
// unconditionally so a DB whose user_version was bumped past 18 by another
// migration still gets every index; once they exist it is a cheap no-op. Only
// bump user_version when it is still < 18 so we never downgrade a newer
// schema.
const ensureV18Indexes = db.transaction(() => {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_entities_parent ON entities(parent_id);
    CREATE INDEX IF NOT EXISTS idx_entities_note_title ON entities(title) WHERE type = 'note' AND deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_entity_links_target ON entity_links(target_id, source_id);
    CREATE INDEX IF NOT EXISTS idx_entity_versions_entity ON entity_versions(entity_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_daily_timeline_entity ON daily_timeline(entity_id, position, created_at);
    CREATE INDEX IF NOT EXISTS idx_cards_entity ON cards(entity_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_reviewed_at ON reviews(julianday(reviewed_at), grade);
    CREATE INDEX IF NOT EXISTS idx_entities_completed_updated ON entities(julianday(updated_at)) WHERE completed = 1 AND deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_entities_note_created ON entities(julianday(created_at)) WHERE type = 'note' AND deleted_at IS NULL;
  `);
  if (db.pragma("user_version", { simple: true }) < 18) {
    db.pragma("user_version = 18");
  }
});
ensureV18Indexes();

// FTS5 sync trigger: only re-index when an actually indexed column changes.
// A bare `AFTER UPDATE` re-tokenized the full search_text on every metadata
// write (favorite, completed, position/reorder, due_date, props, ...),
// deleting + reinserting the row in entities_fts. Unconditional idempotent
// replacement upgrades existing DBs without bumping user_version.
db.exec(`
  DROP TRIGGER IF EXISTS entities_au;
  CREATE TRIGGER entities_au AFTER UPDATE OF title, search_text, tags ON entities BEGIN
    DELETE FROM entities_fts WHERE rowid = old.rowid;
    INSERT INTO entities_fts(rowid, title, search_text, tags) VALUES (new.rowid, new.title, COALESCE(new.search_text,''), COALESCE(new.tags,'[]'));
  END;
`);

// Supports version-history retention pruning + newest-first listing.
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_10wh_entity_versions_retention
    ON entity_versions(entity_id, created_at DESC);
`);

// Expression index so the upload integrity check can find only the entities
// that mention "/uploads/" instead of reading every entity body
// (LIKE '%/uploads/%' alone can't use an index on content). The query in
// candidateUploadRows() uses the exact same expression + `= 1` to hit it.
// Created unconditionally (cheap no-op when present) so a parallel v18/v19+
// migration that already advanced user_version can't skip it; only bump
// user_version from below 18 (never downgrade a newer schema version).
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_entities_upload_ref
  ON entities((content LIKE '%/uploads/%' OR cover LIKE '%/uploads/%'))
`);

// Covering partial index for GET /api/tags so collecting live tag suggestions
// scans a tiny tag index instead of every entity leaf page (huge workspace).
// Create it unconditionally (idempotent) so a parallel migration that already
// bumped user_version past 18 never skips or loses the index; only advance the
// schema version, never downgrade a newer DB.
db.exec(
  "CREATE INDEX IF NOT EXISTS idx_entities_tags_live ON entities(tags) WHERE deleted_at IS NULL",
);
if (db.pragma("user_version", { simple: true }) < 18) {
  db.pragma("user_version = 18");
}


// List-projection summary columns (schema v19): cached plain-text excerpt +
// first image src so GET /api/entities never reads or ships full note content.
// Guarded by BOTH the version pragma and a table_info check so it still applies
// on a DB whose user_version was bumped by a parallel migration.
{
  const versionBefore19 = db.pragma("user_version", { simple: true });
  const entityCols19 = db.prepare("PRAGMA table_info(entities)").all();
  const hasExcerptCol = entityCols19.some((c) => c.name === "excerpt");
  const hasFirstImageCol = entityCols19.some((c) => c.name === "first_image");
  if (versionBefore19 < 19 || !hasExcerptCol || !hasFirstImageCol) {
    if (!hasExcerptCol) {
      db.exec("ALTER TABLE entities ADD COLUMN excerpt TEXT");
    }
    if (!hasFirstImageCol) {
      db.exec("ALTER TABLE entities ADD COLUMN first_image TEXT");
    }
    // Backfill existing rows. Rows added by future write paths always fill
    // these, so anything still NULL here needs deriving from content.
    const rows = db
      .prepare(
        "SELECT id, content FROM entities WHERE excerpt IS NULL OR first_image IS NULL",
      )
      .all();
    const upd = db.prepare(
      "UPDATE entities SET excerpt = ?, first_image = ? WHERE id = ?",
    );
    const txn = db.transaction(() => {
      for (const r of rows) {
        const { excerpt, first_image } = extractPreviewInfo(r.content);
        upd.run(excerpt, first_image, r.id);
      }
    });
    txn();
    if (versionBefore19 < 19) db.pragma("user_version = 19");
  }
}

// Direct-SQL writers that update `content` without refreshing the cached
// preview columns (e.g. sqlite3 scripts) would leave stale excerpt/first_image.
// Null them on such writes so the read path self-heals from content; app
// routes set fresh values and SELECT ... FROM entity stays untouched. Created
// unconditionally + IF NOT EXISTS so DBs already at v19 pick it up too.
db.exec(`
  CREATE TRIGGER IF NOT EXISTS entities_preview_au
  AFTER UPDATE OF content ON entities
  WHEN (NEW.excerpt IS OLD.excerpt AND NEW.first_image IS OLD.first_image)
    OR NEW.excerpt IS NULL
    OR (NEW.first_image IS NULL AND OLD.first_image IS NOT NULL)
  BEGIN
    UPDATE entities SET excerpt = NULL, first_image = NULL WHERE id = NEW.id;
  END;
`);

const seedCategories = db.prepare(
  "INSERT OR IGNORE INTO categories (id, name, color) VALUES (?, ?, ?)",
);

const defaultCategories = [
  ["inbox", "Inbox", "#6B7280"],
  ["university", "University", "#3B82F6"],
  ["personal", "Personal", "#10B981"],
];

for (const cat of defaultCategories) {
  seedCategories.run(...cat);
}

// Seed built-in page templates.
const seedTemplate = db.prepare(
  "INSERT OR IGNORE INTO templates (id, name, description, icon, content) VALUES (?, ?, ?, ?, ?)",
);
function doc(...children) {
  return JSON.stringify({ type: "doc", content: children });
}
function heading(level, text) {
  return {
    type: "heading",
    attrs: { level },
    content: [{ type: "text", text }],
  };
}
function paragraph(text) {
  return { type: "paragraph", content: [{ type: "text", text }] };
}
function bullet(...items) {
  return {
    type: "bulletList",
    content: items.map((t) => ({
      type: "listItem",
      content: [{ type: "paragraph", content: [{ type: "text", text: t }] }],
    })),
  };
}
function taskItem(text, checked) {
  return {
    type: "taskItem",
    attrs: { checked },
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}
function taskList(...items) {
  return { type: "taskList", content: items };
}

const defaultTemplates = [
  [
    "tpl-meeting",
    "Meeting Notes",
    "Agenda, notes, and action items",
    "🗓",
    doc(
      heading(1, "Meeting Notes"),
      paragraph("Date: "),
      heading(2, "Attendees"),
      bullet("Person A", "Person B"),
      heading(2, "Agenda"),
      bullet("Item 1", "Item 2"),
      heading(2, "Action Items"),
      taskList(taskItem("Follow up", false), taskItem("Send notes", false)),
    ),
  ],
  [
    "tpl-todo",
    "To-do List",
    "A simple checklist",
    "✅",
    doc(heading(1, "To-do"), taskList(taskItem("First task", false))),
  ],
  [
    "tpl-project",
    "Project Tracker",
    "Goals, milestones, and notes",
    "🚀",
    doc(
      heading(1, "Project"),
      heading(2, "Goals"),
      bullet("Goal 1"),
      heading(2, "Milestones"),
      taskList(taskItem("Milestone 1", false)),
      heading(2, "Notes"),
      paragraph(""),
    ),
  ],
  [
    "tpl-journal",
    "Daily Journal",
    "Reflect on your day",
    "📓",
    doc(
      heading(1, "Journal"),
      heading(2, "What happened today?"),
      paragraph(""),
      heading(2, "What's on my mind?"),
      paragraph(""),
    ),
  ],
  [
    "tpl-reading",
    "Reading List",
    "Track books and articles",
    "📚",
    doc(
      heading(1, "Reading List"),
      bullet("Book / article 1"),
      heading(2, "Notes"),
      paragraph(""),
    ),
  ],
];

for (const t of defaultTemplates) {
  seedTemplate.run(...t);
}

// Covering index for the version-history metadata projection: filtering by
// entity_id and ordering by created_at are served entirely from the index
// (title/id included) so listing versions never touches the large content
// blobs; octet_length(content) reads the byte length from the record header.
// Idempotent and not tied to a user_version bump so existing DBs get it too.
db.exec(
  "CREATE INDEX IF NOT EXISTS idx_entity_versions_meta ON entity_versions(entity_id, created_at DESC, title, id)",
);

export default db;
