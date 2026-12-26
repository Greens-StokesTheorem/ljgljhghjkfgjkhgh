import { Router } from "express";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import db from "../db/database.js";
import { jsonToMarkdown } from "../markdown.js";
import { extractSearchText, extractPreviewInfo } from "../search-text.js";

const router = Router();

function getVaultPath() {
  const row = db
    .prepare("SELECT value FROM settings WHERE key = 'vault_path'")
    .get();
  return row?.value || "";
}

function sanitizeFilename(name) {
  return String(name || "untitled")
    .replace(/[\\/:*?"<>|#%]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function parseFrontmatter(text) {
  const meta = {};
  let body = text;
  if (text.startsWith("---")) {
    const end = text.indexOf("\n---", 3);
    if (end !== -1) {
      const head = text.slice(3, end).trim();
      body = text.slice(end + 4).trim();
      for (const line of head.split("\n")) {
        const i = line.indexOf(":");
        if (i === -1) continue;
        const key = line.slice(0, i).trim();
        let value = line.slice(i + 1).trim();
        if (value.startsWith('"') && value.endsWith('"')) {
          value = JSON.parse(value);
        } else if (value.startsWith("[")) {
          try {
            value = JSON.parse(value);
          } catch {}
        }
        meta[key] = value;
      }
    }
  }
  return { meta, body };
}

function toFrontmatter(e, props) {
  const lines = [
    `id: ${e.id}`,
    `title: ${JSON.stringify(e.title)}`,
    `type: ${e.type}`,
  ];
  if (e.tags && e.tags !== "[]") {
    try {
      const tags = JSON.parse(e.tags);
      if (tags.length) lines.push(`tags: ${JSON.stringify(tags)}`);
    } catch {}
  }
  if (e.category_id) lines.push(`category: ${e.category_id}`);
  if (e.due_date) lines.push(`due: ${e.due_date}`);
  if (e.parent_id) lines.push(`parent: ${e.parent_id}`);
  if (e.icon) lines.push(`icon: ${e.icon}`);
  if (e.cover) lines.push(`cover: ${e.cover}`);
  if (e.favorited) lines.push(`favorited: true`);
  if (e.completed) lines.push(`completed: true`);
  if (e.recurrence) lines.push(`recurrence: ${e.recurrence}`);
  if (e.remind_at) lines.push(`remind_at: ${e.remind_at}`);
  for (const p of props) lines.push(`${p.key}: ${p.value ?? ""}`);
  return `---\n${lines.join("\n")}\n---\n\n${jsonToMarkdown(e.content)}`;
}

router.post("/config", (req, res) => {
  const p = String(req.body?.path || "").trim();
  if (p) {
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('vault_path', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(p);
  }
  res.json({ path: getVaultPath() });
});

router.get("/config", (_req, res) => {
  res.json({ path: getVaultPath() });
});

// Write every non-trashed note to a .md file in the vault folder.
router.post("/export", (_req, res) => {
  try {
    const dir = getVaultPath();
    if (!dir)
      return res.status(400).json({ error: "No vault folder configured" });
    if (!fs.existsSync(dir))
      return res.status(404).json({ error: "Vault folder does not exist" });

    const notes = db
      .prepare("SELECT * FROM entities WHERE deleted_at IS NULL")
      .all();
    const propStmt = db.prepare(
      "SELECT key, value FROM entity_props WHERE entity_id = ?",
    );
    const seen = new Set();
    let written = 0;
    for (const e of notes) {
      const props = propStmt.all(e.id);
      let name = sanitizeFilename(e.title);
      let file = `${name}.md`;
      let n = 2;
      while (seen.has(file)) file = `${name}-${n++}.md`;
      seen.add(file);
      fs.writeFileSync(path.join(dir, file), toFrontmatter(e, props));
      written++;
    }
    res.json({ written });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Read .md files from the vault folder and create/update notes (folder wins).
router.post("/import", (_req, res) => {
  try {
    const dir = getVaultPath();
    if (!dir)
      return res.status(400).json({ error: "No vault folder configured" });
    if (!fs.existsSync(dir))
      return res.status(404).json({ error: "Vault folder does not exist" });

    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
    const now = new Date().toISOString();
    let imported = 0;
    let updated = 0;

    const upd = db.prepare(`
      UPDATE entities SET content = ?, search_text = ?, updated_at = ?, tags = ?, category_id = ?, icon = ?, cover = ?, parent_id = ?, completed = ?, due_date = ?, recurrence = ?, remind_at = ?, favorited = ?, excerpt = ?, first_image = ? WHERE id = ?
    `);
    const ins = db.prepare(`
      INSERT INTO entities (id, type, title, content, category_id, tags, parent_id, icon, cover, completed, due_date, recurrence, remind_at, favorited, created_at, updated_at, search_text, excerpt, first_image)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // Build a stable parent map so cross-workspace imports never FK-fail.
    // We insert everything first without parents, then wire parents in a second pass.
    const parentMap = new Map(); // entityId -> original parentId from frontmatter

    const txn = db.transaction(() => {
      for (const f of files) {
        const text = fs.readFileSync(path.join(dir, f), "utf8");
        const { meta, body } = parseFrontmatter(text);
        const title = meta.title || f.replace(/\.md$/, "");
        const tags = JSON.stringify(Array.isArray(meta.tags) ? meta.tags : []);
        // Match by stable id first (exported as `id:`), fall back to title for legacy files.
        let existing = null;
        if (meta.id) {
          existing = db
            .prepare("SELECT id, parent_id FROM entities WHERE id = ?")
            .get(meta.id);
        }
        if (!existing) {
          existing = db
            .prepare(
              "SELECT id, parent_id FROM entities WHERE title = ? AND deleted_at IS NULL",
            )
            .get(title);
        }

        const hasParentKey = Object.prototype.hasOwnProperty.call(
          meta,
          "parent",
        );
        const cleanParent =
          hasParentKey &&
          meta.parent &&
          db.prepare("SELECT id FROM entities WHERE id = ?").get(meta.parent)
            ? meta.parent
            : null;
        // For existing notes, keep current parent if frontmatter didn't mention it.
        const resolvedParent = hasParentKey
          ? cleanParent
          : existing
            ? existing.parent_id
            : null;
        const contentVal = body || '{"type":"doc","content":[]}';
        const preview = extractPreviewInfo(contentVal);

        if (existing) {
          upd.run(
            contentVal,
            extractSearchText(body),
            now,
            tags,
            meta.category || null,
            meta.icon || null,
            meta.cover || null,
            resolvedParent,
            meta.completed === true || meta.completed === "true" ? 1 : 0,
            meta.due || null,
            meta.recurrence || null,
            meta.remind_at || null,
            meta.favorited === true || meta.favorited === "true" ? 1 : 0,
            preview.excerpt,
            preview.first_image,
            existing.id,
          );
          if (hasParentKey && meta.parent && !cleanParent)
            parentMap.set(existing.id, meta.parent);
          updated++;
        } else {
          const newId = meta.id || crypto.randomUUID();
          ins.run(
            newId,
            meta.type === "task" || meta.type === "event" ? meta.type : "note",
            title,
            contentVal,
            meta.category || null,
            tags,
            null,
            meta.icon || null,
            meta.cover || null,
            meta.completed === true || meta.completed === "true" ? 1 : 0,
            meta.due || null,
            meta.recurrence || null,
            meta.remind_at || null,
            meta.favorited === true || meta.favorited === "true" ? 1 : 0,
            now,
            now,
            extractSearchText(body),
            preview.excerpt,
            preview.first_image,
          );
          if (hasParentKey && meta.parent) parentMap.set(newId, meta.parent);
          imported++;
        }
      }
      // Second pass: wire parents where the target already exists.
      const linkParent = db.prepare(
        "UPDATE entities SET parent_id = ?, updated_at = ? WHERE id = ?",
      );
      for (const [childId, originalParent] of parentMap.entries()) {
        if (
          db.prepare("SELECT id FROM entities WHERE id = ?").get(originalParent)
        ) {
          linkParent.run(originalParent, now, childId);
        }
      }
    });
    txn();

    res.json({ imported, updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
