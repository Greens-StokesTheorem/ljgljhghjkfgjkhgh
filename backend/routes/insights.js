import { Router } from "express";
import db from "../db/database.js";

const router = Router();

// Schema v18 keeps these exact julianday() predicates index-backed: the
// expression indexes on entities(julianday(updated_at)),
// entities(julianday(created_at)) and reviews(julianday(reviewed_at), grade)
// match the expressions below, so range scans stay fast while ISO-8601 'T'
// and SQLite datetime() timestamps are compared identically (no boundary-day
// drift).

function dayKey(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() - offsetDays);
  return d.toISOString().slice(0, 10);
}

function completedPerDay() {
  const counts = db
    .prepare(
      `SELECT date(updated_at) AS day, COUNT(*) AS count
			 FROM entities
			 WHERE completed = 1 AND deleted_at IS NULL
			   AND julianday(updated_at) >= julianday('now', '-13 days')
			 GROUP BY date(updated_at)`,
    )
    .all();
  const byDay = Object.fromEntries(counts.map((r) => [r.day, r.count]));
  const out = [];
  for (let i = 13; i >= 0; i--) {
    const day = dayKey(i);
    out.push({ day, count: byDay[day] || 0 });
  }
  return out;
}

function completedInRange(fromDaysAgo, toDaysAgo) {
  return db
    .prepare(
      `SELECT COUNT(*) AS c FROM entities
			 WHERE completed = 1 AND deleted_at IS NULL
			   AND julianday(updated_at) >= julianday('now', ?)
			   AND julianday(updated_at) < julianday('now', ?)`,
    )
    .get(`-${fromDaysAgo} days`, `-${toDaysAgo} days`).c;
}

function notesCreated(fromDaysAgo, toDaysAgo) {
  return db
    .prepare(
      `SELECT COUNT(*) AS c FROM entities
			 WHERE type = 'note' AND deleted_at IS NULL
			   AND julianday(created_at) >= julianday('now', ?)
			   AND julianday(created_at) < julianday('now', ?)`,
    )
    .get(`-${fromDaysAgo} days`, `-${toDaysAgo} days`).c;
}

function reviewStats() {
  try {
    const reviews30 = db
      .prepare(
        "SELECT COUNT(*) AS c FROM reviews WHERE julianday(reviewed_at) >= julianday('now', '-30 days')",
      )
      .get().c;
    const correct30 = db
      .prepare(
        "SELECT COUNT(*) AS c FROM reviews WHERE grade >= 2 AND julianday(reviewed_at) >= julianday('now', '-30 days')",
      )
      .get().c;
    return { reviews30, correct30 };
  } catch {
    return { reviews30: 0, correct30: 0 };
  }
}

router.get("/", (_req, res) => {
  try {
    res.json({
      completedPerDay: completedPerDay(),
      tasksCompletedLast7: completedInRange(6, -1),
      tasksCompletedPrev7: completedInRange(13, 6),
      notesCreatedThisWeek: notesCreated(6, -1),
      notesCreatedPrevWeek: notesCreated(13, 6),
      reviewStats: reviewStats(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
