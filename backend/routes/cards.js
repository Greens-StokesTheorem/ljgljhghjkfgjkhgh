import { Router } from "express";
import crypto from "crypto";
import db from "../db/database.js";

const router = Router();

// Sync cards for an entity: replaces all cards for that entity with provided front/back pairs
router.post("/sync", (req, res) => {
  try {
    const { entity_id, cards } = req.body;
    if (!entity_id || !Array.isArray(cards))
      return res.status(400).json({ error: "entity_id and cards[] required" });
    const exists = db
      .prepare("SELECT id FROM entities WHERE id = ?")
      .get(entity_id);
    if (!exists) return res.status(404).json({ error: "Entity not found" });
    const txn = db.transaction(() => {
      // Keep cards that still exist, but for simplicity replace all
      // Preserve SM-2 fields for cards with same front/back to not reset progress
      const existing = db
        .prepare("SELECT * FROM cards WHERE entity_id = ?")
        .all(entity_id);
      const map = new Map(existing.map((c) => [`${c.front}::${c.back}`, c]));
      db.prepare("DELETE FROM cards WHERE entity_id = ?").run(entity_id);
      const ins = db.prepare(
        `INSERT INTO cards (id, entity_id, front, back, due, interval, ease, reps) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const now = new Date().toISOString().slice(0, 10);
      for (const c of cards) {
        const front = String(c.front || "").trim();
        const back = String(c.back || "").trim();
        if (!front || !back) continue;
        const key = `${front}::${back}`;
        const prev = map.get(key);
        if (prev) {
          ins.run(
            prev.id,
            entity_id,
            front,
            back,
            prev.due,
            prev.interval,
            prev.ease,
            prev.reps,
          );
        } else {
          ins.run(crypto.randomUUID(), entity_id, front, back, now, 0, 2.5, 0);
        }
      }
    });
    txn();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/due", (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const tag = req.query.tag || null;
    const all = req.query.all === "1" || req.query.all === "true";
    // Nearest upcoming Exam prop on the parent entity (null when none) so
    // imminent-exam cards sort first, then by due date.
    const examExpr = `(SELECT MIN(substr(p.value, 1, 10)) FROM entity_props p
			 WHERE p.entity_id = c.entity_id AND p.key IN ('Exam','exam')
			 AND substr(p.value, 1, 10) >= date('now'))`;
    const dueClause = all ? "" : "AND c.due <= ?";
    const params = all ? [] : [today];
    let cards;
    if (tag) {
      cards = db
        .prepare(
          `SELECT c.*, e.title as entity_title, ${examExpr} as exam_date FROM cards c
					 JOIN entities e ON e.id = c.entity_id
					 WHERE e.deleted_at IS NULL ${dueClause} AND e.tags LIKE ?
					 ORDER BY (exam_date IS NULL), exam_date ASC, c.due ASC LIMIT 100`,
        )
        .all(...params, `%"${tag}"%`);
    } else {
      cards = db
        .prepare(
          `SELECT c.*, e.title as entity_title, ${examExpr} as exam_date FROM cards c
					 JOIN entities e ON e.id = c.entity_id
					 WHERE e.deleted_at IS NULL ${dueClause}
					 ORDER BY (exam_date IS NULL), exam_date ASC, c.due ASC LIMIT 100`,
        )
        .all(...params);
    }
    res.json(cards);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Anki export: TSV (front<TAB>back), natively importable by Anki
router.get("/export", (_req, res) => {
  try {
    const rows = db
      .prepare(
        `SELECT c.front, c.back FROM cards c
				 JOIN entities e ON e.id = c.entity_id
				 WHERE e.deleted_at IS NULL
				 ORDER BY e.title ASC, c.due ASC`,
      )
      .all();
    const cell = (s) =>
      String(s || "")
        .replace(/[\t\r\n]+/g, " ")
        .trim();
    const tsv = rows.map((r) => `${cell(r.front)}\t${cell(r.back)}`).join("\n");
    const fname = `anki-cards-${new Date().toISOString().slice(0, 10)}.txt`;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${fname}"`);
    res.send(tsv);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/stats", (_req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const due = db
      .prepare("SELECT COUNT(*) as c FROM cards WHERE due <= ?")
      .get(today).c;
    const total = db.prepare("SELECT COUNT(*) as c FROM cards").get().c;
    const reviewsToday = db
      .prepare(
        "SELECT COUNT(*) as c FROM reviews WHERE reviewed_at >= date('now')",
      )
      .get().c;
    res.json({ due, total, reviewsToday });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:id/review", (req, res) => {
  try {
    const grade = Number(req.body.grade);
    if (![0, 1, 2, 3].includes(grade))
      return res.status(400).json({ error: "grade 0-3 required" });
    const card = db
      .prepare("SELECT * FROM cards WHERE id = ?")
      .get(req.params.id);
    if (!card) return res.status(404).json({ error: "Card not found" });
    // SM-2 simplified
    let { interval, ease, reps } = card;
    if (grade === 0) {
      // Again
      interval = 0;
      reps = 0;
      ease = Math.max(1.3, ease - 0.2);
    } else {
      if (reps === 0) interval = 1;
      else if (reps === 1) interval = 6;
      else interval = Math.round(interval * ease);
      if (grade === 1) ease = Math.max(1.3, ease - 0.15);
      if (grade === 3) ease += 0.15;
      reps += 1;
    }
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + (interval === 0 ? 0 : interval));
    const due = dueDate.toISOString().slice(0, 10);
    db.prepare(
      "UPDATE cards SET interval=?, ease=?, reps=?, due=? WHERE id=?",
    ).run(interval, ease, reps, due, card.id);
    // Insert review
    db.prepare("INSERT INTO reviews (id, card_id, grade) VALUES (?, ?, ?)").run(
      crypto.randomUUID(),
      card.id,
      grade,
    );
    res.json({ due, interval, ease, reps });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List all cards for an entity (for editing)
router.get("/entity/:entity_id", (req, res) => {
  try {
    const cards = db
      .prepare(
        "SELECT * FROM cards WHERE entity_id = ? ORDER BY created_at ASC",
      )
      .all(req.params.entity_id);
    res.json(cards);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
