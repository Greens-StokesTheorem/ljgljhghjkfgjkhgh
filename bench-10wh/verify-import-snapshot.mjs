// Verify performImport's synchronous safety snapshot still lands before wiping.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const [envDirArg, portArg] = process.argv.slice(2);
const envDir = path.resolve(envDirArg);
const PORT = Number(portArg);
const backend = path.join(envDir, "backend");
const backupsDir = path.join(backend, "backups");
const base = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
const dbFiles = () =>
  fs.readdirSync(backupsDir).filter((f) => f.startsWith("workspace-") && f.endsWith(".db"));
try {
  for (let i = 0; i < 1000; i++) {
    try {
      const r = await fetch(base + "/api/health");
      if (r.ok) { await r.arrayBuffer(); break; }
      await r.arrayBuffer();
    } catch {}
    await sleep(10);
  }
  // wait auto snapshot
  for (let i = 0; i < 200 && dbFiles().length === 0; i++) await sleep(50);
  await sleep(150);
  const auto = dbFiles();
  if (auto.length !== 1) throw new Error("expected 1 auto backup, got " + auto.length);
  const exp = await (await fetch(base + "/api/export")).json();
  const t = performance.now();
  const res = await fetch(base + "/api/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(exp),
  });
  const ms = +(performance.now() - t).toFixed(1);
  const json = await res.json();
  const after = dbFiles();
  const newOnes = after.filter((f) => !auto.includes(f));
  console.log(JSON.stringify({ ok: res.status === 200 && newOnes.length === 1, importStatus: res.status, importMs: ms, restoredFiles: json.restoredFiles, backupsBeforeImport: auto.length, newBackupFromSafetyNet: newOnes, leftoverTmp: fs.readdirSync(backupsDir).filter((f) => !f.endsWith(".db")) }, null, 2));
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: e.message, logs: logs.join("") }, null, 2));
  process.exitCode = 1;
} finally {
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
}
