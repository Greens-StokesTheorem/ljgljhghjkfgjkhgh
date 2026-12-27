import { Router } from "express";
import path from "path";
import fs from "fs";
import Database from "better-sqlite3";
import db from "../db/database.js";
import {
  snapshotAsync,
  listBackups,
  BACKUP_DIR,
} from "../backup.js";
import { extractSearchText, extractPreviewInfo } from "../search-text.js";
import {
  clearUploads,
  writeUpload,
  isSafeUploadName,
} from "../uploads-store.js";

const router = Router();

router.get("/", (_req, res) => {
  res.json(listBackups());
});

router.post("/", async (_req, res) => {
  try {
    const dest = await snapshotAsync();
    if (!dest) return res.status(500).json({ error: "Backup failed" });
    res.status(201).json({ file: path.basename(dest) });
  } catch (err) {
    console.error("[backup] snapshot failed:", err.message);
    res.status(500).json({ error: "Backup failed" });
  }
});

router.get("/:file", (req, res) => {
  const file = path.basename(req.params.file);
  if (!/^workspace-.+\.db$/.test(file)) {
    return res.status(400).json({ error: "Invalid backup file" });
  }
  const src = path.join(BACKUP_DIR, file);
  if (!fs.existsSync(src)) {
    return res.status(404).json({ error: "Backup not found" });
  }
  res.download(src, file);
});

// Restore a backup file into the live DB. Reads the backup read-only with a
// separate connection, then wipes + re-inserts in one transaction (no restart).
router.post("/restore", (req, res) => {
  let restoredFiles = 0;
  try {
    const file = path.basename(String(req.body?.file || "").trim());
    if (!/^workspace-.+\.db$/.test(file)) {
      return res.status(400).json({ error: "Invalid backup file" });
    }
    const src = path.join(BACKUP_DIR, file);
    if (!fs.existsSync(src)) {
      return res.status(404).json({ error: "Backup not found" });
    }

    const srcDb = new Database(src, { readonly: true });
    try {
      const data = {
        entities: srcDb.prepare("SELECT * FROM entities").all(),
        categories: srcDb.prepare("SELECT * FROM categories").all(),
        columns: srcDb.prepare("SELECT * FROM kanban_columns").all(),
        links: srcDb.prepare("SELECT * FROM entity_links").all(),
        versions: (() => {
          try {
            return srcDb.prepare("SELECT * FROM entity_versions").all();
          } catch {
            return [];
          }
        })(),
        props: (() => {
          try {
            return srcDb.prepare("SELECT * FROM entity_props").all();
          } catch {
            return [];
          }
        })(),
        cards: (() => {
          try {
            return srcDb.prepare("SELECT * FROM cards").all();
          } catch {
            return [];
          }
        })(),
        reviews: (() => {
          try {
            return srcDb.prepare("SELECT * FROM reviews").all();
          } catch {
            return [];
          }
        })(),
        saved_views: (() => {
          try {
            return srcDb.prepare("SELECT * FROM saved_views").all();
          } catch {
            return [];
          }
        })(),
        focus_sessions: (() => {
          try {
            return srcDb.prepare("SELECT * FROM focus_sessions").all();
          } catch {
            return [];
          }
        })(),
        daily_timeline: (() => {
          try {
            return srcDb.prepare("SELECT * FROM daily_timeline").all();
          } catch {
            return [];
          }
        })(),
        uploads: (() => {
          try {
            return srcDb.prepare("SELECT * FROM upload_files").all();
          } catch {
            return [];
          }
        })(),
        settings: (() => {
          try {
            return srcDb.prepare("SELECT * FROM settings").all();
          } catch {
            return null;
          }
        })(),
        templates: (() => {
          try {
            return srcDb.prepare("SELECT * FROM templates").all();
          } catch {
            return null;
          }
        })(),
      };

      const now = new Date().toISOString();
      const txn = db.transaction(() => {
        db.exec("DELETE FROM focus_sessions");
        db.exec("DELETE FROM saved_views");
        db.exec("DELETE FROM daily_timeline");
        db.exec("DELETE FROM reviews");
        db.exec("DELETE FROM cards");
        db.exec("DELETE FROM entity_links");
        db.exec("DELETE FROM entity_versions");
        db.exec("DELETE FROM entity_props");
        db.exec("DELETE FROM entities");
        db.exec("DELETE FROM categories");
        db.exec("DELETE FROM kanban_columns");
        if (data.settings) db.exec("DELETE FROM settings");
        if (data.templates) db.exec("DELETE FROM templates");

        const insCat = db.prepare(
          "INSERT INTO categories (id, name, color) VALUES (?, ?, ?)",
        );
        for (const c of data.categories)
          insCat.run(c.id, c.name, c.color ?? null);

        const insCol = db.prepare(
          "INSERT INTO kanban_columns (id, name, position) VALUES (?, ?, ?)",
        );
        for (const c of data.columns) insCol.run(c.id, c.name, c.position);

        const insEnt = db.prepare(`
          INSERT INTO entities (
            id, type, title, content, status, position, completed,
            due_date, category_id, created_at, updated_at, deleted_at, recurrence, tags, parent_id, favorited, icon, cover, color, remind_at, search_text, excerpt, first_image
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const e of data.entities) {
          const contentVal = e.content ?? '{"type":"doc","content":[]}';
          // Older backups have no excerpt/first_image columns — derive them
          // from content so restored rows work with the list projection.
          const preview = extractPreviewInfo(contentVal);
          insEnt.run(
            e.id,
            e.type,
            e.title,
            contentVal,
            e.status ?? null,
            e.position ?? 0,
            e.completed ? 1 : 0,
            e.due_date ?? null,
            e.category_id ?? null,
            e.created_at ?? now,
            e.updated_at ?? now,
            e.deleted_at ?? null,
            e.recurrence ?? null,
            e.tags ?? "[]",
            e.parent_id ?? null,
            e.favorited ? 1 : 0,
            e.icon ?? null,
            e.cover ?? null,
            e.color ?? null,
            e.remind_at ?? null,
            extractSearchText(contentVal),
            preview.excerpt,
            preview.first_image,
          );
        }

        const insLink = db.prepare(
          "INSERT INTO entity_links (source_id, target_id) VALUES (?, ?)",
        );
        for (const l of data.links) insLink.run(l.source_id, l.target_id);

        const insVer = db.prepare(
          "INSERT INTO entity_versions (id, entity_id, content, title, created_at) VALUES (?, ?, ?, ?, ?)",
        );
        for (const v of data.versions) {
          insVer.run(
            v.id,
            v.entity_id,
            v.content,
            v.title ?? null,
            v.created_at ?? now,
          );
        }

        const insProp = db.prepare(
          "INSERT INTO entity_props (entity_id, key, value) VALUES (?, ?, ?)",
        );
        for (const p of data.props)
          insProp.run(p.entity_id, p.key, p.value ?? null);

        const insFocus = db.prepare(
          "INSERT INTO focus_sessions (id, entity_id, started_at, ended_at, seconds) VALUES (?, ?, ?, ?, ?)",
        );
        for (const f of data.focus_sessions) {
          insFocus.run(
            f.id,
            f.entity_id ?? null,
            f.started_at ?? now,
            f.ended_at ?? null,
            f.seconds ?? 0,
          );
        }

        const insSavedView = db.prepare(
          "INSERT INTO saved_views (id, name, query, pinned, created_at) VALUES (?, ?, ?, ?, ?)",
        );
        for (const v of data.saved_views) {
          insSavedView.run(
            v.id,
            v.name,
            typeof v.query === "string"
              ? v.query
              : JSON.stringify(v.query ?? {}),
            v.pinned ? 1 : 0,
            v.created_at ?? now,
          );
        }

        const insCard = db.prepare(
          "INSERT INTO cards (id, entity_id, front, back, due, interval, ease, reps, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );
        for (const c of data.cards) {
          insCard.run(
            c.id,
            c.entity_id,
            c.front,
            c.back,
            c.due,
            c.interval ?? 0,
            c.ease ?? 2.5,
            c.reps ?? 0,
            c.created_at ?? now,
          );
        }
        const insReview = db.prepare(
          "INSERT INTO reviews (id, card_id, grade, reviewed_at) VALUES (?, ?, ?, ?)",
        );
        for (const r of data.reviews) {
          insReview.run(r.id, r.card_id, r.grade, r.reviewed_at ?? now);
        }

        const insTimeline = db.prepare(
          "INSERT INTO daily_timeline (id, entity_id, t, text, done, position, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        );
        for (const s of data.daily_timeline || []) {
          const pos =
            s.position !== undefined && s.position !== null
              ? Number(s.position)
              : s.t
                ? Number(s.t.slice(0, 2)) * 60 + Number(s.t.slice(3, 5))
                : 0;
          insTimeline.run(
            s.id,
            s.entity_id,
            s.t ?? "",
            s.text ?? "",
            s.done ? 1 : 0,
            Number.isFinite(pos) ? pos : 0,
            s.kind || (s.t ? "timed" : "ordered"),
            s.created_at ?? now,
          );
        }

        if (data.settings) {
          const insSetting = db.prepare(
            "INSERT INTO settings (key, value) VALUES (?, ?)",
          );
          for (const s of data.settings) insSetting.run(s.key, s.value ?? null);
        }
        if (data.templates) {
          const insTemplate = db.prepare(
            "INSERT INTO templates (id, name, description, icon, content, props, category_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          );
          for (const t of data.templates) {
            insTemplate.run(
              t.id,
              t.name,
              t.description ?? null,
              t.icon ?? null,
              t.content ?? '{"type":"doc","content":[]}',
              t.props ?? null,
              t.category_id ?? null,
              t.created_at ?? now,
            );
          }
        }
      });
      txn();

      // Re-materialize referenced uploads from the backup into backend/uploads.
      clearUploads();
      for (const u of data.uploads) {
        if (isSafeUploadName(u.name) && u.data != null) {
          writeUpload(u.name, u.data);
          restoredFiles++;
        }
      }
    } finally {
      srcDb.close();
    }

    res.json({ message: `Restored from ${file}`, restoredFiles });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
