import { Router } from "express";
import db from "../db/database.js";

const router = Router();

// Precompute UTC thresholds as 'YYYY-MM-DD HH:MM:SS' (SQLite datetime() format)
// so the range predicates are plain column comparisons that can use the
// partial indexes on entities(updated_at) / entities(created_at) and the
// covering reviews(reviewed_at, grade) index instead of wrapping the column in
// julianday(). VARCHAR comparison is day-granular for ISO-8601 'T' timestamps
// (the 'T' sorts after a space, so whole boundary days land on one side) and
// second-exact for SQLite datetime() timestamps.
const thresholdStmt = db.prepare("SELECT datetime('now', ?) AS t");
function utcThreshold(modifier) {
  return thresholdStmt.get(modifier).t;
}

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
			   AND updated_at >= ?
			 GROUP BY date(updated_at)`,
    )
    .all(utcThreshold("-13 days"));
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
			   AND updated_at >= ?
			   AND updated_at < ?`,
    )
    .get(
      utcThreshold(`-${fromDaysAgo} days`),
      utcThreshold(`-${toDaysAgo} days`),
    ).c;
}

function notesCreated(fromDaysAgo, toDaysAgo) {
  return db
    .prepare(
      `SELECT COUNT(*) AS c FROM entities
			 WHERE type = 'note' AND deleted_at IS NULL
			   AND created_at >= ?
			   AND created_at < ?`,
    )
    .get(
      utcThreshold(`-${fromDaysAgo} days`),
      utcThreshold(`-${toDaysAgo} days`),
    ).c;
}

function reviewStats() {
  try {
    const threshold = utcThreshold("-30 days");
    const reviews30 = db
      .prepare("SELECT COUNT(*) AS c FROM reviews WHERE reviewed_at >= ?")
      .get(threshold).c;
    const correct30 = db
      .prepare(
        "SELECT COUNT(*) AS c FROM reviews WHERE grade >= 2 AND reviewed_at >= ?",
      )
      .get(threshold).c;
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
