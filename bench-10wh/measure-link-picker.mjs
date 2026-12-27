// 10WH link-picker-cap benchmark: open a note, click Links, measure popover ready
// time, DOM nodes added, long tasks, payload bytes, and a filter-keystroke render.
// Usage:
//   node bench-10wh/measure-link-picker.mjs --url http://localhost:3988 \
//     --entity <note-id> --label after-huge --runs 5 [--cpu 4] [--latency 150] [--bw 6250000]
import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';
import fs from 'node:fs';

const args = Object.fromEntries(
	process.argv.slice(2).reduce((acc, a, i, arr) => {
		if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
		return acc;
	}, []),
);
const URL_ = args.url || 'http://localhost:3988';
const ENTITY = args.entity;
const LABEL = args.label || 'run';
const RUNS = Number(args.runs || 3);
const CPU = Number(args.cpu || 1);
const LATENCY = Number(args.latency || 0);
const BW = Number(args.bw || 0); // bytes/sec download cap, 0 = unlimited
const OUT = args.out || null;
const FILTER = args.filter || 'Page';

const browser = await chromium.launch();
const results = [];

for (let run = 0; run < RUNS; run++) {
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
	if (LATENCY || BW) {
		await cdp.send('Network.enable');
		await cdp.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: LATENCY,
			downloadThroughput: BW || -1,
			uploadThroughput: -1,
		});
	}

	await page.goto(`${URL_}/entity/${ENTITY}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
	await page.waitForSelector('.entity-detail .detail-action', { timeout: 120000 });
	// let the editor settle (deferred init, entity fetch)
	await page.waitForTimeout(1500);
	await page.evaluate(() => {
		window.__lt = [];
		try {
			new PerformanceObserver((list) => {
				for (const e of list.getEntries()) window.__lt.push(e.duration);
			}).observe({ entryTypes: ['longtask'] });
		} catch {}
	});

	const before = await page.evaluate(() => ({
		nodes: document.getElementsByTagName('*').length,
		linksBtn: [...document.querySelectorAll('.detail-action')].find((b) =>
			b.textContent.trim().startsWith('Links'),
		)?.textContent.trim(),
	}));

	// click Links and wait for the popover to be fully populated after
	// GET /api/entities resolves (the menu shows an empty state while loading).
	const ready = await page.evaluate(async () => {
		const btn = [...document.querySelectorAll('.detail-action')].find((b) =>
			b.textContent.trim().startsWith('Links'),
		);
		const tClick = performance.now();
		btn.click();
		const pickEntry = () => {
			const all = performance
				.getEntriesByType('resource')
				.filter(
					(r) =>
						/\/api\/entities(\?|$)/.test(r.name) &&
						r.startTime >= tClick - 100 &&
						r.responseEnd > 0,
				);
			return all.length ? all[all.length - 1] : null;
		};
		let tItems = null;
		await new Promise((resolve) => {
			const check = () => {
				try {
					const items = document.querySelectorAll('.link-dropdown-item').length;
					if (items > 0) {
						tItems = performance.now();
						return resolve();
					}
					const res = pickEntry();
					if (res && performance.now() - res.responseEnd > 1500) {
						tItems = performance.now();
						return resolve();
					}
				} catch {}
				setTimeout(check, 2);
			};
			check();
		});
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
		const tReady = performance.now();
		const res = pickEntry();
		return {
			tClick,
			tItems,
			tReady,
			responseEnd: res ? res.responseEnd : null,
			transferSize: res ? res.transferSize : null,
			decodedBodySize: res ? res.decodedBodySize : null,
			rows: document.querySelectorAll('.link-dropdown-item').length,
			countText: document.querySelector('.link-dropdown-count')?.textContent || null,
			nodes: document.getElementsByTagName('*').length,
			longTasks: window.__lt.slice(),
		};
	});

	// filter keystroke: fill 'Page' (matches many entities) and time re-render
	await page.evaluate(() => {
		window.__lt2 = [];
		try {
			new PerformanceObserver((list) => {
				for (const e of list.getEntries()) window.__lt2.push(e.duration);
			}).observe({ entryTypes: ['longtask'] });
		} catch {}
	});
	const filter = await page.evaluate(async (q) => {
		const input = document.querySelector('.link-dropdown-search');
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
		const t0 = performance.now();
		setter.call(input, q);
		input.dispatchEvent(new Event('input', { bubbles: true }));
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
		const t = performance.now();
		return {
			elapsed: t - t0,
			rows: document.querySelectorAll('.link-dropdown-item').length,
			countText: document.querySelector('.link-dropdown-count')?.textContent || null,
			longTasks: window.__lt2.slice(),
		};
	}, FILTER);

	results.push({
		run,
		nodesBefore: before.nodes,
		linksBtn: before.linksBtn,
		readyMs: ready.tReady - ready.tClick,
		itemsMs: ready.tItems != null ? ready.tItems - ready.tClick : null,
		responseDoneMs: ready.responseEnd != null ? ready.responseEnd - ready.tClick : null,
		renderAfterResponseMs: ready.responseEnd != null ? ready.tReady - ready.responseEnd : null,
		rows: ready.rows,
		countText: ready.countText,
		nodesAdded: ready.nodes - before.nodes,
		payloadBytes: ready.decodedBodySize ?? ready.transferSize,
		longTasksOpen: ready.longTasks,
		longTasksOpenTotalMs: ready.longTasks.reduce((a, b) => a + b, 0),
		longTasksOpenMaxMs: ready.longTasks.length ? Math.max(...ready.longTasks) : 0,
		filterMs: filter.elapsed,
		filterRows: filter.rows,
		filterCountText: filter.countText,
		filterLongTasksMs: filter.longTasks.reduce((a, b) => a + b, 0),
	});
	console.error(`${LABEL} run ${run + 1}/${RUNS}: ready=${((ready.tReady - ready.tClick) / 1000).toFixed(2)}s rows=${ready.rows} nodes+=${ready.nodes - before.nodes} lt=${ready.longTasks.reduce((a, b) => a + b, 0).toFixed(0)}ms filter=${filter.elapsed.toFixed(0)}ms filterRows=${filter.rows}`);
	await context.close();
}

await browser.close();

const nums = (key) => results.map((r) => r[key]).filter((v) => typeof v === 'number');
const median = (arr) => {
	const s = [...arr].sort((a, b) => a - b);
	if (!s.length) return null;
	const m = Math.floor(s.length / 2);
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const summary = {
	label: LABEL,
	runs: RUNS,
	cpu: CPU,
	latency: LATENCY,
	bw: BW,
	readyMsMedian: median(nums('readyMs')),
	itemsMsMedian: median(nums('itemsMs')),
	responseDoneMsMedian: median(nums('responseDoneMs')),
	renderAfterResponseMsMedian: median(nums('renderAfterResponseMs')),
	rowsMedian: median(nums('rows')),
	nodesAddedMedian: median(nums('nodesAdded')),
	payloadBytes: median(nums('payloadBytes')),
	longTasksOpenTotalMsMedian: median(nums('longTasksOpenTotalMs')),
	longTasksOpenMaxMsMedian: median(nums('longTasksOpenMaxMs')),
	longTasksOpenCountMedian: median(results.map((r) => r.longTasksOpen.length)),
	filterMsMedian: median(nums('filterMs')),
	filterRowsMedian: median(nums('filterRows')),
	filterLongTasksMsMedian: median(nums('filterLongTasksMs')),
	countTextSample: results[results.length - 1].countText,
	filterCountTextSample: results[results.length - 1].filterCountText,
};
console.log(JSON.stringify({ summary, results }, null, 2));
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ summary, results }, null, 2));
