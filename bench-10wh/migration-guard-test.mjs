// Verifies the v19 migration guard: applies even when user_version was bumped
// by a parallel PR, bumps to 19 only when lower, and backfills excerpt/first_image.
// usage: node migration-guard-test.mjs <treeDir> <smallDataset.db> <port>
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";

const [treeDir, smallDb, portArg] = process.argv.slice(2);
const PORT = Number(portArg || 3965);
const requireBackend = createRequire(path.join(treeDir, "backend", "package.json"));
const Database = requireBackend("better-sqlite3");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "10wh-mig-"));

async function runCase(name, setVersion) {
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(path.join(dir, "backend"), { recursive: true });
  for (const f of fs.readdirSync(path.join(treeDir, "backend"))) {
    if (f === "node_modules" || f === "backups" || f === "uploads" || f.startsWith("workspace.db")) continue;
    if (f.endsWith(".json") || f === "db" || f === "routes" || f.endsWith(".js") || f.endsWith(".md")) {
      fs.cpSync(path.join(treeDir, "backend", f), path.join(dir, "backend", f), { recursive: true });
    }
  }
  fs.symlinkSync(path.join(treeDir, "backend", "node_modules"), path.join(dir, "backend", "node_modules"));
  fs.mkdirSync(path.join(dir, "backend", "backups"), { recursive: true });
  fs.mkdirSync(path.join(dir, "backend", "uploads"), { recursive: true });
  const dbFile = path.join(dir, "backend", "workspace.db");
  fs.copyFileSync(smallDb, dbFile);
  const pre = new Database(dbFile);
  pre.pragma(`user_version = ${setVersion}`);
  const preCols = pre.prepare("PRAGMA table_info(entities)").all().map((c) => c.name);
  pre.close();
  if (preCols.includes("excerpt") || preCols.includes("first_image")) {
    throw new Error("test DB unexpectedly already has excerpt columns");
  }
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(dir, "backend"),
    env: { ...process.env, PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const t0 = performance.now();
  for (;;) {
    try {
      const r = await fetch(`http://localhost:${PORT}/api/health`);
      if (r.ok) break;
    } catch {}
    if (performance.now() - t0 > 60000) throw new Error("no start: " + out);
    await new Promise((r) => setTimeout(r, 20));
  }
  const list = await (
    await fetch(`http://localhost:4000/api/entities?limit=3`.replace("4000", String(PORT)))
  ).json();
  child.kill("SIGTERM");
  await new Promise((r) => child.on("exit", r));
  const post = new Database(dbFile, { readonly: true });
  const cols = post.prepare("PRAGMA table_info(entities)").all().map((c) => c.name);
  const version = post.pragma("user_version", { simple: true });
  const filled = post.prepare("SELECT COUNT(*) c FROM entities WHERE excerpt IS NOT NULL").get().c;
  const total = post.prepare("SELECT COUNT(*) c FROM entities").get().c;
  post.close();
  const okCols = cols.includes("excerpt") && cols.includes("first_image");
  const okVersion = setVersion < 19 ? version === 19 : version === setVersion;
  const okFill = filled === total;
  const okList = Array.isArray(list) && list.length === 3 && !("content" in list[0]) && "excerpt" in list[0];
  console.log(
    `case ${name} (pre user_version=${setVersion}): cols=${okCols} version=${version} (${okVersion ? "ok" : "FAIL"}) backfilled=${filled}/${total} list=${okList} → ${okCols && okVersion && okFill && okList ? "PASS" : "FAIL"}`,
  );
  return okCols && okVersion && okFill && okList;
}

const ok18 = await runCase("v18", 18);
const ok25 = await runCase("v25", 25);
fs.rmSync(tmpRoot, { recursive: true, force: true });
process.exit(ok18 && ok25 ? 0 : 1);
