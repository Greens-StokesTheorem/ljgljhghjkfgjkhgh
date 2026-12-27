// Browser performance / caching benchmark for the compression + caching fix.
// Usage: node bench-10wh/bench-browser.mjs <baseUrl> <label> <large|bignote> [scenariosCsv]
// Scenarios: cold,warm-nosw,warm-sw,offline,slow3g,api (default: all)
import { chromium } from "/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.argv[2] || "http://localhost:3966";
const LABEL = process.argv[3] || "fixed-large";
const KIND = process.argv[4] || "large";
const WANTED = (process.argv[5] || "cold,warm-nosw,warm-sw,offline,slow3g,api").split(",");
const HOST = new URL(BASE).hostname;
const CAP_MS = Number(process.env.CAP_MS || 75000);
const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "results");
fs.mkdirSync(OUT_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Keep non-local hosts (Google Fonts) off the network without using
// context.route(), which would disable Chromium's HTTP cache and mask the
// caching behaviour we are measuring.
const EXTERNAL_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];

// CDP network recorder: per-request status, wire bytes (encodedDataLength),
// cache / service-worker provenance, plus failures.
async function attachNet(cdp) {
  const reqs = new Map();
  let order = 0;
  cdp.on("Network.requestWillBeSent", (e) => {
    if (!/^https?:/.test(e.request.url)) return;
    reqs.set(e.requestId, {
      id: e.requestId,
      seq: order++,
      url: e.request.url,
      path: (() => {
        try {
          const u = new URL(e.request.url);
          return u.pathname + u.search;
        } catch {
          return e.request.url;
        }
      })(),
      method: e.request.method,
      status: null,
      mime: "",
      ce: "",
      cc: "",
      wire: 0,
      fromDiskCache: false,
      fromServiceWorker: false,
      servedFromCache: false,
      failed: null,
      done: false,
    });
  });
  cdp.on("Network.requestServedFromCache", (e) => {
    const r = reqs.get(e.requestId);
    if (r) r.servedFromCache = true;
  });
  cdp.on("Network.responseReceived", (e) => {
    const r = reqs.get(e.requestId);
    if (!r) return;
    const resp = e.response;
    r.status = resp.status;
    r.mime = resp.mimeType;
    const h = resp.headers || {};
    r.ce = h["content-encoding"] || h["Content-Encoding"] || "";
    r.cc = h["cache-control"] || h["Cache-Control"] || "";
    r.fromDiskCache = !!resp.fromDiskCache;
    r.fromServiceWorker = !!resp.fromServiceWorker;
  });
  cdp.on("Network.loadingFinished", (e) => {
    const r = reqs.get(e.requestId);
    if (r) {
      r.wire = e.encodedDataLength || 0;
      r.done = true;
    }
  });
  cdp.on("Network.loadingFailed", (e) => {
    const r = reqs.get(e.requestId);
    if (r) {
      r.failed = e.errorText || "failed";
      r.done = true;
    }
  });
  return {
    reqs,
    reset() {
      reqs.clear();
      order = 0;
    },
    list() {
      return [...reqs.values()].sort((a, b) => a.seq - b.seq);
    },
  };
}

function summarize(reqs, base) {
  const out = {
    total: reqs.length,
    done: reqs.filter((r) => r.done && !r.failed).length,
    failed: reqs.filter((r) => r.failed).length,
    failedUrls: reqs.filter((r) => r.failed).map((r) => `${r.path} → ${r.failed}`),
    wireBytes: reqs.reduce((a, r) => a + r.wire, 0),
    byKind: {},
    serverHits: reqs.filter(
      (r) =>
        r.status != null &&
        !r.fromDiskCache &&
        !r.fromServiceWorker &&
        !r.servedFromCache &&
        /^http/.test(r.url),
    ).length,
    notModified: reqs.filter((r) => r.status === 304).length,
    diskCache: reqs.filter((r) => r.fromDiskCache || r.servedFromCache).length,
    serviceWorker: reqs.filter((r) => r.fromServiceWorker).length,
    swServedAssets: reqs.filter((r) => r.fromServiceWorker && r.path.startsWith("/assets/")).length,
    assetRequests: reqs.filter((r) => r.path.startsWith("/assets/")).length,
    assetWireBytes: reqs.filter((r) => r.path.startsWith("/assets/")).reduce((a, r) => a + r.wire, 0),
    apiWireBytes: reqs.filter((r) => r.path.startsWith("/api/")).reduce((a, r) => a + r.wire, 0),
    apiRequests: reqs.filter((r) => r.path.startsWith("/api/")).length,
  };
  const kinds = {
    html: (r) => r.path === "/" || /\.html/.test(r.path),
    js: (r) => /\.js(\?|$)/.test(r.path),
    css: (r) => /\.css(\?|$)/.test(r.path),
    api: (r) => r.path.startsWith("/api/"),
    sw: (r) => r.path === "/sw.js" || r.path === "/manifest.webmanifest",
  };
  for (const [k, fn] of Object.entries(kinds)) {
    const list = reqs.filter(fn);
    out.byKind[k] = {
      count: list.length,
      wireBytes: list.reduce((a, r) => a + r.wire, 0),
    };
  }
  return out;
}

async function waitForApp(page, capMs) {
  const t0 = Date.now();
  try {
    await page.waitForFunction(
      () => {
        const main = document.querySelector("main");
        const txt = main ? main.innerText : "";
        return (
          document.getElementById("root")?.children.length > 0 &&
          txt &&
          !/Loading/i.test(txt) &&
          txt.trim().length > 20
        );
      },
      null,
      { timeout: capMs, polling: 100 },
    );
    return { rendered: true, contentMs: Date.now() - t0 };
  } catch (e) {
    const body = await page
      .evaluate(() =>
        (document.querySelector("main")?.innerText || document.body.innerText || "").slice(0, 120),
      )
      .catch((err) => `eval-error: ${err.message.split("\n")[0]}`);
    if (process.env.DEBUG_WAIT) console.log("waitForApp timeout:", e.message.split("\n")[0], JSON.stringify(body));
    return { rendered: false, contentMs: null, bodyText: String(body).replace(/\s+/g, " ") };
  }
}

async function paints(page) {
  return page
    .evaluate(() => {
      const out = {};
      for (const e of performance.getEntriesByType("paint")) out[e.name] = Math.round(e.startTime);
      const nav = performance.getEntriesByType("navigation")[0];
      if (nav) {
        out.domContentLoadedMs = Math.round(nav.domContentLoadedEventEnd);
        out.loadMs = Math.round(nav.loadEventEnd);
        out.responseStartMs = Math.round(nav.responseStart);
        out.responseEndMs = Math.round(nav.responseEnd);
      }
      return out;
    })
    .catch((e) => ({ error: e.message.split("\n")[0] }));
}

async function newCtx(browser, { serviceWorkers, cacheDisabled, net }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs", {
    urls: EXTERNAL_HOSTS.flatMap((h) => [`*://${h}/*`, `*://*.${h}/*`]),
  });
  if (cacheDisabled) await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  if (net) {
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: net.latency,
      downloadThroughput: net.downloadThroughput,
      uploadThroughput: net.uploadThroughput,
    });
  }
  const rec = await attachNet(cdp);
  return { context, page, cdp, rec };
}

async function scenarioCold(browser) {
  // Fresh browser + HTTP cache disabled + no SW so the transfer counts the
  // exact first-load wire bytes (SW install precache runs after load and is
  // reported separately in warm-sw/offline).
  const { context, page, rec } = await newCtx(browser, {
    serviceWorkers: "block",
    cacheDisabled: true,
  });
  const t0 = Date.now();
  await page.goto(BASE + "/", { waitUntil: "load", timeout: CAP_MS });
  const loadMs = Date.now() - t0;
  const app = await waitForApp(page, CAP_MS);
  const p = await paints(page);
  // QuickNote mounts after 1.2s and pulls in the editor chunk; wait long
  // enough that the full first-load waterfall is included on both builds.
  await sleep(3000);
  const reqs = rec.list();
  const out = {
    loadMs,
    ...app,
    paints: p,
    network: summarize(reqs, BASE),
    requests: reqs.map((r) => ({
      path: r.path,
      status: r.status,
      wire: r.wire,
      ce: r.ce,
      cc: r.cc,
      mime: r.mime,
    })),
  };
  await context.close();
  return out;
}

async function scenarioWarmNoSw(browser) {
  const { context, page, rec, cdp } = await newCtx(browser, { serviceWorkers: "block" });
  await page.goto(BASE + "/", { waitUntil: "load", timeout: CAP_MS });
  const first = await waitForApp(page, CAP_MS);
  await sleep(1000);
  // Re-enable HTTP cache explicitly and reload.
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
  rec.reset();
  const t0 = Date.now();
  await page.goto(BASE + "/", { waitUntil: "load", timeout: CAP_MS });
  const loadMs = Date.now() - t0;
  const app = await waitForApp(page, CAP_MS);
  const p = await paints(page);
  await sleep(800);
  const reqs = rec.list();
  const out = {
    firstContentMs: first.contentMs,
    loadMs,
    ...app,
    paints: p,
    network: summarize(reqs, BASE),
    requests: reqs.map((r) => ({
      path: r.path,
      status: r.status,
      wire: r.wire,
      ce: r.ce,
      cc: r.cc,
      fromDiskCache: r.fromDiskCache,
      servedFromCache: r.servedFromCache,
      fromServiceWorker: r.fromServiceWorker,
    })),
  };
  await context.close();
  return out;
}

async function scenarioWarmSw(browser) {
  const { context, page, rec } = await newCtx(browser, {});
  await page.goto(BASE + "/", { waitUntil: "load", timeout: CAP_MS });
  const first = await waitForApp(page, CAP_MS);
  // Wait for the service worker to install, activate and claim this page.
  const sw = await page.evaluate(async () => {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((r) => setTimeout(() => r(null), 10000)),
    ]);
    for (let i = 0; i < 100 && !navigator.serviceWorker.controller; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    return { active: !!reg?.active, controller: !!navigator.serviceWorker.controller };
  });
  await sleep(1500); // let install precache finish
  const cacheDump = await page.evaluate(async () => {
    const out = {};
    for (const k of await caches.keys()) {
      const c = await caches.open(k);
      out[k] = (await c.keys()).map((r) => new URL(r.url).pathname).sort();
    }
    return out;
  });
  rec.reset();
  const t0 = Date.now();
  await page.reload({ waitUntil: "load", timeout: CAP_MS });
  const loadMs = Date.now() - t0;
  const app = await waitForApp(page, CAP_MS);
  const p = await paints(page);
  await sleep(800);
  const reqs = rec.list();
  const out = {
    firstContentMs: first.contentMs,
    sw,
    caches: cacheDump,
    loadMs,
    ...app,
    paints: p,
    network: summarize(reqs, BASE),
    requests: reqs.map((r) => ({
      path: r.path,
      status: r.status,
      wire: r.wire,
      ce: r.ce,
      cc: r.cc,
      fromDiskCache: r.fromDiskCache,
      servedFromCache: r.servedFromCache,
      fromServiceWorker: r.fromServiceWorker,
    })),
  };
  await context.close();
  return out;
}

async function scenarioOffline(browser) {
  const { context, page, rec } = await newCtx(browser, {});
  await page.goto(BASE + "/", { waitUntil: "load", timeout: CAP_MS });
  const first = await waitForApp(page, CAP_MS);
  const sw = await page.evaluate(async () => {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((r) => setTimeout(() => r(null), 10000)),
    ]);
    for (let i = 0; i < 100 && !navigator.serviceWorker.controller; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    return { active: !!reg?.active, controller: !!navigator.serviceWorker.controller };
  });
  await sleep(1500);
  rec.reset();
  await context.setOffline(true);
  const t0 = Date.now();
  let navError = "";
  try {
    await page.reload({ waitUntil: "load", timeout: 20000 });
  } catch (e) {
    navError = e.message.split("\n")[0];
  }
  await sleep(2500);
  const state = await page
    .evaluate(() => ({
      rootChildren: document.getElementById("root")?.children.length ?? -1,
      rootHtmlLen: document.getElementById("root")?.innerHTML.length ?? 0,
      bodyText: (document.body.innerText || "").slice(0, 200).replace(/\s+/g, " "),
      scripts: [...document.scripts].map((s) => s.src.replace(location.origin, "")),
      stylesheets: [...document.querySelectorAll('link[rel="stylesheet"]')].length,
    }))
    .catch((e) => ({ error: e.message }));
  const reqs = rec.list();
  const out = {
    firstContentMs: first.contentMs,
    sw,
    offlineMs: Date.now() - t0,
    navError,
    state,
    offlineRequests: reqs.map((r) => ({
      path: r.path,
      status: r.status,
      wire: r.wire,
      failed: r.failed,
      fromServiceWorker: r.fromServiceWorker,
    })),
    failedAssets: reqs.filter((r) => r.failed && r.path.startsWith("/assets/")).length,
    failedApi: reqs.filter((r) => r.failed && r.path.startsWith("/api/")).length,
  };
  await context.setOffline(false);
  await context.close();
  return out;
}

async function scenarioSlow3g(browser) {
  const net = {
    latency: 150,
    downloadThroughput: (200 * 1024) / 8,
    uploadThroughput: (100 * 1024) / 8,
  };
  const { context, page, rec } = await newCtx(browser, { serviceWorkers: "block", net });
  const t0 = Date.now();
  let navErr = "";
  let loaded = false;
  try {
    await page.goto(BASE + "/", { waitUntil: "load", timeout: CAP_MS });
    loaded = true;
  } catch (e) {
    navErr = e.message.split("\n")[0];
  }
  const loadMs = Date.now() - t0;
  const remaining = Math.max(1000, CAP_MS - (Date.now() - t0));
  const app = await waitForApp(page, remaining);
  const p = await paints(page);
  const reqs = rec.list();
  const fcp = p["first-contentful-paint"] ?? null;
  const out = {
    capMs: CAP_MS,
    loaded,
    navErr,
    loadMs,
    fcpMs: fcp,
    ...app,
    paints: p,
    network: summarize(reqs, BASE),
    api: reqs
      .filter((r) => r.path.startsWith("/api/"))
      .map((r) => ({ path: r.path, status: r.status, wireKB: +(r.wire / 1024).toFixed(1), done: r.done })),
  };
  await context.close();
  return out;
}

async function scenarioApi(browser) {
  // Use the real browser network stack: gzip/br request+response decoding,
  // create → read → update → list → permanent delete (cleanup in finally).
  const { context, page } = await newCtx(browser, { serviceWorkers: "block" });
  await page.goto(BASE + "/", { waitUntil: "load", timeout: CAP_MS });
  await waitForApp(page, CAP_MS);
  const stamp = Date.now();
  const result = await page.evaluate(async (stamp) => {
    const out = { steps: [] };
    const j = async (method, url, body) => {
      const res = await fetch(url, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = text.slice(0, 80);
      }
      out.steps.push({ method, url, status: res.status, bytes: text.length });
      return { res, data, text };
    };
    let id = null;
    try {
      const created = await j("POST", "/api/entities", {
        type: "note",
        title: `10wh-compress-${stamp}`,
        content: JSON.stringify({
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "compress me ".repeat(400) }] },
          ],
        }),
      });
      id = created.data?.id;
      out.created = { status: created.res.status, id, ok: !!id };
      const got = await j("GET", `/api/entities/${id}`);
      out.read = {
        status: got.res.status,
        title: got.data?.title,
        contentLen: got.data?.content?.length,
        ok: got.data?.title === `10wh-compress-${stamp}`,
      };
      const upd = await j("PUT", `/api/entities/${id}`, {
        title: `10wh-compress-${stamp}-edited`,
        content: JSON.stringify({
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "edited body ".repeat(400) }] },
          ],
        }),
      });
      out.update = { status: upd.res.status, ok: upd.res.ok };
      const reread = await j("GET", `/api/entities/${id}`);
      out.reread = {
        title: reread.data?.title,
        ok: reread.data?.title === `10wh-compress-${stamp}-edited`,
      };
      const list = await j("GET", "/api/entities?q=10wh-compress");
      out.search = {
        count: Array.isArray(list.data) ? list.data.length : null,
        found: Array.isArray(list.data) && list.data.some((e) => e.id === id),
      };
    } finally {
      if (id) {
        const del = await fetch(`/api/entities/${id}/permanent`, { method: "DELETE" });
        out.cleanup = { status: del.status, id };
        const check = await fetch(`/api/entities/${id}`);
        out.cleanup.goneStatus = check.status;
      }
    }
    return out;
  }, stamp);
  await context.close();
  return result;
}

const RUNNERS = {
  cold: scenarioCold,
  "warm-nosw": scenarioWarmNoSw,
  "warm-sw": scenarioWarmSw,
  offline: scenarioOffline,
  slow3g: scenarioSlow3g,
  api: scenarioApi,
};

const browser = await chromium.launch();
const file = path.join(OUT_DIR, `browser-${LABEL}.json`);
const results = { label: LABEL, base: BASE, kind: KIND, scenarios: {} };
if (fs.existsSync(file)) {
  try {
    const prev = JSON.parse(fs.readFileSync(file, "utf8"));
    if (prev.base === BASE && prev.kind === KIND) Object.assign(results.scenarios, prev.scenarios);
  } catch {}
}
for (const name of WANTED) {
  const fn = RUNNERS[name];
  if (!fn) continue;
  const t = Date.now();
  try {
    const r = await fn(browser);
    results.scenarios[name] = r;
    const dur = ((Date.now() - t) / 1000).toFixed(1);
    if (name === "cold") {
      console.log(
        `[cold] fcp=${r.paints["first-contentful-paint"]}ms load=${r.loadMs}ms content=${r.contentMs}ms rendered=${r.rendered} reqs=${r.network.total} wire=${(r.network.wireBytes / 1024).toFixed(1)}KB js=${(r.network.byKind.js.wireBytes / 1024).toFixed(1)}KB css=${(r.network.byKind.css.wireBytes / 1024).toFixed(1)}KB html=${(r.network.byKind.html.wireBytes / 1024).toFixed(1)}KB api=${(r.network.byKind.api.wireBytes / 1024).toFixed(1)}KB`,
      );
    } else if (name === "warm-nosw") {
      console.log(
        `[warm-nosw] fcp=${r.paints["first-contentful-paint"]}ms load=${r.loadMs}ms content=${r.contentMs}ms reqs=${r.network.total} wire=${(r.network.wireBytes / 1024).toFixed(1)}KB assetWire=${(r.network.assetWireBytes / 1024).toFixed(1)}KB diskCache=${r.network.diskCache} notModified=${r.network.notModified} serverHits=${r.network.serverHits}`,
      );
    } else if (name === "warm-sw") {
      console.log(
        `[warm-sw] fcp=${r.paints["first-contentful-paint"]}ms content=${r.contentMs}ms reqs=${r.network.total} wire=${(r.network.wireBytes / 1024).toFixed(1)}KB assetWire=${(r.network.assetWireBytes / 1024).toFixed(1)}KB apiWire=${(r.network.apiWireBytes / 1024).toFixed(1)}KB swServed=${r.network.serviceWorker} swAssets=${r.network.swServedAssets}/${r.network.assetRequests} diskCache=${r.network.diskCache} serverHits=${r.network.serverHits} caches=${JSON.stringify(Object.fromEntries(Object.entries(r.caches).map(([k, v]) => [k, v.length])))}`,
      );
    } else if (name === "offline") {
      console.log(
        `[offline] sw=${JSON.stringify(r.sw)} rootChildren=${r.state.rootChildren} body="${(r.state.bodyText || "").slice(0, 70)}" failedAssets=${r.failedAssets} failedApi=${r.failedApi} navError=${r.navError || "-"}`,
      );
    } else if (name === "slow3g") {
      console.log(
        `[slow3g] loaded=${r.loaded} loadMs=${r.loadMs} fcpMs=${r.fcpMs} contentMs=${r.contentMs} rendered=${r.rendered} reqs=${r.network.total}/${r.network.done} wire=${(r.network.wireBytes / 1024).toFixed(1)}KB js=${(r.network.byKind.js.wireBytes / 1024).toFixed(1)}KB css=${(r.network.byKind.css.wireBytes / 1024).toFixed(1)}KB html=${(r.network.byKind.html.wireBytes / 1024).toFixed(1)}KB api=${(r.network.byKind.api.wireBytes / 1024).toFixed(1)}KB apiCalls=${JSON.stringify(r.api)} body="${(r.bodyText || "").slice(0, 50)}"`,
      );
    } else if (name === "api") {
      console.log(`[api] ${JSON.stringify(r)}`);
    }
    void dur;
  } catch (e) {
    results.scenarios[name] = { error: String(e && e.stack ? e.stack : e) };
    console.log(`[${name}] ERROR ${e.message}`);
  }
}
await browser.close();
fs.writeFileSync(file, JSON.stringify(results, null, 2));
console.log("wrote", file);
