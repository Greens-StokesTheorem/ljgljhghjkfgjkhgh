// Bench: editor mention/link/embed picker entity-list fetch storm.
// Usage: node bench-mention.mjs <baseURL> <label> [--json out.json]
// Optional env: THROTTLE_MBPS=100 (CDP bandwidth throttle for the mention case),
//               THROTTLE_LATENCY_MS=150
//
// Attribution: the editor page also has background /api/entities callers
// (Sidebar, TagEditor, reminders/onboarding, entity-changed refetches after
// autosave), so we wrap window.fetch via addInitScript and record a stack per
// /api/entities call. The picker call site is discovered once per run (open a
// mention on a settled page and take the first lazy-chunk frame); requests from
// that call site are the picker's, the rest are reported separately.
import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';
import fs from 'node:fs';

const base = process.argv[2] || 'http://localhost:3976';
const label = process.argv[3] || 'env';
const jsonIdx = process.argv.indexOf('--json');
const outFile = jsonIdx > 0 ? process.argv[jsonIdx + 1] : null;
const DEBUG = !!process.env.DEBUG_REQ;
const stamp = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PAUSE = 450; // > 200ms debounce

async function api(path, opts = {}) {
	const res = await fetch(`${base}/api${path}`, {
		headers: { 'content-type': 'application/json' },
		...opts,
	});
	if (!res.ok) throw new Error(`${opts.method || 'GET'} ${path} -> ${res.status}`);
	return res.status === 204 ? null : res.json();
}

const created = [];
async function createEntity(data) {
	const e = await api('/entities', { method: 'POST', body: JSON.stringify(data) });
	created.push(e.id);
	return e;
}

function instrument() {
	// First lazy-chunk frame (EntityDetail/editor bundle) identifies the call
	// site; Sidebar/TagEditor/picker each have a distinct file:line:col.
	window.__callerFrame = (stack) => {
		const m = String(stack || '').match(/\/assets\/([^/]+\.js):(\d+):(\d+)/g);
		if (!m) return null;
		const first = m.find((x) => /\/assets\/(EntityDetail|editor)-/.test(x));
		return first || null;
	};
	window.__longTasks = [];
	try {
		new PerformanceObserver((list) => {
			for (const e of list.getEntries()) {
				window.__longTasks.push({ start: e.startTime, dur: e.duration });
			}
		}).observe({ entryTypes: ['longtask'] });
	} catch {}
	const origFetch = window.fetch;
	window.__entityFetches = [];
	window.fetch = function (input, init) {
		let pathname = '';
		let search = '';
		try {
			const u = new URL(typeof input === 'string' ? input : input.url, location.href);
			pathname = u.pathname;
			search = u.search;
		} catch {}
		const isList = pathname === '/api/entities';
		const stack = isList ? new Error().stack || '' : '';
		const promise = origFetch.apply(this, arguments);
		if (isList) {
			const entry = {
				t: performance.now(),
				url: pathname + search,
				stack,
				status: 0,
				bytes: 0,
				tHeaders: null,
			};
			window.__entityFetches.push(entry);
			promise
				.then((res) => {
					entry.status = res.status;
					entry.bytes = parseInt(res.headers.get('content-length') || '0', 10) || 0;
					entry.tHeaders = performance.now();
				})
				.catch((e) => {
					entry.error = String(e);
				});
		}
		return promise;
	};
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
let context = null;
let page = null;

async function freshPage() {
	if (context) await context.close().catch(() => {});
	context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	await context.addInitScript(instrument);
	page = await context.newPage();
	page.on('pageerror', (e) => console.log('PAGEERROR', String(e.message || e).slice(0, 200)));
	if (DEBUG) {
		page.on('response', (r) => {
			if (r.url().includes('/links') || (r.request().method() !== 'GET' && r.url().includes('/api/entities')))
				console.log('RESP', r.status(), r.request().method(), r.url().replace(base, ''));
		});
	}
}

const scenarios = [];
let pickerFrame = null;

async function discoverPickerFrame() {
	const src = await createEntity({ type: 'note', title: `PerfSrc frame ${stamp}` });
	await freshPage();
	await page.goto(`${base}/entity/${src.id}`);
	const editor = page.locator('.ProseMirror');
	await editor.waitFor({ state: 'visible', timeout: 90000 });
	await sleep(1500);
	await page.evaluate(() => {
		window.__entityFetches.length = 0;
	});
	await editor.click();
	await page.keyboard.type('@');
	const deadline = Date.now() + 15000;
	let frame = null;
	while (Date.now() < deadline) {
		await sleep(150);
		frame = await page.evaluate(() => {
			const cf = window.__callerFrame;
			const f = window.__entityFetches.find((e) => cf(e.stack));
			return f ? cf(f.stack) : null;
		});
		if (frame) break;
	}
	await page.keyboard.press('Escape');
	await sleep(100);
	await context.close().catch(() => {});
	context = null;
	page = null;
	return frame;
}

async function runScenario(name, { open, typeQuery, close, keepOpen = false, throttle = null }) {
	const src = await createEntity({
		type: 'note',
		title: `PerfSrc ${name} ${stamp}`,
	});
	await freshPage();
	if (throttle) {
		const cdp = await context.newCDPSession(page);
		await cdp.send('Network.enable');
		await cdp.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: throttle.latencyMs ?? 150,
			downloadThroughput: (throttle.mbps * 1024 * 1024) / 8,
			uploadThroughput: (throttle.mbps * 1024 * 1024) / 8,
		});
	}
	await page.goto(`${base}/entity/${src.id}`);
	const editor = page.locator('.ProseMirror');
	await editor.waitFor({ state: 'visible', timeout: 90000 });
	await editor.click();
	await sleep(1000); // settle initial editor load
	await page.evaluate(() => {
		window.__entityFetches.length = 0;
		window.__longTasks.length = 0;
		window.__t0 = performance.now();
	});
	const t0 = Date.now();
	await open(editor);
	await sleep(PAUSE);
	await typeQuery();
	const tLastKey = Date.now();
	await sleep(PAUSE);
	// "Lo Zebra" matches query "lo" but not "lorem", so the target becoming the
	// FIRST item proves the final query filter has been applied.
	let visible = false;
	let visibleMs = null;
	let afterLastKeyMs = null;
	try {
		await page.waitForFunction(
			(title) => {
				const items = document.querySelectorAll('.entity-link-item:not(.entity-link-create)');
				return items.length > 0 && items[0].textContent.includes(title);
			},
			`Lorem Rem Target ${stamp}`,
			{ timeout: 90000 },
		);
		visible = true;
		visibleMs = Date.now() - t0;
		afterLastKeyMs = Date.now() - tLastKey;
	} catch {}
	// Wait for in-flight /api/entities responses to report headers so byte
	// totals include the fetch fired right before the snapshot.
	{
		const deadline = Date.now() + 60000;
		while (Date.now() < deadline) {
			const pending = await page.evaluate(
				() => window.__entityFetches.filter((e) => !e.tHeaders && !e.error).length,
			);
			if (pending === 0) break;
			await sleep(150);
		}
	}
	const fetched = await page.evaluate(() =>
		window.__entityFetches.map((e) => ({ ...e, caller: window.__callerFrame(e.stack) })),
	);
	const longTasks = await page.evaluate(() =>
		window.__longTasks.filter((e) => e.start >= window.__t0).map((e) => Math.round(e.dur)),
	);
	await close();
	await sleep(100);
	const isPicker = (f) => !!pickerFrame && f.caller === pickerFrame;
	const picker = fetched.filter(isPicker);
	const background = fetched.filter((f) => !isPicker(f));
	const sumBytes = (a) => a.reduce((s, r) => s + r.bytes, 0);
	const pickerBytes = sumBytes(picker);
	const backgroundBytes = sumBytes(background);
	scenarios.push({
		name,
		pickerRequests: picker.length,
		pickerBytes,
		backgroundRequests: background.length,
		backgroundBytes,
		backgroundCallers: background.map((b) => b.caller),
		visible,
		visibleMs,
		afterLastKeyMs,
		longTasksMs: longTasks.reduce((s, d) => s + d, 0),
		longTasksMaxMs: longTasks.length ? Math.max(...longTasks) : 0,
		longTasks,
	});
	console.log(
		`[${label}] ${name}: picker /api/entities requests=${picker.length} bytes=${(pickerBytes / 1048576).toFixed(2)}MiB | background requests=${background.length} bytes=${(backgroundBytes / 1048576).toFixed(2)}MiB | visible=${visible} visibleMs=${visibleMs} afterLastKeyMs=${afterLastKeyMs} longTasks=${longTasks.length} total=${longTasks.reduce((s, d) => s + d, 0)}ms max=${longTasks.length ? Math.max(...longTasks) : 0}ms`,
	);
	if (!keepOpen) {
		await context.close().catch(() => {});
		context = null;
		page = null;
	}
	return { src, visible };
}

let summary = null;
try {
	pickerFrame = await discoverPickerFrame();
	console.log(`[${label}] picker call-site frame: ${pickerFrame}`);

	// Target notes: target matches queries "lo" and "lorem"; the newer decoy
	// matches "lo" only, so the target being first means the final query applied.
	const target = await createEntity({ type: 'note', title: `Lorem Rem Target ${stamp}` });
	await createEntity({ type: 'note', title: `Lo Zebra ${stamp}` });

	// 1. Mention popup: type "@" pause "lo" pause "rem" pause -> Escape
	const mentionRes = await runScenario('mention-@', {
		open: async () => {
			await page.keyboard.type('@');
		},
		typeQuery: async () => {
			await page.keyboard.type('lo');
			await sleep(PAUSE);
			await page.keyboard.type('rem');
		},
		close: async () => {
			await page.keyboard.press('Escape');
		},
		keepOpen: true,
	});
	// Verify insertion still creates the chip + backlink (fresh mention on same note).
	{
		const editor = page.locator('.ProseMirror');
		await editor.click();
		await page.keyboard.press('End');
		await sleep(200);
		const fullTitle = `Lorem Rem Target ${stamp}`;
		await page.keyboard.type(` @${fullTitle}`);
		await page.waitForFunction(
			(title) => {
				const items = document.querySelectorAll('.entity-link-item:not(.entity-link-create)');
				return items.length > 0 && items[0].textContent.includes(title);
			},
			fullTitle,
			{ timeout: 90000 },
		);
		await page.keyboard.press('Enter');
		await sleep(300);
		const chip = await editor.locator('[data-entity-chip]').count();
		const chipId = await editor
			.locator('[data-entity-chip]')
			.first()
			.getAttribute('data-id')
			.catch(() => null);
		let backlinked = false;
		let srcContent = '';
		const deadline = Date.now() + 20000;
		while (Date.now() < deadline) {
			const data = await api(`/entities/${target.id}`);
			backlinked = data.backlinks.some((b) => b.id === mentionRes.src.id);
			const srcData = await api(`/entities/${mentionRes.src.id}`);
			srcContent = srcData.content;
			if (backlinked && srcContent.includes(target.id)) break;
			await sleep(300);
		}
		scenarios.push({
			name: 'mention-insert',
			chip,
			chipId,
			targetId: target.id,
			chipMatchesTarget: chipId === target.id,
			backlinked,
			savedChipInContent: srcContent.includes(target.id),
		});
		console.log(
			`[${label}] mention-insert: chip=${chip} chipId=${chipId} targetId=${target.id} savedChipInContent=${srcContent.includes(target.id)} backlinked=${backlinked}`,
		);
		await context.close().catch(() => {});
		context = null;
		page = null;
	}

	// 2. Double-bracket mention popup: "[[" pause "lo" pause "rem" pause -> Escape
	await runScenario('mention-[[', {
		open: async () => {
			await page.keyboard.type('[[');
		},
		typeQuery: async () => {
			await page.keyboard.type('lo');
			await sleep(PAUSE);
			await page.keyboard.type('rem');
		},
		close: async () => {
			await page.keyboard.press('Escape');
		},
	});

	// 3. /entity slash "Link Entity" picker: "/entity" Enter, "lo" pause "rem" pause -> Escape
	await runScenario('/entity-slash', {
		open: async () => {
			await page.keyboard.type('/entity');
			await page.keyboard.press('Enter');
			await page.locator('.entity-link-search').waitFor({ state: 'visible' });
		},
		typeQuery: async () => {
			await page.keyboard.type('lo');
			await sleep(PAUSE);
			await page.keyboard.type('rem');
		},
		close: async () => {
			await page.keyboard.press('Escape');
		},
	});

	// 4. /page embed picker: "/page" Enter, "lo" pause "rem" pause -> Escape
	await runScenario('/page-embed', {
		open: async () => {
			await page.keyboard.type('/page');
			await page.keyboard.press('Enter');
			await page.locator('.entity-link-search').waitFor({ state: 'visible' });
		},
		typeQuery: async () => {
			await page.keyboard.type('lo');
			await sleep(PAUSE);
			await page.keyboard.type('rem');
		},
		close: async () => {
			await page.keyboard.press('Escape');
		},
	});

	// Optional throttled mention run (CDP bandwidth/latency throttle)
	const mbps = parseFloat(process.env.THROTTLE_MBPS || '0');
	if (mbps > 0) {
		const latency = parseInt(process.env.THROTTLE_LATENCY_MS || '150', 10);
		await runScenario(`mention-@-throttle-${mbps}mbps`, {
			open: async () => {
				await page.keyboard.type('@');
			},
			typeQuery: async () => {
				await page.keyboard.type('lo');
				await sleep(PAUSE);
				await page.keyboard.type('rem');
			},
			close: async () => {
				await page.keyboard.press('Escape');
			},
			throttle: { mbps, latencyMs: latency },
		});
	}

	summary = { label, base, scenarios };
} finally {
	for (const id of created) {
		try {
			await api(`/entities/${id}/permanent`, { method: 'DELETE' });
		} catch {}
	}
	if (context) await context.close().catch(() => {});
	await browser.close().catch(() => {});
	console.log(`[${label}] cleaned ${created.length} entities`);
}
if (outFile && summary) fs.writeFileSync(outFile, JSON.stringify(summary, null, 2));
