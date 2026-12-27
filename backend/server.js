import express from "express";
import cors from "cors";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import entitiesRouter, { legacyListFullEnabled } from "./routes/entities.js";
import categoriesRouter from "./routes/categories.js";
import columnsRouter from "./routes/columns.js";
import exportRouter from "./routes/export.js";
import backupsRouter from "./routes/backups.js";
import uploadsRouter from "./routes/uploads.js";
import syncRouter from "./routes/sync.js";
import settingsRouter from "./routes/settings.js";
import templatesRouter from "./routes/templates.js";
import vaultRouter from "./routes/vault.js";
import dailyRouter from "./routes/daily.js";
import graphRouter from "./routes/graph.js";
import cardsRouter from "./routes/cards.js";
import viewsRouter from "./routes/views.js";
import focusRouter from "./routes/focus.js";
import insightsRouter from "./routes/insights.js";
import aiRouter from "./routes/ai.js";
import tagsRouter from "./routes/tags.js";
import remindersRouter from "./routes/reminders.js";
import { compression } from "./compress.js";
import { initBackup } from "./backup.js";
import { UPLOAD_DIR, ensureUploadDir } from "./uploads-store.js";

ensureUploadDir();

const app = express();
const PORT = process.env.PORT || 3001;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distPath = path.join(__dirname, "..", "frontend", "dist");
const assetsPath = path.join(distPath, "assets") + path.sep;

app.use(cors());
// Stream-compress compressible responses (JSON API, JS/CSS/HTML assets, SVG)
// with brotli or gzip; skips images, backups and bodies under 1 KB.
app.use(compression());
app.use(express.json({ limit: "50mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.use("/api/entities", entitiesRouter);
app.use("/api/categories", categoriesRouter);
app.use("/api/columns", columnsRouter);
app.use("/api/export", exportRouter);
app.use("/api/backups", backupsRouter);
app.use("/api/uploads", uploadsRouter);
app.use("/api/sync", syncRouter);
app.use("/api/settings", settingsRouter);
app.use("/api/templates", templatesRouter);
app.use("/api/vault", vaultRouter);
app.use("/api/daily", dailyRouter);
app.use("/api/graph", graphRouter);
app.use("/api/cards", cardsRouter);
app.use("/api/views", viewsRouter);
app.use("/api/focus", focusRouter);
app.use("/api/insights", insightsRouter);
app.use("/api/ai", aiRouter);
app.use("/api/tags", tagsRouter);
app.use("/api/reminders", remindersRouter);

// Unknown /api routes must stay JSON — without this Express falls through to
// its HTML 404, which the frontend's api.js cannot parse (empty toast).
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});
app.use("/uploads", express.static(UPLOAD_DIR));

// Serve the built frontend (production). Keep /api responses JSON.
if (fs.existsSync(distPath)) {
  // Vite fingerprints every file under /assets/, so those are safe to cache
  // forever; index.html, sw.js, the manifest and public files must revalidate.
  app.use(
    express.static(distPath, {
      setHeaders(res, filePath) {
        res.setHeader(
          "Cache-Control",
          filePath.startsWith(assetsPath)
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        );
      },
    }),
  );
  const indexPath = path.join(distPath, "index.html");
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/")) return next();
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(indexPath);
  });
}

app.listen(PORT, () => {
  console.log(`SyncedSpace backend running on http://localhost:${PORT}`);
  // Start automatic backups only after the server is accepting requests; the
  // snapshot itself runs in a worker thread.
  initBackup();
  // Make the list-projection response shape + compat switch discoverable at
  // startup for external scripts / operators reading server logs.
  console.log(
    legacyListFullEnabled()
      ? "GET /api/entities list projection: LEGACY FULL ROWS (SYNCEDSPACE_LIST_FULL is enabled; ?include=summary or ?projection=summary opts back into the summary projection)"
      : "GET /api/entities list projection: summary rows (content + search_text omitted; add ?include=content or ?full=1, or start with SYNCEDSPACE_LIST_FULL=1 for legacy full rows)",
  );
});
