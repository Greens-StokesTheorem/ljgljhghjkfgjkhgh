// API benchmark for the server-side due-date filter (GET /api/entities?due=1).
// Usage: node bench-10wh/api-due-bench.mjs <baseURL> <label> [--runs 5] [--quick]
// Writes bench-10wh/results/<label>.json and prints a table.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const base = args[0];
const label = args[1] || "run";
const getArg = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const RUNS = Number(getArg("--runs", "5"));
const QUICK = args.includes("--quick");

async function hit(url, timeout = 300000) {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), timeout);
  const t0 = performance.now();
  try {
    const res = await fetch(base + url, { signal: ctrl.signal });
    const ttfb = performance.now() - t0;
    const buf = await res.arrayBuffer();
    const total = performance.now() - t0;
    return { status: res.status, ttfb, total, bytes: buf.byteLength, body: buf };
  } finally {
    clearTimeout(to);
  }
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const results = { label, base, runs: RUNS, cases: [] };

async function bench(name, url, opts = {}) {
  const runs = opts.runs || (QUICK ? 1 : RUNS);
  const first = await hit(url);
  if (first.status >= 500) throw new Error(`${name}: HTTP ${first.status}`);
  const firstJson = JSON.parse(Buffer.from(first.body).toString("utf8"));
  const ttfb = [],
    total = [],
    bytes = [];
  for (let i = 0; i < runs; i++) {
    const r = await hit(url);
    ttfb.push(r.ttfb);
    total.push(r.total);
    bytes.push(r.bytes);
  }
  // Event-loop blocking probe: fire the request, wait 40ms, ping /api/health.
  // Three independent samples so the median isn't skewed by a single hiccup.
  const healthMs = [];
  for (let i = 0; i < 3; i++) {
    const p = hit(url).catch(() => null);
    await new Promise((r) => setTimeout(r, 40));
    const h0 = performance.now();
    try {
      const hr = await fetch(base + "/api/health", {
        signal: AbortSignal.timeout(30000),
      });
      await hr.text();
      healthMs.push(performance.now() - h0);
    } catch {}
    await p;
  }
  const healthDuringMs = +median(healthMs).toFixed(1);
  const rec = {
    name,
    url,
    status: first.status,
    count: Array.isArray(firstJson) ? firstJson.length : null,
    bytes: bytes[0],
    ttfbMedian: +median(ttfb).toFixed(1),
    totalMedian: +median(total).toFixed(1),
    healthDuringMs,
    runs,
  };
  results.cases.push(rec);
  console.log(
    `${name.padEnd(38)} status=${rec.status} n=${String(rec.count).padStart(6)} bytes=${(rec.bytes / 1048576).toFixed(2).padStart(7)}MB ttfb=${String(rec.ttfbMedian).padStart(7)}ms total=${String(rec.totalMedian).padStart(7)}ms healthDuring=${healthDuringMs}ms`,
  );
  return firstJson;
}

// ---- correctness: due=1 must equal the full list filtered client-side ----
async function correctness() {
  const full = await bench("entities (full list)", "/api/entities");
  const fullDaily = await bench(
    "entities?includeDaily=1",
    "/api/entities?includeDaily=1",
  );
  const clientDue = full.filter((e) => e.due_date);
  const clientDueDaily = fullDaily.filter((e) => e.due_date);
  const checks = [];
  async function check(name, url, expected, orderList = fullDaily) {
    const got = await bench(name, url);
    const gotIds = got.map((e) => e.id).sort();
    const expIds = expected.map((e) => e.id).sort();
    const same =
      gotIds.length === expIds.length &&
      gotIds.every((id, i) => id === expIds[i]);
    // Ordering must be the same relative order as the unfiltered listing.
    const pos = new Map(orderList.map((e, i) => [e.id, i]));
    let ordered = true;
    for (let i = 1; i < got.length; i++) {
      if ((pos.get(got[i - 1].id) ?? -1) > (pos.get(got[i].id) ?? -1))
        ordered = false;
    }
    const ok = same && ordered && got.every((e) => e.due_date);
    checks.push({ name, url, expected: expIds.length, got: gotIds.length, same, ordered, ok });
    console.log(`  correctness ${ok ? "PASS" : "FAIL"} ${name} got=${gotIds.length} expected=${expIds.length} same=${same} ordered=${ordered}`);
    return got;
  }
  await check("due=1", "/api/entities?due=1", clientDue);
  await check("due=true", "/api/entities?due=true", clientDue);
  await check("due=1&type=event", "/api/entities?due=1&type=event", clientDue.filter((e) => e.type === "event"));
  await check("due=1&type=task", "/api/entities?due=1&type=task", clientDue.filter((e) => e.type === "task"));
  await check("due=1&type=note", "/api/entities?due=1&type=note", clientDue.filter((e) => e.type === "note"));
  await check("due=1&q=type:task", "/api/entities?due=1&q=" + encodeURIComponent("type:task"), clientDue.filter((e) => e.type === "task"));
  // tag combined with due
  const withTag = clientDue.find((e) => {
    try { return JSON.parse(e.tags || "[]").length > 0; } catch { return false; }
  });
  const tag = withTag ? JSON.parse(withTag.tags)[0] : "work";
  await check(
    `due=1&tag=${tag}`,
    "/api/entities?due=1&tag=" + encodeURIComponent(tag),
    clientDue.filter((e) => {
      try { return JSON.parse(e.tags || "[]").includes(tag); } catch { return false; }
    }),
  );
  // FTS branch: compare against the same q without due, filtered client-side.
  // Use a term with <100 matches so the FTS LIMIT 100 doesn't truncate the
  // unfiltered reference list.
  for (const [name, q] of [
    ["due=1&q=keyword19 (FTS)", "keyword19"],
    ["due=1&q=type:note+keyword19 (FTS)", "type:note keyword19"],
    ["due=1&q=type:task (operator)", "type:task"],
  ]) {
    const baseQ = await hit("/api/entities?q=" + encodeURIComponent(q));
    const baseQList = JSON.parse(Buffer.from(baseQ.body).toString("utf8"));
    const expected = baseQList.filter((e) => e.due_date);
    await check(
      name,
      "/api/entities?due=1&q=" + encodeURIComponent(q),
      expected,
      baseQList,
    );
  }
  // invalid values are ignored
  const d0 = await bench("entities?due=0 (ignored)", "/api/entities?due=0", { runs: 1 });
  checks.push({ name: "due=0 ignored", ok: d0.length === full.length, got: d0.length, expected: full.length });
  console.log(`  correctness ${d0.length === full.length ? "PASS" : "FAIL"} due=0 ignored (${d0.length} vs ${full.length})`);
  const dFoo = await bench("entities?due=garbage (ignored)", "/api/entities?due=garbage", { runs: 1 });
  checks.push({ name: "due=garbage ignored", ok: dFoo.length === full.length, got: dFoo.length, expected: full.length });
  console.log(`  correctness ${dFoo.length === full.length ? "PASS" : "FAIL"} due=garbage ignored (${dFoo.length} vs ${full.length})`);
  // daily notes with a due date are hidden unless includeDaily=1 (same as full)
  await check("due=1&includeDaily=1", "/api/entities?due=1&includeDaily=1", clientDueDaily);
  results.correctness = checks;
}

if (!QUICK) {
  await correctness();
  console.log("--- endpoint comparison ---");
  await bench("entities?due=1", "/api/entities?due=1");
  await bench("entities?type=note", "/api/entities?type=note");
  await bench("entities?type=task", "/api/entities?type=task");
  await bench("entities?type=event", "/api/entities?type=event");
  await bench("entities?due=1&type=event", "/api/entities?due=1&type=event");
  await bench("entities?due=1&type=task", "/api/entities?due=1&type=task");
  await bench("entities?due=1&type=note", "/api/entities?due=1&type=note");
} else {
  await correctness();
}

fs.mkdirSync(path.join(__dirname, "results"), { recursive: true });
const out = path.join(__dirname, "results", `${label}.json`);
fs.writeFileSync(out, JSON.stringify(results, null, 2));
console.log("wrote", out);
