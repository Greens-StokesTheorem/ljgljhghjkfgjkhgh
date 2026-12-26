import { Router } from "express";
import db from "../db/database.js";

const router = Router();

router.get("/", (req, res) => {
  try {
    const tag = req.query.tag || null;
    let entities;
    if (tag) {
      entities = db
        .prepare(
          `SELECT e.*, (SELECT json_group_object(key, value) FROM entity_props p WHERE p.entity_id = e.id) AS props
					 FROM entities e WHERE e.deleted_at IS NULL AND e.type IN ('note', 'task') AND e.title NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND e.tags LIKE ?`,
        )
        .all(`%"${tag}"%`);
    } else {
      // Graph is for notes + tasks only — calendar events would flood it
      // with unlinked orphans.
      entities = db
        .prepare(
          `SELECT e.*, (SELECT json_group_object(key, value) FROM entity_props p WHERE p.entity_id = e.id) AS props
					 FROM entities e WHERE e.deleted_at IS NULL AND e.type IN ('note', 'task') AND e.title NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`,
        )
        .all();
    }
    // parse props
    entities.forEach((e) => {
      try {
        e.props = e.props ? JSON.parse(e.props) : {};
      } catch {
        e.props = {};
      }
    });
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
