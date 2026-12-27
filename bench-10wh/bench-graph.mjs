#!/usr/bin/env node
// Graph view before/after benchmark.
//   node bench-graph.mjs --env <envdir> --data-dir <dir> --ns 250,500,1000,2000,3000 \
//        --cpus 1,4 --payloads raw,projected --runs 3 --out results.jsonl
// For every n it swaps <data-dir>/graph-<n>.db into <envdir>/backend/workspace.db,
// boots that env's backend on --port, and drives the built app in headless Chromium
// (fresh context per run, optional CDP CPU throttle).
//
// payload=raw        : real /api/graph response (13 MB at n=3000 today)
// payload=projected  : route interception returns only {id,title,type,status,tags} nodes
//                      + edges (what the sibling graph-api projection PR serves), so
//                      layout/render wins can be read separately from payload size.
//
// Metrics: paintedMs (navigation start -> graph committed + 2 rAF), settledMs (painted ->
// main thread + network quiet), longtasks from PerformanceObserver, paint->settle, DOM
// nodes, JS heap (after gc if exposed), CDP TaskDuration/ScriptDuration, /api/graph bytes.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';

function arg(name, def) {
	const i = process.argv.indexOf('--' + name);
	if (i === -1) return def;
	const v = process.argv[i + 1];
	return v === undefined || v.startsWith('--') ? true : v;
}

const envDir = arg('env');
const port = Number(arg('port', '3968'));
const dataDir = arg('data-dir', '/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh/envs/fix-graph-layout-data/dbs');
const ns = String(arg('ns', '250,500,1000,2000,3000')).split(',').map(Number);
const cpus = String(arg('cpus', '1')).split(',').map(Number);
const payloads = String(arg('payloads', 'projected')).split(',');
const runs = Number(arg('runs', '3'));
const out = arg('out', 'bench-10wh/results.jsonl');
const maxWait = Number(arg('maxWait', '240000'));
const label = arg('label', '');

if (!envDir) {
	console.error('missing --env');
	process.exit(2);
}
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });

const INSTRUMENT = `
(() => {
  const B = window.__bench = {
    longtasks: [], errors: [], fetchCount: 0, inflight: 0,
    firstGraphAt: null, paintedAt: null, settledAt: null, quietSince: null,
    t0: performance.now(),
  };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) B.longtasks.push({ start: e.startTime, dur: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
  window.addEventListener('error', (e) => B.errors.push(String(e.message || e.error || 'error')));
  window.addEventListener('unhandledrejection', (e) => B.errors.push('rejection: ' + String(e.reason)));
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    B.inflight++; B.fetchCount++;
    let p;
    try { p = origFetch.apply(this, args); } catch (e) { B.inflight--; throw e; }
    return p.finally(() => { B.inflight--; });
  };
  const isReady = () => {
    const wrap = document.querySelector('.graph-canvas-wrap[data-graph-ready="true"]');
    if (wrap && wrap.querySelector('canvas.graph-canvas')) return true;
    return !!document.querySelector('.graph-svg g');
  };
  const readyCheck = () => {
    if (B.firstGraphAt != null) return;
    if (!isReady()) return;
    B.firstGraphAt = performance.now();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      B.paintedAt = performance.now();
      B.quietSince = B.paintedAt;
      const lastLt = () => B.longtasks.reduce((m, x) => Math.max(m, x.start + x.dur), 0);
      const timer = setInterval(() => {
        const now = performance.now();
        const active = Math.max(lastLt(), B.quietSince);
        if (now - active >= 600 && B.inflight === 0) {
          B.settledAt = now;
          clearInterval(timer);
        }
      }, 100);
    }));
  };
  const mo = new MutationObserver(() => { readyCheck(); });
  const start = () => {
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-graph-ready', 'class'] });
    readyCheck();
  };
  if (document.documentElement) start(); else document.addEventListener('DOMContentLoaded', start);
})();
`;

function sleep(ms) {
	return new Promise((r) => setTimeout(r, ms));
}

async function waitHealth(p) {
	const t0 = Date.now();
	while (Date.now() - t0 < 30000) {
		try {
			const r = await fetch(`http://localhost:${p}/api/health`);
			if (r.ok) return;
		} catch {}
		await sleep(100);
	}
	throw new Error('backend did not become healthy');
}

function startServer() {
	const child = spawn('node', ['server.js'], {
		cwd: path.join(envDir, 'backend'),
		env: { ...process.env, PORT: String(port) },
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	let log = '';
	child.stdout.on('data', (d) => (log += d));
	child.stderr.on('data', (d) => (log += d));
	child.getLog = () => log;
	return child;
}

async function stopServer(child) {
	if (!child || child.exitCode !== null) return;
	child.kill('SIGTERM');
	await Promise.race([
		new Promise((r) => child.once('exit', r)),
		sleep(3000).then(() => {
			try { child.kill('SIGKILL'); } catch {}
		}),
	]);
}

async function fetchProjected(n) {
	const r = await fetch(`http://localhost:${port}/api/graph`);
	const raw = await r.text();
	const data = JSON.parse(raw);
	const projected = JSON.stringify({
		nodes: data.nodes.map((x) => ({ id: x.id, title: x.title, type: x.type, status: x.status, tags: x.tags })),
		edges: data.edges.map((e) => ({ source_id: e.source_id, target_id: e.target_id })),
	});
	return { rawBytes: Buffer.byteLength(raw), projectedBody: projected, projectedBytes: Buffer.byteLength(projected) };
}

function diffMetrics(a, b) {
	const o = {};
	for (const k of Object.keys(b)) {
		if (typeof b[k] !== 'number') continue;
		if (/^(TaskDuration|ScriptDuration|LayoutDuration|RecalcStyleDuration|LayoutCount|RecalcStyleCount|Nodes|JSEventListeners)$/.test(k)) {
			o[k] = +(b[k] - (a[k] ?? 0)).toFixed(4);
		}
	}
	return o;
}

async function runOnce(browser, { n, cpuRate, payload, projectedBody }) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	await context.addInitScript({ content: INSTRUMENT });
	if (payload === 'projected') {
		await context.route('**/api/graph*', (route) =>
			route.fulfill({ status: 200, contentType: 'application/json', body: projectedBody }),
		);
	}
	const page = await context.newPage();
	const pageErrors = [];
	page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));
	const cdp = await context.newCDPSession(page);
	await cdp.send('Performance.enable');
	await cdp.send('Network.enable');
	if (cpuRate > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
	const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
	const m0 = await metrics();
	const wall0 = Date.now();
	await page.goto(`http://localhost:${port}/graph`, { waitUntil: 'commit', timeout: 30000 });
	let rendered = true;
	let renderErr = null;
	try {
		await page.waitForFunction(() => window.__bench && window.__bench.paintedAt != null, null, { timeout: maxWait, polling: 50 });
		await page.waitForFunction(() => window.__bench && window.__bench.settledAt != null, null, { timeout: 15000, polling: 100 }).catch(() => {});
	} catch (e) {
		rendered = false;
		renderErr = String(e.message || e).slice(0, 160);
	}
	const wallMs = Date.now() - wall0;
	const m1 = await metrics();
	const info = await page
		.evaluate(() => {
			const B = window.__bench;
			if (window.gc) { try { gc(); gc(); } catch {} }
			const lt = B.longtasks.slice().sort((a, b) => b.dur - a.dur);
			const res = performance.getEntriesByType('resource').filter((r) => r.name.includes('/api/graph'));
			const wrap = document.querySelector('.graph-canvas-wrap');
			return {
				bench: {
					firstGraphAt: B.firstGraphAt,
					paintedAt: B.paintedAt,
					settledAt: B.settledAt,
					longtasks: B.longtasks.map((x) => ({ start: x.start, dur: x.dur })),
					errors: B.errors.slice(0, 10),
				},
				longtaskCount: B.longtasks.length,
				longtaskTotalMs: +B.longtasks.reduce((s, x) => s + x.dur, 0).toFixed(1),
				longtaskMaxMs: +(lt[0]?.dur || 0).toFixed(1),
				longtaskOver50Count: B.longtasks.filter((x) => x.dur > 50).length,
				domNodes: document.querySelectorAll('*').length,
				svgGroups: document.querySelectorAll('.graph-svg g').length,
				svgLines: document.querySelectorAll('.graph-svg line').length,
				hasCanvas: !!document.querySelector('canvas.graph-canvas'),
				canvasPixels: (() => {
					const c = document.querySelector('canvas.graph-canvas');
					return c ? c.width + 'x' + c.height : null;
				})(),
				graphReady: wrap?.getAttribute('data-graph-ready') || null,
				statsText: document.querySelector('.graph-stats')?.textContent || null,
				heapUsedMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
				heapTotalMB: performance.memory ? +(performance.memory.totalJSHeapSize / 1048576).toFixed(1) : null,
				apiGraph: res.map((r) => ({ transferSize: r.transferSize, decodedBodySize: r.decodedBodySize, duration: +r.duration.toFixed(1) })),
				nav: (() => { const nav = performance.getEntriesByType('navigation')[0]; return nav ? { dcl: +nav.domContentLoadedEventEnd.toFixed(1), load: +nav.loadEventEnd.toFixed(1) } : null; })(),
			};
		})
		.catch((e) => ({ evalErr: String(e).slice(0, 200) }));
	await context.close();
	const b = info.bench || {};
	return {
		label,
		n,
		cpuRate,
		payload,
		rendered,
		renderErr,
		wallMs,
		firstGraphAt: b.firstGraphAt != null ? +b.firstGraphAt.toFixed(1) : null,
		paintedMs: b.paintedAt != null ? +b.paintedAt.toFixed(1) : null,
		settledMs: b.settledAt != null ? +b.settledAt.toFixed(1) : null,
		longtaskCount: info.longtaskCount ?? 0,
		longtaskTotalMs: info.longtaskTotalMs ?? 0,
		longtaskMaxMs: info.longtaskMaxMs ?? 0,
		longtaskOver50Count: info.longtaskOver50Count ?? 0,
		longtasks: (b.longtasks || []).map((x) => ({ start: Math.round(x.start), dur: Math.round(x.dur) })),
		domNodes: info.domNodes ?? null,
		svgGroups: info.svgGroups ?? null,
		svgLines: info.svgLines ?? null,
		hasCanvas: info.hasCanvas ?? null,
		canvasPixels: info.canvasPixels ?? null,
		graphReady: info.graphReady ?? null,
		statsText: info.statsText ?? null,
		heapUsedMB: info.heapUsedMB ?? null,
		heapTotalMB: info.heapTotalMB ?? null,
		apiGraph: info.apiGraph ?? [],
		nav: info.nav ?? null,
		cpuDiff: diffMetrics(m0, m1),
		pageErrors: [...pageErrors, ...((b.errors || []))],
		evalErr: info.evalErr,
	};
}

const browser = await chromium.launch({
	headless: true,
	args: [
		'--no-sandbox',
		'--disable-dev-shm-usage',
		'--enable-precise-memory-info',
		'--js-flags=--expose-gc',
	],
});

let server = null;
const killServer = async () => { await stopServer(server); server = null; };
process.on('SIGINT', async () => { await killServer(); process.exit(130); });
process.on('SIGTERM', async () => { await killServer(); process.exit(143); });

try {
	for (const n of ns) {
		const dbPath = path.join(dataDir, `graph-${n}.db`);
		if (!fs.existsSync(dbPath)) throw new Error('missing ' + dbPath);
		const backendDir = path.join(envDir, 'backend');
		for (const f of ['workspace.db', 'workspace.db-wal', 'workspace.db-shm']) {
			fs.rmSync(path.join(backendDir, f), { force: true });
		}
		fs.copyFileSync(dbPath, path.join(backendDir, 'workspace.db'));
		server = startServer();
		await waitHealth(port);
		const proj = payloads.includes('projected') ? await fetchProjected(n) : null;
		let rawBytes = proj?.rawBytes ?? null;
		if (!rawBytes) {
			const r = await fetch(`http://localhost:${port}/api/graph`);
			rawBytes = Buffer.byteLength(await r.text());
		}
		for (const cpuRate of cpus) {
			for (const payload of payloads) {
				for (let r = 0; r < runs; r++) {
					let rec;
					try {
						rec = await runOnce(browser, { n, cpuRate, payload, projectedBody: proj?.projectedBody });
					} catch (e) {
						rec = { label, n, cpuRate, payload, rendered: false, renderErr: String(e).slice(0, 300) };
					}
					rec.rawApiBytes = rawBytes;
					rec.projectedApiBytes = proj?.projectedBytes ?? null;
					rec.run = r;
					rec.ts = new Date().toISOString();
					fs.appendFileSync(out, JSON.stringify(rec) + '\n');
					console.log(
						`${label} n=${n} cpu=${cpuRate} ${payload} run=${r} rendered=${rec.rendered} painted=${rec.paintedMs}ms settled=${rec.settledMs}ms LTn=${rec.longtaskCount} LTtot=${rec.longtaskTotalMs}ms LTmax=${rec.longtaskMaxMs}ms dom=${rec.domNodes} heap=${rec.heapUsedMB}MB task=${rec.cpuDiff?.TaskDuration}s script=${rec.cpuDiff?.ScriptDuration}s rawBytes=${rawBytes} projBytes=${proj?.projectedBytes ?? null} g=${rec.svgGroups} lines=${rec.svgLines} canvas=${rec.hasCanvas} err=${JSON.stringify(rec.pageErrors || rec.renderErr)}`,
					);
				}
			}
		}
		await killServer();
	}
} finally {
	await killServer();
	await browser.close();
	try { fs.rmSync(path.join(envDir, 'backend', 'backups'), { recursive: true, force: true }); } catch {}
}
