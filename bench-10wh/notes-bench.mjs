// 10WH notes-render benchmark. Reproducible before/after script.
// usage: node bench-10wh/notes-bench.mjs --port 3977 --label after --cpu 1 --out bench-10wh/results.jsonl
// Measures: /notes load, search typing 7+ chars input latency (js/paint), sort toggle,
// scroll 2s frames, view switches (grid/list/gallery) + crash check, categorized-note views.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  if (i === -1) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
const port = arg('port', '3977');
const out = arg('out', 'bench-10wh/results.jsonl');
const label = arg('label', 'run');
const cpuRate = Number(arg('cpu', 1));

const INSTRUMENT = `(() => {
  const B = { longtasks: [], fcp: 0, cls: 0, inflight: 0, fetchCount: 0, lastActivity: performance.now(), errors: [] };
  window.__bench = B;
  const touch = () => { B.lastActivity = performance.now(); };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { B.longtasks.push({ start: e.startTime, dur: e.duration }); touch(); } }).observe({ type: 'longtask', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') B.fcp = e.startTime; }).observe({ type: 'paint', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) B.cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch {}
  const origFetch = window.fetch;
  window.fetch = function (...a) { B.inflight++; B.fetchCount++; touch(); let p; try { p = origFetch.apply(this, a); } catch (e) { B.inflight--; touch(); throw e; } return p.finally(() => { B.inflight--; touch(); }); };
  window.addEventListener('error', (e) => { B.errors.push(String(e.message || e.error || 'error')); });
  window.addEventListener('unhandledrejection', (e) => { B.errors.push('rejection: ' + String(e.reason)); });
})();`;

const INPUT_TRACK = `
window.__lat = [];
window.addEventListener('keydown', function (e) {
  const t = e.target;
  if (!t || !t.tagName || !['INPUT','TEXTAREA'].includes(t.tagName)) return;
  const t0 = performance.now();
  const lt0 = window.__bench.longtasks.length;
  setTimeout(function () {
    const jsMs = performance.now() - t0;
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      window.__lat.push({ key: e.key, jsMs: +jsMs.toFixed(1), paintMs: +(performance.now() - t0).toFixed(1), lts: window.__bench.longtasks.slice(lt0).map(function (x) { return Math.round(x.dur); }) });
    }); });
  }, 0);
}, true);
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(path.dirname(out), { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const records = [];
function save(name, data) {
  const rec = { label, port: String(port), cpuRate, name, ...data };
  records.push(rec);
  fs.appendFileSync(out, JSON.stringify(rec) + '\n');
  console.log(`[${label} cpu${cpuRate}] ${name}: ${JSON.stringify(data)}`);
}

async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript({ content: INSTRUMENT + INPUT_TRACK });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 200)));
  const cdp = await context.newCDPSession(page);
  if (cpuRate > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
  await cdp.send('Network.enable');
  const net = { bytes: 0, reqs: new Map() };
  cdp.on('Network.requestWillBeSent', (e) => net.reqs.set(e.requestId, { url: e.request.url, bytes: 0 }));
  cdp.on('Network.loadingFinished', (e) => {
    net.bytes += e.encodedDataLength || 0;
    const r = net.reqs.get(e.requestId);
    if (r) r.bytes = e.encodedDataLength || 0;
  });
  return { context, page, cdp, net, errors };
}

async function waitQuiet(page, quietMs = 500, maxMs = 60000) {
  const t0 = Date.now();
  let lastLt = -1, lastChange = Date.now();
  while (Date.now() - t0 < maxMs) {
    const r0 = Date.now();
    let s;
    try {
      s = await Promise.race([
        page.evaluate(() => ({ now: performance.now(), lt: window.__bench.longtasks.length, ltEnd: window.__bench.longtasks.reduce((m, x) => Math.max(m, x.start + x.dur), 0) })),
        sleep(1000),
      ]);
    } catch { s = null; }
    const rt = Date.now() - r0;
    if (s) {
      if (s.lt !== lastLt) { lastLt = s.lt; lastChange = Date.now(); }
      if (Date.now() - lastChange >= quietMs && rt < 250 && s.now >= s.ltEnd) return { waitedMs: Date.now() - t0 };
    }
    await sleep(80);
  }
  return { waitedMs: Date.now() - t0, timedOut: true };
}

async function waitSettled(page, { quietMs = 800, minMs = 400, maxMs = 120000 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < maxMs) {
    const snap = await Promise.race([
      page.evaluate(() => {
        const B = window.__bench;
        return { now: performance.now(), lastActivity: B.lastActivity, inflight: B.inflight, fetchCount: B.fetchCount, ltEnd: B.longtasks.reduce((m, x) => Math.max(m, x.start + x.dur), 0) };
      }),
      sleep(1000),
    ]);
    if (snap) {
      last = snap;
      const ref = Math.max(snap.lastActivity, snap.ltEnd);
      if (snap.inflight === 0 && snap.now - ref >= quietMs && snap.now >= minMs && snap.fetchCount > 0) return { settled: true, waitedMs: Date.now() - t0 };
    }
    await sleep(120);
  }
  return { settled: false, waitedMs: Date.now() - t0, snap: last };
}

async function loadAndSettle(page, p) {
  const t0 = Date.now();
  await page.goto(`http://localhost:${port}${p}`, { waitUntil: 'commit', timeout: 30000 });
  const s = await waitSettled(page, { maxMs: 120000, quietMs: 800 });
  return { wallMs: Date.now() - t0, settled: s.settled };
}

async function measureAction(page, action, opts = {}) {
  await waitQuiet(page, 400, 20000);
  const n = await page.evaluate(() => window.__bench.longtasks.length);
  const w0 = Date.now();
  await action();
  let waitErr = null;
  if (opts.waitFor) {
    try { await page.waitForSelector(opts.waitFor, { timeout: opts.timeout || 20000 }); } catch (e) { waitErr = String(e.message || e).slice(0, 100); }
  }
  const q = await waitQuiet(page, opts.quietMs ?? 600, 40000);
  const after = await page.evaluate(({ n }) => ({
    lts: window.__bench.longtasks.slice(n).map((x) => Math.round(x.dur)),
    domNodes: document.querySelectorAll('*').length,
    crash: document.querySelector('.error-boundary') ? (document.querySelector('.error-boundary-msg')?.textContent || 'crashed') : null,
  }), { n });
  const lts = after.lts;
  return {
    wallMs: Date.now() - w0, timedOut: !!q.timedOut, waitErr,
    longtaskCount: lts.length, longtaskTotalMs: lts.reduce((a, b) => a + b, 0),
    longtaskMaxMs: Math.max(0, ...lts), longtasks: lts.slice(0, 8),
    domNodes: after.domNodes, crash: after.crash,
  };
}

async function actionOutcome(page, action, { successSel, timeout = 15000 }) {
  await waitQuiet(page, 400, 20000);
  const n = await page.evaluate(() => window.__bench.longtasks.length);
  const w0 = Date.now();
  await action();
  let outcome = 'timeout', msg = '';
  const tEnd = Date.now() + timeout;
  while (Date.now() < tEnd) {
    const s = await page.evaluate(({ successSel }) => ({ ok: !!document.querySelector(successSel), crash: document.querySelector('.error-boundary') ? (document.querySelector('.error-boundary-msg')?.textContent || 'crashed') : null }), { successSel }).catch(() => null);
    if (s?.ok) { outcome = 'ok'; break; }
    if (s?.crash) { outcome = 'crashed'; msg = s.crash; break; }
    await sleep(100);
  }
  const wallMs = Date.now() - w0;
  await waitQuiet(page, 400, 10000);
  const lts = await page.evaluate(({ n }) => window.__bench.longtasks.slice(n).map((x) => Math.round(x.dur)), { n });
  return { wallMs, outcome, crashMessage: msg, longtasks: lts, longtaskTotalMs: lts.reduce((a, b) => a + b, 0) };
}

function readLat(lat) {
  const paint = lat.map((x) => x.paintMs).filter((x) => x > 0);
  const js = lat.map((x) => x.jsMs).filter((x) => x > 0);
  const avg = (a) => (a.length ? +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(1) : 0);
  const max = (a) => (a.length ? Math.max(...a) : 0);
  return { count: lat.length, jsAvgMs: avg(js), jsMaxMs: max(js), paintAvgMs: avg(paint), paintMaxMs: max(paint), perKey: lat.map((x) => ({ key: x.key, js: x.jsMs, paint: x.paintMs, lts: x.lts })) };
}

// ---------------- run ----------------
{
  const { context, page, net, errors } = await newPage();
  const load = await loadAndSettle(page, '/notes');
  const stats = await page.evaluate(() => ({
    domNodes: document.querySelectorAll('*').length,
    heapUsedMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
    noteCards: document.querySelectorAll('.note-card').length,
    treeRows: document.querySelectorAll('.tree-row').length,
  }));
  const lts0 = await page.evaluate(() => window.__bench.longtasks.map((x) => Math.round(x.dur)));
  save('load', { ...load, ...stats, totalBytes: net.bytes, longtaskTotalMs: lts0.reduce((a, b) => a + b, 0), longtaskMaxMs: Math.max(0, ...lts0), longtasks: lts0.slice(0, 8), errors });
  await page.evaluate(() => { window.__lat = []; });
  await page.evaluate(() => localStorage.removeItem('ss-notes-view'));
  await page.reload({ waitUntil: 'commit' });
  await waitSettled(page);

  // search typing 9 keys ('lattice s')
  const nLT0 = await page.evaluate(() => { window.__lat = []; return window.__bench.longtasks.length; });
  const tw0 = Date.now();
  await page.click('.notes-primary-search input');
  await page.keyboard.type('lattice s', { delay: 120 });
  await waitQuiet(page, 800, 60000);
  const typing = readLat(await page.evaluate(() => { const l = window.__lat || []; window.__lat = []; return l; }));
  const afterTyping = await page.evaluate(({ n }) => ({ lts: window.__bench.longtasks.slice(n).map((x) => Math.round(x.dur)), cards: document.querySelectorAll('.note-card').length, countText: document.querySelector('.notes-count')?.textContent }), { n: nLT0 });
  save('search:type9', { wallMs: Date.now() - tw0, ...typing, longtasks: afterTyping.lts, longtaskTotalMs: afterTyping.lts.reduce((a, b) => a + b, 0), longtaskMaxMs: Math.max(0, ...afterTyping.lts), countText: afterTyping.countText, cards: afterTyping.cards });

  // clear search
  const clearN = await page.evaluate(() => window.__bench.longtasks.length);
  const cw0 = Date.now();
  await page.fill('.notes-primary-search input', '');
  await waitQuiet(page, 800, 60000);
  const clearLts = await page.evaluate(({ n }) => window.__bench.longtasks.slice(n).map((x) => Math.round(x.dur)), { n: clearN });
  save('search:clear', { wallMs: Date.now() - cw0, longtasks: clearLts, longtaskTotalMs: clearLts.reduce((a, b) => a + b, 0), longtaskMaxMs: Math.max(0, ...clearLts), countText: await page.evaluate(() => document.querySelector('.notes-count')?.textContent) });

  // sort direction toggle
  save('sort:dir', await measureAction(page, () => page.click('.notes-sort-dir'), { quietMs: 700 }));
  await page.evaluate(() => localStorage.removeItem('ss-notes-view'));

  // scroll grid 2s
  const scrollRes = await page.evaluate(async () => {
    const sc = document.querySelector('.main-content');
    const target = sc && sc.scrollHeight > sc.clientHeight + 50 ? sc : document.scrollingElement;
    const n0 = window.__bench.longtasks.length;
    const frames = [];
    let last = performance.now();
    const maxY = target.scrollHeight - target.clientHeight;
    const t0 = performance.now();
    await new Promise((resolve) => {
      function step() {
        const now = performance.now();
        frames.push(+(now - last).toFixed(1));
        last = now;
        const p = Math.min(1, (now - t0) / 2000);
        target.scrollTop = maxY * p;
        if (p < 1) requestAnimationFrame(step); else resolve();
      }
      requestAnimationFrame(step);
    });
    await new Promise((r) => setTimeout(r, 300));
    const lts = window.__bench.longtasks.slice(n0).map((x) => Math.round(x.dur));
    frames.shift();
    return { scroller: target === sc ? '.main-content' : 'document', scrollHeight: target.scrollHeight, frameCount: frames.length, frameAvgMs: +(frames.reduce((a, b) => a + b, 0) / frames.length).toFixed(1), frameMaxMs: Math.max(...frames), framesOver33: frames.filter((x) => x > 33).length, framesOver50: frames.filter((x) => x > 50).length, longtasks: lts, longtaskTotalMs: lts.reduce((a, b) => a + b, 0) };
  });
  save('scroll:grid-2s', scrollRes);
  await page.evaluate(() => { const sc = document.querySelector('.main-content'); (sc && sc.scrollHeight > sc.clientHeight + 50 ? sc : document.scrollingElement).scrollTop = 0; });

  // view switches (list / gallery crash on baseline when categorized notes exist)
  await loadAndSettle(page, '/notes');
  await page.waitForSelector('.note-card', { timeout: 60000 }).catch(() => {});
  save('view:list-click', await actionOutcome(page, () => page.click('button[title="List view"]'), { successSel: '.note-list-row' }));
  await page.evaluate(() => localStorage.removeItem('ss-notes-view'));
  await loadAndSettle(page, '/notes');
  await page.waitForSelector('.note-card', { timeout: 60000 }).catch(() => {});
  save('view:gallery-click', await actionOutcome(page, () => page.click('button[title="Gallery view"]'), { successSel: '.gallery-card' }));
  await page.evaluate(() => localStorage.removeItem('ss-notes-view'));
  await loadAndSettle(page, '/notes');
  await page.waitForSelector('.note-card', { timeout: 60000 }).catch(() => {});
  save('view:grid-click', await actionOutcome(page, () => page.click('button[title="Grid view"]'), { successSel: '.note-card' }));

  save('errors', { errors });
  await context.close();
}
await browser.close();
