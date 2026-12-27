import { Router } from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { buildBackupPayloadString, performImport } from "./export.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, "..", "sync-config.json");
const GIST_API = "https://api.github.com/gists";
const GIST_FILE = "syncedspace-backup.json";

const router = Router();

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  } catch {
    return { token: "", gistId: "" };
  }
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(CONFIG_PATH, 0o600);
  } catch {}
}

async function gistFetch(pathname, { method = "GET", body } = {}) {
  const cfg = loadConfig();
  if (!cfg.token)
    throw Object.assign(new Error("Sync not configured (no token)"), {
      status: 400,
    });
  const res = await fetch(`${GIST_API}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(
      `GitHub error ${res.status}: ${res.statusText} ${txt.slice(0, 120)}`,
    );
  }
  return res.json();
}

router.get("/config", (_req, res) => {
  const cfg = loadConfig();
  res.json({
    configured: !!cfg.token,
    hasGist: !!cfg.gistId,
    gistId: cfg.gistId || null,
  });
});

router.post("/config", (req, res) => {
  try {
    const token = String(req.body?.token || "").trim();
    const gistId = String(req.body?.gistId || "").trim();
    const cfg = loadConfig();
    if (token) cfg.token = token;
    if (gistId) cfg.gistId = gistId;
    saveConfig(cfg);
    res.json({
      configured: !!cfg.token,
      hasGist: !!cfg.gistId,
      gistId: cfg.gistId || null,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/push", async (_req, res) => {
  try {
    const cfg = loadConfig();
    if (!cfg.token) {
      return res.status(400).json({ error: "Sync not configured (no token)" });
    }
    const content = await buildBackupPayloadString();

    let gist;
    if (cfg.gistId) {
      gist = await gistFetch(`/${cfg.gistId}`, {
        method: "PATCH",
        body: { files: { [GIST_FILE]: { content } } },
      });
    } else {
      gist = await gistFetch("", {
        method: "POST",
        body: {
          description: "SyncedSpace backup",
          public: false,
          files: { [GIST_FILE]: { content } },
        },
      });
      cfg.gistId = gist.id;
      saveConfig(cfg);
    }

    res.json({ gistId: gist.id, gistUrl: gist.html_url });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/pull", async (_req, res) => {
  try {
    const cfg = loadConfig();
    if (!cfg.gistId) {
      return res.status(400).json({ error: "No gist configured" });
    }
    const gist = await gistFetch(`/${cfg.gistId}`);
    const file = gist.files?.[GIST_FILE];
    if (!file) {
      return res.status(404).json({ error: `Gist has no ${GIST_FILE} file` });
    }
    const content = file.truncated
      ? await fetch(file.raw_url).then((r) => {
          if (!r.ok) throw new Error(`GitHub raw file error ${r.status}`);
          return r.text();
        })
      : file.content;
    if (!content)
      return res.status(400).json({ error: "Gist backup is empty" });
    const payload = JSON.parse(content);
    const result = performImport(payload, { snapshotBefore: true });
    res.json({ message: result.message, restoredFiles: result.restoredFiles });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
