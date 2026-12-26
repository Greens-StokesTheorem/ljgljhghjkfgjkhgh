// 10WH page-double-mount before/after network benchmark.
// Usage: node nav-network.mjs --base http://localhost:3975 --label before-large --reps 3 [--scenarios cold-root,cold-notes,...] [--throttle slow3g]
// Prints a JSON summary to stdout (and writes --out if given).
import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';
import fs from 'node:fs';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
	const a = process.argv[i];
	if (a.startsWith('--')) {
		const k = a.slice(2);
		const v =
			process.argv[i + 1] && !process.argv[i + 1].startsWith('--')
				? process.argv[++i]
				: 'true';
		args[k] = v;
	}
}
const BASE = args.base || 'http://localhost:3975';
const LABEL = args.label || 'run';
const REPS = Number(args.reps || 3);
const OUT = args.out || null;
const THROTTLE = args.throttle || 'none';
const ENTITY_ID = args.entity || '002a28b1-f459-4db1-b471-5fb668f0eb15';
const PROFILES = {
	none: null,
	slow3g: {
		latency: 150,
		downloadThroughput: (200 * 1024) / 8,
		uploadThroughput: (100 * 1024) / 8,
	},
	slow4g: {
		latency: 150,
		downloadThroughput: (1.6 * 1024 * 1024) / 8,
		uploadThroughput: (750 * 1024) / 8,
	},
	fast4g: {
		latency: 85,
		downloadThroughput: (9 * 1024 * 1024) / 8,
		uploadThroughput: (1.5 * 1024 * 1024) / 8,
	},
};

const ALL_SCENARIOS = {
	'cold-root': { startPath: '/', ready: '.dash-header-row', kind: 'cold' },
	'cold-notes': { startPath: '/notes', ready: '.notes-count', kind: 'cold' },
	'cold-calendar': { startPath: '/calendar', ready: '.cal-stream', kind: 'cold' },
	'cold-entity': {
		startPath: `/entity/${ENTITY_ID}`,
		ready: '.entity-detail-title',
		kind: 'cold',
	},
	'nav-notes': {
		kind: 'click',
		startPath: '/',
		click: '.sidebar-link:has-text("Notes")',
		ready: '.notes-count',
		expectPath: '/notes',
	},
	'nav-calendar': {
		kind: 'click',
		startPath: '/',
		click: '.sidebar-link:has-text("Calendar")',
		ready: '.cal-stream',
		expectPath: '/calendar',
	},
	'nav-board': {
		kind: 'click',
		startPath: '/',
		click: '.sidebar-link:has-text("Tasks")',
		ready: '.kanban-column',
		expectPath: '/board',
	},
	'nav-notes-alt-n': {
		kind: 'key',
		startPath: '/',
		key: 'Alt+N',
		ready: '.notes-count',
		expectPath: '/notes',
	},
	'nav-calendar-alt-c': {
		kind: 'key',
		startPath: '/',
		key: 'Alt+C',
		ready: '.cal-stream',
		expectPath: '/calendar',
	},
	'nav-board-alt-b': {
		kind: 'key',
		startPath: '/',
		key: 'Alt+B',
		ready: '.kanban-column',
		expectPath: '/board',
	},
	'nav-palette-calendar': {
		kind: 'palette',
		startPath: '/',
		ready: '.cal-stream',
		expectPath: '/calendar',
	},
};
const wanted = args.scenarios ? args.scenarios.split(',') : Object.keys(ALL_SCENARIOS);

async function runScenario(browser, name, cfg, rep) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		serviceWorkers: 'block',
	});
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	await cdp.send('Network.enable');
	await cdp.send('Network.setBlockedURLs', {
		urls: ['*fonts.googleapis.com*', '*fonts.gstatic.com*'],
	});
	if (PROFILES[THROTTLE]) {
		await cdp.send('Network.emulateNetworkConditions', {
			offline: false,
			...PROFILES[THROTTLE],
		});
	}
	await page.addInitScript(() => {
		window.__longTasks = [];
		try {
			new PerformanceObserver((list) => {
				for (const e of list.getEntries()) {
					window.__longTasks.push({ start: e.startTime, duration: e.duration });
				}
			}).observe({ type: 'longtask', buffered: true });
		} catch {}
	});

	let capturing = false;
	let phase = [];
	let activeApi = 0;
	let lastApiActivity = 0;
	const byId = new Map();
	const errors = [];
	page.on('pageerror', (e) => errors.push(String(e.message || e)));
	page.on('console', (m) => {
		if (m.type() === 'error') errors.push(m.text());
	});
	cdp.on('Network.requestWillBeSent', (e) => {
		const url = e.request.url;
		if (!url.startsWith(BASE)) return;
		if (capturing) {
			const u = new URL(url);
			const rec = {
				id: e.requestId,
				method: e.request.method,
				path: u.pathname + u.search,
				start: e.timestamp,
				status: null,
				wire: 0,
				done: null,
				failed: null,
			};
			byId.set(e.requestId, rec);
			phase.push(rec);
			if (u.pathname.startsWith('/api/') && u.pathname !== '/api/health') {
				activeApi++;
				lastApiActivity = Date.now();
			}
		}
	});
	cdp.on('Network.responseReceived', (e) => {
		const r = byId.get(e.requestId);
		if (r) r.status = e.response.status;
	});
	cdp.on('Network.loadingFinished', (e) => {
		const r = byId.get(e.requestId);
		if (r) {
			r.wire = e.encodedDataLength || 0;
			r.done = e.timestamp;
			const p = r.path.split('?')[0];
			if (p.startsWith('/api/') && p !== '/api/health') {
				activeApi = Math.max(0, activeApi - 1);
				lastApiActivity = Date.now();
			}
		}
	});
	cdp.on('Network.loadingFailed', (e) => {
		const r = byId.get(e.requestId);
		if (r) {
			r.failed = e.errorText;
			r.done = e.timestamp;
			const p = r.path.split('?')[0];
			if (p.startsWith('/api/') && p !== '/api/health') {
				activeApi = Math.max(0, activeApi - 1);
				lastApiActivity = Date.now();
			}
		}
	});

	async function waitQuiet(quietMs = 700, maxMs = 90000) {
		const t0 = Date.now();
		while (Date.now() - t0 < maxMs) {
			if (activeApi === 0 && Date.now() - lastApiActivity >= quietMs) return;
			await page.waitForTimeout(75);
		}
	}

	async function waitReady(selector, timeout = 60000) {
		await page.waitForSelector(selector, { state: 'visible', timeout });
	}

	const res = { name, rep, throttle: THROTTLE };
	let t0 = Date.now();
	if (cfg.kind === 'cold') {
		await page.evaluate(() => 0).catch(() => {});
		capturing = true;
		phase = [];
		byId.clear();
		t0 = Date.now();
		await page.goto(BASE + cfg.startPath, { waitUntil: 'commit', timeout: 30000 });
		let readyOk = true;
		try {
			await waitReady(cfg.ready);
		} catch {
			readyOk = false;
		}
		res.readyMs = Date.now() - t0;
		await waitQuiet();
		res.settleMs = Date.now() - t0;
		res.readyOk = readyOk;
	} else {
		// Land on the tab-less dashboard and settle before acting.
		capturing = true;
		phase = [];
		byId.clear();
		await page.goto(BASE + cfg.startPath, { waitUntil: 'commit', timeout: 30000 });
		await waitReady('.dash-header-row');
		await waitQuiet();
		// Reset the phase so only the navigation is measured.
		phase = [];
		byId.clear();
		await page.evaluate(() => {
			window.__longTasks = [];
		});
		t0 = Date.now();
		if (cfg.kind === 'click') {
			await page.locator(cfg.click).first().click();
		} else if (cfg.kind === 'key') {
			await page.keyboard.press(cfg.key);
		} else if (cfg.kind === 'palette') {
			await page.keyboard.press('Alt+K');
			await page.waitForSelector('.command-palette-input', { state: 'visible' });
			await page.keyboard.type('calendar');
			await page.keyboard.press('Enter');
		}
		let readyOk = true;
		try {
			await waitReady(cfg.ready);
		} catch {
			readyOk = false;
		}
		res.readyMs = Date.now() - t0;
		await waitQuiet();
		res.settleMs = Date.now() - t0;
		res.readyOk = readyOk;
		if (cfg.expectPath) {
			try {
				await page.waitForFunction((p) => location.pathname === p, cfg.expectPath, {
					timeout: 5000,
				});
				res.finalPath = await page.evaluate(() => location.pathname);
			} catch {
				res.finalPath = await page.evaluate(() => location.pathname);
			}
		}
	}

	// Summarize captured requests; ignore health polls from the main API stats.
	const reqs = phase.slice();
	const health = reqs.filter((r) => r.path === '/api/health');
	const api = reqs.filter((r) => r.path.startsWith('/api/') && r.path !== '/api/health');
	const assets = reqs.filter(
		(r) => r.path.startsWith('/assets/') || r.path === '/' || r.path.startsWith('/entity/'),
	);
	const apiBytes = api.reduce((a, r) => a + (r.wire || 0), 0);
	const assetBytes = assets.reduce((a, r) => a + (r.wire || 0), 0);
	const counts = {};
	const bytesBy = {};
	for (const r of api) {
		const key = `${r.method} ${r.path}`;
		counts[key] = (counts[key] || 0) + 1;
		bytesBy[key] = (bytesBy[key] || 0) + (r.wire || 0);
	}
	res.requests = reqs.length;
	res.healthPolls = health.length;
	res.apiCount = api.length;
	res.apiBytes = apiBytes;
	res.assetBytes = assetBytes;
	res.totalBytes = reqs.reduce((a, r) => a + (r.wire || 0), 0);
	res.api = counts;
	res.apiBytesBy = bytesBy;
	res.failed = reqs.filter((r) => r.failed).map((r) => `${r.path} ${r.failed}`);
	const longTasks = await page.evaluate(() => window.__longTasks || []).catch(() => []);
	const minStart = Math.min(...phase.map((r) => r.start).filter(Number.isFinite), Infinity);
	res.rawApi = api.map((r) => ({
		ms: Number.isFinite(minStart) ? +((r.start - minStart) * 1000).toFixed(0) : 0,
		path: r.path,
		wire: r.wire || 0,
		status: r.status,
	}));
	res.longTasks = longTasks.length;
	res.longTaskMs = +longTasks.reduce((a, t) => a + t.duration, 0).toFixed(1);
	res.longestTaskMs = +longTasks.reduce((a, t) => Math.max(a, t.duration), 0).toFixed(1);
	res.errors = errors.slice(0, 5);
	await context.close();
	return res;
}

function median(nums) {
	const a = [...nums].sort((x, y) => x - y);
	if (!a.length) return 0;
	const m = Math.floor(a.length / 2);
	return a.length % 2 ? a[m] : +((a[m - 1] + a[m]) / 2).toFixed(1);
}

const browser = await chromium.launch();
const results = [];
for (const name of wanted) {
	const cfg = ALL_SCENARIOS[name];
	if (!cfg) {
		console.error('unknown scenario', name);
		process.exit(1);
	}
	for (let rep = 1; rep <= REPS; rep++) {
		const r = await runScenario(browser, name, cfg, rep).catch((e) => ({
			name,
			rep,
			error: String(e.message || e).split('\n')[0],
		}));
		results.push(r);
		if (r.error) console.error(`[${LABEL}] ${name} rep${rep} ERROR ${r.error}`);
		else
			console.error(
				`[${LABEL}] ${name.padEnd(24)} rep${rep} ready=${r.readyMs}ms settle=${r.settleMs}ms api=${r.apiCount} apiKB=${(r.apiBytes / 1024).toFixed(0)} totalKB=${(r.totalBytes / 1024).toFixed(0)} long=${r.longTaskMs}ms/${r.longestTaskMs}ms`,
			);
	}
}
await browser.close();

const summary = {};
for (const name of wanted) {
	const rs = results.filter((r) => r.name === name && !r.error);
	if (!rs.length) continue;
	const agg = {
		reps: rs.length,
		readyMs: median(rs.map((r) => r.readyMs)),
		settleMs: median(rs.map((r) => r.settleMs)),
		apiCount: median(rs.map((r) => r.apiCount)),
		apiBytes: Math.round(median(rs.map((r) => r.apiBytes))),
		assetBytes: Math.round(median(rs.map((r) => r.assetBytes))),
		totalBytes: Math.round(median(rs.map((r) => r.totalBytes))),
		longTasks: median(rs.map((r) => r.longTasks)),
		longTaskMs: median(rs.map((r) => r.longTaskMs)),
		longestTaskMs: median(rs.map((r) => r.longestTaskMs)),
		api: rs[0].api,
		apiBytesBy: {},
		readyOk: rs.every((r) => r.readyOk),
		finalPaths: [...new Set(rs.map((r) => r.finalPath).filter(Boolean))],
		errors: [...new Set(rs.flatMap((r) => r.errors || []))].slice(0, 5),
	};
	// Per-endpoint medians
	const keys = new Set(rs.flatMap((r) => Object.keys(r.api || {})));
	for (const k of keys) {
		agg.api[k] = median(rs.map((r) => r.api?.[k] || 0));
		agg.apiBytesBy[k] = Math.round(median(rs.map((r) => r.apiBytesBy?.[k] || 0)));
	}
	summary[name] = agg;
}
const out = { label: LABEL, base: BASE, throttle: THROTTLE, reps: REPS, summary, results };
if (OUT) fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
console.log(JSON.stringify({ label: LABEL, throttle: THROTTLE, summary }, null, 2));
