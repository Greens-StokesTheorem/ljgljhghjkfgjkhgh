import { Router } from "express";
import db from "../db/database.js";

const router = Router();

// GraphView only needs node identity, title, type, status, and tags — never
// content, search_text, or props. Projecting these columns keeps the huge
// GET /api/graph payload small instead of shipping every note body.
const NODE_COLUMNS = "e.id, e.title, e.type, e.status, e.tags";
const NODE_FILTER = `e.deleted_at IS NULL AND e.type IN ('note', 'task') AND e.title NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`;

router.get("/", (req, res) => {
  try {
    const tag = req.query.tag || null;
    let entities;
    if (tag) {
      entities = db
        .prepare(
          `SELECT ${NODE_COLUMNS}
           FROM entities e WHERE ${NODE_FILTER} AND e.tags LIKE ?`,
        )
        .all(`%"${tag}"%`);
    } else {
      // Graph is for notes + tasks only — calendar events would flood it
      // with unlinked orphans.
      entities = db
        .prepare(
          `SELECT ${NODE_COLUMNS}
           FROM entities e WHERE ${NODE_FILTER}`,
        )
        .all();
    }
    const links = db
      .prepare("SELECT source_id, target_id FROM entity_links")
      .all();
    // Drop edges touching filtered-out nodes so counts and layout stay true
    const ids = new Set(entities.map((e) => e.id));
    const edges = links.filter((l) => ids.has(l.source_id) && ids.has(l.target_id));
    res.json({ nodes: entities, edges });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
