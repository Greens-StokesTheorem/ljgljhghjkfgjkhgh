import Database from "better-sqlite3";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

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

if (version < 2) {
	db.exec(`ALTER TABLE entities ADD COLUMN completed INTEGER NOT NULL DEFAULT 0`);
	db.exec(`UPDATE entities SET completed = 1, status = NULL WHERE status = 'done'`);
	db.pragma("user_version = 2");
} else {
	db.exec(`CREATE TABLE IF NOT EXISTS kanban_columns (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    position INTEGER NOT NULL
  )`);
}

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

export default db;
