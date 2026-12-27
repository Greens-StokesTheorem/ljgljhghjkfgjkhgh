// Cold-load Playwright benchmark for due-oriented views.
// Usage: node bench-10wh/ui-due-bench.mjs <baseURL> <label> [--runs 3] [--cpu 1] [--settle 1500]
//        [--slow-kbps 0] [--slow-latency 150] [--routes /calendar,/agenda,/daily]
// Measures total API requests/bytes, per-endpoint breakdown and wall time for
// fresh-context loads of /calendar, /agenda and /daily. Saves results/<label>.json.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { chromium } from "/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const base = args[0];
const label = args[1] || "ui-run";
const getArg = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const RUNS = Number(getArg("--runs", "3"));
const CPU = Number(getArg("--cpu", "1"));
const SETTLE = Number(getArg("--settle", "1500"));
const SLOW_KBPS = Number(getArg("--slow-kbps", "0"));
const SLOW_LATENCY = Number(getArg("--slow-latency", "150"));
const ROUTES = getArg("--routes", "/calendar,/agenda,/daily").split(",");

const ALL_ROUTES = [
  { path: "/calendar", ready: ".cal-week" },
  { path: "/agenda", ready: ".agenda" },
  { path: "/daily", ready: ".timeline-panel" },
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MB = (n) => +(n / 1048576).toFixed(2);
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return +(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2).toFixed(1);
};

class Recorder {
  constructor(cdp, base) {
    this.base = base;
    this.reset();
    cdp.on("Network.requestWillBeSent", (e) => {
      this.reqs.set(e.requestId, {
        id: e.requestId,
        url: e.request.url.replace(base, ""),
        method: e.request.method,
        type: e.type,
        start: e.timestamp,
        status: null,
        bytes: 0,
        end: null,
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
      if (r) {
        r.failed = e.errorText;
        r.end = e.timestamp;
      }
    });
  }
  reset() {
    this.reqs = new Map();
  }
  list() {
    return [...this.reqs.values()];
  }
  api() {
    return this.list().filter((r) => r.url.startsWith("/api/"));
  }
  inFlightApi() {
    return this.api().filter((r) => r.end === null).length;
  }
  summary() {
    const list = this.list();
    const api = list.filter((r) => r.url.startsWith("/api/"));
    const byUrl = {};
    for (const r of api) {
      const k = `${r.method} ${r.url}`;
      byUrl[k] = byUrl[k] || { n: 0, bytes: 0, maxMs: 0, status: 0 };
      byUrl[k].n++;
      byUrl[k].bytes += r.bytes || 0;
      byUrl[k].maxMs = Math.max(
        byUrl[k].maxMs,
        r.end ? Math.round((r.end - r.start) * 1000) : 0,
      );
      byUrl[k].status = r.status || r.failed || 0;
    }
    const apiBytes = api.reduce((a, r) => a + (r.bytes || 0), 0);
    const nonApiBytes = list
      .filter((r) => !r.url.startsWith("/api/"))
      .reduce((a, r) => a + (r.bytes || 0), 0);
    return {
      totalRequests: list.length,
      apiRequests: api.length,
      apiBytesMB: MB(apiBytes),
      apiBytes: apiBytes,
      nonApiBytesMB: MB(nonApiBytes),
      totalMB: MB(apiBytes + nonApiBytes),
      byUrl,
    };
  }
}

const browser = await chromium.launch();
const results = {
  label,
  base,
  runs: RUNS,
  cpu: CPU,
  slowKbps: SLOW_KBPS || null,
  slowLatencyMs: SLOW_KBPS ? SLOW_LATENCY : null,
  routes: [],
};

for (const r of ALL_ROUTES) {
  if (!ROUTES.includes(r.path)) continue;
  const routeRuns = [];
  for (let run = 0; run < RUNS; run++) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Performance.enable");
    if (CPU > 1) {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    }
    if (SLOW_KBPS > 0) {
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: SLOW_LATENCY,
        downloadThroughput: (SLOW_KBPS * 1024) / 8,
        uploadThroughput: (SLOW_KBPS * 1024) / 8,
      });
    }
    const rec = new Recorder(cdp, base);
    const t0 = Date.now();
    await page.goto(base + r.path, {
      waitUntil: "domcontentloaded",
      timeout: 240000,
    });
    let ready = true;
    try {
      await page.waitForSelector(r.ready, { timeout: 120000 });
    } catch {
      ready = false;
    }
    const readyMs = Date.now() - t0;
    // Settle: wait until no API request has been in flight for SETTLE ms.
    let quietSince = rec.inFlightApi() === 0 ? Date.now() : null;
    const settleDeadline = Date.now() + 60000;
    while (Date.now() < settleDeadline) {
      if (rec.inFlightApi() === 0) {
        if (quietSince === null) quietSince = Date.now();
        if (Date.now() - quietSince >= SETTLE) break;
      } else {
        quietSince = null;
      }
      await sleep(100);
    }
    const settledMs = Date.now() - t0;
    const s = rec.summary();
    const metrics = {};
    try {
      const { metrics: m } = await cdp.send("Performance.getMetrics");
      for (const x of m) {
        if (
          ["JSHeapUsedSize", "TaskDuration", "ScriptDuration", "Nodes"].includes(
            x.name,
          )
        )
          metrics[x.name] = +x.value.toFixed(2);
      }
    } catch {}
    routeRuns.push({
      run,
      ready,
      readyMs,
      settledMs,
      ...s,
      jsHeapMB: metrics.JSHeapUsedSize
        ? MB(metrics.JSHeapUsedSize)
        : null,
      taskSec: metrics.TaskDuration ?? null,
      scriptSec: metrics.ScriptDuration ?? null,
      nodes: metrics.Nodes ?? null,
    });
    await context.close();
  }
  const med = {
    route: r.path,
    ready: routeRuns.every((x) => x.ready),
    readyMs: median(routeRuns.map((x) => x.readyMs)),
    settledMs: median(routeRuns.map((x) => x.settledMs)),
    totalRequests: median(routeRuns.map((x) => x.totalRequests)),
    apiRequests: median(routeRuns.map((x) => x.apiRequests)),
    apiBytesMB: median(routeRuns.map((x) => x.apiBytes)),
    nonApiBytesMB: median(routeRuns.map((x) => x.nonApiBytesMB)),
    totalMB: median(routeRuns.map((x) => x.totalMB)),
    jsHeapMB: median(routeRuns.map((x) => x.jsHeapMB ?? 0)),
    taskSec: median(routeRuns.map((x) => x.taskSec ?? 0)),
    scriptSec: median(routeRuns.map((x) => x.scriptSec ?? 0)),
    byUrl: routeRuns[0].byUrl,
    runs: routeRuns,
  };
  // API bytes median can be floats (MB) - keep raw bytes median too
  med.apiBytes = median(routeRuns.map((x) => x.apiBytes));
  results.routes.push(med);
  console.log(
    `\n### ${label} ${r.path} ready=${med.ready} readyMs=${med.readyMs} settledMs=${med.settledMs} apiReqs=${med.apiRequests} apiBytes=${MB(med.apiBytes)}MB totalMB=${med.totalMB} heap=${med.jsHeapMB}MB task=${med.taskSec}s script=${med.scriptSec}s`,
  );
  for (const [k, v] of Object.entries(med.byUrl).sort(
    (a, b) => b[1].bytes - a[1].bytes,
  )) {
    console.log(
      `    ${k.slice(0, 80).padEnd(80)} n=${v.n} bytes=${MB(v.bytes)}MB maxMs=${v.maxMs} status=${v.status}`,
    );
  }
}

await browser.close();
fs.mkdirSync(path.join(__dirname, "results"), { recursive: true });
const out = path.join(__dirname, "results", `${label}.json`);
fs.writeFileSync(out, JSON.stringify(results, null, 2));
console.log("\nwrote", out);
