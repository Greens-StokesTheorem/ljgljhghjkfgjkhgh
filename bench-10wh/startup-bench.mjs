// Cold-start bench: spawn `node server.js`, poll /api/health, then keep probing
// health while the background snapshot (if any) runs to completion.
// Usage: node startup-bench.mjs <envDir> <port> <repeats> [--clear-each|--keep] [--max-wait=15000]
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [envDirArg, portArg, repeatsArg, ...flags] = process.argv.slice(2);
const envDir = path.resolve(envDirArg);
const PORT = Number(portArg);
const repeats = Number(repeatsArg || 1);
const clearEach = flags.includes("--clear-each");
const maxWait = Number(
  (flags.find((f) => f.startsWith("--max-wait=")) || "--max-wait=15000").split(
    "=",
  )[1],
);
const backend = path.join(envDir, "backend");
const backupsDir = path.join(backend, "backups");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function listAll(dir) {
  try {
    return fs.readdirSync(dir).map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return {
        f,
        size: st.size,
        mtime: st.mtimeMs,
        tmp: !(f.startsWith("workspace-") && f.endsWith(".db")),
      };
    });
  } catch {
    return [];
  }
}
function dirSummary(files) {
  let bytes = 0;
  let dbCount = 0;
  for (const x of files) {
    bytes += x.size;
    if (!x.tmp) dbCount++;
  }
  return {
    files: files.length,
    dbs: dbCount,
    mb: +(bytes / 1e6).toFixed(1),
  };
}

async function timedFetch(url, opts = {}) {
  const t = performance.now();
  try {
    const res = await fetch(url, { cache: "no-store", ...opts });
    await res.arrayBuffer();
    return { ms: +(performance.now() - t).toFixed(1), status: res.status };
  } catch {
    return { ms: +(performance.now() - t).toFixed(1), status: -1 };
  }
}

async function waitHealth(deadlineMs = 60000) {
  const t0 = performance.now();
  while (performance.now() - t0 < deadlineMs) {
    try {
      const res = await fetch(`http://localhost:${PORT}/api/health`, {
        cache: "no-store",
      });
      if (res.ok) {
        await res.arrayBuffer();
        return +(performance.now() - t0).toFixed(1);
      }
      await res.arrayBuffer();
    } catch {}
    await sleep(2);
  }
  return null;
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : +((s[m - 1] + s[m]) / 2).toFixed(1);
}

const results = [];
for (let r = 0; r < repeats; r++) {
  if (clearEach) {
    for (const x of listAll(backupsDir)) {
      fs.rmSync(path.join(backupsDir, x.f), { force: true });
    }
  }
  const before = listAll(backupsDir);
  const beforeNames = new Set(before.map((x) => x.f));
  const beforeSummary = dirSummary(before);
  const dbMB = +(
    fs.statSync(path.join(backend, "workspace.db")).size / 1e6
  ).toFixed(1);
  const lines = [];
  const t0 = performance.now();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: backend,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => {
    for (const l of String(d).split("\n").filter(Boolean)) {
      lines.push({
        t: Math.round(performance.now() - t0),
        line: l,
      });
    }
  });
  child.stderr.on("data", (d) => {
    for (const l of String(d).split("\n").filter(Boolean)) {
      lines.push({
        t: Math.round(performance.now() - t0),
        line: "ERR " + l,
      });
    }
  });
  const healthMs = await waitHealth();
  const healthAt = +(performance.now() - t0).toFixed(1);

  // Probe health while the background snapshot (fixed build) runs.
  const probes = [];
  const probeStart = performance.now();
  let lastSig = "";
  let stableCount = 0;
  let quietSince = null;
  while (performance.now() - probeStart < maxWait) {
    const h = await timedFetch(`http://localhost:${PORT}/api/health`);
    probes.push({ at: Math.round(performance.now() - probeStart), ...h });
    const files = listAll(backupsDir);
    const newDbs = files.filter((x) => !beforeNames.has(x.f) && !x.tmp);
    const tmps = files.filter((x) => x.tmp);
    const sig = files.map((x) => `${x.f}:${x.size}`).sort().join("|");
    if (sig === lastSig) stableCount++;
    else {
      lastSig = sig;
      stableCount = 0;
      quietSince = performance.now();
    }
    if (tmps.length === 0) {
      if (newDbs.length > 0 && stableCount >= 3) break;
      if (newDbs.length === 0) {
        if (quietSince == null) quietSince = performance.now();
        if (performance.now() - quietSince > 1200) break;
      }
    }
    await sleep(40);
  }
  const after = listAll(backupsDir);
  const newFiles = after.filter((x) => !beforeNames.has(x.f));
  const newDbs = newFiles.filter((x) => !x.tmp);
  const afterSummary = dirSummary(after);
  const maxHealth = probes.reduce((a, b) => (b.ms > a.ms ? b : a), { ms: 0 });
  const badProbes = probes.filter((p) => p.ms > 100).length;
  child.kill("SIGKILL");
  await new Promise((res) => child.once("exit", res));
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://localhost:${PORT}/api/health`);
      await res.arrayBuffer();
      await sleep(20);
    } catch {
      break;
    }
  }
  const rec = {
    env: path.basename(envDir),
    run: r + 1,
    dbMB,
    clearEach,
    healthMs,
    healthAt,
    startupProbes: probes.length,
    startupMaxHealthMs: maxHealth.ms,
    startupMaxAt: maxHealth.at ?? null,
    startupHealthOver100: badProbes,
    startupHealthP50: median(probes.map((p) => p.ms)),
    newBackupFiles: newDbs.length,
    newBackupMB: +(
      newDbs.reduce((a, b) => a + b.size, 0) / 1e6
    ).toFixed(1),
    backupsBefore: beforeSummary,
    backupsAfter: afterSummary,
    leftoverTmp: after.filter((x) => x.tmp).length,
    lines,
  };
  results.push(rec);
  console.log(JSON.stringify(rec));
}
console.log(
  "SUMMARY " +
    JSON.stringify({
      env: path.basename(envDir),
      healthMs: results.map((r) => r.healthMs),
      medianHealthMs: median(results.map((r) => r.healthMs)),
      startupMaxHealthMs: results.map((r) => r.startupMaxHealthMs),
      newBackupFiles: results.map((r) => r.newBackupFiles),
      leftoverTmp: results.map((r) => r.leftoverTmp),
    }),
);
