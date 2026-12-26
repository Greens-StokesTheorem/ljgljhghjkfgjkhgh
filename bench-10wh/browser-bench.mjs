// 10WH picker-endpoint browser benchmark (Playwright + CDP).
// Spawns the env backend on --port, opens the built app, settles the initial
// page load, then measures the picker flows:
//   palette : Alt+K -> type target title -> palette item visible (Esc)
//   emiss   : Alt+; -> ":e <missing title>" -> Enter -> toast (open fetch + miss refetch)
//   link    : open source note via SPA palette -> click Links -> candidate visible
//   mention : click editor -> type "@<prefix>" -> mention item visible (Esc)
// For each flow it records entity-list requests (GET /api/entities or
// /api/entities/picker) with raw body bytes, CDP request duration, in-page
// ready time, backend health stall, and main-thread long tasks.
//
// Usage:
//   node bench-10wh/browser-bench.mjs --env fix-picker-base-large --label before-large \
//     --port 3986 --flows palette,emiss,link,mention --out bench-10wh/results/browser-before-large.json
// Bad conditions:
//   --flows palette --cpu 4                     (CPU throttle applied after page settle)
//   --flows palette --throttle 10 --latency 150 (10 Mbps + 150ms RTT, applied after page settle)
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WH =
  process.env.WH ||
  "/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh";
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i].startsWith("--")) {
    const k = process.argv[i].replace(/^--/, "");
    const next = process.argv[i + 1];
    if (next === undefined || next.startsWith("--")) args[k] = true;
    else {
      args[k] = next;
      i++;
    }
  }
}
const ENV = args.env;
const LABEL = args.label || ENV;
const PORT = Number(args.port || 3986);
const FLOWS = String(args.flows || "palette,emiss,link,mention")
  .split(",")
  .filter(Boolean);
const CPU = args.cpu ? Number(args.cpu) : 0;
const THROTTLE = args.throttle ? Number(args.throttle) : 0; // Mbps
const LATENCY = Number(args.latency || 0);
const OUT = args.out || path.join(__dirname, "results", `browser-${LABEL}.json`);
if (!ENV) {
  console.error("--env <envName> required");
  process.exit(1);
}

const backendDir = path.join(WH, "envs", ENV, "backend");
const base = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = Date.now();
const pickPrefix = `PickTgt${stamp}`;
const pickTitle = `${pickPrefix} Note`;
const sourceTitle = `PickSrc${stamp} Note`;

const child = spawn(process.execPath, ["server.js"], {
  cwd: backendDir,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});
let srvOut = "";
child.stdout.on("data", (d) => (srvOut += d));
child.stderr.on("data", (d) => (srvOut += d));
let childExited = false;
child.on("exit", () => (childExited = true));

async function waitHealth(timeout = 90000) {
  const t0 = performance.now();
  for (;;) {
    if (childExited) throw new Error("server exited: " + srvOut);
    try {
      const r = await fetch(base + "/api/health");
      if (r.ok) return;
    } catch {}
    if (performance.now() - t0 > timeout)
      throw new Error("server did not start: " + srvOut);
    await sleep(25);
  }
}

async function api(pathname, opts = {}) {
  const res = await fetch(base + "/api" + pathname, {
    headers: { "content-type": "application/json" },
    ...opts,
  });
  if (!res.ok) throw new Error(`${opts.method || "GET"} ${pathname} -> ${res.status}`);
  return res.status === 204 ? null : res.json();
}

const created = [];
async function createEntity(data) {
  const e = await api("/entities", { method: "POST", body: JSON.stringify(data) });
  created.push(e.id);
  return e;
}

function summarizeFlow(flow, reqs, startIndex, readyMs, extra = {}) {
  const slice = reqs.slice(startIndex);
  const apiReqs = slice.filter((r) => r.path.startsWith("/api/"));
  const entityList = slice.filter((r) => r.isEntityList);
  const sum = (arr, k) => arr.reduce((a, r) => a + (r[k] || 0), 0);
  const byPath = {};
  for (const r of slice) {
    const entry = (byPath[r.path] ||= { count: 0, bytes: 0, ms: 0 });
    entry.count++;
    entry.bytes += r.bodyBytes || 0;
    entry.ms += r.ms || 0;
  }
  return {
    flow,
    readyMs: readyMs == null ? null : +readyMs.toFixed(1),
    entityListRequests: entityList.length,
    entityListBytes: sum(entityList, "bodyBytes"),
    entityListMs: +sum(entityList, "ms").toFixed(1),
    entityListUrls: entityList.map((r) => `${r.path} (${r.status}, ${r.bodyBytes}B, ${(r.ms || 0).toFixed(1)}ms)`),
    apiRequests: apiReqs.length,
    apiBytes: sum(apiReqs, "bodyBytes"),
    totalRequests: slice.length,
    totalBytes: sum(slice, "bodyBytes"),
    byPath,
    ...extra,
  };
}

let browser = null;
let context = null;
let page = null;
let cdp = null;
let reqs = [];
const results = {
  label: LABEL,
  env: ENV,
  cpu: CPU || null,
  throttleMbps: THROTTLE || null,
  latencyMs: LATENCY || null,
  flows: {},
};

try {
  await waitHealth();
  const pick = await createEntity({
    type: "note",
    title: pickTitle,
    content: JSON.stringify({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "mitochondria is the powerhouse of the cell and the geothermal core lesson continues with more detail to fill a short preview excerpt",
            },
          ],
        },
      ],
    }),
  });
  const source = await createEntity({ type: "note", title: sourceTitle });
  results.pickNoteId = pick.id;
  results.sourceNoteId = source.id;

  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    serviceWorkers: "block",
  });
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  await context.addInitScript(() => {
    window.__longTasks = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries())
          window.__longTasks.push({ start: e.startTime, dur: e.duration });
      }).observe({ entryTypes: ["longtask"] });
    } catch {}
  });
  page = await context.newPage();
  page.setDefaultTimeout(300000);
  cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  const byId = new Map();
  cdp.on("Network.requestWillBeSent", (e) => {
    let url;
    try {
      url = new URL(e.request.url);
    } catch {
      return;
    }
    if (!e.request.url.startsWith("http")) return;
    const rec = {
      requestId: e.requestId,
      url: e.request.url,
      path: url.pathname + url.search,
      method: e.request.method,
      startedAt: e.timestamp,
      state: "pending",
      status: null,
      bodyBytes: 0,
      wireBytes: 0,
      ms: null,
      isEntityList:
        url.pathname === "/api/entities" || url.pathname === "/api/entities/picker",
      isApi: url.pathname.startsWith("/api/"),
    };
    reqs.push(rec);
    byId.set(e.requestId, rec);
  });
  cdp.on("Network.responseReceived", (e) => {
    const r = byId.get(e.requestId);
    if (!r) return;
    r.status = e.response.status;
    const headers = e.response.headers || {};
    const len = headers["content-length"] ?? headers["Content-Length"];
    if (len != null && !Number.isNaN(Number(len))) r.bodyBytes = Number(len);
  });
  cdp.on("Network.loadingFinished", (e) => {
    const r = byId.get(e.requestId);
    if (!r) return;
    r.state = "done";
    r.ms = (e.timestamp - r.startedAt) * 1000;
    r.wireBytes = e.encodedDataLength || 0;
    if (!r.bodyBytes) r.bodyBytes = r.wireBytes;
  });
  cdp.on("Network.loadingFailed", (e) => {
    const r = byId.get(e.requestId);
    if (!r) return;
    r.state = "failed";
    r.ms = (e.timestamp - r.startedAt) * 1000;
  });

  async function settle({ quietMs = 900, maxMs = 300000 } = {}) {
    const t0 = Date.now();
    let lastBusy = Date.now();
    for (;;) {
      const pendingApi = reqs.filter((r) => r.isApi && r.state === "pending").length;
      if (pendingApi > 0) lastBusy = Date.now();
      if (pendingApi === 0 && Date.now() - lastBusy >= quietMs) return;
      if (Date.now() - t0 > maxMs) throw new Error("settle timeout");
      await sleep(100);
    }
  }
  async function clearWindow() {
    await page.evaluate(() => {
      window.__longTasks = [];
    });
  }
  async function longTasks() {
    await sleep(120);
    const list = await page.evaluate(() => window.__longTasks || []);
    return {
      count: list.length,
      totalMs: +list.reduce((a, t) => a + t.dur, 0).toFixed(1),
      maxMs: list.length ? +Math.max(...list.map((t) => t.dur)).toFixed(1) : 0,
    };
  }
  // Wait until the flow's entity-list request has actually started, then ping
  // /api/health 25ms later — the same probe the API bench uses. Returns the
  // health latency (event-loop stall while the list query/serialization runs).
  async function probeHealthFromRequest(startIndex, delayMs = 25) {
    const t0 = Date.now();
    while (
      !reqs.slice(startIndex).some((r) => r.isEntityList) &&
      Date.now() - t0 < 10000
    ) {
      await sleep(2);
    }
    await sleep(delayMs);
    const h0 = performance.now();
    const r = await fetch(base + "/api/health");
    await r.arrayBuffer();
    return +(performance.now() - h0).toFixed(1);
  }

  const tGoto = Date.now();
  await page.goto(base + "/", { waitUntil: "domcontentloaded", timeout: 300000 });
  await page.locator(".sidebar-brand-title").waitFor({ state: "visible", timeout: 300000 });
  await settle();
  await sleep(400);
  await settle();
  results.initialSettleMs = Date.now() - tGoto;

  // Apply bad-condition throttles after the page is settled so we isolate the
  // picker-open flow itself (page load is unthrottled in both before/after).
  if (CPU > 1) {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  }
  if (THROTTLE > 0) {
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: LATENCY,
      downloadThroughput: (THROTTLE * 1024 * 1024) / 8,
      uploadThroughput: (THROTTLE * 1024 * 1024) / 16,
    });
  }

  const want = (name) => FLOWS.includes(name);

  // ---- palette: Alt+K -> type target title -> item visible -> Esc
  if (want("palette")) {
    await clearWindow();
    const start = reqs.length;
    const healthP = probeHealthFromRequest(start);
    await page.evaluate(() => {
      window.__t0 = performance.now();
    });
    await page.keyboard.press("Alt+K");
    await page.locator(".command-palette-input").waitFor({ state: "visible" });
    await page.waitForFunction(
      () => document.activeElement?.classList.contains("command-palette-input"),
      { polling: "raf" },
    );
    await page.keyboard.type(pickTitle);
    await page.waitForFunction(
      (title) =>
        [...document.querySelectorAll(".command-palette-item")].some((el) =>
          (el.textContent || "").includes(title),
        ),
      pickTitle,
      { polling: "raf", timeout: 300000 },
    );
    const readyMs = await page.evaluate(() => performance.now() - window.__t0);
    const healthStallMs = await healthP;
    const lt = await longTasks();
    await page.keyboard.press("Escape");
    await sleep(150);
    results.flows.palette = summarizeFlow(
      "palette",
      reqs,
      start,
      readyMs,
      { healthStallMs, longTasks: lt },
    );
    console.log(
      `${LABEL} palette: ready=${readyMs.toFixed(1)}ms entityList=${results.flows.palette.entityListRequests}x ${results.flows.palette.entityListBytes}B (${results.flows.palette.entityListMs}ms) stall=${healthStallMs}ms longtask=${lt.totalMs}ms`,
    );
    await clearWindow();
  }

  // ---- emiss: Alt+; -> ":e <missing>" -> Enter -> toast (open fetch + miss refetch)
  if (want("emiss")) {
    await sleep(300);
    await clearWindow();
    const start = reqs.length;
    await page.evaluate(() => {
      window.__t0 = performance.now();
    });
    await page.keyboard.press("Alt+;");
    await page.locator(".command-palette-input").waitFor({ state: "visible" });
    await page.waitForFunction(
      () => document.activeElement?.classList.contains("command-palette-input"),
      { polling: "raf" },
    );
    await page.keyboard.type(`e NoSuchNote__${stamp}`);
    await page.keyboard.press("Enter");
    await page.locator(".toast-message", { hasText: "Nothing matches" }).waitFor({
      state: "visible",
      timeout: 300000,
    });
    const readyMs = await page.evaluate(() => performance.now() - window.__t0);
    await sleep(250);
    const lt = await longTasks();
    await page.keyboard.press("Escape");
    await sleep(150);
    results.flows.emiss = summarizeFlow("emiss", reqs, start, readyMs, { longTasks: lt });
    console.log(
      `${LABEL} emiss: ready=${readyMs.toFixed(1)}ms entityList=${results.flows.emiss.entityListRequests}x ${results.flows.emiss.entityListBytes}B (${results.flows.emiss.entityListMs}ms)`,
    );
  }

  // ---- link + mention need the source entity page (SPA navigate via palette)
  if (want("link") || want("mention")) {
    // Wait out any remaining background fetches from previous flows, then SPA-open source.
    await sleep(300);
    await clearWindow();
    await page.keyboard.press("Alt+K");
    await page.locator(".command-palette-input").waitFor({ state: "visible" });
    await page.waitForFunction(
      () => document.activeElement?.classList.contains("command-palette-input"),
      { polling: "raf" },
    );
    await page.keyboard.type(sourceTitle);
    await page.waitForFunction(
      (title) =>
        [...document.querySelectorAll(".command-palette-item")].some((el) =>
          (el.textContent || "").includes(title),
        ),
      sourceTitle,
      { polling: "raf", timeout: 300000 },
    );
    // Let React commit the keydown effect for the fresh result list before Enter.
    await sleep(150);
    await page.keyboard.press("Enter");
    await page.locator(".entity-detail-title", { hasText: sourceTitle }).waitFor({
      state: "visible",
      timeout: 300000,
    });
    await page.locator(".ProseMirror").waitFor({ state: "visible", timeout: 300000 });
    await settle();
    await sleep(400);
    await settle();
    await clearWindow();
  }

  if (want("link")) {
    const start = reqs.length;
    const healthP = probeHealthFromRequest(start);
    await page.evaluate(() => {
      window.__t0 = performance.now();
    });
    await page.locator(".link-dropdown .detail-action").click();
    await page
      .locator(".link-dropdown-item", { hasText: pickTitle })
      .first()
      .waitFor({ state: "visible", timeout: 300000 });
    const readyMs = await page.evaluate(() => performance.now() - window.__t0);
    const healthStallMs = await healthP;
    const lt = await longTasks();
    results.flows.link = summarizeFlow("link", reqs, start, readyMs, {
      healthStallMs,
      longTasks: lt,
    });
    console.log(
      `${LABEL} link: ready=${readyMs.toFixed(1)}ms entityList=${results.flows.link.entityListRequests}x ${results.flows.link.entityListBytes}B (${results.flows.link.entityListMs}ms) stall=${healthStallMs}ms longtask=${lt.totalMs}ms`,
    );
    // Close the dropdown so the mention flow starts clean (let React unmount
    // the candidate list before timing the next flow).
    await page.locator(".link-dropdown .detail-action").click();
    await sleep(1000);
    await clearWindow();
  }

  if (want("mention")) {
    const start = reqs.length;
    const healthP = probeHealthFromRequest(start);
    await page.locator(".ProseMirror").click();
    await page.evaluate(() => {
      window.__t0 = performance.now();
    });
    await page.keyboard.type(`@${pickPrefix}`);
    await page
      .locator(".entity-link-item", { hasText: pickTitle })
      .first()
      .waitFor({ state: "visible", timeout: 300000 });
    const readyMs = await page.evaluate(() => performance.now() - window.__t0);
    const healthStallMs = await healthP;
    const lt = await longTasks();
    await page.keyboard.press("Escape");
    await sleep(100);
    results.flows.mention = summarizeFlow("mention", reqs, start, readyMs, {
      healthStallMs,
      longTasks: lt,
    });
    console.log(
      `${LABEL} mention: ready=${readyMs.toFixed(1)}ms entityList=${results.flows.mention.entityListRequests}x ${results.flows.mention.entityListBytes}B (${results.flows.mention.entityListMs}ms) stall=${healthStallMs}ms longtask=${lt.totalMs}ms`,
    );
  }

  if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => {});
  if (THROTTLE > 0)
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    }).catch(() => {});

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log("wrote", OUT);
} catch (err) {
  console.error("BENCH ERROR:", err?.stack || err);
  try {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify({ ...results, error: String(err) }, null, 2));
  } catch {}
  process.exitCode = 1;
} finally {
  try {
    await context?.close();
  } catch {}
  try {
    await browser?.close();
  } catch {}
  for (const id of created.reverse()) {
    try {
      await api(`/entities/${id}/permanent`, { method: "DELETE" });
    } catch {}
  }
  try {
    child.kill("SIGTERM");
  } catch {}
  await sleep(300);
  try {
    if (!childExited) child.kill("SIGKILL");
  } catch {}
}
