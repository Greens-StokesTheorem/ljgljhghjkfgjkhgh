import { Router } from "express";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import db from "../db/database.js";
import { jsonToMarkdown } from "../markdown.js";
import { extractSearchText, extractPreviewInfo } from "../search-text.js";

const router = Router();

// Bounded parallel file writes for vault export: enough in-flight writes to
// keep the libuv pool busy without piling thousands of promises into memory.
const WRITE_CONCURRENCY = 32;
// Entities read per synchronous page — keeps each event-loop slice tiny on
// large workspaces while preserving rowid order for filename collisions.
const EXPORT_CHUNK = 200;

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

// Write every non-trashed entity to a .md file in the vault folder.
router.post("/export", async (_req, res) => {
  try {
    const dir = getVaultPath();
    if (!dir)
      return res.status(400).json({ error: "No vault folder configured" });
    if (!fs.existsSync(dir))
      return res.status(404).json({ error: "Vault folder does not exist" });

    // Explicit columns: skip search_text/status/position/timestamps that the
    // frontmatter never reads (search_text alone is ~half the row payload).
    // Paged by rowid so the read yields between pages instead of blocking the
    // event loop for the whole workspace; rowid order keeps collision suffixes
    // identical to the previous full-table scan.
    const pageStmt = db.prepare(
      `SELECT rowid AS _rowid, id, type, title, content, category_id, tags,
              parent_id, icon, cover, completed, due_date, recurrence, remind_at,
              favorited
       FROM entities WHERE rowid > ? AND deleted_at IS NULL
       ORDER BY rowid LIMIT ?`,
    );
    const jobs = [];
    const seen = new Set();
    const nextSuffix = new Map(); // sanitized name -> next -N suffix to try
    let lastRowid = 0;
    for (;;) {
      const page = pageStmt.all(lastRowid, EXPORT_CHUNK);
      if (!page.length) break;
      for (const e of page) {
        lastRowid = e._rowid;
        const name = sanitizeFilename(e.title);
        let file = `${name}.md`;
        if (seen.has(file)) {
          // Resume from the last suffix tried for this name instead of
          // re-scanning from -2 every time (O(n²) for many duplicate titles).
          let n = nextSuffix.get(name) || 2;
          do {
            file = `${name}-${n++}.md`;
          } while (seen.has(file));
          nextSuffix.set(name, n);
        }
        seen.add(file);
        jobs.push({ e, file });
      }
      if (page.length < EXPORT_CHUNK) break;
      await new Promise((resolve) => setImmediate(resolve));
    }

    // One grouped query instead of a per-entity SELECT (was N+1: 6,350
    // statements on the large workspace). (entity_id, key) matches the
    // primary-key index order the old per-entity lookup returned.
    const propsByEntity = new Map();
    const propRows = db
      .prepare(
        "SELECT entity_id, key, value FROM entity_props ORDER BY entity_id, key",
      )
      .all();
    for (const p of propRows) {
      let list = propsByEntity.get(p.entity_id);
      if (!list) propsByEntity.set(p.entity_id, (list = []));
      list.push({ key: p.key, value: p.value });
    }

    // Filenames are reserved above (same -2, -3… collision order as before);
    // a bounded worker pool renders + writes in parallel so a slow write
    // never stalls the rest of the files or /api/health.
    let written = 0;
    let failed = null;
    let next = 0;
    const worker = async () => {
      while (!failed && next < jobs.length) {
        const job = jobs[next++];
        try {
          const md = toFrontmatter(job.e, propsByEntity.get(job.e.id) || []);
          await fs.promises.writeFile(path.join(dir, job.file), md);
          written++;
        } catch (err) {
          failed = err;
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(WRITE_CONCURRENCY, jobs.length) }, worker),
    );
    if (failed) throw failed;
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

    // Hoisted lookup statements — previously db.prepare() ran up to 3x per
    // file inside the loop (~19k statement compiles on the large workspace).
    const selById = db.prepare(
      "SELECT id, parent_id FROM entities WHERE id = ?",
    );
    const selByTitle = db.prepare(
      "SELECT id, parent_id FROM entities WHERE title = ? AND deleted_at IS NULL",
    );
    const selExists = db.prepare("SELECT id FROM entities WHERE id = ?");
    const linkParent = db.prepare(
      "UPDATE entities SET parent_id = ?, updated_at = ? WHERE id = ?",
    );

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
          existing = selById.get(meta.id);
        }
        if (!existing) {
          existing = selByTitle.get(title);
        }

        const hasParentKey = Object.prototype.hasOwnProperty.call(
          meta,
          "parent",
        );
        const cleanParent =
          hasParentKey && meta.parent && selExists.get(meta.parent)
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
      for (const [childId, originalParent] of parentMap.entries()) {
        if (selExists.get(originalParent)) {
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
