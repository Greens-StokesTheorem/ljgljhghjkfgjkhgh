// Uploads-heavy backup/restore integrity check (50 referenced uploads ~80MB):
// cold auto snapshot embeds all uploads; restore re-materializes deleted files.
// Usage: node verify-uploads.mjs <envDir> <port>
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, "../backend/package.json"));
const Database = require("better-sqlite3");
const [envDirArg, portArg] = process.argv.slice(2);
const envDir = path.resolve(envDirArg);
const PORT = Number(portArg);
const backend = path.join(envDir, "backend");
const backupsDir = path.join(backend, "backups");
const uploadsDir = path.join(backend, "uploads");
const base = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => {
  if (!c) throw new Error("ASSERT: " + m);
};
function backupFiles() {
  try {
    return fs
      .readdirSync(backupsDir)
      .filter((f) => f.startsWith("workspace-") && f.endsWith(".db"))
      .map((f) => ({
        file: f,
        size: fs.statSync(path.join(backupsDir, f)).size,
        mtime: fs.statSync(path.join(backupsDir, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}
const beforeUploadNames = fs.readdirSync(uploadsDir).sort();
const referenced = fs
  .readdirSync(uploadsDir)
  .filter((f) => /^bench-\d+\.png$/.test(f))
  .sort();
assert(referenced.length === 50, "expected 50 bench uploads, got " + referenced.length);

fs.rmSync(backupsDir, { recursive: true, force: true });
fs.mkdirSync(backupsDir, { recursive: true });
const child = spawn(process.execPath, ["server.js"], {
  cwd: backend,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});
const logs = [];
child.stdout.on("data", (d) => logs.push(String(d)));
child.stderr.on("data", (d) => logs.push(String(d)));
try {
  for (let i = 0; i < 1500; i++) {
    try {
      const r = await fetch(base + "/api/health");
      if (r.ok) {
        await r.arrayBuffer();
        break;
      }
      await r.arrayBuffer();
    } catch {}
    await sleep(10);
  }
  const t0 = performance.now();
  while (performance.now() - t0 < 30000 && backupFiles().length === 0) await sleep(50);
  await sleep(200);
  assert(backupFiles().length === 1, "auto backup created");
  const b = backupFiles()[0];
  const db = new Database(path.join(backupsDir, b.file), { readonly: true });
  const entities = db.prepare("SELECT COUNT(*) c FROM entities").get().c;
  const up = db
    .prepare("SELECT COUNT(*) c, COALESCE(SUM(LENGTH(data)),0) b FROM upload_files")
    .get();
  let sampleOk = false;
  const row = db
    .prepare("SELECT data FROM upload_files WHERE name = ?")
    .get(referenced[0]);
  if (row) {
    const disk = fs.readFileSync(path.join(uploadsDir, referenced[0]));
    sampleOk = Buffer.compare(Buffer.from(row.data), disk) === 0;
  }
  const quick = db.pragma("quick_check", { simple: true });
  db.close();
  assert(entities === 6350, "backup entities count 6350");
  assert(up.c === 50, "backup upload_files 50, got " + up.c);
  assert(up.b === 50 * 1572864, "backup upload bytes 50*1.5MB");
  assert(sampleOk, "embedded upload bytes match disk");
  assert(quick === "ok", "backup quick_check ok");

  // Delete two referenced uploads from disk, then restore from auto backup
  const victim = referenced[0];
  const victim2 = referenced[25];
  const origSizes = {
    [victim]: fs.statSync(path.join(uploadsDir, victim)).size,
    [victim2]: fs.statSync(path.join(uploadsDir, victim2)).size,
  };
  fs.rmSync(path.join(uploadsDir, victim), { force: true });
  fs.rmSync(path.join(uploadsDir, victim2), { force: true });
  const restoreStart = performance.now();
  const res = await fetch(base + "/api/backups/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ file: b.file }),
  });
  const restoreMs = +(performance.now() - restoreStart).toFixed(1);
  const restoreJson = await res.json();
  assert(res.status === 200, "restore 200");
  assert(fs.existsSync(path.join(uploadsDir, victim)), "victim restored");
  assert(fs.existsSync(path.join(uploadsDir, victim2)), "victim2 restored");
  assert(
    fs.statSync(path.join(uploadsDir, victim)).size === origSizes[victim],
    "restored file size matches",
  );
  const entityCount = (await (await fetch(base + "/api/entities")).json()).length;
  const healed = [];
  for (const f of beforeUploadNames) {
    if (!fs.existsSync(path.join(uploadsDir, f))) healed.push(f);
  }
  console.log(
    JSON.stringify(
      {
        ok: true,
        backup: {
          file: b.file,
          mb: +(b.size / 1e6).toFixed(1),
          entities,
          uploadFiles: up.c,
          uploadBytes: up.b,
          sampleBytesMatchDisk: sampleOk,
          quick_check: quick,
        },
        restore: {
          ms: restoreMs,
          restoredFiles: restoreJson.restoredFiles,
          victimsRestored: true,
          uploadDirFilesAfter: fs.readdirSync(uploadsDir).length,
          missingFromOriginalUploads: healed,
          apiEntityCountAfter: entityCount,
        },
        logs: logs.join("").trim(),
      },
      null,
      2,
    ),
  );
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, logs: logs.join("").trim() }, null, 2));
  process.exitCode = 1;
} finally {
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
}
