import { Router } from "express";
import db from "../db/database.js";

const router = Router();

function getSettings() {
  const rows = db.prepare("SELECT key, value FROM settings").all();
  const obj = {};
  for (const r of rows) obj[r.key] = r.value;
  return obj;
}

router.get("/", (_req, res) => {
  res.json(getSettings());
});

router.put("/", (req, res) => {
  try {
    const body = req.body || {};
    const upsert = db.prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
    const txn = db.transaction(() => {
      for (const [k, v] of Object.entries(body)) {
        upsert.run(k, v === undefined || v === null ? null : String(v));
      }
    });
    txn();
    res.json(getSettings());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
