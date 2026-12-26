import { Router } from "express";
import crypto from "crypto";
import db from "../db/database.js";

const router = Router();

router.get("/", (_req, res) => {
  try {
    const categories = db
      .prepare("SELECT * FROM categories ORDER BY name")
      .all();
    res.json(categories);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", (req, res) => {
  try {
    const { name, color } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: "Category name is required" });
    }

    const id = crypto.randomUUID();
    db.prepare("INSERT INTO categories (id, name, color) VALUES (?, ?, ?)").run(
      id,
      name.trim(),
      color || null,
    );

    const category = db
      .prepare("SELECT * FROM categories WHERE id = ?")
      .get(id);
    res.status(201).json(category);
  } catch (err) {
    if (err.message.includes("UNIQUE constraint")) {
      return res
        .status(409)
        .json({ error: "A category with this name already exists" });
    }
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id", (req, res) => {
  try {
    const { name, color } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: "Category name is required" });
    }

    const existing = db
      .prepare("SELECT id FROM categories WHERE id = ?")
      .get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Category not found" });

    db.prepare("UPDATE categories SET name = ?, color = ? WHERE id = ?").run(
      name.trim(),
      color || null,
      req.params.id,
    );

    const category = db
      .prepare("SELECT * FROM categories WHERE id = ?")
      .get(req.params.id);
    res.json(category);
  } catch (err) {
    if (err.message.includes("UNIQUE constraint")) {
      return res
        .status(409)
        .json({ error: "A category with this name already exists" });
    }
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", (req, res) => {
  try {
    const result = db
      .prepare("DELETE FROM categories WHERE id = ?")
      .run(req.params.id);
    if (result.changes === 0)
      return res.status(404).json({ error: "Category not found" });
    res.json({ message: "Category deleted" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
