import { Router } from "express";
import crypto from "crypto";
import db from "../db/database.js";
import { extractPreviewInfo } from "../search-text.js";

const router = Router();

function isValidDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
}

function defaultDailyContent(dateStr) {
  return JSON.stringify({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: dateStr }],
      },
      { type: "paragraph", content: [{ type: "text", text: "" }] },
    ],
  });
}

function findDaily(dateStr) {
  const existing = db
    .prepare(
      "SELECT * FROM entities WHERE title = ? AND type = 'note' AND deleted_at IS NULL",
    )
    .get(dateStr);
  if (!existing) return null;
  const props = db
    .prepare(
      "SELECT json_group_object(key, value) as j FROM entity_props WHERE entity_id = ?",
    )
    .get(existing.id);
  try {
    existing.props = props.j ? JSON.parse(props.j) : {};
  } catch {
    existing.props = {};
  }
  return existing;
}

function getOrCreateDaily(dateStr) {
  const existing = findDaily(dateStr);
  if (existing) return existing;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const content = defaultDailyContent(dateStr);
  const preview = extractPreviewInfo(content);
  db.prepare(
    `INSERT INTO entities (id, type, title, content, created_at, updated_at, excerpt, first_image) VALUES (?, 'note', ?, ?, ?, ?, ?, ?)`,
  ).run(id, dateStr, content, now, now, preview.excerpt, preview.first_image);
  return {
    id,
    type: "note",
    title: dateStr,
    content,
    props: {},
    created_at: now,
    updated_at: now,
  };
}

function isDailyEmptyContent(content, dateStr) {
  // A daily is "empty" if it only contains the default heading (the date) or nothing.
  if (!content) return true;
  try {
    const doc = typeof content === "string" ? JSON.parse(content) : content;
    if (!doc || !Array.isArray(doc.content) || doc.content.length === 0)
      return true;
    // Extract all text, stripping the date heading
    let texts = [];
    function walk(node) {
      if (!node) return;
      if (node.type === "text" && typeof node.text === "string")
        texts.push(node.text);
      if (Array.isArray(node.content)) node.content.forEach(walk);
    }
    doc.content.forEach(walk);
    const joined = texts.join(" ").replace(/\s+/g, " ").trim();
    if (!joined) return true;
    // If the only text is the date itself, it's still empty
    if (joined === dateStr) return true;
    // If joined is just date plus whitespace, consider empty — otherwise has content
    const withoutDate = joined.replace(dateStr, "").trim();
    return withoutDate.length === 0;
  } catch {
    return false;
  }
}

router.get("/days", (_req, res) => {
  try {
    // EXISTS is evaluated in SQL (index-backed by idx_daily_timeline_entity)
    // instead of one daily_timeline scan per daily note.
    const rows = db
      .prepare(
        `SELECT e.title as date, e.id, e.content, e.created_at, e.updated_at,
                EXISTS(SELECT 1 FROM daily_timeline dt WHERE dt.entity_id = e.id) AS has_timeline
         FROM entities e
         WHERE e.type='note' AND e.deleted_at IS NULL
           AND e.title GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
         ORDER BY e.title DESC`,
      )
      .all();
    // Only days where the user actually added something: non-default editor content OR any timeline entry
    const filtered = rows.filter((r) => {
      if (r.has_timeline) return true;
      if (isDailyEmptyContent(r.content, r.date)) return false;
      return true;
    });
    // strip content from response (not needed for calendar)
    res.json(
      filtered.map(({ date, id, created_at, updated_at }) => ({
        date,
        id,
        created_at,
        updated_at,
      })),
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/streak/current", (_req, res) => {
  try {
    const rows = db
      .prepare(
        `SELECT e.title, e.id, e.content,
                EXISTS(SELECT 1 FROM daily_timeline dt WHERE dt.entity_id = e.id) AS has_timeline
         FROM entities e
         WHERE e.type='note' AND e.deleted_at IS NULL
           AND e.title GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
         ORDER BY e.title DESC`,
      )
      .all();
    const nonEmpty = rows.filter((r) => {
      if (r.has_timeline) return true;
      if (isDailyEmptyContent(r.content, r.title)) return false;
      return true;
    });
    const set = new Set(nonEmpty.map((r) => r.title));
    let streak = 0;
    let d = new Date();
    const today = d.toISOString().slice(0, 10);
    if (!set.has(today)) d.setDate(d.getDate() - 1);
    while (true) {
      const ds = d.toISOString().slice(0, 10);
      if (set.has(ds)) {
        streak++;
        d.setDate(d.getDate() - 1);
      } else break;
    }
    res.json({ streak });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:date", (req, res) => {
  try {
    const dateStr =
      req.params.date === "today"
        ? new Date().toISOString().slice(0, 10)
        : req.params.date;
    if (!isValidDate(dateStr))
      return res.status(400).json({ error: "Invalid date YYYY-MM-DD" });
    const noCreate =
      req.query.create === "0" ||
      req.query.create === "false" ||
      req.query.noCreate === "1";
    if (noCreate) {
      const existing = findDaily(dateStr);
      if (existing) return res.json({ ...existing, exists: true });
      // virtual — not yet persisted; only becomes a real note when the user adds content
      return res.json({
        id: null,
        title: dateStr,
        type: "note",
        content: defaultDailyContent(dateStr),
        props: {},
        created_at: null,
        updated_at: null,
        exists: false,
      });
    }
    const entity = getOrCreateDaily(dateStr);
    res.json({ ...entity, exists: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:date", (req, res) => {
  try {
    const dateStr =
      req.params.date === "today"
        ? new Date().toISOString().slice(0, 10)
        : req.params.date;
    if (!isValidDate(dateStr))
      return res.status(400).json({ error: "Invalid date YYYY-MM-DD" });
    const entity = getOrCreateDaily(dateStr);
    res.status(201).json({ ...entity, exists: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
