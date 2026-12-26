// 10WH tag-editor benchmark: opens an entity directly and from the Notes grid
// while recording every network request (bytes, count, latency) via CDP.
//
// Usage:
//   node bench-10wh/bench.mjs --base http://localhost:3987 --label before-large \
//     --entity <id> --title "Note 1 amet ipsum" [--flows direct,notes] \
//     [--out bench-10wh/results/before-large.json]
//
// Requires a running server for the worktree/env being measured.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  args[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
}
const BASE = args.base || "http://localhost:3987";
const LABEL = args.label || "run";
const ENTITY = args.entity;
const TITLE = args.title || "";
const FLOWS = (args.flows || "direct,notes").split(",").filter(Boolean);
const OUT =
  args.out || path.join(__dirname, "results", `${LABEL}.json`);
if (!ENTITY) {
  console.error("--entity <id> required");
  process.exit(1);
}

function summarize(reqs) {
  const api = reqs.filter((r) => r.url.includes("/api/"));
  const byPath = {};
  for (const r of reqs) {
    let key;
    try {
      const u = new URL(r.url);
      key = u.pathname + (u.search || "");
    } catch {
      key = r.url;
    }
    const entry = (byPath[key] ||= {
      count: 0,
      bodyBytes: 0,
      wireBytes: 0,
      maxMs: 0,
      sumMs: 0,
      statuses: [],
    });
    entry.count++;
    entry.bodyBytes += r.bodyBytes || 0;
    entry.wireBytes += r.wireBytes || 0;
    entry.maxMs = Math.max(entry.maxMs, r.ms || 0);
    entry.sumMs += r.ms || 0;
    entry.statuses.push(r.status);
  }
  const bytes = (arr) => arr.reduce((a, r) => a + (r.bodyBytes || 0), 0);
  const apiBytes = bytes(api);
  const totalBytes = bytes(reqs);
  return {
    requests: reqs.length,
    pending: reqs.filter((r) => r.state === "pending").length,
    totalBodyBytes: totalBytes,
    totalWireBytes: reqs.reduce((a, r) => a + (r.wireBytes || 0), 0),
    apiRequests: api.length,
    apiBodyBytes: apiBytes,
    apiWireBytes: api.reduce((a, r) => a + (r.wireBytes || 0), 0),
    byPath,
    api: api.map((r) => ({
      url: r.url.replace(BASE, ""),
      status: r.status,
      ms: +(r.ms || 0).toFixed(1),
      bodyBytes: r.bodyBytes,
      wireBytes: r.wireBytes,
      startMs: r.startMs,
    })),
  };
}

async function openPage(browser) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");
  const reqs = [];
  const byId = new Map();
  const t0 = Date.now();
  cdp.on("Network.requestWillBeSent", (e) => {
    const url = e.request.url;
    if (!url.startsWith("http")) return;
    const rec = {
      requestId: e.requestId,
      url,
      method: e.request.method,
      startMs: Date.now() - t0,
      startedAt: e.timestamp,
      state: "pending",
      status: null,
      bodyBytes: null,
      wireBytes: 0,
      ms: null,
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
    r.mimeType = e.response.mimeType;
  });
  cdp.on("Network.loadingFinished", (e) => {
    const r = byId.get(e.requestId);
    if (!r) return;
    r.state = "done";
    r.finishedAt = e.timestamp;
    r.ms = (e.timestamp - r.startedAt) * 1000;
    r.wireBytes = e.encodedDataLength || 0;
    if (r.bodyBytes == null) r.bodyBytes = r.wireBytes;
  });
  cdp.on("Network.loadingFailed", (e) => {
    const r = byId.get(e.requestId);
    if (!r) return;
    r.state = "failed";
    r.error = e.errorText;
    r.ms = (e.timestamp - r.startedAt) * 1000;
  });
  return { ctx, page, reqs, t0 };
}

async function waitQuiet(reqs, { quietMs = 1200, maxMs = 120000 } = {}) {
  const start = Date.now();
  let lastActivity = Date.now();
  let lastCount = reqs.length;
  let lastDone = reqs.filter((r) => r.state !== "pending").length;
  while (Date.now() - start < maxMs) {
    await new Promise((r) => setTimeout(r, 100));
    const pending = reqs.filter((r) => r.state === "pending").length;
    const done = reqs.length - pending;
    if (reqs.length !== lastCount || done !== lastDone) {
      lastActivity = Date.now();
      lastCount = reqs.length;
      lastDone = done;
    }
    if (pending === 0 && Date.now() - lastActivity >= quietMs) return;
  }
}

const browser = await chromium.launch();
const out = {
  label: LABEL,
  base: BASE,
  entity: ENTITY,
  title: TITLE,
  when: new Date().toISOString(),
  flows: {},
};

for (const flow of FLOWS) {
  if (flow === "direct") {
    const { ctx, page, reqs, t0 } = await openPage(browser);
    const navStart = Date.now();
    await page.goto(`${BASE}/entity/${ENTITY}`, {
      waitUntil: "domcontentloaded",
      timeout: 180000,
    });
    await page.locator(".tag-editor").waitFor({ state: "visible", timeout: 180000 });
    await page.locator(".ProseMirror").waitFor({ state: "visible", timeout: 180000 });
    const renderedMs = Date.now() - navStart;
    await waitQuiet(reqs);
    await page.waitForTimeout(800);
    await waitQuiet(reqs, { quietMs: 600, maxMs: 5000 });
    const summary = summarize(reqs);
    const suggestions = await page.evaluate(async () => {
      const input = document.querySelector(".tag-input");
      if (!input) return null;
      input.focus();
      await new Promise((r) => setTimeout(r, 300));
      return [...document.querySelectorAll(".tag-suggest-item")].map((b) =>
        b.textContent.trim(),
      );
    });
    out.flows.direct = {
      renderedMs,
      totalMs: Date.now() - t0,
      suggestions,
      ...summary,
    };
    await ctx.close();
  }

  if (flow === "notes") {
    const { ctx, page, reqs, t0 } = await openPage(browser);
    await page.goto(`${BASE}/notes`, {
      waitUntil: "domcontentloaded",
      timeout: 180000,
    });
    const card = page.locator(".note-card-title", { hasText: TITLE }).first();
    await card.waitFor({ state: "visible", timeout: 180000 });
    await waitQuiet(reqs);
    await page.waitForTimeout(500);
    await waitQuiet(reqs, { quietMs: 600, maxMs: 5000 });
    const pageLoadSummary = summarize(reqs);
    const clickIndex = reqs.length;
    const clickAt = Date.now();
    await card.click();
    await page
      .locator(".entity-detail-title", { hasText: TITLE })
      .first()
      .waitFor({ state: "visible", timeout: 180000 });
    await page.locator(".tag-editor").waitFor({ state: "visible", timeout: 180000 });
    const openedMs = Date.now() - clickAt;
    await waitQuiet(reqs);
    await page.waitForTimeout(800);
    await waitQuiet(reqs, { quietMs: 600, maxMs: 5000 });
    const deltaReqs = reqs.slice(clickIndex);
    const suggestions = await page.evaluate(async () => {
      const input = document.querySelector(".tag-input");
      if (!input) return null;
      input.focus();
      await new Promise((r) => setTimeout(r, 300));
      return [...document.querySelectorAll(".tag-suggest-item")].map((b) =>
        b.textContent.trim(),
      );
    });
    out.flows.notes = {
      openedMs,
      totalMs: Date.now() - t0,
      pageLoad: pageLoadSummary,
      openDelta: summarize(deltaReqs),
      wholeOpen: summarize(reqs),
      suggestions,
    };
    await ctx.close();
  }
}

await browser.close();
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
const printFlow = (name, f) => {
  console.log(
    `\n== ${LABEL} / ${name}: requests=${f.requests} api=${f.apiRequests} totalBody=${(
      f.totalBodyBytes / 1024
    ).toFixed(1)}KB apiBody=${(f.apiBodyBytes / 1024).toFixed(1)}KB`,
  );
  for (const [p, v] of Object.entries(f.byPath)) {
    if (!p.includes("/api/")) continue;
    console.log(
      `   ${p} x${v.count} body=${(v.bodyBytes / 1024).toFixed(1)}KB wire=${(
        v.wireBytes / 1024
      ).toFixed(1)}KB ms(max)=${v.maxMs.toFixed(0)} status=${v.statuses.join(",")}`,
    );
  }
};
if (out.flows.direct) printFlow("direct", out.flows.direct);
if (out.flows.notes) {
  console.log(
    `\n== ${LABEL} / notes page load: requests=${out.flows.notes.pageLoad.requests} apiBody=${(
      out.flows.notes.pageLoad.apiBodyBytes / 1024
    ).toFixed(1)}KB`,
  );
  printFlow("notes open-delta", out.flows.notes.openDelta);
  printFlow("notes whole-open", out.flows.notes.wholeOpen);
}
console.log(`\nwrote ${OUT}`);
