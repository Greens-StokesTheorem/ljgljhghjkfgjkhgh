import { Router } from "express";
import crypto from "crypto";
import db from "../db/database.js";

const router = Router();

router.get("/", (_req, res) => {
  try {
    const columns = db
      .prepare("SELECT * FROM kanban_columns ORDER BY position")
      .all();
    res.json(columns);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", (req, res) => {
  try {
    const { name } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: "Column name is required" });
    }

    const maxPos = db
      .prepare("SELECT COALESCE(MAX(position), -1) AS pos FROM kanban_columns")
      .get();
    const id = crypto.randomUUID();

    db.prepare(
      "INSERT INTO kanban_columns (id, name, position) VALUES (?, ?, ?)",
    ).run(id, name.trim(), maxPos.pos + 1);

    const col = db.prepare("SELECT * FROM kanban_columns WHERE id = ?").get(id);
    res.status(201).json(col);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id", (req, res) => {
  try {
    const { name } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: "Column name is required" });
    }

    const existing = db
      .prepare("SELECT * FROM kanban_columns WHERE id = ?")
      .get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Column not found" });

    db.prepare("UPDATE kanban_columns SET name = ? WHERE id = ?").run(
      name.trim(),
      req.params.id,
    );
    db.prepare("UPDATE entities SET status = ? WHERE status = ?").run(
      name.trim(),
      existing.name,
    );

    const col = db
      .prepare("SELECT * FROM kanban_columns WHERE id = ?")
      .get(req.params.id);
    res.json(col);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", (req, res) => {
  try {
    const existing = db
      .prepare("SELECT * FROM kanban_columns WHERE id = ?")
      .get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Column not found" });

    db.prepare("UPDATE entities SET status = NULL WHERE status = ?").run(
      existing.name,
    );
    db.prepare("DELETE FROM kanban_columns WHERE id = ?").run(req.params.id);

    res.json({ message: "Column deleted" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
