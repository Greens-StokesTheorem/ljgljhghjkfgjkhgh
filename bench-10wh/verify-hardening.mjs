// HARDENING EDGES
//  - worker load/start failure falls back to sync snapshot (worker file hidden)
//  - explicit POST failure (unwritable backups dir) -> 500, next POST recovers
//  - killed server mid-snapshot leaves no partial workspace-*.db, prior backup intact,
//    stale temp swept on next start, auto snapshot still completes, explicit POST works
//  - sequential explicit snapshots leave no temp files / worker handles behind
// Usage: node verify-hardening.mjs <envDir> <port> [--skip-kill] [--only-kill]
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, "../backend/package.json"));
const Database = require("better-sqlite3");
const [envDirArg, portArg, ...flags] = process.argv.slice(2);
const envDir = path.resolve(envDirArg);
const PORT = Number(portArg);
const skipKill = flags.includes("--skip-kill");
const onlyKill = flags.includes("--only-kill");
const backend = path.join(envDir, "backend");
const backupsDir = path.join(backend, "backups");
const base = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => {
  if (!c) throw new Error("ASSERT: " + m);
};

function dbFiles() {
  try {
    return fs
      .readdirSync(backupsDir)
      .filter((f) => f.startsWith("workspace-") && f.endsWith(".db"))
      .map((f) => {
        const st = fs.statSync(path.join(backupsDir, f));
        return { file: f, size: st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}
function allFiles() {
  try {
    return fs.readdirSync(backupsDir);
  } catch {
    return [];
  }
}
function tmpFiles() {
  return allFiles().filter((f) => f.endsWith(".tmp"));
}
function otherFiles() {
  return allFiles().filter((f) => !(f.startsWith("workspace-") && f.endsWith(".db")));
}
function checkBackup(file) {
  const p = path.join(backupsDir, file);
  assert(fs.existsSync(p), "backup exists " + file);
  const db = new Database(p, { readonly: true });
  try {
    const entities = db.prepare("SELECT COUNT(*) c FROM entities").get().c;
    const quick = db.pragma("quick_check", { simple: true });
    assert(quick === "ok", "quick_check ok for " + file);
    return { file, mb: +(fs.statSync(p).size / 1e6).toFixed(1), entities, quick };
  } finally {
    db.close();
  }
}
async function waitFor(fn, ms = 15000, step = 20) {
  const t0 = performance.now();
  while (performance.now() - t0 < ms) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
}
async function req(pathname, opts = {}) {
  const res = await fetch(base + pathname, { ...opts });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json };
}
async function postBackup() {
  const res = await req("/api/backups", { method: "POST" });
  return { status: res.status, json: res.json, file: res.json?.file };
}

let child = null;
let logs = "";
async function startServer() {
  logs = "";
  child = spawn(process.execPath, ["server.js"], {
    cwd: backend,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => (logs += String(d)));
  child.stderr.on("data", (d) => (logs += String(d)));
  const ok = await waitFor(
    async () => {
      try {
        const r = await fetch(base + "/api/health");
        await r.arrayBuffer();
        return r.ok;
      } catch {
        return false;
      }
    },
    20000,
    10,
  );
  assert(ok, "server healthy");
}
async function killServer() {
  if (!child) return;
  const c = child;
  child = null;
  c.kill("SIGKILL");
  await new Promise((r) => c.once("exit", r));
  for (let i = 0; i < 200; i++) {
    try {
      const r = await fetch(base + "/api/health");
      await r.arrayBuffer();
      await sleep(15);
    } catch {
      break;
    }
  }
}

const results = { env: path.basename(envDir) };
try {
  fs.mkdirSync(backupsDir, { recursive: true });

  if (!onlyKill) {
    // Ensure auto startup snapshot is settled before fallback tests.
    await startServer();
    if (dbFiles().length === 0) {
      const ok = await waitFor(() => dbFiles().length > 0 && tmpFiles().length === 0, 20000);
      assert(ok, "startup auto snapshot settled");
    }
    await sleep(150);

    // 1) Worker file missing -> worker fails to start -> sync fallback succeeds
    const workerPath = path.join(backend, "backup-worker.js");
    const hiddenPath = path.join(backend, ".backup-worker.hidden.js");
    fs.renameSync(workerPath, hiddenPath);
    let fallbackPost;
    try {
      const beforeLogLen = logs.length;
      fallbackPost = await postBackup();
      const chunk = logs.slice(beforeLogLen);
      assert(fallbackPost.status === 201, "fallback POST 201, got " + fallbackPost.status);
      assert(chunk.includes("falling back to sync snapshot"), "fallback logged");
      const info = checkBackup(fallbackPost.file);
      results.workerFallback = { status: fallbackPost.status, info, fallbackLogged: true };
    } finally {
      fs.renameSync(hiddenPath, workerPath);
    }
    const beforeLogLen2 = logs.length;
    const afterFallback = await postBackup();
    const chunk2 = logs.slice(beforeLogLen2);
    assert(afterFallback.status === 201, "post-recovery POST 201");
    assert(!chunk2.includes("falling back to sync snapshot"), "worker works again");
    results.workerRecovered = {
      status: afterFallback.status,
      info: checkBackup(afterFallback.file),
      usedWorker: true,
    };

    // 2) Unwritable backups dir -> 500 with no partials, then recovery
    const beforeFail = dbFiles().map((x) => x.file).sort();
    fs.chmodSync(backupsDir, 0o555);
    let failRes;
    try {
      failRes = await postBackup();
    } finally {
      fs.chmodSync(backupsDir, 0o755);
    }
    assert(failRes.status === 500, "unwritable dir -> 500");
    assert(failRes.json?.error === "Backup failed", "500 JSON error message");
    assert(
      JSON.stringify(dbFiles().map((x) => x.file).sort()) === JSON.stringify(beforeFail),
      "no backup file added on failure",
    );
    assert(otherFiles().length === 0, "no temp/partial files after failure");
    const recovered = await postBackup();
    assert(recovered.status === 201, "recovered POST 201");
    const recInfo = checkBackup(recovered.file);
    assert(otherFiles().length === 0, "no temp files after recovery");
    const health = await req("/api/health");
    assert(health.status === 200, "healthy after failure/recovery");
    results.failureRecovery = {
      failStatus: failRes.status,
      failBody: failRes.json,
      recoveredStatus: recovered.status,
      recoveredInfo: recInfo,
      health: health.status,
      leftoverFiles: otherFiles(),
    };

    // 3) Sequential explicit snapshots: each new valid file, distinct names, no temp leaks
    if (path.basename(envDir).includes("small")) {
      const names = [];
      for (let i = 0; i < 5; i++) {
        const r = await postBackup();
        assert(r.status === 201, "sequential POST " + i + " -> 201");
        names.push(r.file);
        checkBackup(r.file);
      }
      assert(new Set(names).size === names.length, "sequential backups are distinct files");
      assert(otherFiles().length === 0, "no temp files after sequential snapshots");
      results.sequential = { count: names.length, distinct: true, files: names };
    }

    await killServer();
  }

  if (!skipKill) {
    // 4) Kill server mid-snapshot (auto snapshot on restart with an aged prior backup)
    await killServer();
    for (const f of allFiles()) fs.rmSync(path.join(backupsDir, f), { force: true });

    // First start: make one complete auto backup, then age it >24h.
    await startServer();
    const autoOk = await waitFor(() => dbFiles().length === 1 && tmpFiles().length === 0, 30000);
    assert(autoOk, "initial auto backup completed");
    const prior = dbFiles()[0];
    await killServer();
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    fs.utimesSync(path.join(backupsDir, prior.file), old, old);
    const priorAged = dbFiles()[0];
    const priorInfoBefore = checkBackup(prior.file);

    // Second start: auto snapshot starts (newest is old) -> kill while tmp exists.
    await startServer();
    const sawTmp = await waitFor(() => tmpFiles().length > 0, 15000, 5);
    assert(sawTmp, "caught snapshot temp file mid-run");
    const orphanTmp = tmpFiles()[0];
    await killServer();

    const afterKillDbs = dbFiles();
    const partialPublished = afterKillDbs.filter((x) => x.file !== prior.file);
    assert(partialPublished.length === 0, "no partial workspace-*.db published on kill");
    assert(
      JSON.stringify(afterKillDbs.map((x) => x.file)) === JSON.stringify([prior.file]),
      "prior backup still the only listed db",
    );
    const orphanArtifacts = allFiles().filter((f) => f.startsWith(orphanTmp));
    const priorAfterKill = fs.statSync(path.join(backupsDir, prior.file));
    assert(priorAfterKill.size === priorAged.size, "prior backup size intact after kill");
    assert(
      orphanArtifacts.includes(orphanTmp),
      "killed snapshot left its hidden temp for startup sweep (observed)",
    );
    const priorInfoAfter = checkBackup(prior.file);
    assert(
      priorInfoAfter.entities === priorInfoBefore.entities &&
        priorInfoAfter.quick === "ok",
      "prior backup still opens cleanly after kill",
    );

    // Third start: stale temp (+ SQLite sidecar journals) swept, auto snapshot
    // completes, explicit POST works.
    await startServer();
    const swept = await waitFor(
      () => orphanArtifacts.every((f) => !fs.existsSync(path.join(backupsDir, f))),
      5000,
      20,
    );
    assert(swept, "stale temp/sidecars swept on next start");
    const newAutoOk = await waitFor(
      () => dbFiles().length === 2 && tmpFiles().length === 0,
      40000,
      25,
    );
    assert(newAutoOk, "auto snapshot completed after restart");
    const filesAfter = dbFiles();
    assert(
      filesAfter.some((x) => x.file === prior.file),
      "prior backup preserved alongside new auto backup",
    );
    const newest = filesAfter.find((x) => x.file !== prior.file);
    const newestInfo = checkBackup(newest.file);
    const list = await req("/api/backups");
    assert(list.status === 200 && list.json.length === 2, "GET /api/backups lists prior + new");
    const explicit = await postBackup();
    assert(explicit.status === 201, "explicit POST works after recovery");
    const explicitInfo = checkBackup(explicit.file);
    assert(otherFiles().length === 0, "no temp files after recovery snapshot");
    results.midSnapshotKill = {
      prior: { file: prior.file, size: priorAged.size, ...priorInfoBefore },
      orphanArtifacts,
      partialPublished: partialPublished.length,
      priorIntactAfterKill: {
        size: priorAfterKill.size,
        mtimeDeltaMs: +(priorAfterKill.mtimeMs - priorAged.mtime).toFixed(1),
        ...priorInfoAfter,
      },
      staleTempSwept: true,
      newAuto: newestInfo,
      backupsListed: list.json.length,
      explicitAfterRecovery: explicitInfo,
      leftoverFiles: otherFiles(),
    };
    await killServer();
  }

  console.log(JSON.stringify({ ok: true, ...results }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err.message, env: path.basename(envDir), results, logs: logs.slice(-2000) }, null, 2));
  process.exitCode = 1;
} finally {
  await killServer();
}
