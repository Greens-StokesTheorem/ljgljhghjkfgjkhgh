// Interleaved A/B benchmark: spawns the baseline backend and the fixed backend on
// two ports and alternates requests between them so shared machine load affects
// both sides equally. Also dumps responses for correctness comparison.
//
// usage: node bench-10wh/ab.mjs --before fix-indexes-before-large --after fix-indexes-after-large \
//          --port-before 3963 --port-after 3964 --label large [--runs 5]
import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WH = "/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh";
const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
};
const beforeEnv = arg("--before");
const afterEnv = arg("--after");
const portB = Number(arg("--port-before", "3963"));
const portA = Number(arg("--port-after", "3964"));
const RUNS = Number(arg("--runs", "5"));
const LABEL = arg("--label", "ab");
const OUT = arg("--out", path.join(__dirname, "results", `ab-${LABEL}.json`));
const DUMP_B = arg("--dump-before", path.join(__dirname, "dumps", `ab-${LABEL}-before`));
const DUMP_A = arg("--dump-after", path.join(__dirname, "dumps", `ab-${LABEL}-after`));

const backendB = path.join(WH, "envs", beforeEnv, "backend");
const backendA = path.join(WH, "envs", afterEnv, "backend");
const dbB = path.join(backendB, "workspace.db");
const dbA = path.join(backendA, "workspace.db");
const req = createRequire(path.join(backendA, "package.json"));
const Database = req("better-sqlite3");

// ---- discover ids from the after DB (same dataset as before, already at v18)
const rdb = new Database(dbA, { readonly: true, fileMustExist: true });
const rq1 = (sql, ...p) => rdb.prepare(sql).get(...p);
const hubRow = rq1("SELECT target_id id, COUNT(*) c FROM entity_links GROUP BY target_id ORDER BY c DESC LIMIT 1");
const hubId = hubRow.id;
const childEnt = rq1("SELECT parent_id id, COUNT(*) c FROM entities WHERE parent_id IS NOT NULL GROUP BY parent_id ORDER BY c DESC LIMIT 1");
const versionEnt = rq1("SELECT entity_id id, COUNT(*) c FROM entity_versions GROUP BY entity_id ORDER BY c DESC LIMIT 1");
const dailyRow = rq1("SELECT e.id, e.title FROM entities e WHERE e.type='note' AND e.deleted_at IS NULL AND e.title GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' ORDER BY e.title DESC LIMIT 1");
const timelineEnt = rq1("SELECT entity_id id, COUNT(*) c FROM daily_timeline GROUP BY entity_id ORDER BY c DESC LIMIT 1");
const timelineCount = timelineEnt
  ? rq1("SELECT COUNT(*) c FROM daily_timeline WHERE entity_id = ?", timelineEnt.id).c
  : 0;
const tagRow = rq1("SELECT tags, COUNT(*) c FROM entities WHERE tags != '[]' AND tags IS NOT NULL GROUP BY tags ORDER BY c DESC LIMIT 1");
const tag = tagRow ? JSON.parse(tagRow.tags)[0] : "work";
const dsInfo = {
  entities: rq1("SELECT COUNT(*) c FROM entities").c,
  links: rq1("SELECT COUNT(*) c FROM entity_links").c,
  versions: rq1("SELECT COUNT(*) c FROM entity_versions").c,
  timeline: rq1("SELECT COUNT(*) c FROM daily_timeline").c,
  cards: rq1("SELECT COUNT(*) c FROM cards").c,
  reviews: rq1("SELECT COUNT(*) c FROM reviews").c,
  hubBacklinks: hubRow.c,
  maxChildren: childEnt.c,
  maxVersions: versionEnt.c,
  tag,
  dailyDate: dailyRow.title,
};
rdb.close();

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

async function spawnServer(backendDir, port, label) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: backendDir,
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const base = `http://localhost:${port}`;
  const t0 = performance.now();
  for (;;) {
    try {
      const r = await fetch(base + "/api/health");
      if (r.ok) break;
    } catch {}
    if (performance.now() - t0 > 180000) throw new Error(`${label} did not start: ${out}`);
    await new Promise((r) => setTimeout(r, 5));
  }
  return { child, base, port, startupMs: +(performance.now() - t0).toFixed(1) };
}

async function killServer(s) {
  if (!s) return;
  s.child.kill("SIGTERM");
  await new Promise((r) => {
    const to = setTimeout(() => {
      try {
        s.child.kill("SIGKILL");
      } catch {}
      r();
    }, 3000);
    s.child.on("exit", () => {
      clearTimeout(to);
      r();
    });
  });
}

async function hit(base, url, timeout = 180000) {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), timeout);
  const t0 = performance.now();
  try {
    const res = await fetch(base + url, { signal: ctrl.signal });
    const ttfb = performance.now() - t0;
    const buf = Buffer.from(await res.arrayBuffer());
    const total = performance.now() - t0;
    return { status: res.status, ttfb, total, bytes: buf.byteLength, text: buf.toString("utf8") };
  } finally {
    clearTimeout(to);
  }
}

// ---- startup (sequential, cold for after when env is fresh)
const sB = await spawnServer(backendB, portB, "before");
const sA = await spawnServer(backendA, portA, "after");
console.error(`[${LABEL}] startup: before=${sB.startupMs}ms after=${sA.startupMs}ms (includes auto-backup; after includes one-time v18 index build)`);

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.mkdirSync(DUMP_B, { recursive: true });
fs.mkdirSync(DUMP_A, { recursive: true });

const cases = [
  ["daily/days", "/api/daily/days"],
  ["daily/streak/current", "/api/daily/streak/current"],
  [`daily/${dailyRow.title}?create=0`, `/api/daily/${dailyRow.title}?create=0`],
  ["daily/1999-01-01?create=0 (virtual)", "/api/daily/1999-01-01?create=0"],
  ["insights", "/api/insights"],
  [`entities/<hub ${hubRow.c} bl>`, `/api/entities/${hubId}`],
  [`entities/<maxchildren ${childEnt.c}>/children`, `/api/entities/${childEnt.id}/children`],
  [`entities/<versions ${versionEnt.c}>/versions`, `/api/entities/${versionEnt.id}/versions`],
  [`entities/<max timeline ${timelineCount}>/timeline`, timelineEnt ? `/api/entities/${timelineEnt.id}/timeline` : null],
  ["cards/due", "/api/cards/due"],
  [`graph?tag=${tag}`, `/api/graph?tag=${encodeURIComponent(tag)}`],
].filter((c) => c[1]);

const results = [];
for (const [name, url] of cases) {
  // warm-up both, capture bodies for correctness compare
  const wb = await hit(sB.base, url);
  const wa = await hit(sA.base, url);
  if (wb.status !== 200 || wa.status !== 200) {
    console.error("HTTP error", name, wb.status, wa.status);
    results.push({ name, url, error: `HTTP ${wb.status}/${wa.status}` });
    continue;
  }
  const fname = name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() + ".json";
  fs.writeFileSync(path.join(DUMP_B, fname), wb.text);
  fs.writeFileSync(path.join(DUMP_A, fname), wa.text);
  const tb = [];
  const ta = [];
  for (let r = 0; r < RUNS; r++) {
    if (r % 2 === 0) {
      tb.push((await hit(sB.base, url)).ttfb);
      ta.push((await hit(sA.base, url)).ttfb);
    } else {
      ta.push((await hit(sA.base, url)).ttfb);
      tb.push((await hit(sB.base, url)).ttfb);
    }
  }
  // event-loop stall: request + health probe on the same server, 5ms later, 3x each alternating
  const hb = [];
  const ha = [];
  for (let r = 0; r < 3; r++) {
    for (const [s, arr] of r % 2 === 0 ? [[sB, hb], [sA, ha]] : [[sA, ha], [sB, hb]]) {
      const p = hit(s.base, url).catch(() => null);
      await new Promise((res) => setTimeout(res, 5));
      const h0 = performance.now();
      try {
        const hr = await fetch(s.base + "/api/health", { signal: AbortSignal.timeout(30000) });
        await hr.text();
        arr.push(performance.now() - h0);
      } catch {
        arr.push(-1);
      }
      await p;
    }
  }
  const mb = +median(tb).toFixed(2);
  const ma = +median(ta).toFixed(2);
  const rec = {
    name,
    url,
    beforeMs: mb,
    afterMs: ma,
    speedup: +(mb / ma).toFixed(2),
    beforeRuns: tb.map((x) => +x.toFixed(2)),
    afterRuns: ta.map((x) => +x.toFixed(2)),
    beforeHealthDuringMs: +median(hb).toFixed(1),
    afterHealthDuringMs: +median(ha).toFixed(1),
    bytes: wb.bytes,
  };
  results.push(rec);
  console.error(
    `${name.padEnd(40)} before=${String(mb).padStart(7)}ms after=${String(ma).padStart(6)}ms  ${String(rec.speedup).padStart(6)}x  stall before=${rec.beforeHealthDuringMs}ms after=${rec.afterHealthDuringMs}ms  bytes=${wb.bytes}`,
  );
}

await killServer(sB);
await killServer(sA);

fs.writeFileSync(
  OUT,
  JSON.stringify({ label: LABEL, beforeEnv, afterEnv, dataset: dsInfo, startup: { beforeMs: sB.startupMs, afterMs: sA.startupMs }, runs: RUNS, results }, null, 1),
);
console.error("wrote", OUT);
