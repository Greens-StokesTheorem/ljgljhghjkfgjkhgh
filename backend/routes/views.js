import { Router } from "express";
import crypto from "crypto";
import db from "../db/database.js";

const router = Router();

function parseQuery(row) {
  try {
    return { ...row, query: JSON.parse(row.query) };
  } catch {
    return { ...row, query: {} };
  }
}

router.get("/", (_req, res) => {
  try {
    const rows = db
      .prepare(
        "SELECT * FROM saved_views ORDER BY pinned DESC, created_at DESC",
      )
      .all();
    res.json(rows.map(parseQuery));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", (req, res) => {
  try {
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ error: "name is required" });
    const query = JSON.stringify(req.body?.query ?? {});
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO saved_views (id, name, query) VALUES (?, ?, ?)",
    ).run(id, name, query);
    res
      .status(201)
      .json(
        parseQuery(
          db.prepare("SELECT * FROM saved_views WHERE id = ?").get(id),
        ),
      );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id", (req, res) => {
  try {
    const existing = db
      .prepare("SELECT * FROM saved_views WHERE id = ?")
      .get(req.params.id);
    if (!existing) return res.status(404).json({ error: "View not found" });
    const body = req.body || {};
    const name =
      body.name !== undefined ? String(body.name).trim() : existing.name;
    const query =
      body.query !== undefined ? JSON.stringify(body.query) : existing.query;
    const pinned =
      body.pinned !== undefined ? (body.pinned ? 1 : 0) : existing.pinned;
    db.prepare(
      "UPDATE saved_views SET name = ?, query = ?, pinned = ? WHERE id = ?",
    ).run(name, query, pinned, req.params.id);
    res.json(
      parseQuery(
        db.prepare("SELECT * FROM saved_views WHERE id = ?").get(req.params.id),
      ),
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", (req, res) => {
  try {
    const result = db
      .prepare("DELETE FROM saved_views WHERE id = ?")
      .run(req.params.id);
    if (result.changes === 0)
      return res.status(404).json({ error: "View not found" });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
