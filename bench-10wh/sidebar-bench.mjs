// 10WH sidebar-tree benchmark: cold "/" load + Show-all interaction.
// Usage: node sidebar-bench.mjs <baseURL> <label> [--cpu=4] [--net=slow3g] [--runs=3] [--interact] [--json=out.json]
import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';
import fs from 'node:fs';

const args = process.argv.slice(2);
const base = args[0];
const label = args[1] || 'run';
const opt = { cpu: 1, net: null, runs: 3, interact: false, json: null };
for (const a of args.slice(2)) {
	if (a.startsWith('--cpu=')) opt.cpu = +a.split('=')[1];
	else if (a.startsWith('--net=')) opt.net = a.split('=')[1];
	else if (a.startsWith('--runs=')) opt.runs = +a.split('=')[1];
	else if (a === '--interact') opt.interact = true;
	else if (a.startsWith('--json=')) opt.json = a.split('=')[1];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MB = (n) => +(n / 1048576).toFixed(1);
const median = (arr) => {
	const s = [...arr].sort((a, b) => a - b);
	return s[Math.floor(s.length / 2)];
};

const INIT = `(() => {
  const B = window.__bench = { longtasks: [], fcp: 0 };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) B.longtasks.push({ start: e.startTime, dur: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (e.name === 'first-contentful-paint') B.fcp = e.startTime;
    }).observe({ type: 'paint', buffered: true });
  } catch {}
})();`;

async function applyConditions(context, page) {
	const cdp = await context.newCDPSession(page);
	await cdp.send('Performance.enable');
	await cdp.send('Network.enable');
	if (opt.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: opt.cpu });
	if (opt.net === 'slow3g' || opt.net === 'fast3g' || opt.net === 'slow4g') {
		const preset =
			opt.net === 'slow3g'
				? { latency: 150, down: 200, up: 100 }
				: opt.net === 'fast3g'
					? { latency: 80, down: 1600, up: 750 }
					: { latency: 150, down: 20000, up: 5000 };
		await cdp.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: preset.latency,
			downloadThroughput: (preset.down * 1024) / 8,
			uploadThroughput: (preset.up * 1024) / 8,
			connectionType: 'cellular3g',
		});
	}
	return cdp;
}

async function perfMetrics(cdp) {
	// force a full GC so JSHeapUsedSize is comparable between runs
	await cdp.send('HeapProfiler.enable').catch(() => {});
	await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
	await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
	const { metrics } = await cdp.send('Performance.getMetrics');
	const o = Object.fromEntries(metrics.map((m) => [m.name, m.value]));
	return {
		domNodesCDP: o.Nodes,
		heapUsedMB: MB(o.JSHeapUsedSize),
		heapTotalMB: MB(o.JSHeapTotalSize),
		layouts: o.LayoutCount,
		recalcStyle: o.RecalcStyleCount,
		taskSec: +o.TaskDuration.toFixed(2),
		scriptSec: +o.ScriptDuration.toFixed(2),
		listeners: o.JSEventListeners,
	};
}

async function oneLoad(browser) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	await context.addInitScript(INIT);
	const page = await context.newPage();
	const cdp = await applyConditions(context, page);
	const errors = [];
	page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
	const t0 = Date.now();
	await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 240000 });
	// sidebar tree is populated after GET /api/entities resolves
	await page.waitForFunction(
		() => {
			const sb = document.querySelector('.sidebar');
			if (!sb) return false;
			const secs = [...sb.querySelectorAll('.sidebar-section-title')].map((e) => e.textContent);
			return secs.some((t) => t.includes('Pages')) || secs.some((t) => t.includes('Categories'));
		},
		null,
		{ timeout: 240000 },
	);
	// wait until the tree has rendered rows (or Show all button exists)
	await page.waitForFunction(
		() => document.querySelectorAll('.tree-row').length > 0 || document.querySelector('.tree-show-all'),
		null,
		{ timeout: 240000 },
	);
	const treeReadyMs = Date.now() - t0;
	// wait for dashboard content to finish loading (loading placeholder gone)
	await page
		.waitForFunction(() => !document.querySelector('.loading'), null, { timeout: 240000 })
		.catch(() => {});
	const dashReadyMs = Date.now() - t0;
	// let QuickNote (1.2s) + health poll + idle settle like bghunt browser-bench
	await sleep(3000);
	const m = await perfMetrics(cdp);
	const pageData = await page.evaluate(() => {
		const B = window.__bench;
		const lt = B.longtasks.slice();
		const rows = document.querySelectorAll('.tree-row').length;
		const total = document.querySelectorAll('*').length;
		const sidebar = document.querySelector('.sidebar');
		return {
			allNodes: total,
			treeRows: rows,
			treeNodes: document.querySelectorAll('.sidebar-tree *').length,
			sidebarNodes: sidebar ? sidebar.querySelectorAll('*').length : 0,
			showAllBtn: document.querySelector('.tree-show-all')?.textContent?.trim() || null,
			longtaskCount: lt.length,
			longtaskTotalMs: +lt.reduce((s, x) => s + x.dur, 0).toFixed(1),
			longtaskMaxMs: +(lt.sort((a, b) => b.dur - a.dur)[0]?.dur || 0).toFixed(1),
			longtaskOver50: lt.filter((x) => x.dur > 50).length,
			longtasks: lt.sort((a, b) => a.start - b.start).map((x) => ({ start: +x.start.toFixed(0), dur: +x.dur.toFixed(0) })),
			fcp: +B.fcp.toFixed(1),
			heapUsedMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
			expanded: localStorage.getItem('ss-tree-expanded') || '[]',
		};
	});
	const out = {
		treeReadyMs,
		dashReadyMs,
		...pageData,
		...m,
		errors,
	};
	let interaction = null;
	if (opt.interact) interaction = await interact(page, cdp);
	await context.close();
	return { out, interaction };
}

async function interact(page, cdp) {
	const res = {};
	// 0. Toggle the Appearance popup (pure Sidebar re-render, no data change)
	res.appearanceToggle = await page.evaluate(async () => {
		const btn = document.querySelector('.sidebar-help-btn[title="Appearance"]');
		if (!btn) return null;
		const t0 = performance.now();
		btn.click();
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
		const ms = +(performance.now() - t0).toFixed(1);
		const open = !!document.querySelector('.sidebar-appearance');
		if (open) {
			const t1 = performance.now();
			btn.click();
			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			return { ms, open, closeMs: +(performance.now() - t1).toFixed(1) };
		}
		return { ms, open };
	});
	// 1. Click "Show all" if present, measure time until all rows are laid out + a frame painted
	const showAll = await page.evaluate(async () => {
		const btn = document.querySelector('.tree-show-all');
		if (!btn) return null;
		const before = document.querySelectorAll('.tree-row').length;
		const t0 = performance.now();
		btn.click();
		// wait for React commit + count change + next frame
		const deadline = performance.now() + 60000;
		while (performance.now() < deadline) {
			await new Promise((r) => requestAnimationFrame(r));
			const n = document.querySelectorAll('.tree-row').length;
			if (n !== before && document.querySelector('.tree-show-all')?.textContent?.includes('Show less')) {
				await new Promise((r) => requestAnimationFrame(r));
				break;
			}
		}
		const after = document.querySelectorAll('.tree-row').length;
		return { before, after, ms: +(performance.now() - t0).toFixed(1), allNodes: document.querySelectorAll('*').length };
	});
	res.showAll = showAll;
	if (showAll) {
		await sleep(300);
		const pm = await perfMetrics(cdp);
		const extra = await page.evaluate(() => ({
			longtaskTotalMs: +window.__bench.longtasks.reduce((s, x) => s + x.dur, 0).toFixed(1),
			longtaskMaxMs: +(window.__bench.longtasks.slice().sort((a, b) => b.dur - a.dur)[0]?.dur || 0).toFixed(1),
			heapUsedMB: performance.memory ? +((performance.memory.usedJSHeapSize) / 1048576).toFixed(1) : null,
		}));
		res.afterShowAll = { ...pm, ...extra };
		// scroll the sidebar tree to the bottom and verify last row renders / is reachable
		const scrollInfo = await page.evaluate(async () => {
			const sb = document.querySelector('.sidebar');
			const last = [...document.querySelectorAll('.tree-row')].pop();
			if (!last) return null;
			last.scrollIntoView({ block: 'nearest' });
			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			const r = last.getBoundingClientRect();
			return { title: last.querySelector('.tree-title')?.textContent, visible: r.top < window.innerHeight && r.bottom > 0 };
		});
		res.scrollToLast = scrollInfo;
		// click a deep row (last visible row) → opens entity
		const deepClick = await page.evaluate(async () => {
			const last = [...document.querySelectorAll('.tree-row')].pop();
			if (!last) return null;
			const title = last.querySelector('.tree-title')?.textContent;
			const t0 = performance.now();
			last.click();
			const visibleTitle = () => [...document.querySelectorAll('.entity-detail-title')].find((el) => el.offsetParent !== null)?.textContent || null;
			for (let i = 0; i < 600; i++) {
				await new Promise((r) => requestAnimationFrame(r));
				if (location.pathname.startsWith('/entity/') && visibleTitle()) break;
			}
			const shown = visibleTitle();
			return { title, shown, path: location.pathname, ms: +(performance.now() - t0).toFixed(1) };
		});
		res.deepRowClick = deepClick;
		// back to dashboard for the first-row click: clear persisted tabs so "/" mounts
		// a fresh dashboard instead of restoring the just-opened entity tab
		await page.evaluate(() => {
			try {
				localStorage.removeItem('syncedspace_tabs');
			} catch {}
		});
		await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
		await page
			.waitForFunction(() => !document.querySelector('.loading'), null, { timeout: 120000 })
			.catch(() => {});
		await page.waitForFunction(() => document.querySelectorAll('.tree-row').length > 0, null, { timeout: 120000 });
		await sleep(500);
	}
	// 2. First-row click opens entity (and sidebar row count reverts to cap after nav)
	const firstClick = await page.evaluate(async () => {
		const first = document.querySelector('.tree-row');
		if (!first) return null;
		const title = first.querySelector('.tree-title')?.textContent;
		const t0 = performance.now();
		const beforePath = location.pathname;
		first.click();
		const visibleTitle = () => [...document.querySelectorAll('.entity-detail-title')].find((el) => el.offsetParent !== null)?.textContent || null;
		for (let i = 0; i < 600; i++) {
			await new Promise((r) => requestAnimationFrame(r));
			if (location.pathname !== beforePath && location.pathname.startsWith('/entity/') && visibleTitle()) break;
		}
		const shown = visibleTitle();
		return { title, shown, path: location.pathname, ms: +(performance.now() - t0).toFixed(1), treeRows: document.querySelectorAll('.tree-row').length };
	});
	res.firstRowClick = firstClick;
	// 3. Favorites: star not present on large datasets typically; just report count
	res.favoritesCount = await page.evaluate(
		() => document.querySelectorAll('.sidebar-section .fav-star').length,
	);
	return res;
}

const browser = await chromium.launch({
	headless: true,
	args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-precise-memory-info'],
});
const runs = [];
try {
	for (let i = 0; i < opt.runs; i++) {
		const r = await oneLoad(browser);
		runs.push(r);
		if (opt.interact) {
			console.log(`run ${i + 1}: treeReady=${r.out.treeReadyMs}ms rows=${r.out.treeRows} nodes=${r.out.allNodes} heap=${r.out.heapUsedMB}MB ltMax=${r.out.longtaskMaxMs}ms ltTot=${r.out.longtaskTotalMs}ms showAll=${JSON.stringify(r.interaction?.showAll)}`);
		} else {
			console.log(`run ${i + 1}: treeReady=${r.out.treeReadyMs}ms rows=${r.out.treeRows} nodes=${r.out.allNodes} heap=${r.out.heapUsedMB}MB ltMax=${r.out.longtaskMaxMs}ms ltTot=${r.out.longtaskTotalMs}ms`);
		}
	}
} finally {
	await browser.close();
}

const keys = [
	'treeReadyMs',
	'dashReadyMs',
	'allNodes',
	'treeRows',
	'treeNodes',
	'sidebarNodes',
	'longtaskTotalMs',
	'longtaskMaxMs',
	'longtaskOver50',
	'longtaskCount',
	'heapUsedMB',
	'heapTotalMB',
	'domNodesCDP',
	'layouts',
	'recalcStyle',
	'taskSec',
	'scriptSec',
	'fcp',
];
const summary = {};
for (const k of keys) {
	const vals = runs.map((r) => r.out[k]).filter((v) => typeof v === 'number');
	if (vals.length) summary[k] = +median(vals).toFixed(2);
}
summary.errors = runs.flatMap((r) => r.out.errors);
summary.showAllBtn = runs[0].out.showAllBtn;
let interaction = null;
if (opt.interact) {
	interaction = runs[0].interaction;
	const showAlls = runs.map((r) => r.interaction?.showAll).filter(Boolean);
	if (showAlls.length) {
		summary.showAllMsMedian = +median(showAlls.map((s) => s.ms)).toFixed(1);
		summary.showAllAfterRows = showAlls[0].after;
	}
	const firstClicks = runs.map((r) => r.interaction?.firstRowClick).filter(Boolean);
	if (firstClicks.length) {
		summary.firstRowClickMsMedian = +median(firstClicks.map((c) => c.ms)).toFixed(1);
		summary.firstRowClickOk = firstClicks.every((c) => c.title === c.shown);
	}
}
const report = { label, base, conditions: { cpu: opt.cpu, net: opt.net || 'none' }, runs: opt.runs, summary, interaction, interactions: runs.map((r) => r.interaction), raw: runs.map((r) => r.out) };
console.log('\n=== ' + label + ' ===');
console.log(JSON.stringify(summary, null, 2));
if (interaction) console.log('interaction:', JSON.stringify(interaction));
if (opt.json) fs.writeFileSync(opt.json, JSON.stringify(report, null, 2));
