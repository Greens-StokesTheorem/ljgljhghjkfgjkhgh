import { Router } from "express";
import crypto from "crypto";
import db from "../db/database.js";

const router = Router();

const VALID_TYPES = ["note", "task", "event"];
const ALLOWED_UPDATES = [
	"title",
	"content",
	"status",
	"completed",
	"due_date",
	"category_id",
];

router.get("/", (req, res) => {
	try {
		const conditions = [];
		const params = [];

		if (req.query.type) {
			conditions.push("type = ?");
			params.push(req.query.type);
		}
		if (req.query.category_id) {
			conditions.push("category_id = ?");
			params.push(req.query.category_id);
		}

		const where =
			conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
		const entities = db
			.prepare(`SELECT * FROM entities ${where} ORDER BY updated_at DESC`)
			.all(...params);
		res.json(entities);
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
		const { type, title, content, status, due_date, category_id } =
			req.body;

		if (!type || !VALID_TYPES.includes(type)) {
			return res
				.status(400)
				.json({
					error: `Invalid type. Must be one of: ${VALID_TYPES.join(", ")}`,
				});
		}
		if (!title || !title.trim()) {
			return res.status(400).json({ error: "Title is required" });
		}
		if (category_id) {
			const cat = db
				.prepare("SELECT id FROM categories WHERE id = ?")
				.get(category_id);
			if (!cat)
				return res.status(400).json({ error: "Category not found" });
		}

		const id = crypto.randomUUID();
		const now = new Date().toISOString();

		db.prepare(
			`
      INSERT INTO entities (id, type, title, content, status, completed, due_date, category_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
		).run(
			id,
			type,
			title.trim(),
			content || '{"type":"doc","content":[]}',
			status || null,
			req.body.completed !== undefined ? (req.body.completed ? 1 : 0) : 0,
			due_date || null,
			category_id || null,
			now,
			now,
		);

		const entity = db
			.prepare("SELECT * FROM entities WHERE id = ?")
			.get(id);
		res.status(201).json(entity);
	} catch (err) {
		res.status(500).json({ error: err.message });
	}
});

router.get("/:id", (req, res) => {
	try {
		const entity = db
			.prepare("SELECT * FROM entities WHERE id = ?")
			.get(req.params.id);
		if (!entity) return res.status(404).json({ error: "Entity not found" });

		const links = db
			.prepare(
				`
      SELECT e.* FROM entities e
      JOIN entity_links el ON (
        (el.source_id = ? AND el.target_id = e.id)
        OR (el.target_id = ? AND el.source_id = e.id)
      )
    `,
			)
			.all(req.params.id, req.params.id);

		res.json({ ...entity, links });
	} catch (err) {
		res.status(500).json({ error: err.message });
	}
});

router.put("/:id", (req, res) => {
	try {
		const existing = db
			.prepare("SELECT * FROM entities WHERE id = ?")
			.get(req.params.id);
		if (!existing)
			return res.status(404).json({ error: "Entity not found" });

		if (req.body.category_id) {
			const cat = db
				.prepare("SELECT id FROM categories WHERE id = ?")
				.get(req.body.category_id);
			if (!cat)
				return res.status(400).json({ error: "Category not found" });
		}

		const setClauses = [];
		const params = [];

		for (const field of ALLOWED_UPDATES) {
			if (req.body[field] !== undefined) {
				setClauses.push(`${field} = ?`);
				params.push(req.body[field]);
			}
		}

		if (setClauses.length === 0) {
			return res.status(400).json({ error: "No valid fields to update" });
		}

		setClauses.push("updated_at = ?");
		params.push(new Date().toISOString());
		params.push(req.params.id);

		db.prepare(
			`UPDATE entities SET ${setClauses.join(", ")} WHERE id = ?`,
		).run(...params);

		const updated = db
			.prepare("SELECT * FROM entities WHERE id = ?")
			.get(req.params.id);
		res.json(updated);
	} catch (err) {
		res.status(500).json({ error: err.message });
	}
});

router.delete("/:id", (req, res) => {
	try {
		const result = db
			.prepare("DELETE FROM entities WHERE id = ?")
			.run(req.params.id);
		if (result.changes === 0)
			return res.status(404).json({ error: "Entity not found" });
		res.json({ message: "Entity deleted" });
	} catch (err) {
		res.status(500).json({ error: err.message });
	}
});

export default router;
