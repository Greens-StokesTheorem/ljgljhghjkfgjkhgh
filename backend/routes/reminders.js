import { Router } from "express";
import zlib from "zlib";
import db from "../db/database.js";

const router = Router();

// Minimal poll payload for the reminders hook: only the five fields it reads,
// and only live, uncompleted entities that can fire — ones with a remind_at,
// or a due_date before tomorrow (the hook's "due today / overdue" cutoff).
// Replaces fetching the entire workspace every 60 s.
const SELECT_REMINDERS = `
  SELECT id, title, due_date, remind_at, completed
    FROM entities
   WHERE deleted_at IS NULL
     AND completed = 0
     AND (
       remind_at IS NOT NULL
       OR (due_date IS NOT NULL AND due_date < date('now', 'localtime', '+1 day'))
     )
`;

router.get("/", (req, res) => {
  try {
    const rows = db.prepare(SELECT_REMINDERS).all();
    const body = JSON.stringify(rows);
    res.set("Cache-Control", "no-store");
    // Workspaces with thousands of overdue tasks still produce a few hundred
    // KB of JSON; gzip keeps even the huge dataset well under 100 KB per poll
    // (fetch decompresses transparently).
    if (body.length > 1024 && /\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
      res.set({
        "Content-Type": "application/json; charset=utf-8",
        "Content-Encoding": "gzip",
        Vary: "Accept-Encoding",
      });
      res.send(zlib.gzipSync(body));
    } else {
      res.type("application/json").send(body);
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
