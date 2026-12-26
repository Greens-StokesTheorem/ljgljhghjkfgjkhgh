import { Router } from "express";
import crypto from "crypto";
import db from "../db/database.js";

const router = Router();

router.get("/", (_req, res) => {
  try {
    const templates = db
      .prepare("SELECT * FROM templates ORDER BY name COLLATE NOCASE")
      .all();
    res.json(
      templates.map((t) => {
        try {
          t.props = t.props ? JSON.parse(t.props) : {};
        } catch {
          t.props = {};
        }
        return t;
      }),
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", (req, res) => {
  try {
    const { name, description, icon, content, props, category_id } =
      req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: "Name is required" });
    }
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO templates (id, name, description, icon, content, props, category_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
      id,
      String(name).trim(),
      description ?? null,
      icon ?? null,
      content || '{"type":"doc","content":[]}',
      props ? JSON.stringify(props) : null,
      category_id ?? null,
    );
    res.status(201).json({ id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", (req, res) => {
  try {
    const r = db
      .prepare("DELETE FROM templates WHERE id = ?")
      .run(req.params.id);
    if (r.changes === 0)
      return res.status(404).json({ error: "Template not found" });
    res.json({ message: "Template deleted" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
