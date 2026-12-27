// 10WH list-projection browser benchmark.
// usage: node browser-bench.mjs <baseURL> <label> <outJson> <scenario> [opts]
// scenarios:
//   cold            top-level / and /notes, unthrottled
//   cpu4            top-level / and /notes with 4x CPU throttle
//   net             top-level / and /notes with CDP network throttle
//                   (default 10 Mbps down / 2 Mbps up / 150ms RTT; override via
//                    NET_DOWN_KBPS / NET_UP_KBPS / NET_LATENCY env)
//   huge            top-level / and /notes unthrottled (for huge dataset)
//   fanout <noteId> open /entity/<id>, type " x", wait for autosave fan-out
// Every scenario uses a fresh browser context (cold localStorage), blocks
// external (non-localhost) requests so Google Fonts can't add noise.
import { chromium } from "/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs";
import fs from "fs";

const [base, label, outJson, scenario = "cold", noteId] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MB = (n) => +(n / 1048576).toFixed(2);

class Recorder {
  constructor(cdp) {
    this.cdp = cdp;
    this.reqs = new Map();
    this.failed = [];
    this.console = [];
    this.active = true;
    cdp.on("Network.requestWillBeSent", (e) => {
      if (!this.active) return;
      this.reqs.set(e.requestId, {
        id: e.requestId,
        url: e.request.url.replace(base, "") || "/",
        method: e.request.method,
        type: e.type,
        start: e.timestamp,
        status: null,
        bytes: 0,
        failed: null,
      });
    });
    cdp.on("Network.responseReceived", (e) => {
      const r = this.reqs.get(e.requestId);
      if (r) {
        r.status = e.response.status;
        r.mime = e.response.mimeType;
      }
    });
    cdp.on("Network.loadingFinished", (e) => {
      const r = this.reqs.get(e.requestId);
      if (r) {
        r.bytes = e.encodedDataLength;
        r.end = e.timestamp;
      }
    });
    cdp.on("Network.loadingFailed", (e) => {
      const r = this.reqs.get(e.requestId);
      if (r) r.failed = e.errorText;
      this.failed.push({ url: r?.url || "?", error: e.errorText });
    });
  }
  reset() {
    this.reqs = new Map();
    this.failed = [];
  }
  list() {
    return [...this.reqs.values()];
  }
  summary() {
    const l = this.list();
    const byUrl = {};
    let total = 0;
    let apiTotal = 0;
    let apiCount = 0;
    for (const r of l) {
      const k = `${r.method} ${r.url.split("?")[0]}${r.url.includes("?") ? "?" + r.url.split("?")[1].split("&")[0] : ""}`;
      byUrl[k] = byUrl[k] || { n: 0, bytes: 0, ms: 0, status: 0 };
      byUrl[k].n++;
      byUrl[k].bytes += r.bytes || 0;
      byUrl[k].ms = Math.max(byUrl[k].ms, r.end ? Math.round((r.end - r.start) * 1000) : 0);
      byUrl[k].status = r.status || (r.failed ? r.failed : 0);
      total += r.bytes || 0;
      if (r.url.startsWith("/api/")) {
        apiTotal += r.bytes || 0;
        apiCount++;
      }
    }
    return { count: l.length, totalBytes: total, totalMB: MB(total), apiBytes: apiTotal, apiMB: MB(apiTotal), apiCount, byUrl };
  }
}

async function metrics(cdp) {
  const { metrics: m } = await cdp.send("Performance.getMetrics");
  const o = Object.fromEntries(m.map((x) => [x.name, x.value]));
  return {
    jsHeapMB: MB(o.JSHeapUsedSize || 0),
    nodes: o.Nodes || 0,
    listeners: o.JSEventListeners || 0,
    taskSec: +(o.TaskDuration || 0).toFixed(2),
    scriptSec: +(o.ScriptDuration || 0).toFixed(2),
    layoutCount: o.LayoutCount || 0,
    recalcStyle: o.RecalcStyleCount || 0,
  };
}

async function newPage(browser, { cpu = 1, net = null } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route("**/*", (route) => {
    const u = route.request().url();
    if (u.startsWith(base) || u.startsWith("http://localhost") || u.startsWith("http://127.0.0.1") || u.startsWith("data:") || u.startsWith("blob:")) {
      return route.continue();
    }
    return route.abort();
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Performance.enable");
  if (cpu && cpu > 1) {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  }
  if (net) {
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: net.latency,
      downloadThroughput: net.downKBps * 1024,
      uploadThroughput: net.upKBps * 1024,
    });
  }
  const rec = new Recorder(cdp);
  page.on("pageerror", (e) => rec.console.push(`pageerror: ${String(e).slice(0, 200)}`));
  return { context, page, cdp, rec };
}

async function waitNotes(page, timeout = 180000) {
  // Notes shows skeleton until fetchNotes resolves, then grid/list/gallery
  await page.waitForFunction(
    () => !document.querySelector(".notes-skeleton-grid") && (document.querySelector(".note-card") || document.querySelector(".empty-state") || document.querySelector(".notes-list") || document.querySelector(".notes-gallery")),
    null,
    { timeout },
  );
}

async function waitDashboard(page, timeout = 180000) {
  await page.waitForFunction(() => !document.querySelector(".loading"), null, { timeout }).catch(() => {});
}

async function runRoute(browser, route, { cpu, net, label: lab }) {
  const { context, page, cdp, rec } = await newPage(browser, { cpu, net });
  const t0 = Date.now();
  await page.goto(base + route, { waitUntil: "domcontentloaded", timeout: 300000 });
  const domMs = Date.now() - t0;
  let contentMs = -1;
  let sidebarMs = -1;
  try {
    await page.waitForSelector(".sidebar", { timeout: 300000 });
    sidebarMs = Date.now() - t0;
  } catch {}
  try {
    if (route === "/notes") await waitNotes(page, 300000);
    else await waitDashboard(page, 300000);
    contentMs = Date.now() - t0;
  } catch {}
  // let trailing async fetches (QuickNote deferred 1.2s, health poll, etc.) settle
  await sleep(3500);
  const m = await metrics(cdp);
  const sum = rec.summary();
  await context.close();
  return {
    route,
    domMs,
    sidebarMs,
    contentMs,
    requests: sum.count,
    apiRequests: sum.apiCount,
    totalBytes: sum.totalBytes,
    totalMB: sum.totalMB,
    apiBytes: sum.apiBytes,
    apiMB: sum.apiMB,
    top: Object.fromEntries(
      Object.entries(sum.byUrl)
        .sort((a, b) => b[1].bytes - a[1].bytes)
        .slice(0, 8),
    ),
    metrics: m,
    console: rec.console.slice(0, 5),
  };
}

async function runFanout(browser, id) {
  const { context, page, cdp, rec } = await newPage(browser, {});
  await page.goto(`${base}/entity/${id}`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForSelector(".ProseMirror", { timeout: 120000 });
  await sleep(4000);
  rec.reset();
  const m0 = await metrics(cdp);
  const pm = page.locator(".ProseMirror").first();
  await pm.click();
  await page.keyboard.press("End");
  const tType = Date.now();
  await page.keyboard.type(" x");
  // wait for "Saved" then for the entity-changed fan-out to settle (no network activity for 2s)
  let savedMs = -1;
  try {
    await page.waitForFunction(() => {
      const el = document.querySelector(".editor-save-state");
      return el && /Saved/.test(el.textContent || "");
    }, null, { timeout: 30000 });
    savedMs = Date.now() - tType;
  } catch {}
  await sleep(4000);
  const m1 = await metrics(cdp);
  const sum = rec.summary();
  const grp = Object.fromEntries(
    Object.entries(sum.byUrl)
      .sort((a, b) => b[1].bytes - a[1].bytes)
      .slice(0, 8)
      .map(([k, v]) => [k, { n: v.n, bytes: v.bytes, ms: v.ms }]),
  );
  await context.close();
  return {
    scenario: "fanout",
    noteId: id,
    savedMs,
    requests: sum.count,
    apiRequests: sum.apiCount,
    totalBytes: sum.totalBytes,
    totalMB: sum.totalMB,
    apiBytes: sum.apiBytes,
    apiMB: sum.apiMB,
    top: grp,
    metricsBefore: m0,
    metricsAfter: m1,
    console: rec.console.slice(0, 5),
  };
}

const browser = await chromium.launch({ headless: true, args: ["--disable-dev-shm-usage"] });
const out = { label, base, scenario, results: [] };
try {
  if (scenario === "cold" || scenario === "huge") {
    for (const route of ["/", "/notes"]) {
      const r = await runRoute(browser, route, { cpu: 1, net: null, label });
      out.results.push(r);
      console.error(`[${label}] ${scenario} ${route} total=${r.totalMB}MB api=${r.apiMB}MB req=${r.requests} dom=${r.domMs}ms content=${r.contentMs}ms heap=${r.metrics.jsHeapMB}MB nodes=${r.metrics.nodes}`);
    }
  } else if (scenario === "cpu4") {
    for (const route of ["/", "/notes"]) {
      const r = await runRoute(browser, route, { cpu: 4, net: null, label });
      out.results.push(r);
      console.error(`[${label}] cpu4 ${route} total=${r.totalMB}MB api=${r.apiMB}MB req=${r.requests} dom=${r.domMs}ms content=${r.contentMs}ms heap=${r.metrics.jsHeapMB}MB task=${r.metrics.taskSec}s`);
    }
  } else if (scenario === "net") {
    const net = {
      downKBps: Number(process.env.NET_DOWN_KBPS || 1250), // 10 Mbps
      upKBps: Number(process.env.NET_UP_KBPS || 250), // 2 Mbps
      latency: Number(process.env.NET_LATENCY || 150),
    };
    out.net = net;
    for (const route of ["/", "/notes"]) {
      const r = await runRoute(browser, route, { cpu: 1, net, label });
      out.results.push(r);
      console.error(`[${label}] net(${net.downKBps}KB/s,${net.latency}ms) ${route} total=${r.totalMB}MB api=${r.apiMB}MB req=${r.requests} dom=${r.domMs}ms content=${r.contentMs}ms`);
    }
  } else if (scenario === "fanout") {
    out.results.push(await runFanout(browser, noteId));
    const r = out.results[0];
    console.error(`[${label}] fanout note=${noteId} saved=${r.savedMs}ms req=${r.requests} api=${r.apiRequests} total=${r.totalMB}MB api=${r.apiMB}MB top=${JSON.stringify(r.top)}`);
  } else {
    throw new Error("unknown scenario " + scenario);
  }
} finally {
  await browser.close();
  if (outJson) fs.writeFileSync(outJson, JSON.stringify(out, null, 1));
}
