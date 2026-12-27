import { Router } from "express";
import crypto from "crypto";
import db from "../db/database.js";
import {
  ensureUploadDir,
  writeUpload,
  scanUploadRefs,
  scanCoverRef,
  readUpload,
  candidateUploadRows,
} from "../uploads-store.js";

const ALLOWED_EXT = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "avif",
]);

const router = Router();

// Integrity check: find /uploads/ references in content + covers whose file
// is missing.
router.get("/check", (_req, res) => {
  try {
    // Index-backed prefilter: zero-ref workspaces read no entity bodies and
    // return immediately. Trashed rows are included, same as before.
    const rows = candidateUploadRows(db);
    if (rows.length === 0) return res.json({ missing: [] });
    const refs = new Set();
    for (const row of rows) {
      for (const f of scanUploadRefs(row.content)) refs.add(f);
      const coverRef = scanCoverRef(row.cover);
      if (coverRef) refs.add(coverRef);
    }
    const missing = [];
    for (const name of refs) {
      if (!readUpload(name)) missing.push(name);
    }
    res.json({ missing });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Accepts { name?, data } where data is a base64-encoded file. Stores it in
// backend/uploads and returns a same-origin URL (/uploads/<file>).
router.post("/", (req, res) => {
  try {
    const data = req.body?.data;
    const name = String(req.body?.name || "").trim() || "upload";
    if (!data || typeof data !== "string") {
      return res.status(400).json({ error: "Missing base64 data" });
    }
    const ext = (
      name.includes(".") ? name.split(".").pop().toLowerCase() : ""
    ).replace(/[^a-z0-9]/g, "");
    if (!ALLOWED_EXT.has(ext)) {
      return res
        .status(400)
        .json({ error: `Unsupported file type: ${ext || "none"}` });
    }
    const buf = Buffer.from(data, "base64");
    if (buf.length === 0) return res.status(400).json({ error: "Empty file" });
    if (buf.length > 25 * 1024 * 1024) {
      return res.status(400).json({ error: "File too large (max 25 MB)" });
    }

    const file = `${crypto.randomUUID()}.${ext}`;
    writeUpload(file, buf);
    res.status(201).json({ url: `/uploads/${file}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
