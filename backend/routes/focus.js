import { Router } from "express";
import crypto from "crypto";
import db from "../db/database.js";

const router = Router();

router.post("/start", (req, res) => {
  try {
    const entityId = req.body?.entity_id ?? null;
    if (entityId) {
      const e = db
        .prepare("SELECT id FROM entities WHERE id = ?")
        .get(entityId);
      if (!e) return res.status(404).json({ error: "Entity not found" });
    }
    // One open session at a time: a double Alt+F / double-click must resume
    // the running session, not stack overlapping ones (stats double-count).
    const open = db
      .prepare(
        "SELECT * FROM focus_sessions WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1",
      )
      .get();
    if (open) return res.json({ ...open, resumed: true });
    const id = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    db.prepare(
      "INSERT INTO focus_sessions (id, entity_id, started_at) VALUES (?, ?, ?)",
    ).run(id, entityId, startedAt);
    res
      .status(201)
      .json(db.prepare("SELECT * FROM focus_sessions WHERE id = ?").get(id));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:id/stop", (req, res) => {
  try {
    const session = db
      .prepare("SELECT * FROM focus_sessions WHERE id = ?")
      .get(req.params.id);
    if (!session) return res.status(404).json({ error: "Session not found" });
    // Stopping twice must not rewrite the recorded duration.
    if (session.ended_at) return res.json(session);
    const endedAt = new Date().toISOString();
    let seconds;
    if (req.body?.seconds !== undefined && req.body.seconds !== null) {
      seconds = Math.max(0, Math.round(Number(req.body.seconds) || 0));
    } else {
      seconds = Math.max(
        0,
        Math.round(
          (new Date(endedAt).getTime() -
            new Date(session.started_at).getTime()) /
            1000,
        ),
      );
    }
    db.prepare(
      "UPDATE focus_sessions SET ended_at = ?, seconds = ? WHERE id = ?",
    ).run(endedAt, seconds, req.params.id);
    res.json(
      db
        .prepare("SELECT * FROM focus_sessions WHERE id = ?")
        .get(req.params.id),
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/sessions", (req, res) => {
  try {
    const days = Math.max(1, parseInt(req.query.days, 10) || 30);
    const rows = db
      .prepare(
        `SELECT * FROM focus_sessions
				 WHERE julianday(started_at) >= julianday('now', ?)
				 ORDER BY started_at DESC LIMIT 500`,
      )
      .all(`-${days} days`);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/stats", (_req, res) => {
  try {
    const todaySeconds = db
      .prepare(
        "SELECT COALESCE(SUM(seconds), 0) AS s FROM focus_sessions WHERE date(started_at) = date('now')",
      )
      .get().s;
    const todayCount = db
      .prepare(
        "SELECT COUNT(*) AS c FROM focus_sessions WHERE date(started_at) = date('now')",
      )
      .get().c;
    const weekSeconds = db
      .prepare(
        "SELECT COALESCE(SUM(seconds), 0) AS s FROM focus_sessions WHERE julianday(started_at) >= julianday('now', '-7 days')",
      )
      .get().s;
    res.json({
      todayMinutes: Math.round(todaySeconds / 60),
      weekMinutes: Math.round(weekSeconds / 60),
      sessionsToday: todayCount,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
