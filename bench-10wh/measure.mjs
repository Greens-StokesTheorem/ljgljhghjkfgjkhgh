// 10WH Kanban bench: load / toggle / show-done / load-more on a running env.
// Usage: node measure.mjs --port 3989 --runs 3 --cpu 1 --out results/after-huge.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INSTRUMENT = path.join(__dirname, 'instrument.js');

function arg(name, def) {
	const i = process.argv.indexOf('--' + name);
	if (i === -1) return def;
	const v = process.argv[i + 1];
	return v === undefined || v.startsWith('--') ? true : v;
}
const port = Number(arg('port', 3989));
const runs = Number(arg('runs', 3));
const cpuRate = Number(arg('cpu', 1));
const out = arg('out', '');
const label = arg('label', `port${port}-cpu${cpuRate}`);
const base = `http://localhost:${port}`;

function sleep(ms) {
	return new Promise((r) => setTimeout(r, ms));
}

function trackNetwork(cdp) {
	const reqs = new Map();
	const list = [];
	cdp.on('Network.requestWillBeSent', (e) => {
		const r = { id: e.requestId, url: e.request.url, method: e.request.method, start: Date.now(), bytes: 0, status: null, done: false };
		reqs.set(e.requestId, r);
		list.push(r);
	});
	cdp.on('Network.responseReceived', (e) => {
		const r = reqs.get(e.requestId);
		if (r) r.status = e.response.status;
	});
	cdp.on('Network.dataReceived', (e) => {
		const r = reqs.get(e.requestId);
		if (r) r.bytes += e.encodedDataLength || 0;
	});
	cdp.on('Network.loadingFinished', (e) => {
		const r = reqs.get(e.requestId);
		if (r) {
			r.done = true;
			r.bytes = Math.max(r.bytes, e.encodedDataLength || 0);
			r.end = Date.now();
		}
	});
	cdp.on('Network.loadingFailed', (e) => {
		const r = reqs.get(e.requestId);
		if (r) {
			r.done = true;
			r.failed = e.errorText || 'failed';
			r.end = Date.now();
		}
	});
	return list;
}

async function waitSettled(page, { quietMs = 900, minMs = 400, maxMs = 180000 } = {}) {
	const t0 = Date.now();
	let last = null;
	while (Date.now() - t0 < maxMs) {
		const snap = await Promise.race([
			page.evaluate(() => {
				const B = window.__bench;
				if (!B) return null;
				return {
					now: performance.now(),
					lastActivity: B.lastActivity,
					inflight: B.inflight,
					fetchCount: B.fetchCount,
					lt: B.longtasks.length,
					ltEnd: B.longtasks.reduce((m, x) => Math.max(m, x.start + x.dur), 0),
				};
			}),
			new Promise((res) => setTimeout(() => res(null), Math.max(200, maxMs - (Date.now() - t0)))),
		]);
		if (snap) {
			last = snap;
			const ref = Math.max(snap.lastActivity, snap.ltEnd);
			const quiet = snap.inflight === 0 && snap.now - ref >= quietMs && snap.now >= minMs;
			if (quiet && snap.fetchCount > 0) return { settled: true, waitedMs: Date.now() - t0, snap };
		}
		await sleep(150);
	}
	return { settled: false, waitedMs: Date.now() - t0, snap: last };
}

async function waitQuiet(page, quietMs = 600, maxMs = 60000) {
	const t0 = Date.now();
	let lastLt = -1;
	let lastChange = Date.now();
	while (Date.now() - t0 < maxMs) {
		const r0 = Date.now();
		let s;
		try {
			s = await Promise.race([
				page.evaluate(() => ({
					now: performance.now(),
					lt: window.__bench.longtasks.length,
					ltEnd: window.__bench.longtasks.reduce((m, x) => Math.max(m, x.start + x.dur), 0),
				})),
				sleep(Math.max(500, maxMs)),
			]);
		} catch {
			s = null;
		}
		const rt = Date.now() - r0;
		if (s) {
			if (s.lt !== lastLt) {
				lastLt = s.lt;
				lastChange = Date.now();
			}
			if (Date.now() - lastChange >= quietMs && rt < 250 && s.now >= s.ltEnd) return { waitedMs: Date.now() - t0, timedOut: false };
		}
		await sleep(80);
	}
	return { waitedMs: Date.now() - t0, timedOut: true };
}

async function stats(page) {
	return page.evaluate(() => {
		const cols = [...document.querySelectorAll('.kanban-column')].map((c) => ({
			name: (c.querySelector('.col-name')?.textContent || '').trim(),
			count: (c.querySelector('.kanban-column-count')?.textContent || '').trim(),
			rendered: c.querySelectorAll('.kanban-card').length,
			more: c.querySelector('.kanban-show-more')?.textContent?.trim() || null,
		}));
		return {
			domNodes: document.querySelectorAll('*').length,
			mainDomNodes: document.querySelectorAll('.main-content *').length,
			boardDomNodes: document.querySelectorAll('.kanban-board *').length,
			sidebarDomNodes: document.querySelectorAll('.sidebar *').length,
			kanbanCards: document.querySelectorAll('.kanban-card').length,
			heapUsedMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
			heapTotalMB: performance.memory ? +(performance.memory.totalJSHeapSize / 1048576).toFixed(1) : null,
			columns: cols,
			longtasks: window.__bench.longtasks.length,
			longtaskTotalMs: +window.__bench.longtasks.reduce((s, x) => s + x.dur, 0).toFixed(1),
			longtaskMaxMs: +Math.max(0, ...window.__bench.longtasks.map((x) => x.dur)).toFixed(1),
			errors: window.__bench.errors.slice(0, 5),
		};
	});
}

async function measureAction(page, action, quietMs = 800, maxMs = 60000) {
	await waitQuiet(page, 350, 30000);
	const n = await page.evaluate(() => window.__bench.longtasks.length);
	const w0 = Date.now();
	await action();
	const q = await waitQuiet(page, quietMs, maxMs);
	const wallMs = Date.now() - w0;
	const after = await page.evaluate(({ n }) => {
		const lts = window.__bench.longtasks.slice(n).map((x) => x.dur);
		return {
			longtaskCount: lts.length,
			longtaskTotalMs: +lts.reduce((s, x) => s + x, 0).toFixed(1),
			longtaskMaxMs: +Math.max(0, ...lts).toFixed(1),
			domNodes: document.querySelectorAll('*').length,
			kanbanCards: document.querySelectorAll('.kanban-card').length,
			heapUsedMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
		};
	}, { n });
	return { wallMs, quietMs: q.waitedMs, timedOut: q.timedOut, ...after };
}

async function freshBrowserRun(runIdx) {
	const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-precise-memory-info'] });
	try {
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		await context.addInitScript({ path: INSTRUMENT });
		const page = await context.newPage();
		const errors = [];
		page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 200)));
		const cdp = await context.newCDPSession(page);
		await cdp.send('Performance.enable');
		await cdp.send('Network.enable');
		if (cpuRate > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
		const netList = trackNetwork(cdp);

		// ---- LOAD ----
		const t0 = Date.now();
		await page.goto(base + '/board', { waitUntil: 'commit', timeout: 60000 });
		const settle = await waitSettled(page, { maxMs: 180000 });
		const loadWallMs = Date.now() - t0;
		const loadStats = await stats(page);
		const apiReqs = netList
			.filter((r) => r.url.includes('/api/'))
			.map((r) => ({ url: r.url.replace(base, ''), status: r.status, bytes: r.bytes, ms: r.end ? r.end - r.start : null }));
		const totalBytes = netList.reduce((s, r) => s + (r.bytes || 0), 0);
		const load = {
			loadWallMs,
			settled: settle.settled,
			waitSettledMs: settle.waitedMs,
			...loadStats,
			totalBytes,
			apiReqs,
			errors: [...loadStats.errors, ...errors],
		};

		// ---- TOGGLE one checkbox (second checkbox in board, like render hunter) ----
		const info = await page.evaluate(() => {
			const inputs = document.querySelectorAll('.kanban-cards .kanban-checkbox input');
			const el = inputs[1] || inputs[0];
			if (!el) return null;
			const card = el.closest('.kanban-card');
			return { id: card?.dataset.id, title: card?.querySelector('.kanban-card-title')?.textContent, completed: el.checked };
		});
		let toggle = null;
		if (info) {
			const rc0 = netList.length;
			const beforeCards = loadStats.kanbanCards;
			const nLt = await page.evaluate(() => window.__bench.longtasks.length);
			const tClick = Date.now();
			await page.evaluate(() => {
				const inputs = document.querySelectorAll('.kanban-cards .kanban-checkbox input');
				const el = inputs[1] || inputs[0];
				el && el.click();
			});
			// End-to-end UI update: the completed card drops out of the visible column.
			let domUpdateMs = null;
			try {
				await page.waitForFunction(
					(id) => !document.querySelector(`.kanban-card[data-id="${id}"]`),
					info.id,
					{ timeout: 90000, polling: 50 },
				);
				domUpdateMs = Date.now() - tClick;
			} catch {
				domUpdateMs = null;
			}
			const qRest = await waitQuiet(page, 1500, 90000);
			const wallMs = Date.now() - tClick;
			const after = await page.evaluate(({ n }) => {
				const lts = window.__bench.longtasks.slice(n).map((x) => x.dur);
				return {
					longtaskCount: lts.length,
					longtaskTotalMs: +lts.reduce((a, b) => a + b, 0).toFixed(1),
					longtaskMaxMs: +Math.max(0, ...lts).toFixed(1),
					domNodes: document.querySelectorAll('*').length,
					kanbanCards: document.querySelectorAll('.kanban-card').length,
					heapUsedMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
				};
			}, { n: nLt });
			const reqs = netList
				.slice(rc0)
				.filter((r) => r.url.includes('/api/'))
				.map((r) => ({ url: r.url.replace(base, ''), bytes: r.bytes, status: r.status }));
			toggle = {
				wallMs,
				quietMs: qRest.waitedMs,
				domUpdateMs,
				beforeCards,
				bytesDuring: reqs.reduce((s, r) => s + (r.bytes || 0), 0),
				requests: reqs,
				checkboxId: info.id,
				...after,
			};
			// restore original completed state out-of-band
			await fetch(`${base}/api/entities/${info.id}`, {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ completed: info.completed ? 1 : 0 }),
			});
		}

		// ---- SHOW DONE toggle ----
		const beforeShowDone = await stats(page);
		const showDonePaintMs = await page.evaluate(async () => {
			const t0 = performance.now();
			document.querySelector('.show-done-toggle input')?.click();
			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			return +(performance.now() - t0).toFixed(1);
		});
		const showDoneQuiet = await waitQuiet(page, 900, 90000);
		const showDoneAfter = await stats(page);
		const showDone = {
			wallMs: showDoneQuiet.waitedMs,
			paintMs: showDonePaintMs,
			longtaskTotalMs: +(showDoneAfter.longtaskTotalMs - beforeShowDone.longtaskTotalMs).toFixed(1),
			longtaskMaxMs: 0,
			domNodes: showDoneAfter.domNodes,
			kanbanCards: showDoneAfter.kanbanCards,
			longtaskCount: showDoneAfter.longtasks - beforeShowDone.longtasks,
		};
		const afterShowDoneCols = showDoneAfter.columns;

		// ---- LOAD MORE (if present) ----
		let loadMore = null;
		const hasMore = await page.locator('.kanban-show-more').count();
		if (hasMore > 0) {
			const before = await stats(page);
			const rc0 = netList.length;
			const t0 = Date.now();
			const paintMs = await page.evaluate(async () => {
				const t = performance.now();
				document.querySelector('.kanban-show-more')?.click();
				await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
				return +(performance.now() - t).toFixed(1);
			});
			const q = await waitQuiet(page, 700, 60000);
			const action = { wallMs: Date.now() - t0, quietMs: q.waitedMs, paintMs };
			const after = await stats(page);
			loadMore = {
				...action,
				beforeCards: before.kanbanCards,
				afterCards: after.kanbanCards,
				beforeCols: before.columns,
				afterCols: after.columns,
				requests: netList.slice(rc0).filter((r) => r.url.includes('/api/')).map((r) => r.url.replace(base, '')),
			};
		}

		await context.close();
		return {
			run: runIdx,
			load,
			toggle,
			showDone: { ...showDone, beforeCards: beforeShowDone.kanbanCards, cols: afterShowDoneCols },
			loadMore,
		};
	} finally {
		await browser.close();
	}
}

function median(a) {
	const b = a.filter((x) => typeof x === 'number').sort((x, y) => x - y);
	if (!b.length) return null;
	const m = Math.floor(b.length / 2);
	return b.length % 2 ? b[m] : +((b[m - 1] + b[m]) / 2).toFixed(2);
}

function summarize(results) {
	const pick = (fn) => median(results.map(fn));
	return {
		loadWallMs: pick((r) => r.load.loadWallMs),
		domNodes: pick((r) => r.load.domNodes),
		mainDomNodes: pick((r) => r.load.mainDomNodes),
		boardDomNodes: pick((r) => r.load.boardDomNodes),
		sidebarDomNodes: pick((r) => r.load.sidebarDomNodes),
		kanbanCards: pick((r) => r.load.kanbanCards),
		longtaskTotalMs: pick((r) => r.load.longtaskTotalMs),
		longtaskMaxMs: pick((r) => r.load.longtaskMaxMs),
		heapUsedMB: pick((r) => r.load.heapUsedMB),
		totalBytes: pick((r) => r.load.totalBytes),
		toggleWallMs: pick((r) => r.toggle?.wallMs),
		toggleDomUpdateMs: pick((r) => r.toggle?.domUpdateMs),
		toggleLongtaskTotalMs: pick((r) => r.toggle?.longtaskTotalMs),
		toggleLongtaskMaxMs: pick((r) => r.toggle?.longtaskMaxMs),
		toggleBytes: pick((r) => r.toggle?.bytesDuring),
		toggleDomNodes: pick((r) => r.toggle?.domNodes),
		showDonePaintMs: pick((r) => r.showDone.paintMs),
		showDoneWallMs: pick((r) => r.showDone.wallMs),
		showDoneLongtaskTotalMs: pick((r) => r.showDone.longtaskTotalMs),
		showDoneCards: pick((r) => r.showDone.kanbanCards),
		loadMoreCards: pick((r) => r.loadMore?.afterCards),
		loadMorePaintMs: pick((r) => r.loadMore?.paintMs),
		columns: results[0]?.load.columns,
	};
}

const results = [];
for (let i = 0; i < runs; i++) {
	const r = await freshBrowserRun(i);
	results.push(r);
	console.error(`[${label}] run ${i + 1}/${runs}: load ${r.load.loadWallMs}ms cards=${r.load.kanbanCards} dom=${r.load.domNodes} toggle=${r.toggle?.wallMs}ms toggleBytes=${r.toggle?.bytesDuring}`);
}
const summary = summarize(results);
const record = { label, port, cpuRate, runs, summary, results };
if (out) {
	const p = path.isAbsolute(out) ? out : path.join(__dirname, out);
	fs.mkdirSync(path.dirname(p), { recursive: true });
	fs.writeFileSync(p, JSON.stringify(record, null, 2));
	console.log(JSON.stringify(summary, null, 2));
} else {
	console.log(JSON.stringify(record, null, 2));
}
process.exit(0);
