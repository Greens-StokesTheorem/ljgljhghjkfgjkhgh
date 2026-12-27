// 10WH databaseView / embeddedPage fan-out benchmark.
// Usage: node bench-10wh/dbblocks.mjs <baseURL> <dbPath> <datasetLabel> [jsonOut]
//
// 1) HTTP endpoint sizes (median of 3): full vs limited/count note list,
//    full entity vs ?summary=1 for small / long / huge-content notes.
// 2) Playwright: opens a fixture note with 5 databaseView + 3 embeddedPage
//    blocks, counts /api requests + bytes on mount and after ONE
//    entity-changed event (and time + health probe stall during refresh).
// Cleans up its fixture note permanently (also on failure).
import { chromium } from "/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs";
import { createRequire } from "module";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, "..", "backend", "package.json"));
const Database = require("better-sqlite3");

const [base = "http://localhost:3981", dbPath, datasetLabel = "dataset", jsonOut] = process.argv.slice(2);
if (!dbPath) {
  console.error("usage: node dbblocks.mjs <baseURL> <dbPath> <datasetLabel> [jsonOut]");
  process.exit(1);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MB = (n) => +(n / 1048576).toFixed(3);
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
const allNotes = db
  .prepare(
    `SELECT id, title, length(content) AS len FROM entities
     WHERE type='note' AND deleted_at IS NULL
     ORDER BY length(content) ASC`,
  )
  .all();
const nonDaily = allNotes.filter((n) => !/^\d{4}-\d{2}-\d{2}$/.test(n.title));
const small = nonDaily[0] || allNotes[0];
const long = nonDaily[Math.floor(nonDaily.length * 0.75)] || allNotes[Math.floor(allNotes.length * 0.75)];
const big = allNotes[allNotes.length - 1];
const targets = [small, long, big].filter((t, i, arr) => t && arr.findIndex((x) => x.id === t.id) === i);
db.close();

async function hit(url, runs = 3) {
  const times = [];
  let last = null;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const res = await fetch(base + url);
    const buf = await res.arrayBuffer();
    const total = performance.now() - t0;
    if (i > 0) times.push(total);
    last = { url, status: res.status, bytes: buf.byteLength, totalMs: +total.toFixed(1), headerCount: res.headers.get("x-total-count") };
  }
  last.medianMs = +median(times).toFixed(1);
  return last;
}

// ---------- HTTP endpoints ----------
const endpoints = [];
endpoints.push(await hit("/api/entities?type=note"));
endpoints.push(await hit("/api/entities?type=note&limit=30&count=1"));
for (const t of targets) {
  endpoints.push({ ...(await hit(`/api/entities/${t.id}`)), label: `full ${t.title} (${t.len}B content)` });
  endpoints.push({ ...(await hit(`/api/entities/${t.id}?summary=1`)), label: `summary ${t.title}` });
}
for (const e of endpoints) {
  console.log(
    `[http] ${(e.label || e.url).padEnd(64)} status=${e.status} bytes=${e.bytes} median=${e.medianMs}ms${e.headerCount != null ? ` total=${e.headerCount}` : ""}`,
  );
}

// ---------- Browser fixture ----------
const title = `10WH dbblocks fixture ${Date.now()}`;
const content = {
  type: "doc",
  content: [
    ...Array.from({ length: 5 }, () => ({ type: "databaseView" })),
    ...targets.map((t) => ({
      type: "embeddedPage",
      attrs: { id: t.id, title: t.title, type: "note" },
    })),
  ],
};
const createRes = await fetch(base + "/api/entities", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ type: "note", title, content: JSON.stringify(content) }),
});
if (!createRes.ok) throw new Error(`fixture create failed: ${createRes.status} ${await createRes.text()}`);
const fixture = await createRes.json();

async function cleanup() {
  try {
    await fetch(`${base}/api/entities/${fixture.id}/permanent`, { method: "DELETE" });
  } catch {}
}

const browser = await chromium.launch({ headless: true });
let browserResult;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  let reqs = [];
  let byId = new Map();
  let rec = false;
  cdp.on("Network.requestWillBeSent", (e) => {
    if (!rec) return;
    const url = e.request.url.replace(base, "");
    if (!url.startsWith("/api/")) return;
    const r = { url, method: e.request.method, bytes: 0, status: 0, done: false, start: Date.now() };
    reqs.push(r);
    byId.set(e.requestId, r);
  });
  cdp.on("Network.responseReceived", (e) => {
    const r = byId.get(e.requestId);
    if (r) r.status = e.response.status;
  });
  cdp.on("Network.loadingFinished", (e) => {
    const r = byId.get(e.requestId);
    if (r) {
      r.bytes = e.encodedDataLength;
      r.done = true;
    }
  });
  cdp.on("Network.loadingFailed", (e) => {
    const r = byId.get(e.requestId);
    if (r) r.done = true;
  });

  async function waitSettled(maxMs = 180000) {
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      const pending = reqs.some((r) => !r.done);
      if (!pending) return true;
      await sleep(100);
    }
    return false;
  }

  function summarize(rs) {
    const groups = {};
    let bytes = 0;
    for (const r of rs) {
      let key;
      if (r.url.startsWith("/api/entities?type=note")) key = `GET /api/entities?type=note${r.url.includes("limit=30") ? "&limit=30&count=1" : ""}`;
      else if (r.url.includes("?summary=1")) key = "GET /api/entities/:id?summary=1";
      else if (/^\/api\/entities\/[^/?]+$/.test(r.url)) key = "GET /api/entities/:id";
      else key = `${r.method} ${r.url.split("?")[0]}`;
      groups[key] = groups[key] || { n: 0, bytes: 0 };
      groups[key].n++;
      groups[key].bytes += r.bytes;
      bytes += r.bytes;
    }
    return { count: rs.length, bytes, MB: MB(bytes), groups };
  }

  async function waitBlocksReady() {
    await page.waitForSelector(".ProseMirror [data-database-view]", { timeout: 180000 });
    await page.waitForFunction(
      (expected) => {
        const db = document.querySelectorAll("[data-database-view]");
        const emb = document.querySelectorAll("[data-embedded-page]");
        if (db.length !== 5 || emb.length !== 3) return false;
        const titles = [...db].map((b) => b.querySelector(".database-block-title")?.textContent || "");
        if (!titles.every((t) => /Database · \d+ notes?/.test(t) && !/· 0 notes/.test(t))) return false;
        const embTitles = [...emb].map((b) => b.querySelector(".embedded-page-title")?.textContent?.trim() || "");
        return embTitles.every((t) => t && t !== "Deleted page");
      },
      null,
      { timeout: 180000 },
    );
  }

  // ---- mount ----
  reqs = [];
  byId.clear();
  rec = true;
  const tMount = performance.now();
  await page.goto(`${base}/entity/${fixture.id}`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await waitBlocksReady();
  await waitSettled();
  await sleep(800);
  await waitSettled(5000);
  const mountMs = +(performance.now() - tMount).toFixed(0);
  const mount = summarize(reqs);

  // ---- one entity-changed event ----
  rec = false;
  await sleep(300);
  reqs = [];
  byId.clear();
  rec = true;
  const tEvent = performance.now();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("entity-changed")));
  await sleep(50);
  const h0 = performance.now();
  let healthDuringMs = null;
  const healthP = fetch(base + "/api/health")
    .then((r) => r.arrayBuffer())
    .then(() => {
      healthDuringMs = +(performance.now() - h0).toFixed(1);
    })
    .catch(() => {});
  // Wait until requests for blocks have fired and all recorded requests finished.
  await sleep(1200);
  await waitSettled();
  await healthP.catch(() => {});
  await sleep(500);
  await waitSettled(5000);
  const refreshMs = +(performance.now() - tEvent).toFixed(0);
  const event = summarize(reqs);

  const ui = await page.evaluate(() => ({
    dbBlocks: document.querySelectorAll("[data-database-view]").length,
    dbTitles: [...document.querySelectorAll(".database-block-title")].map((n) => n.textContent.trim()),
    tableRows: document.querySelectorAll(".database-table tbody tr").length,
    embBlockCount: document.querySelectorAll("[data-embedded-page]").length,
    embTitles: [...document.querySelectorAll(".embedded-page-title")].map((n) => n.textContent.trim()),
    embIcons: [...document.querySelectorAll(".embedded-page-icon")].map((n) => n.textContent.trim()),
  }));

  browserResult = {
    dataset: datasetLabel,
    noteId: fixture.id,
    targets: targets.map((t) => ({ id: t.id, title: t.title, contentBytes: t.len })),
    mount: { ...mount, wallMs: mountMs },
    event: { ...event, wallMs: refreshMs, healthDuringMs },
    ui,
  };
  console.log(`\n[browser ${datasetLabel}] mount: ${mount.count} api reqs, ${mount.MB} MB (${mountMs}ms)`);
  for (const [k, v] of Object.entries(mount.groups)) console.log(`  ${k.padEnd(56)} n=${v.n} ${MB(v.bytes)} MB`);
  console.log(`[browser ${datasetLabel}] one entity-changed: ${event.count} api reqs, ${event.MB} MB (${refreshMs}ms, health during ${healthDuringMs}ms)`);
  for (const [k, v] of Object.entries(event.groups)) console.log(`  ${k.padEnd(56)} n=${v.n} ${MB(v.bytes)} MB`);
  console.log(`[browser ${datasetLabel}] ui: dbBlocks=${ui.dbBlocks} rows=${ui.tableRows} emb=${ui.embBlockCount} titles=${JSON.stringify(ui.embTitles)} icons=${JSON.stringify(ui.embIcons)}`);
  await context.close();
} finally {
  await browser.close();
  await cleanup();
}

const out = { dataset: datasetLabel, endpoints, browser: browserResult };
if (jsonOut) {
  fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
  fs.writeFileSync(jsonOut, JSON.stringify(out, null, 1));
  console.log("wrote", jsonOut);
}
