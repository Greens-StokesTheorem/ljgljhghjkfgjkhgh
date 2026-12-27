import { Router } from "express";
import crypto from "crypto";
import db from "../db/database.js";
import { extractSearchText, extractPreviewInfo } from "../search-text.js";
import { resolveVersionLimit } from "../version-limit.js";
import {
  resolveDefaultPutResponse,
  wantsFullPutResponse,
} from "../put-response.js";

const router = Router();

const VALID_TYPES = ["note", "task", "event", "folder"];
const ALLOWED_UPDATES = [
  "title",
  "content",
  "status",
  "position",
  "completed",
  "due_date",
  "category_id",
  "recurrence",
  "tags",
  "parent_id",
  "favorited",
  "icon",
  "cover",
  "remind_at",
  "color",
];

function normalizeTags(tags) {
  if (Array.isArray(tags)) {
    return JSON.stringify([
      ...new Set(tags.map((t) => String(t).trim()).filter(Boolean)),
    ]);
  }
  if (typeof tags === "string") {
    try {
      const parsed = JSON.parse(tags);
      if (Array.isArray(parsed)) return normalizeTags(parsed);
    } catch {}
  }
  return "[]";
}

const PROPS_SELECT = `(SELECT json_group_object(key, value) FROM entity_props p WHERE p.entity_id = e.id) AS props`;
// Everything except the large content/search_text columns — metadata updates
// and 409 conflict bodies don't need to read or ship the note body.
const ENTITY_META_COLUMNS = `id, type, title, status, position, completed, due_date, category_id, tags, parent_id, created_at, updated_at, deleted_at, recurrence, favorited, icon, cover, remind_at, color`;

// Keep the newest N snapshots per entity. Each snapshot stores a full copy of
// the previous content, so unbounded history grew the DB by one note per save.
// Override with SYNCEDSPACE_MAX_VERSIONS (positive int, or "unlimited"/"0" to
// disable pruning).
const MAX_VERSIONS_PER_ENTITY = resolveVersionLimit();
const DEFAULT_PUT_RESPONSE = resolveDefaultPutResponse();
console.log(
  `[write-path] default PUT response: ${
    DEFAULT_PUT_RESPONSE === "full"
      ? "full entity (SYNCEDSPACE_PUT_RESPONSE)"
      : "compact {id, updated_at}"
  }; version history retention: ${
    MAX_VERSIONS_PER_ENTITY > 0
      ? `${MAX_VERSIONS_PER_ENTITY} snapshots/entity`
      : "unlimited (pruning disabled)"
  }`,
);
const insertVersionStmt = db.prepare(
  "INSERT INTO entity_versions (id, entity_id, content, title) VALUES (?, ?, ?, ?)",
);
const pruneVersionsStmt = db.prepare(
  `DELETE FROM entity_versions
   WHERE entity_id = ?
     AND rowid NOT IN (
       SELECT rowid FROM entity_versions
       WHERE entity_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?
     )`,
);
const saveVersion = db.transaction((entityId, content, title) => {
  insertVersionStmt.run(crypto.randomUUID(), entityId, content, title);
  if (MAX_VERSIONS_PER_ENTITY > 0) {
    pruneVersionsStmt.run(entityId, entityId, MAX_VERSIONS_PER_ENTITY);
  }
});

function wantsFullEntity(req) {
  return wantsFullPutResponse({ query: req.query, headers: req.headers });
}

// List projections: entity-detail endpoints embed related rows; ship only the
// columns the UI uses, never the full content/search_text blobs.
const LINK_FIELDS = "e.id, e.title, e.type, e.status";
const SUMMARY_FIELDS =
  "e.id, e.type, e.title, e.status, e.completed, e.due_date, e.category_id, e.created_at, e.updated_at, e.parent_id, e.favorited, e.icon, e.cover, e.color, e.tags, e.position, e.recurrence, e.remind_at";

// List projection: every entity metadata column except the heavy `content`
// blob and internal `search_text`, with cached `excerpt` + `first_image` for
// card previews. Callers that truly need content pass ?include=content (or
// ?full=1) for the legacy full-row shape; external clients that cannot change
// URLs can start the backend with SYNCEDSPACE_LIST_FULL=1 (legacy full rows by
// default, ?include=summary opts back into the projection). Responses also
// carry X-SyncedSpace-List-Projection: summary|full.
const SUMMARY_COLUMNS = [
  "e.id",
  "e.type",
  "e.title",
  "e.status",
  "e.position",
  "e.completed",
  "e.due_date",
  "e.category_id",
  "e.created_at",
  "e.updated_at",
  "e.deleted_at",
  "e.recurrence",
  "e.tags",
  "e.parent_id",
  "e.favorited",
  "e.icon",
  "e.cover",
  "e.remind_at",
  "e.color",
  "e.excerpt",
  "e.first_image",
].join(", ");

// External-API compatibility switch: SYNCEDSPACE_LIST_FULL=1 makes the list
// endpoint default to legacy full rows (content + search_text) for scripts
// that can't change URLs. Also printed at server startup (see server.js).
export function legacyListFullEnabled() {
  return /^(1|true|yes|on)$/i.test(
    String(process.env.SYNCEDSPACE_LIST_FULL || "").trim(),
  );
}

function previewFor(entity) {
  if (entity && entity.excerpt != null) {
    return { excerpt: entity.excerpt, first_image: entity.first_image ?? null };
  }
  return extractPreviewInfo(entity?.content);
}

// Self-heal rows whose cached preview columns are still NULL (e.g. written by
// an external client or older tool that bypassed the routes): derive them from
// content on read and persist, so list responses never lose previews.
function hydrateMissingPreviews(entities) {
  const missing = entities.filter(
    (e) =>
      e &&
      (e.excerpt === null ||
        e.excerpt === undefined ||
        e.first_image === undefined),
  );
  if (missing.length === 0) return entities;
  const getContent = db.prepare("SELECT content FROM entities WHERE id = ?");
  const upd = db.prepare(
    "UPDATE entities SET excerpt = ?, first_image = ? WHERE id = ?",
  );
  const derived = missing.map((row) => {
    const raw =
      row.content !== undefined ? row.content : getContent.get(row.id)?.content;
    return { row, info: extractPreviewInfo(raw) };
  });
  try {
    const txn = db.transaction(() => {
      for (const { row, info } of derived) {
        upd.run(info.excerpt, info.first_image, row.id);
      }
    });
    txn();
  } catch {
    // Read-only or locked DB: still return the derived preview without persisting.
  }
  for (const { row, info } of derived) {
    row.excerpt = info.excerpt;
    row.first_image = info.first_image;
  }
  return entities;
}

function parseNonNegInt(value) {
  if (Array.isArray(value)) value = value[0];
  const s = String(value);
  if (!/^\d+$/.test(s)) return NaN;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : NaN;
}

// Lightweight projection for `GET /entities/:id?summary=1`: metadata only,
// no content/search_text, props, links, backlinks, ancestors, or children.
const ENTITY_SUMMARY_COLUMNS =
  "id, type, title, status, completed, due_date, favorited, icon, updated_at, deleted_at";

function parseProps(entity) {
  if (!entity) return entity;
  // search_text is an internal FTS mirror of content — never ship it.
  delete entity.search_text;
  try {
    entity.props = entity.props ? JSON.parse(entity.props) : {};
  } catch {
    entity.props = {};
  }
  return entity;
}

function selectEntity(id) {
  const entity = parseProps(
    db
      .prepare(`SELECT e.*, ${PROPS_SELECT} FROM entities e WHERE e.id = ?`)
      .get(id),
  );
  if (
    entity &&
    (entity.excerpt === null ||
      entity.excerpt === undefined ||
      entity.first_image === undefined)
  ) {
    hydrateMissingPreviews([entity]);
  }
  return entity;
}

// Ancestors from root → immediate parent (for breadcrumbs).
function getAncestors(id) {
  const chain = [];
  const seen = new Set();
  let cur = db
    .prepare("SELECT id, parent_id FROM entities WHERE id = ?")
    .get(id);
  while (cur && cur.parent_id && !seen.has(cur.parent_id)) {
    seen.add(cur.parent_id);
    const parent = db
      .prepare("SELECT id, title, type, parent_id FROM entities WHERE id = ?")
      .get(cur.parent_id);
    if (!parent) break;
    chain.unshift(parent);
    cur = parent;
  }
  return chain;
}

function collectDescendantIds(id) {
  const ids = new Set();
  const queue = [id];
  while (queue.length) {
    const cur = queue.pop();
    const children = db
      .prepare("SELECT id FROM entities WHERE parent_id = ?")
      .all(cur);
    for (const c of children) {
      if (!ids.has(c.id)) {
        ids.add(c.id);
        queue.push(c.id);
      }
    }
  }
  return ids;
}

function wouldCreateCycle(id, parentId) {
  if (id === parentId) return true;
  let cur = parentId;
  const seen = new Set();
  while (cur) {
    if (cur === id) return true;
    if (seen.has(cur)) break;
    seen.add(cur);
    const row = db
      .prepare("SELECT parent_id FROM entities WHERE id = ?")
      .get(cur);
    cur = row?.parent_id || null;
  }
  return false;
}

function advanceDueDate(due, recurrence) {
  const hasTime = due.includes("T");
  const [datePart, timePart] = hasTime ? due.split("T") : [due, null];
  const [y, m, d] = datePart.split("-").map(Number);
  const base = new Date(y, m - 1, d);
  if (isNaN(base.getTime())) return null;

  if (recurrence === "monthly") base.setMonth(base.getMonth() + 1);
  else if (recurrence === "yearly") base.setFullYear(base.getFullYear() + 1);
  else if (recurrence === "weekdays") {
    do {
      base.setDate(base.getDate() + 1);
    } while (base.getDay() === 0 || base.getDay() === 6);
  } else if (recurrence === "biweekly") {
    base.setDate(base.getDate() + 14);
  } else {
    const days = { daily: 1, weekly: 7 }[recurrence];
    if (!days) return null;
    base.setDate(base.getDate() + days);
  }

  const nd = `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(
    2,
    "0",
  )}-${String(base.getDate()).padStart(2, "0")}`;
  return timePart ? `${nd}T${timePart}` : nd;
}

router.get("/", (req, res) => {
  try {
    const conditions = [];
    const params = [];
    let freeText = "";

    if (req.query.type) {
      conditions.push("e.type = ?");
      params.push(req.query.type);
    }
    if (req.query.category_id) {
      conditions.push("e.category_id = ?");
      params.push(req.query.category_id);
    }
    if (req.query.tag) {
      conditions.push("e.tags LIKE ?");
      params.push(`%"${req.query.tag}"%`);
    }
    // Due-only listing (calendar/agenda/daily consumers): dates only matter.
    // Accept 1/true; ignore any other value so the filter stays opt-in.
    if (req.query.due === "1" || req.query.due === "true") {
      conditions.push("e.due_date IS NOT NULL");
    }
    if (req.query.trashed === "1") {
      conditions.push("e.deleted_at IS NOT NULL");
    } else {
      conditions.push("e.deleted_at IS NULL");
    }
    // Hide daily notes (YYYY-MM-DD titles) from general listings —
    // they live only in the Daily tab.
    if (req.query.includeDaily !== "1" && req.query.includeDaily !== "true") {
      conditions.push(
        "e.title NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'",
      );
    }

    // Parse search operators out of `q` (type:, tag:/#, before:, after:).
    const rawQ = String(req.query.q || "").trim();
    const tokens = [];
    for (const tok of rawQ.split(/\s+/)) {
      if (!tok) continue;
      let m;
      if ((m = tok.match(/^type:(.+)$/))) {
        conditions.push("e.type = ?");
        params.push(m[1]);
      } else if ((m = tok.match(/^tag:(.+)$/)) || (m = tok.match(/^#(.+)$/))) {
        conditions.push("e.tags LIKE ?");
        params.push(`%"${m[1]}"%`);
      } else if ((m = tok.match(/^(before|after):(.+)$/))) {
        const op = m[1] === "before" ? "<" : ">";
        conditions.push(`e.due_date IS NOT NULL AND e.due_date ${op} ?`);
        params.push(m[2]);
      } else {
        tokens.push(tok);
      }
    }
    freeText = tokens.join(" ");

    const fullRequested =
      req.query.include === "content" ||
      req.query.full === "1" ||
      req.query.full === "true";
    const summaryRequested =
      req.query.include === "summary" || req.query.projection === "summary";
    const includeContent =
      fullRequested || (legacyListFullEnabled() && !summaryRequested);
    const selectCols = includeContent ? "e.*" : SUMMARY_COLUMNS;
    res.set("X-SyncedSpace-List-Projection", includeContent ? "full" : "summary");

    let limit;
    if (req.query.limit !== undefined && req.query.limit !== "") {
      limit = parseNonNegInt(req.query.limit);
      if (Number.isNaN(limit)) {
        return res
          .status(400)
          .json({ error: "limit must be a non-negative integer" });
      }
    }
    let offset;
    if (req.query.offset !== undefined && req.query.offset !== "") {
      offset = parseNonNegInt(req.query.offset);
      if (Number.isNaN(offset)) {
        return res
          .status(400)
          .json({ error: "offset must be a non-negative integer" });
      }
    }
    const withCount = req.query.count === "1" || req.query.count === "true";

    let entities;
    let total;
    if (freeText) {
      // FTS5 full-text search with prefix matching, ranked by bm25.
      const ftsQuery = tokens
        .map((t) => `"${t.replace(/"/g, '""')}"*`)
        .join(" ");
      const where = conditions.length ? `AND ${conditions.join(" AND ")}` : "";
      const ftsLimit = limit === undefined ? 100 : Math.min(limit, 100);
      let sql = `SELECT ${selectCols}, ${PROPS_SELECT} FROM entities_fts f
           JOIN entities e ON e.rowid = f.rowid
           WHERE entities_fts MATCH ? ${where}
           ORDER BY bm25(entities_fts) LIMIT ?`;
      const ftsParams = [ftsQuery, ...params, ftsLimit];
      if (offset !== undefined) {
        sql += " OFFSET ?";
        ftsParams.push(offset);
      }
      entities = hydrateMissingPreviews(
        db
          .prepare(sql)
          .all(...ftsParams)
          .map(parseProps),
      );
      if (withCount) {
        total = db
          .prepare(
            `SELECT COUNT(*) AS c FROM entities_fts f
             JOIN entities e ON e.rowid = f.rowid
             WHERE entities_fts MATCH ? ${where}`,
          )
          .get(ftsQuery, ...params).c;
      }
    } else {
      const where =
        conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      let sql = `SELECT ${selectCols}, ${PROPS_SELECT} FROM entities e ${where} ORDER BY e.position ASC, e.updated_at DESC`;
      const listParams = [...params];
      if (limit !== undefined && offset !== undefined) {
        sql += " LIMIT ? OFFSET ?";
        listParams.push(limit, offset);
      } else if (limit !== undefined) {
        sql += " LIMIT ?";
        listParams.push(limit);
      } else if (offset !== undefined) {
        sql += " LIMIT -1 OFFSET ?";
        listParams.push(offset);
      }
      entities = hydrateMissingPreviews(
        db
          .prepare(sql)
          .all(...listParams)
          .map(parseProps),
      );
      if (withCount) {
        total = db
          .prepare(`SELECT COUNT(*) AS c FROM entities e ${where}`)
          .get(...params).c;
      }
    }
    if (withCount) {
      res.set("X-Total-Count", String(total));
      res.set("Access-Control-Expose-Headers", "X-Total-Count");
    }
    res.json(entities);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Lightweight summaries for pickers (link/mention/embed/command palette),
// tag autocomplete and the sidebar mini calendar. No content/search_text/props
// — just enough to search/select plus a short plain-text excerpt and due_date
// for calendar dots. Converges with the picker endpoint contract.
router.get("/picker", (_req, res) => {
  try {
    const rows = db
      .prepare(
        `SELECT e.id, e.type, e.title, e.status, e.icon,
                e.tags, e.updated_at,
                COALESCE(substr(e.search_text, 1, 160), '') AS excerpt
         FROM entities e
         WHERE e.deleted_at IS NULL
           AND e.title NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
         ORDER BY e.position ASC, e.updated_at DESC`,
      )
      .all();
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/links", (req, res) => {
  try {
    const { sourceId, targetId } = req.body;
    if (!sourceId || !targetId) {
      return res
        .status(400)
        .json({ error: "sourceId and targetId are required" });
    }

    const source = db
      .prepare("SELECT id FROM entities WHERE id = ?")
      .get(sourceId);
    const target = db
      .prepare("SELECT id FROM entities WHERE id = ?")
      .get(targetId);
    if (!source)
      return res.status(404).json({ error: "Source entity not found" });
    if (!target)
      return res.status(404).json({ error: "Target entity not found" });

    db.prepare(
      "INSERT OR IGNORE INTO entity_links (source_id, target_id) VALUES (?, ?)",
    ).run(sourceId, targetId);
    res.status(201).json({ sourceId, targetId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/links", (req, res) => {
  try {
    const { sourceId, targetId } = req.body;
    if (!sourceId || !targetId) {
      return res
        .status(400)
        .json({ error: "sourceId and targetId are required" });
    }

    const result = db
      .prepare(
        `
      DELETE FROM entity_links
      WHERE (source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?)
    `,
      )
      .run(sourceId, targetId, targetId, sourceId);

    if (result.changes === 0)
      return res.status(404).json({ error: "Link not found" });
    res.json({ message: "Link deleted" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", (req, res) => {
  try {
    const {
      type,
      title,
      content,
      status,
      due_date,
      category_id,
      tags,
      parent_id,
      template_id,
    } = req.body;

    // Clone from a template: default content/props/icon/cover/category from it.
    let template = null;
    let titleValue = title;
    let contentValue = content;
    let categoryId = category_id;
    if (template_id) {
      template = db
        .prepare("SELECT * FROM templates WHERE id = ?")
        .get(template_id);
      if (!template) {
        return res.status(400).json({ error: "Template not found" });
      }
      titleValue = title && title.trim() ? title : template.name;
      contentValue = content || template.content;
      categoryId = category_id || template.category_id || null;
    }

    if (!type || !VALID_TYPES.includes(type)) {
      return res.status(400).json({
        error: `Invalid type. Must be one of: ${VALID_TYPES.join(", ")}`,
      });
    }
    if (!titleValue || !String(titleValue).trim()) {
      return res.status(400).json({ error: "Title is required" });
    }
    if (categoryId) {
      const cat = db
        .prepare("SELECT id FROM categories WHERE id = ?")
        .get(categoryId);
      if (!cat) return res.status(400).json({ error: "Category not found" });
    }
    if (parent_id) {
      const parent = db
        .prepare("SELECT id FROM entities WHERE id = ?")
        .get(parent_id);
      if (!parent) return res.status(400).json({ error: "Parent not found" });
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    let position = 0;
    if (type === "task") {
      const row = status
        ? db
            .prepare(
              `SELECT COALESCE(MAX(position), -1) as m FROM entities WHERE type='task' AND status = ?`,
            )
            .get(status)
        : db
            .prepare(
              `SELECT COALESCE(MAX(position), -1) as m FROM entities WHERE type='task' AND status IS NULL`,
            )
            .get();
      position = (row?.m ?? -1) + 1;
    }

    contentValue = contentValue || '{"type":"doc","content":[]}';
    const preview = extractPreviewInfo(contentValue);
    // POST must not silently drop settable fields — accept them at create
    // time (template values remain the fallback, as before).
    const iconValue = req.body.icon ?? template?.icon ?? null;
    const coverValue = req.body.cover ?? null;
    const remindAtValue = req.body.remind_at ?? null;
    let templateProps = null;
    if (template?.props) {
      try {
        templateProps = JSON.parse(template.props);
      } catch {}
    }
    db.prepare(
      `
      INSERT INTO entities (id, type, title, content, status, position, completed, due_date, category_id, tags, parent_id, created_at, updated_at, search_text, icon, cover, color, remind_at, excerpt, first_image)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    ).run(
      id,
      type,
      String(titleValue).trim(),
      contentValue,
      status || null,
      position,
      req.body.completed !== undefined ? (req.body.completed ? 1 : 0) : 0,
      due_date || null,
      categoryId || null,
      normalizeTags(tags),
      parent_id || null,
      now,
      now,
      extractSearchText(contentValue),
      iconValue,
      coverValue,
      req.body.color ?? null,
      remindAtValue,
      preview.excerpt,
      preview.first_image,
    );

    const propsToUse =
      req.body.props &&
      typeof req.body.props === "object" &&
      !Array.isArray(req.body.props)
        ? req.body.props
        : templateProps;
    if (
      propsToUse &&
      typeof propsToUse === "object" &&
      !Array.isArray(propsToUse)
    ) {
      const insProp = db.prepare(
        "INSERT INTO entity_props (entity_id, key, value) VALUES (?, ?, ?)",
      );
      for (const [k, v] of Object.entries(propsToUse)) {
        if (k === "") continue;
        insProp.run(id, k, v === undefined || v === null ? null : String(v));
      }
    }

    res.status(201).json(selectEntity(id));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/reorder", (req, res) => {
  try {
    const { orderedIds, status } = req.body;
    if (!Array.isArray(orderedIds)) {
      return res.status(400).json({ error: "orderedIds must be an array" });
    }
    const now = new Date().toISOString();
    const upd = db.prepare(
      `UPDATE entities SET position = ?, status = ?, updated_at = ? WHERE id = ?`,
    );
    const txn = db.transaction(() => {
      orderedIds.forEach((id, idx) => {
        upd.run(idx, status || null, now, id);
      });
    });
    txn();
    res.json({
      ok: true,
      updated_at: now,
      updates: orderedIds.map((id, idx) => ({
        id,
        position: idx,
        status: status || null,
        updated_at: now,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id", (req, res) => {
  try {
    if (req.query.summary === "1" || req.query.summary === "true") {
      const summary = db
        .prepare(
          `SELECT ${ENTITY_SUMMARY_COLUMNS} FROM entities WHERE id = ?`,
        )
        .get(req.params.id);
      if (!summary) return res.status(404).json({ error: "Entity not found" });
      return res.json(summary);
    }

    const entity = selectEntity(req.params.id);
    if (!entity) return res.status(404).json({ error: "Entity not found" });

    const links = db
      .prepare(
        `
      SELECT ${LINK_FIELDS} FROM entities e
      JOIN entity_links el ON el.source_id = ? AND el.target_id = e.id
      WHERE e.deleted_at IS NULL
    `,
      )
      .all(req.params.id);

    const backlinks = db
      .prepare(
        `
      SELECT ${LINK_FIELDS} FROM entities e
      JOIN entity_links el ON el.target_id = ? AND el.source_id = e.id
      WHERE e.deleted_at IS NULL
      ORDER BY el.rowid
    `,
      )
      .all(req.params.id);

    res.json({
      ...entity,
      links,
      backlinks,
      ancestors: getAncestors(req.params.id),
      children: db
        .prepare(
          `SELECT ${SUMMARY_FIELDS}, ${PROPS_SELECT} FROM entities e WHERE e.parent_id = ? AND e.deleted_at IS NULL ORDER BY e.position ASC, e.updated_at DESC`,
        )
        .all(req.params.id)
        .map(parseProps),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id/children", (req, res) => {
  try {
    const entity = db
      .prepare("SELECT id FROM entities WHERE id = ?")
      .get(req.params.id);
    if (!entity) return res.status(404).json({ error: "Entity not found" });
    const children = db
      .prepare(
        `SELECT ${SUMMARY_FIELDS}, ${PROPS_SELECT} FROM entities e WHERE e.parent_id = ? AND e.deleted_at IS NULL ORDER BY e.position ASC, e.updated_at DESC`,
      )
      .all(req.params.id)
      .map(parseProps);
    res.json(children);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id/versions", (req, res) => {
  try {
    const entity = db
      .prepare("SELECT id FROM entities WHERE id = ?")
      .get(req.params.id);
    if (!entity) return res.status(404).json({ error: "Entity not found" });
    // Version history: metadata only. octet_length() reads the snapshot's byte
    // length from the record header (length() would scan every content char);
    // the covering index serves id/title/created_at without touching content.
    const versions = db
      .prepare(
        "SELECT id, entity_id, title, created_at, octet_length(content) AS size FROM entity_versions INDEXED BY idx_entity_versions_meta WHERE entity_id = ? ORDER BY created_at DESC, rowid DESC",
      )
      .all(req.params.id);
    res.json(versions);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:id/duplicate", (req, res) => {
  try {
    const src = db
      .prepare("SELECT * FROM entities WHERE id = ?")
      .get(req.params.id);
    if (!src) return res.status(404).json({ error: "Entity not found" });
    const now = new Date().toISOString();
    const newId = crypto.randomUUID();
    const preview = previewFor(src);
    db.prepare(
      `INSERT INTO entities (id, type, title, content, status, position, completed, due_date, category_id, tags, parent_id, icon, cover, recurrence, remind_at, favorited, color, created_at, updated_at, search_text, excerpt, first_image)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      newId,
      src.type,
      `${src.title} (copy)`,
      src.content,
      src.status ?? null,
      src.position,
      src.completed ?? 0,
      src.due_date ?? null,
      src.category_id ?? null,
      src.tags ?? "[]",
      src.parent_id ?? null,
      src.icon ?? null,
      src.cover ?? null,
      src.recurrence ?? null,
      src.remind_at ?? null,
      src.favorited ?? 0,
      src.color ?? null,
      now,
      now,
      src.search_text ?? "",
      preview.excerpt,
      preview.first_image,
    );
    // Copy custom props.
    const props = db
      .prepare("SELECT key, value FROM entity_props WHERE entity_id = ?")
      .all(src.id);
    const insProp = db.prepare(
      "INSERT INTO entity_props (entity_id, key, value) VALUES (?, ?, ?)",
    );
    const txn = db.transaction(() => {
      for (const p of props) insProp.run(newId, p.key, p.value);
    });
    txn();
    res.status(201).json(selectEntity(newId));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:id/restore-version", (req, res) => {
  try {
    const { versionId } = req.body;
    const existing = db
      .prepare("SELECT * FROM entities WHERE id = ?")
      .get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Entity not found" });
    const version = db
      .prepare("SELECT * FROM entity_versions WHERE id = ? AND entity_id = ?")
      .get(versionId, req.params.id);
    if (!version) return res.status(404).json({ error: "Version not found" });

    saveVersion(existing.id, existing.content, existing.title);

    const preview = extractPreviewInfo(version.content);
    db.prepare(
      "UPDATE entities SET content = ?, title = ?, search_text = ?, excerpt = ?, first_image = ?, updated_at = ? WHERE id = ?",
    ).run(
      version.content,
      version.title,
      extractSearchText(version.content),
      preview.excerpt,
      preview.first_image,
      new Date().toISOString(),
      req.params.id,
    );
    res.json({ message: "Version restored" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:id/restore", (req, res) => {
  try {
    const exists = db
      .prepare("SELECT id, parent_id FROM entities WHERE id = ?")
      .get(req.params.id);
    if (!exists) return res.status(404).json({ error: "Entity not found" });

    // Restore the node plus its ancestors so it is reachable again.
    const ids = new Set([req.params.id]);
    let cur = exists.parent_id;
    while (cur) {
      ids.add(cur);
      const row = db
        .prepare("SELECT parent_id FROM entities WHERE id = ?")
        .get(cur);
      cur = row?.parent_id || null;
    }
    const upd = db.prepare(
      "UPDATE entities SET deleted_at = NULL WHERE id = ?",
    );
    const txn = db.transaction(() => ids.forEach((id) => upd.run(id)));
    txn();
    res.json({ message: "Entity restored", count: ids.size });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id", (req, res) => {
  try {
    const wantsFull = wantsFullEntity(req);
    const existing = db
      .prepare(`SELECT ${ENTITY_META_COLUMNS} FROM entities WHERE id = ?`)
      .get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Entity not found" });
    delete existing.search_text;

    // Content/search_text are large; only read them when this request needs
    // them (content/title edit snapshot, search_text sync, recurrence clone).
    let fullExisting = null;
    const loadFull = () => {
      if (!fullExisting) {
        fullExisting = db
          .prepare("SELECT content, search_text FROM entities WHERE id = ?")
          .get(req.params.id);
      }
      return fullExisting;
    };

    // Optimistic concurrency: if the caller provides the updated_at it loaded
    // and it no longer matches, someone else changed the entity — return 409.
    if (req.body.ifUpdatedAt !== undefined) {
      if (String(req.body.ifUpdatedAt) !== String(existing.updated_at)) {
        return res.status(409).json({
          error: "This entity was modified elsewhere",
          current: wantsFull
            ? db
                .prepare("SELECT * FROM entities WHERE id = ?")
                .get(req.params.id)
            : existing,
        });
      }
    }

    if (req.body.category_id) {
      const cat = db
        .prepare("SELECT id FROM categories WHERE id = ?")
        .get(req.body.category_id);
      if (!cat) return res.status(400).json({ error: "Category not found" });
    }

    if (req.body.parent_id !== undefined) {
      if (req.body.parent_id !== null) {
        const parent = db
          .prepare("SELECT id FROM entities WHERE id = ?")
          .get(req.body.parent_id);
        if (!parent) return res.status(400).json({ error: "Parent not found" });
        if (wouldCreateCycle(req.params.id, req.body.parent_id)) {
          return res
            .status(400)
            .json({ error: "Cannot nest a page inside its own descendant" });
        }
      }
    }

    if (req.body.tags !== undefined) {
      req.body.tags = normalizeTags(req.body.tags);
    }

    // Replace the entity's custom properties wholesale
    if (req.body.props !== undefined) {
      const props = req.body.props;
      if (
        props !== null &&
        typeof props === "object" &&
        !Array.isArray(props)
      ) {
        const del = db.prepare("DELETE FROM entity_props WHERE entity_id = ?");
        const ins = db.prepare(
          "INSERT OR REPLACE INTO entity_props (entity_id, key, value) VALUES (?, ?, ?)",
        );
        const txn = db.transaction(() => {
          del.run(req.params.id);
          for (const [k, v] of Object.entries(props)) {
            if (k === "") continue;
            ins.run(
              req.params.id,
              k,
              v === undefined || v === null ? null : String(v),
            );
          }
        });
        txn();
      }
    }

    // Snapshot the current state before a content/title edit so it can be reverted
    const contentProvided = req.body.content !== undefined;
    const contentChanged =
      contentProvided && req.body.content !== loadFull().content;
    const titleChanged =
      req.body.title !== undefined && req.body.title !== existing.title;
    if (contentChanged || titleChanged) {
      saveVersion(req.params.id, loadFull().content, existing.title);
    }

    const setClauses = [];
    const params = [];

    for (const field of ALLOWED_UPDATES) {
      if (req.body[field] !== undefined) {
        setClauses.push(`${field} = ?`);
        params.push(req.body[field]);
      }
    }

    // Keep the search index + list-projection preview fresh whenever content changes.
    // Skip rewriting search_text when content (or extracted text) is unchanged so
    // entities_au doesn't re-tokenize the whole note for no reason.
    let putPreview = null;
    if (contentProvided) {
      putPreview = extractPreviewInfo(req.body.content);
      if (contentChanged) {
        const nextSearchText = extractSearchText(req.body.content);
        if (nextSearchText !== (loadFull().search_text ?? "")) {
          setClauses.push("search_text = ?");
          params.push(nextSearchText);
        }
      }
      setClauses.push("excerpt = ?", "first_image = ?");
      params.push(putPreview.excerpt, putPreview.first_image);
    }

    if (setClauses.length === 0 && req.body.props === undefined) {
      return res.status(400).json({ error: "No valid fields to update" });
    }

    const now = new Date().toISOString();
    setClauses.push("updated_at = ?");
    params.push(now);
    params.push(req.params.id);

    db.prepare(`UPDATE entities SET ${setClauses.join(", ")} WHERE id = ?`).run(
      ...params,
    );
    // The preview sync trigger nulls cached previews when content changes but
    // the derived values happen to be unchanged; re-stamp them (this UPDATE
    // doesn't touch content, so the trigger doesn't fire).
    if (putPreview) {
      db.prepare(
        "UPDATE entities SET excerpt = ?, first_image = ? WHERE id = ?",
      ).run(putPreview.excerpt, putPreview.first_image, req.params.id);
    }

    // Merged fields for recurrence cloning without re-selecting the whole row.
    const updated = {
      id: req.params.id,
      type: existing.type,
      title: req.body.title !== undefined ? req.body.title : existing.title,
      status: req.body.status !== undefined ? req.body.status : existing.status,
      position:
        req.body.position !== undefined ? req.body.position : existing.position,
      due_date:
        req.body.due_date !== undefined ? req.body.due_date : existing.due_date,
      category_id:
        req.body.category_id !== undefined
          ? req.body.category_id
          : existing.category_id,
      tags: req.body.tags !== undefined ? req.body.tags : existing.tags,
      color: req.body.color !== undefined ? req.body.color : existing.color,
      recurrence:
        req.body.recurrence !== undefined
          ? req.body.recurrence
          : existing.recurrence,
    };

    // Recurring tasks: completing this occurrence schedules the next one
    if (
      (req.body.completed === 1 || req.body.completed === true) &&
      updated.recurrence &&
      updated.due_date
    ) {
      const nextDue = advanceDueDate(updated.due_date, updated.recurrence);
      if (nextDue) {
        const now2 = new Date().toISOString();
        const nextId = crypto.randomUUID();
        const content =
          req.body.content !== undefined
            ? req.body.content
            : loadFull().content;
        const preview = extractPreviewInfo(content);
        db.prepare(
          `
        INSERT INTO entities (id, type, title, content, status, position, completed, due_date, category_id, tags, created_at, updated_at, search_text, color, excerpt, first_image)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        ).run(
          nextId,
          updated.type,
          updated.title,
          content,
          updated.status,
          updated.position,
          nextDue,
          updated.category_id,
          updated.tags,
          now2,
          now2,
          extractSearchText(content),
          updated.color,
          preview.excerpt,
          preview.first_image,
        );
        // Copy custom properties to the next occurrence
        const props = db
          .prepare(
            "SELECT key, value FROM entity_props WHERE entity_id = ?",
          )
          .all(req.params.id);
        if (props.length > 0) {
          const insProp = db.prepare(
            "INSERT INTO entity_props (entity_id, key, value) VALUES (?, ?, ?)",
          );
          for (const p of props) insProp.run(nextId, p.key, p.value);
        }
      }
    }

    // Compact default response: in-repo callers only read `updated_at` (plus
    // `id`). Full representation stays available via the compatibility opt-ins.
    if (wantsFull) {
      const full = selectEntity(req.params.id);
      // Compatibility opt-in restores the legacy full row shape, including the
      // derived search_text column (the default GET/detail endpoints omit it).
      const st = db
        .prepare("SELECT search_text FROM entities WHERE id = ?")
        .get(req.params.id);
      if (st && st.search_text != null) full.search_text = st.search_text;
      res.json(full);
    } else {
      res.json({ id: req.params.id, updated_at: now });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", (req, res) => {
  try {
    const exists = db
      .prepare("SELECT id FROM entities WHERE id = ?")
      .get(req.params.id);
    if (!exists) return res.status(404).json({ error: "Entity not found" });

    // Soft-delete the node and its whole subtree together.
    const ids = [req.params.id, ...collectDescendantIds(req.params.id)];
    const now = new Date().toISOString();
    const upd = db.prepare(
      "UPDATE entities SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL",
    );
    const txn = db.transaction(() => ids.forEach((id) => upd.run(now, id)));
    txn();
    res.json({ message: "Entity moved to trash", count: ids.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id/permanent", (req, res) => {
  try {
    const result = db
      .prepare("DELETE FROM entities WHERE id = ?")
      .run(req.params.id);
    if (result.changes === 0)
      return res.status(404).json({ error: "Entity not found" });
    res.json({ message: "Entity permanently deleted" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---- Daily-note timeline ----
// Isolated from entity_props/updated_at so timeline writes never trip the
// note editor's ifUpdatedAt conflict detection.

router.get("/:id/timeline", (req, res) => {
  try {
    const rows = db
      .prepare(
        "SELECT * FROM daily_timeline WHERE entity_id = ? ORDER BY position ASC, created_at ASC",
      )
      .all(req.params.id);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:id/timeline", (req, res) => {
  try {
    const exists = db
      .prepare("SELECT id FROM entities WHERE id = ?")
      .get(req.params.id);
    if (!exists) return res.status(404).json({ error: "Entity not found" });
    const text = String(req.body.text || "").trim();
    if (!text) return res.status(400).json({ error: "text required" });
    const done = req.body.done ? 1 : 0;
    const rawKind = String(req.body.kind || "").trim();
    const isOrdered =
      rawKind === "ordered" ||
      (req.body.t === "" && req.body.position !== undefined);
    let t, position, kind;
    if (isOrdered) {
      kind = "ordered";
      t = "";
      if (
        req.body.position !== undefined &&
        req.body.position !== null &&
        req.body.position !== ""
      ) {
        position = Number(req.body.position);
        if (!Number.isFinite(position)) position = Date.now();
      } else {
        const maxPos = db
          .prepare(
            "SELECT MAX(position) as m FROM daily_timeline WHERE entity_id = ?",
          )
          .get(req.params.id)?.m;
        position = Number.isFinite(maxPos) ? maxPos + 1 : 0;
      }
    } else {
      kind = "timed";
      t = String(req.body.t || "")
        .trim()
        .slice(0, 10);
      if (!t) t = new Date().toTimeString().slice(0, 5);
      const [hh, mm] = t.split(":").map(Number);
      position =
        (Number.isFinite(hh) ? hh : 0) * 60 + (Number.isFinite(mm) ? mm : 0);
      // If custom position supplied (for reordering timed), respect it
      if (
        req.body.position !== undefined &&
        req.body.position !== null &&
        req.body.position !== ""
      ) {
        const p = Number(req.body.position);
        if (Number.isFinite(p)) position = p;
      }
    }
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO daily_timeline (id, entity_id, t, text, done, position, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))",
    ).run(id, req.params.id, t, text, done, position, kind);
    res
      .status(201)
      .json({ id, entity_id: req.params.id, t, text, done, position, kind });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Toggle/update a plan item (done, t, text, position) — used by the checkbox.
router.put("/:id/timeline/:entryId", (req, res) => {
  try {
    const entry = db
      .prepare("SELECT * FROM daily_timeline WHERE id = ? AND entity_id = ?")
      .get(req.params.entryId, req.params.id);
    if (!entry)
      return res.status(404).json({ error: "Timeline entry not found" });
    const done =
      req.body.done === undefined ? entry.done : req.body.done ? 1 : 0;
    let t = entry.t;
    let position = entry.position;
    let kind = entry.kind || "timed";
    if (req.body.t !== undefined) {
      const rawT = String(req.body.t).trim().slice(0, 10);
      // Allow clearing t to convert to ordered
      if (rawT === "" && req.body.kind === "ordered") {
        t = "";
        kind = "ordered";
      } else if (rawT) {
        t = rawT;
        kind = "timed";
        const [hh, mm] = t.split(":").map(Number);
        position =
          (Number.isFinite(hh) ? hh : 0) * 60 + (Number.isFinite(mm) ? mm : 0);
      }
    }
    if (
      req.body.position !== undefined &&
      req.body.position !== null &&
      req.body.position !== ""
    ) {
      const p = Number(req.body.position);
      if (Number.isFinite(p)) position = p;
    }
    if (req.body.kind !== undefined) {
      const k = String(req.body.kind).trim();
      if (k === "timed" || k === "ordered") kind = k;
      if (kind === "ordered") t = "";
    }
    const text =
      req.body.text !== undefined
        ? String(req.body.text).trim().slice(0, 500) || entry.text
        : entry.text;
    db.prepare(
      "UPDATE daily_timeline SET done = ?, t = ?, text = ?, position = ?, kind = ? WHERE id = ?",
    ).run(done, t, text, position, kind, entry.id);
    res.json({ ...entry, done, t, text, position, kind });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id/timeline/:entryId", (req, res) => {
  try {
    const info = db
      .prepare("DELETE FROM daily_timeline WHERE id = ? AND entity_id = ?")
      .run(req.params.entryId, req.params.id);
    if (info.changes === 0)
      return res.status(404).json({ error: "Timeline entry not found" });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
