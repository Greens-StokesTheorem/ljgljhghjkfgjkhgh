// 10WH perf bench: frontend startup work (QuickNote deferral, lowlight trim, raw-toggle save).
// Usage:
//   node bench-10wh/startup-perf.mjs --base http://localhost:3967 --out results.json [--reps 3] [--only fast,cpu,slow3g,notes,quicknote,raw]
// Runs cold browser contexts against a prod build served by the backend (base URL).
import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';
import { writeFileSync } from 'node:fs';

const args = Object.fromEntries(
	process.argv.slice(2).reduce((acc, a, i, arr) => {
		if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
		return acc;
	}, []),
);
const BASE = args.base || 'http://localhost:3967';
const OUT = args.out || null;
const REPS = Number(args.reps || 3);
const ONLY = args.only ? String(args.only).split(',') : ['fast', 'cpu', 'slow3g', 'notes', 'quicknote', 'raw'];
const DS = args.ds ? String(args.ds).split(',') : ['large', 'bignote'];
const LONG_NOTE_ID = 'e822a96f-6d99-4c12-ae9f-fcd89af272e9'; // large.db, ~25KB JSON
const BIG_NOTE_ID = 'e43ee556-52ed-4b40-8874-4903a5a09fcf'; // bignote.db, ~273KB JSON

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => {
	const b = a.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((x, y) => x - y);
	if (!b.length) return null;
	const m = Math.floor(b.length / 2);
	return b.length % 2 ? b[m] : +( (b[m - 1] + b[m]) / 2 ).toFixed(1);
};

async function launch() {
	return chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] });
}

async function attachNet(page) {
	const client = await page.context().newCDPSession(page);
	await client.send('Network.enable');
	const reqs = new Map();
	const order = [];
	client.on('Network.requestWillBeSent', (e) => {
		const r = {
			id: e.requestId,
			url: e.request.url,
			method: e.request.method,
			type: e.type,
			t0: Date.now(),
			ts0: e.timestamp,
			postBytes: e.request.postData ? e.request.postData.length : 0,
		};
		reqs.set(e.requestId, r);
		order.push(r);
	});
	client.on('Network.responseReceived', (e) => {
		const r = reqs.get(e.requestId);
		if (!r) return;
		r.status = e.response.status;
		r.mime = e.response.mimeType;
		r.tsResp = e.timestamp;
	});
	client.on('Network.loadingFinished', (e) => {
		const r = reqs.get(e.requestId);
		if (!r) return;
		r.bytes = e.encodedDataLength;
		r.tsEnd = e.timestamp;
	});
	client.on('Network.loadingFailed', (e) => {
		const r = reqs.get(e.requestId);
		if (!r) return;
		r.error = e.errorText;
	});
	return {
		client,
		order,
		reqs,
		clear() {
			order.length = 0;
		},
	};
}

async function newColdPage(browser, { cpu = 1, slow3g = false } = {}) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	// Keep external font traffic from making runs flaky / bandwidth-variable.
	await context.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r) => r.abort());
	const page = await context.newPage();
	const net = await attachNet(page);
	await page.addInitScript(() => {
		window.__lt = [];
		try {
			new PerformanceObserver((l) => {
				for (const e of l.getEntries())
					window.__lt.push({ start: Math.round(e.startTime), dur: Math.round(e.duration) });
			}).observe({ entryTypes: ['longtask'] });
		} catch {}
	});
	if (cpu > 1) await net.client.send('Emulation.setCPUThrottlingRate', { rate: cpu });
	if (slow3g) {
		await net.client.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 150,
			downloadThroughput: (200 * 1024) / 8,
			uploadThroughput: (100 * 1024) / 8,
			connectionType: 'cellular3g',
		});
	}
	return { context, page, net };
}

async function collectPage(page, net) {
	const inPage = await page.evaluate(() => {
		const nav = performance.getEntriesByType('navigation')[0];
		const paint = performance.getEntriesByType('paint');
		const fcp = paint.find((p) => p.name === 'first-contentful-paint');
		const res = performance.getEntriesByType('resource').map((r) => ({
			name: r.name,
			initiatorType: r.initiatorType,
			start: Math.round(r.startTime),
			dur: Math.round(r.duration),
			transfer: r.transferSize,
			encoded: r.encodedBodySize,
		}));
		const js = res.filter((r) => /\/assets\/[^/]+\.js(\?|$)/.test(r.name));
		return {
			fcp: fcp ? Math.round(fcp.startTime) : null,
			domContentLoaded: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
			load: nav ? Math.round(nav.loadEventEnd || 0) : null,
			lt: window.__lt.slice(),
			js: js.map((r) => ({
				name: r.name.split('/').pop(),
				start: r.start,
				dur: r.dur,
				transfer: r.transfer,
				encoded: r.encoded,
			})),
			jsTransfer: js.reduce((a, r) => a + (r.transfer || 0), 0),
			jsEncoded: js.reduce((a, r) => a + (r.encoded || 0), 0),
			pmCount: document.querySelectorAll('.ProseMirror').length,
			qnEditor: !!document.querySelector('.quick-note-editor'),
			qnToggle: !!document.querySelector('.quick-note-toggle'),
		};
	});
	const finished = net.order.filter((r) => r.url.startsWith(BASE));
	const editorReq = finished.find((r) => /\/assets\/editor-[^/]+\.js/.test(r.url));
	return {
		...inPage,
		requests: finished.length,
		totalBytes: finished.reduce((a, r) => a + (r.bytes || 0), 0),
		editorChunk: editorReq
			? {
					url: editorReq.url.replace(BASE, ''),
					requestT: Math.round(editorReq.t0 - net._navT0),
					doneT: editorReq.tsEnd ? Math.round(editorReq.t0 - net._navT0 + (editorReq.tsEnd - editorReq.ts0) * 1000) : null,
					bytes: editorReq.bytes || 0,
					status: editorReq.status || null,
				}
			: null,
	};
}

function startupSummary(rec) {
	const lt = rec.lt;
	const win = lt.filter((x) => x.start >= 1100 && x.start <= 1600);
	const win2 = lt.filter((x) => x.start >= 1000 && x.start <= 1700);
	return {
		requests: rec.requests,
		totalBytes: rec.totalBytes,
		jsRequests: rec.js.length,
		jsTransfer: rec.jsTransfer,
		jsEncoded: rec.jsEncoded,
		editorChunkRequested: !!rec.editorChunk,
		editorChunk: rec.editorChunk,
		fcp: rec.fcp,
		contentMs: rec.contentMs,
		domContentLoaded: rec.domContentLoaded,
		load: rec.load,
		pmCount: rec.pmCount,
		ltWindow1100_1600: { n: win.length, total: +win.reduce((a, x) => a + x.dur, 0).toFixed(1), max: Math.max(0, ...win.map((x) => x.dur)) },
		ltWindow1000_1700: { n: win2.length, total: +win2.reduce((a, x) => a + x.dur, 0).toFixed(1), max: Math.max(0, ...win2.map((x) => x.dur)) },
		ltTotal: { n: lt.length, total: +lt.reduce((a, x) => a + x.dur, 0).toFixed(1), max: Math.max(0, ...lt.map((x) => x.dur)) },
		lt: lt.map((x) => `${x.start}:${x.dur}`).join(' '),
	};
}

async function gotoAndMeasure(browser, { path = '/', cpu = 1, slow3g = false, contentSel, settleMs = 4000, maxWait = 90000 }) {
	const { context, page, net } = await newColdPage(browser, { cpu, slow3g });
	try {
		net._navT0 = Date.now();
		const t0 = Date.now();
		await page.goto(BASE + path, { waitUntil: 'commit', timeout: 60000 });
		let contentMs = null;
		try {
			await page.waitForSelector(contentSel, { state: 'visible', timeout: maxWait });
			contentMs = Date.now() - t0;
		} catch {
			contentMs = null;
		}
		if (slow3g) {
			// Watch for the editor chunk: if requested, wait (bounded) for it to finish;
			// if not requested, linger 8s past content to prove none fires after mount.
			const contentAt = Date.now();
			const hardDeadline = contentAt + (contentMs == null ? 3000 : 30000);
			while (Date.now() < hardDeadline) {
				const ed = net.order.find((r) => /\/assets\/editor-[^/]+\.js/.test(r.url));
				if (ed && ed.tsEnd) break;
				if (!ed && contentMs != null && Date.now() - contentAt > 8000) break;
				await sleep(200);
			}
			await sleep(1200);
		} else {
			await sleep(settleMs);
		}
		const rec = await collectPage(page, net);
		rec.contentMs = contentMs;
		return { rec, summary: startupSummary(rec) };
	} finally {
		await context.close();
	}
}

async function quickNoteCheck(browser) {
	const { context, page, net } = await newColdPage(browser);
	const stamp = Date.now();
	const marker = `QuickNote Probe ${stamp}`;
	let createdId = null;
	const out = { marker };
	try {
		net._navT0 = Date.now();
		await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
		await page.waitForSelector('.quick-note-toggle', { state: 'visible', timeout: 30000 });
		await sleep(3000); // past the old 1.2s auto-mount
		out.editorBeforeOpen = net.order.some((r) => /\/assets\/editor-[^/]+\.js/.test(r.url));
		const tClick = Date.now();
		await page.locator('.quick-note-toggle').click();
		await page.waitForSelector('.quick-note-panel .ProseMirror', { state: 'visible', timeout: 30000 });
		out.openMs = Date.now() - tClick;
		await sleep(300);
		await page.locator('.quick-note-panel .ProseMirror').click();
		await page.keyboard.type(marker);
		await page.keyboard.press('Alt+Enter');
		await page.waitForSelector('.toast-message', { state: 'visible', timeout: 15000 });
		out.toast = await page.locator('.toast-message').first().innerText();
		await sleep(300);
		out.panelClosed = !(await page.locator('.quick-note-panel').isVisible().catch(() => false));
		out.editorAfterOpen = net.order.some((r) => /\/assets\/editor-[^/]+\.js/.test(r.url));
		// Verify via API and clean up
		const res = await fetch(`${BASE}/api/entities?q=${encodeURIComponent(marker)}`);
		const list = await res.json();
		const hit = list.find((e) => e.title === marker);
		if (hit) {
			createdId = hit.id;
			const full = await (await fetch(`${BASE}/api/entities/${hit.id}`)).json();
			out.created = true;
			out.contentHasMarker = String(full.content || '').includes(marker);
			out.categoryInbox = full.category_id || null;
		} else {
			out.created = false;
		}
		// Reopen: editor should be empty and mounted instantly (chunk cached)
		await page.locator('.quick-note-toggle').click();
		await page.waitForSelector('.quick-note-panel .ProseMirror', { state: 'visible', timeout: 30000 });
		out.reopenedEmpty = (await page.locator('.quick-note-panel .ProseMirror').innerText()).trim() === '';
		out.toggleVisible = await page.locator('.quick-note-toggle').isVisible();
	} catch (e) {
		out.error = String(e && e.message ? e.message : e);
	} finally {
		if (createdId) {
			const del = await fetch(`${BASE}/api/entities/${createdId}/permanent`, { method: 'DELETE' });
			out.cleanedUp = del.ok;
		}
		await context.close();
	}
	return out;
}

async function rawToggleCheck(browser, notePath, label) {
	const { context, page, net } = await newColdPage(browser);
	const out = { label, path: notePath };
	const puts = (list) =>
		list
			.filter((r) => r.method === 'PUT' && /\/api\/entities\/[^/]+$/.test(r.url))
			.map((r) => ({ bytes: r.bytes || 0, post: r.postBytes || 0, status: r.status || null }));
	try {
		await page.goto(BASE + notePath, { waitUntil: 'commit', timeout: 60000 });
		await page.waitForFunction(
			() => {
				const pm = [...document.querySelectorAll('.ProseMirror')].find((el) => el.offsetParent !== null);
				return pm && pm.textContent && pm.textContent.length > 50;
			},
			null,
			{ timeout: 120000, polling: 100 },
		);
		await sleep(3500);
		// 1) Alt+P into raw, no edits
		net.clear();
		let t = Date.now();
		await page.keyboard.press('Alt+KeyP');
		await page.waitForSelector('textarea.editor-markdown', { state: 'visible', timeout: 60000 });
		out.enterRawMs = Date.now() - t;
		await sleep(4500);
		out.putsOnEnterRaw = puts(net.order);
		// 2) Alt+P back to display, no edits
		net.clear();
		t = Date.now();
		await page.keyboard.press('Alt+KeyP');
		await page.waitForSelector('textarea.editor-markdown', { state: 'detached', timeout: 60000 });
		out.exitRawMs = Date.now() - t;
		await sleep(4500);
		out.putsOnExitRawUnchanged = puts(net.order);
		// 3) Change raw text, exit, expect a save with the change
		net.clear();
		await page.keyboard.press('Alt+KeyP');
		await page.waitForSelector('textarea.editor-markdown', { state: 'visible', timeout: 60000 });
		const editMarker = `RAWEDIT-${label}-${Date.now()}`;
		out.editMarker = editMarker;
		await page.locator('textarea.editor-markdown').click();
		await page.keyboard.press('Meta+ArrowDown');
		await page.keyboard.type(`\n${editMarker}`);
		await sleep(700);
		await page.keyboard.press('Alt+KeyP');
		await page.waitForSelector('textarea.editor-markdown', { state: 'detached', timeout: 60000 });
		await sleep(4500);
		out.putsOnExitRawEdited = puts(net.order);
		const id = notePath.split('/').pop();
		const full = await (await fetch(`${BASE}/api/entities/${id}`)).json();
		out.editPersisted = String(full.content || '').includes(editMarker);
	} catch (e) {
		out.error = String(e && e.message ? e.message : e);
	} finally {
		await context.close();
	}
	return out;
}

function summarizeRepeated(records) {
	const keys = [
		'requests',
		'totalBytes',
		'jsRequests',
		'jsTransfer',
		'jsEncoded',
		'fcp',
		'contentMs',
		'domContentLoaded',
		'load',
		'pmCount',
	];
	const out = { n: records.length };
	for (const k of keys) out[k] = median(records.map((r) => r[k]));
	out.editorChunkRequestedRuns = records.filter((r) => r.editorChunkRequested).length;
	out.editorChunkStartMedian = median(
		records.filter((r) => r.editorChunkRequested).map((r) => r.editorChunk.requestT),
	);
	out.editorChunkDoneMedian = median(
		records.filter((r) => r.editorChunkRequested && r.editorChunk.doneT != null).map((r) => r.editorChunk.doneT),
	);
	out.ltWindowTotalMedian = median(records.map((r) => r.ltWindow1100_1600.total));
	out.ltWindowMaxMedian = median(records.map((r) => r.ltWindow1100_1600.max));
	out.ltWindowNMedian = median(records.map((r) => r.ltWindow1100_1600.n));
	out.ltWindow1000_1700TotalMedian = median(records.map((r) => r.ltWindow1000_1700.total));
	out.ltWindow1000_1700MaxMedian = median(records.map((r) => r.ltWindow1000_1700.max));
	out.ltTotalMedian = median(records.map((r) => r.ltTotal.total));
	out.ltTotalMaxMedian = median(records.map((r) => r.ltTotal.max));
	out.jsChunks = records[0]?.js?.map((j) => `${j.name}@${j.start}ms/${j.transfer}B`).join(', ');
	return out;
}

const browser = await launch();
const results = { base: BASE, when: new Date().toISOString(), scenarios: {} };
const datasets = {
	large: { label: 'large', path: '/', noteId: LONG_NOTE_ID },
	bignote: { label: 'bignote', path: '/', noteId: BIG_NOTE_ID },
};

try {
	for (const ds of DS) {
		const d = datasets[ds];
		for (const mode of ['fast', 'cpu', 'slow3g', 'notes', 'ask']) {
			if (!ONLY.includes(mode)) continue;
			const reps = REPS;
			const runs = [];
			for (let i = 0; i < reps; i++) {
				const opts =
					mode === 'fast'
						? { path: '/', contentSel: '.summary-grid', settleMs: 4000 }
						: mode === 'cpu'
							? { path: '/', cpu: 4, contentSel: '.summary-grid', settleMs: 6000 }
							: mode === 'slow3g'
								? {
										path: '/',
										slow3g: true,
										contentSel: '.main-content .loading, .main-content .summary-grid',
										maxWait: 150000,
									}
								: mode === 'ask'
									? { path: '/ask', cpu: 4, contentSel: '.ask-page', settleMs: 5000 }
									: { path: '/notes', contentSel: '.notes-count', settleMs: 4000 };
				// /notes only needs one dataset (large)
				if (mode === 'notes' && ds === 'bignote') continue;
				const r = await gotoAndMeasure(browser, opts);
				runs.push(r.summary);
				process.stderr.write(`[${ds}/${mode}] run ${i + 1}: content=${r.summary.contentMs}ms editor=${r.summary.editorChunkRequested} js=${r.summary.jsTransfer}B\n`);
			}
			results.scenarios[`${ds}/${mode}`] = {
				median: summarizeRepeated(runs),
				runs,
			};
		}
	}
	if (ONLY.includes('quicknote')) {
		const runs = [];
		for (let i = 0; i < REPS; i++) runs.push(await quickNoteCheck(browser));
		results.scenarios.quicknote = { runs };
		process.stderr.write(`[quicknote] ${JSON.stringify(runs.map((r) => ({ before: r.editorBeforeOpen, after: r.editorAfterOpen, created: r.created, err: r.error })))}\n`);
	}
	if (ONLY.includes('raw')) {
		const runs = [];
		for (let i = 0; i < REPS; i++) runs.push(await rawToggleCheck(browser, `/entity/${BIG_NOTE_ID}`, `bignote-${i}`));
		results.scenarios.raw = { runs };
		process.stderr.write(`[raw] ${JSON.stringify(runs.map((r) => ({ enter: r.putsOnEnterRaw?.length, exit: r.putsOnExitRawUnchanged?.length, edited: r.putsOnExitRawEdited?.length, persisted: r.editPersisted, err: r.error })))}\n`);
	}
} finally {
	await browser.close();
}

const text = JSON.stringify(results, null, 1);
if (OUT) writeFileSync(OUT, text);
console.log(text);
