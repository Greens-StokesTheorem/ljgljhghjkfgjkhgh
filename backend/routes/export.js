import { Router } from "express";
import db from "../db/database.js";
import snapshot from "../backup.js";
import { extractSearchText, extractPreviewInfo } from "../search-text.js";
import { jsonToMarkdown } from "../markdown.js";
import {
  scanUploadRefs,
  scanCoverRef,
  readUpload,
  clearUploads,
  writeUpload,
  isSafeUploadName,
} from "../uploads-store.js";

const router = Router();

function sanitizeFilename(name) {
  return String(name || "untitled")
    .replace(/[\\/:*?"<>|#%]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

export function buildBackupPayload() {
  const entities = db.prepare("SELECT * FROM entities").all();

  // Embed referenced uploads (base64) so the payload is self-contained.
  // Covers live in the `cover` column, not in content — include both.
  const uploads = {};
  const refs = new Set();
  for (const e of entities) {
    for (const f of scanUploadRefs(e.content)) refs.add(f);
    const coverRef = scanCoverRef(e.cover);
    if (coverRef) refs.add(coverRef);
  }
  for (const name of refs) {
    const buf = readUpload(name);
    if (buf) uploads[name] = buf.toString("base64");
  }

  return {
    entities,
    categories: db.prepare("SELECT * FROM categories").all(),
    columns: db.prepare("SELECT * FROM kanban_columns").all(),
    links: db.prepare("SELECT * FROM entity_links").all(),
    versions: db.prepare("SELECT * FROM entity_versions").all(),
    props: db.prepare("SELECT * FROM entity_props").all(),
    cards: (() => {
      try {
        return db.prepare("SELECT * FROM cards").all();
      } catch {
        return [];
      }
    })(),
    reviews: (() => {
      try {
        return db.prepare("SELECT * FROM reviews").all();
      } catch {
        return [];
      }
    })(),
    saved_views: (() => {
      try {
        return db.prepare("SELECT * FROM saved_views").all();
      } catch {
        return [];
      }
    })(),
    focus_sessions: (() => {
      try {
        return db.prepare("SELECT * FROM focus_sessions").all();
      } catch {
        return [];
      }
    })(),
    daily_timeline: (() => {
      try {
        return db.prepare("SELECT * FROM daily_timeline").all();
      } catch {
        return [];
      }
    })(),
    settings: db.prepare("SELECT * FROM settings").all(),
    templates: db.prepare("SELECT * FROM templates").all(),
    uploads,
  };
}

export function performImport(payload, { snapshotBefore = true } = {}) {
  const {
    entities = [],
    categories = [],
    columns = [],
    links = [],
    versions = [],
    props = [],
    cards = [],
    reviews = [],
    saved_views = [],
    focus_sessions = [],
    daily_timeline = [],
    uploads = {},
  } = payload || {};
  const hasSettings = Object.prototype.hasOwnProperty.call(
    payload || {},
    "settings",
  );
  const hasTemplates = Object.prototype.hasOwnProperty.call(
    payload || {},
    "templates",
  );
  const settings = Array.isArray(payload?.settings) ? payload.settings : [];
  const templates = Array.isArray(payload?.templates) ? payload.templates : [];

  if (!Array.isArray(entities)) {
    throw Object.assign(
      new Error("Invalid payload: entities must be an array"),
      {
        status: 400,
      },
    );
  }

  if (snapshotBefore) snapshot(); // safety net before wiping

  const now = new Date().toISOString();

  const txn = db.transaction(() => {
    db.exec("DELETE FROM focus_sessions");
    db.exec("DELETE FROM saved_views");
    db.exec("DELETE FROM daily_timeline");
    db.exec("DELETE FROM reviews");
    db.exec("DELETE FROM cards");
    db.exec("DELETE FROM entity_links");
    db.exec("DELETE FROM entity_versions");
    db.exec("DELETE FROM entities");
    db.exec("DELETE FROM categories");
    db.exec("DELETE FROM kanban_columns");
    db.exec("DELETE FROM entity_props");
    if (hasSettings) db.exec("DELETE FROM settings");
    if (hasTemplates) db.exec("DELETE FROM templates");

    const insCat = db.prepare(
      "INSERT INTO categories (id, name, color) VALUES (?, ?, ?)",
    );
    for (const c of categories) insCat.run(c.id, c.name, c.color ?? null);

    const insCol = db.prepare(
      "INSERT INTO kanban_columns (id, name, position) VALUES (?, ?, ?)",
    );
    for (const c of columns) insCol.run(c.id, c.name, c.position);

    const insEnt = db.prepare(`
        INSERT INTO entities (
          id, type, title, content, status, position, completed,
          due_date, category_id, created_at, updated_at, deleted_at, recurrence, tags, parent_id, favorited, icon, cover, color, remind_at, search_text, excerpt, first_image
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
    for (const e of entities) {
      const contentVal = e.content ?? '{"type":"doc","content":[]}';
      // Derive the cached preview fields from content so backups from older
      // versions (which lack excerpt/first_image columns) still import cleanly.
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
    for (const l of links) insLink.run(l.source_id, l.target_id);

    const insVer = db.prepare(
      "INSERT INTO entity_versions (id, entity_id, content, title, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    for (const v of versions) {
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
    for (const p of props) {
      insProp.run(p.entity_id, p.key, p.value ?? null);
    }

    const insFocus = db.prepare(
      "INSERT INTO focus_sessions (id, entity_id, started_at, ended_at, seconds) VALUES (?, ?, ?, ?, ?)",
    );
    for (const f of focus_sessions) {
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
    for (const v of saved_views) {
      insSavedView.run(
        v.id,
        v.name,
        typeof v.query === "string" ? v.query : JSON.stringify(v.query ?? {}),
        v.pinned ? 1 : 0,
        v.created_at ?? now,
      );
    }

    const insCard = db.prepare(
      "INSERT INTO cards (id, entity_id, front, back, due, interval, ease, reps, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const c of cards) {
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
    for (const r of reviews) {
      insReview.run(r.id, r.card_id, r.grade, r.reviewed_at ?? now);
    }

    const insTimeline = db.prepare(
      "INSERT INTO daily_timeline (id, entity_id, t, text, done, position, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const s of daily_timeline) {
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

    if (hasSettings) {
      const insSetting = db.prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?)",
      );
      for (const s of settings) insSetting.run(s.key, s.value ?? null);
    }
    if (hasTemplates) {
      const insTemplate = db.prepare(
        "INSERT INTO templates (id, name, description, icon, content, props, category_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const t of templates) {
        insTemplate.run(
          t.id,
          t.name,
          t.description ?? null,
          t.icon ?? null,
          t.content ?? '{"type":"doc","content":[]}',
          typeof t.props === "string"
            ? t.props
            : t.props
              ? JSON.stringify(t.props)
              : null,
          t.category_id ?? null,
          t.created_at ?? now,
        );
      }
    }
  });
  txn();

  // Restore embedded uploads (base64 → files on disk).
  let restoredFiles = 0;
  clearUploads();
  for (const [name, b64] of Object.entries(uploads)) {
    if (!isSafeUploadName(name) || typeof b64 !== "string") continue;
    const buf = Buffer.from(b64, "base64");
    if (buf.length === 0) continue;
    writeUpload(name, buf);
    restoredFiles++;
  }

  return { message: "Import complete", restoredFiles };
}

router.get("/", (_req, res) => {
  try {
    res.json(buildBackupPayload());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Export a single entity as Markdown (with YAML-ish frontmatter).
router.get("/markdown/:id", (req, res) => {
  try {
    const e = db
      .prepare("SELECT * FROM entities WHERE id = ?")
      .get(req.params.id);
    if (!e) return res.status(404).json({ error: "Entity not found" });
    const props = db
      .prepare("SELECT key, value FROM entity_props WHERE entity_id = ?")
      .all(e.id);
    const front = [`title: ${JSON.stringify(e.title)}`, `type: ${e.type}`];
    if (e.tags && e.tags !== "[]") {
      try {
        const tags = JSON.parse(e.tags);
        if (tags.length) front.push(`tags: ${JSON.stringify(tags)}`);
      } catch {}
    }
    if (e.category_id) front.push(`category: ${e.category_id}`);
    if (e.due_date) front.push(`due: ${e.due_date}`);
    if (e.parent_id) front.push(`parent: ${e.parent_id}`);
    if (e.icon) front.push(`icon: ${e.icon}`);
    if (e.cover) front.push(`cover: ${e.cover}`);
    for (const p of props) front.push(`${p.key}: ${p.value ?? ""}`);

    const md = `---\n${front.join("\n")}\n---\n\n${jsonToMarkdown(e.content)}`;
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${sanitizeFilename(e.title)}.md"`,
    );
    res.send(md);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", (req, res) => {
  try {
    res.json(performImport(req.body));
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({ error: err.message });
  }
});

export default router;
