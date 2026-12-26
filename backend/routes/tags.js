import { Router } from "express";
import db from "../db/database.js";

const router = Router();

function parseTags(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Distinct tag names across live (non-trashed) entities, sorted A→Z.
// TagEditor only needs this list for suggestions — fetching every entity just
// to collect tags downloaded the whole workspace.
router.get("/", (_req, res) => {
  try {
    const rows = db
      .prepare(
        `SELECT DISTINCT tags FROM entities
         WHERE deleted_at IS NULL
           AND tags IS NOT NULL AND tags != '' AND tags != '[]'`,
      )
      .all();
    const tags = new Set();
    for (const row of rows) {
      for (const value of parseTags(row.tags)) {
        if (typeof value !== "string") continue;
        const tag = value.trim();
        if (tag) tags.add(tag);
      }
    }
    res.json([...tags].sort());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
