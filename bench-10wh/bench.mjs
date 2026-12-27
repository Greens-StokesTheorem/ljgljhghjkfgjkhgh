// Vault export/import benchmark.
// usage: node bench.mjs <baseUrl> <outDir> [--runs 3] [--mode export|import]
//                        [--manifest <file>] [--label name] [--src <dir for import>]
import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";

const args = process.argv.slice(2);
const baseUrl = args[0];
const outDir = args[1];
const flag = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? def : args[i + 1];
};
const RUNS = Number(flag("runs", 3));
const MODE = flag("mode", "export");
const MANIFEST = flag("manifest", "");
const LABEL = flag("label", "run");
const SRC = flag("src", "");
if (!baseUrl || !outDir) {
  console.error("usage: node bench.mjs <baseUrl> <outDir> [--runs N] [--mode export|import] [--manifest file] [--label x]");
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (n) => +n.toFixed(1);

const jsonHeaders = { "Content-Type": "application/json" };

async function waitHealth() {
  for (let i = 0; i < 300; i++) {
    try {
      const r = await fetch(baseUrl + "/api/health", { cache: "no-store" });
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not become healthy at " + baseUrl);
}

function startStallProbe(intervalMs = 10) {
  let stop = false;
  let max = 0;
  let n = 0;
  let sum = 0;
  const p = (async () => {
    while (!stop) {
      const t0 = performance.now();
      try {
        const r = await fetch(baseUrl + "/api/health", { cache: "no-store" });
        await r.text();
      } catch {}
      const d = performance.now() - t0;
      if (d > max) max = d;
      n++;
      sum += d;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  })();
  return async () => {
    stop = true;
    await p;
    return { maxHealthMs: round(max), probes: n, avg: round(sum / Math.max(1, n)) };
  };
}

async function timedPost(url, bodyStr, probeStall) {
  const probe = probeStall ? startStallProbe() : null;
  const t0 = performance.now();
  let res;
  try {
    res = await fetch(baseUrl + url, {
      method: "POST",
      headers: jsonHeaders,
      body: bodyStr,
    });
  } catch (err) {
    // Retry once if the pooled keep-alive socket was closed while the
    // harness spent >5s deleting thousands of files between runs.
    res = await fetch(baseUrl + url, {
      method: "POST",
      headers: jsonHeaders,
      body: bodyStr,
    });
  }
  const ttfb = performance.now() - t0;
  const text = await res.text();
  const total = performance.now() - t0;
  const stall = probe ? await probe() : null;
  return { status: res.status, ttfb: round(ttfb), total: round(total), stall, body: text.slice(0, 200) };
}

function clearDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function hashDir(dir) {
  const files = fs.readdirSync(dir).sort();
  const lines = [];
  let bytes = 0;
  for (const f of files) {
    const buf = fs.readFileSync(path.join(dir, f));
    bytes += buf.byteLength;
    const h = crypto.createHash("sha256").update(buf).digest("hex");
    lines.push(`${f}\t${buf.byteLength}\t${h}`);
  }
  const manifest = lines.join("\n") + (lines.length ? "\n" : "");
  const digest = crypto.createHash("sha256").update(manifest).digest("hex");
  return { files: files.length, bytes, digest, manifest };
}

await waitHealth();

const results = {};
if (MODE === "export") {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "10wh-vault-"));
  const cfg = await fetch(baseUrl + "/api/vault/config", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ path: vaultDir }),
  });
  if (!cfg.ok) throw new Error("vault config failed: " + cfg.status);
  // untimed warmup
  clearDir(vaultDir);
  await timedPost("/api/vault/export", undefined, false);
  console.log("warmup", fs.readdirSync(vaultDir).length, "files");
  const runs = [];
  for (let i = 0; i < RUNS; i++) {
    clearDir(vaultDir);
    const r = await timedPost("/api/vault/export", undefined, true);
    const nFiles = fs.readdirSync(vaultDir).length;
    runs.push({ ...r, filesOnDisk: nFiles });
    console.log(
      `run ${i + 1}: status=${r.status} total=${r.total}ms ttfb=${r.ttfb}ms stall=${r.stall.maxHealthMs}ms probes=${r.stall.probes} files=${nFiles} body=${r.body}`,
    );
  }
  const h = hashDir(vaultDir);
  if (MANIFEST) {
    fs.writeFileSync(MANIFEST, h.manifest);
  }
  const summary = {
    label: LABEL,
    mode: "export",
    status: runs[0].status,
    body: runs[0].body,
    medianMs: median(runs.map((r) => r.total)),
    minMs: Math.min(...runs.map((r) => r.total)),
    maxMs: Math.max(...runs.map((r) => r.total)),
    medianTtfb: median(runs.map((r) => r.ttfb)),
    maxStallMs: Math.max(...runs.map((r) => r.stall.maxHealthMs)),
    medianStallMs: median(runs.map((r) => r.stall.maxHealthMs)),
    runs: runs.map((r) => ({ total: r.total, stall: r.stall.maxHealthMs, probes: r.stall.probes })),
    files: h.files,
    bytes: h.bytes,
    mb: +(h.bytes / 1048576).toFixed(2),
    digest: h.digest,
    manifest: MANIFEST || undefined,
  };
  results[MODE] = summary;
  console.log("SUMMARY " + JSON.stringify(summary));
  fs.rmSync(vaultDir, { recursive: true, force: true });
} else {
  // import mode: config a source dir (defaults to --src, must exist with .md files)
  if (!SRC || !fs.existsSync(SRC)) throw new Error("import mode needs --src <dir with .md>");
  const cfg = await fetch(baseUrl + "/api/vault/config", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ path: SRC }),
  });
  if (!cfg.ok) throw new Error("vault config failed: " + cfg.status);
  // untimed warmup hits the same DB rows, so only use it when --runs is per fresh DB
  const runs = [];
  const WARM = flag("warmup", "0") === "1";
  if (WARM) await timedPost("/api/vault/import", undefined, false);
  for (let i = 0; i < RUNS; i++) {
    const r = await timedPost("/api/vault/import", undefined, true);
    runs.push(r);
    console.log(
      `run ${i + 1}: status=${r.status} total=${r.total}ms ttfb=${r.ttfb}ms stall=${r.stall.maxHealthMs}ms probes=${r.stall.probes} body=${r.body}`,
    );
  }
  const summary = {
    label: LABEL,
    mode: "import",
    status: runs[0].status,
    body: runs[0].body,
    medianMs: median(runs.map((r) => r.total)),
    minMs: Math.min(...runs.map((r) => r.total)),
    maxMs: Math.max(...runs.map((r) => r.total)),
    maxStallMs: Math.max(...runs.map((r) => r.stall.maxHealthMs)),
    medianStallMs: median(runs.map((r) => r.stall.maxHealthMs)),
    runs: runs.map((r) => ({ total: r.total, stall: r.stall.maxHealthMs, probes: r.stall.probes })),
  };
  results[MODE] = summary;
  console.log("SUMMARY " + JSON.stringify(summary));
}
fs.writeFileSync(path.join(outDir, `bench-${LABEL}-${MODE}.json`), JSON.stringify(results, null, 2));
