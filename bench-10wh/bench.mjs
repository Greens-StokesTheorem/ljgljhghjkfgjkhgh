// 10WH save-fanout benchmark: autosave fan-out, raw toggle no-op, card sync cost.
// usage: node bench.mjs <baseUrl> <dataset:large|bignote|small> <label> [modes] [samples]
// modes (comma separated): single,tabs,raw,cards
import { chromium, request } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';

const baseUrl = process.argv[2];
const dataset = process.argv[3] || 'large';
const label = process.argv[4] || 'run';
const modesArg = process.argv[5] || (dataset === 'small' ? 'cards' : 'single,tabs,raw');
const modes = modesArg.split(',');
const samples = Number(process.argv[6] || (dataset === 'small' ? 3 : 2));

const IDS = {
	large: 'e822a96f-6d99-4c12-ae9f-fcd89af272e9', // Long Note 110 (25KB JSON)
	bignote: 'e43ee556-52ed-4b40-8874-4903a5a09fcf', // Huge Master Note (~273KB JSON)
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function attachNet(page) {
	const client = await page.context().newCDPSession(page);
	await client.send('Network.enable');
	const reqs = new Map();
	const pending = new Set();
	const order = [];
	client.on('Network.requestWillBeSent', (e) => {
		const r = {
			id: e.requestId,
			url: e.request.url,
			method: e.request.method,
			t0: Date.now(),
			ts0: e.timestamp,
			postBytes: e.request.postData ? e.request.postData.length : 0,
		};
		reqs.set(e.requestId, r);
		pending.add(e.requestId);
		order.push(r);
	});
	client.on('Network.responseReceived', (e) => {
		const r = reqs.get(e.requestId);
		if (!r) return;
		r.status = e.response.status;
		r.headers = e.response.headers;
		r.tsResp = e.timestamp;
	});
	client.on('Network.loadingFinished', (e) => {
		const r = reqs.get(e.requestId);
		pending.delete(e.requestId);
		if (!r) return;
		r.bytes = e.encodedDataLength;
		r.tsEnd = e.timestamp;
		r.ms = Math.round((e.timestamp - r.ts0) * 1000);
	});
	client.on('Network.loadingFailed', (e) => {
		const r = reqs.get(e.requestId);
		pending.delete(e.requestId);
		if (!r) return;
		r.error = e.errorText;
		r.done = Date.now();
	});
	return {
		client,
		order,
		reqs,
		pending,
		reset() {
			order.length = 0;
			reqs.clear();
		},
	};
}

function apiReqs(list) {
	return list.filter((r) => r.url.includes('/api/') && !r.url.includes('/api/health'));
}

function summarize(list, base) {
	const reqs = apiReqs(list);
	const byKey = {};
	for (const r of reqs) {
		const path = r.url.replace(base, '').split('?')[0].replace(/\/[0-9a-f-]{36}/g, '/:id');
		const key = `${r.method} ${path}`;
		const b = (byKey[key] = byKey[key] || { n: 0, bytes: 0, postBytes: 0, maxMs: 0 });
		b.n++;
		b.bytes += r.bytes || 0;
		b.postBytes += r.postBytes || 0;
		b.maxMs = Math.max(b.maxMs, r.ms || 0);
	}
	return {
		requests: reqs.length,
		respBytes: reqs.reduce((a, r) => a + (r.bytes || 0), 0),
		postBytes: reqs.reduce((a, r) => a + (r.postBytes || 0), 0),
		byKey,
		list: reqs.map((r) => ({
			method: r.method,
			url: r.url.replace(base, ''),
			status: r.status,
			bytes: r.bytes || 0,
			postBytes: r.postBytes || 0,
			ms: r.ms || null,
		})),
	};
}

async function waitEditorReady(page, timeout = 120000) {
	await page.waitForFunction(
		() => {
			const pm = [...document.querySelectorAll('.ProseMirror')].find(
				(el) => el.offsetParent !== null,
			);
			return pm && pm.textContent && pm.textContent.length > 50;
		},
		null,
		{ timeout, polling: 100 },
	);
}

async function placeCaret(page) {
	const pos = await page.evaluate(() => {
		const pm = [...document.querySelectorAll('.ProseMirror')].find(
			(el) => el.offsetParent !== null,
		);
		const first = pm.querySelector('p') || pm;
		first.scrollIntoView({ block: 'center' });
		const r = first.getBoundingClientRect();
		return { x: r.left + 12, y: r.top + Math.min(r.height / 2, 12) };
	});
	await page.mouse.click(pos.x, pos.y);
	await sleep(200);
}

async function waitQuiet(page, net, quietMs = 1200, maxMs = 40000) {
	const t0 = Date.now();
	let quietSince = null;
	while (Date.now() - t0 < maxMs) {
		if (net.pending.size === 0) {
			if (quietSince == null) quietSince = Date.now();
			if (Date.now() - quietSince >= quietMs) return;
		} else quietSince = null;
		await sleep(150);
	}
}

function seedTabs(entityId) {
	const tabs = [
		{ id: 'tab_dash', type: 'page', page: 'dashboard', title: 'Dashboard' },
		{ id: 'tab_notes', type: 'page', page: 'notes', title: 'Notes' },
		{ id: 'tab_cal', type: 'page', page: 'calendar', title: 'Calendar' },
		{ id: 'tab_daily', type: 'page', page: 'daily', title: 'Daily' },
		{
			id: 'tab_ent',
			type: 'entity',
			entityId,
			title: 'Loading...',
			entityType: 'note',
			status: null,
		},
	];
	localStorage.setItem(
		'syncedspace_tabs',
		JSON.stringify({ tabs, activeTabId: 'tab_ent' }),
	);
	localStorage.setItem('syncedspace_drafts', '{}');
}

async function measureAutosave(browser, mode, id) {
	const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await ctx.newPage();
	if (mode === 'tabs') {
		await page.addInitScript(seedTabs, id);
	}
	const net = await attachNet(page);
	await page.goto(`${baseUrl}/entity/${id}`, { waitUntil: 'commit', timeout: 180000 });
	await waitEditorReady(page, 180000);
	await waitQuiet(page, net, 1500, 60000);
	await sleep(mode === 'tabs' ? 1000 : 300);
	const mountSummary = summarize(net.order, baseUrl);

	const runs = [];
	for (let i = 0; i < samples; i++) {
		await placeCaret(page);
		await sleep(250);
		net.reset();
		const text = ` x${i}${Date.now() % 10000}`;
		await page.keyboard.type(text, { delay: 15 });
		await sleep(4800);
		await waitQuiet(page, net, 1000, 40000);
		await sleep(200);
		const sum = summarize(net.order, baseUrl);
		const put = sum.list.find(
			(r) => r.method === 'PUT' && /^\/api\/entities\/[0-9a-f-]{36}$/.test(r.url),
		);
		const saveState = await page
			.locator('.editor-save-state')
			.first()
			.textContent()
			.catch(() => null);
		runs.push({
			requests: sum.requests,
			respBytes: sum.respBytes,
			postBytes: sum.postBytes,
			put: put ? { status: put.status, respBytes: put.bytes, reqBytes: put.postBytes, ms: put.ms } : null,
			byKey: sum.byKey,
			saveState: saveState?.trim() || null,
		});
	}
	await ctx.close();
	return {
		mode,
		dataset,
		label,
		mount: { requests: mountSummary.requests, respBytes: mountSummary.respBytes, byKey: mountSummary.byKey },
		runs,
	};
}

async function measureRaw(browser, id) {
	const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await ctx.newPage();
	const net = await attachNet(page);
	await page.goto(`${baseUrl}/entity/${id}`, { waitUntil: 'commit', timeout: 180000 });
	await waitEditorReady(page, 180000);
	await waitQuiet(page, net, 1500, 60000);
	await placeCaret(page);
	await sleep(300);
	net.reset();
	// display -> raw
	await page.keyboard.press('Alt+KeyP');
	await page.waitForSelector('textarea', { timeout: 30000 }).catch(() => {});
	await sleep(3200);
	await waitQuiet(page, net, 800, 30000);
	// raw -> display (no edits)
	await page.keyboard.press('Alt+KeyP');
	await sleep(3200);
	await waitQuiet(page, net, 800, 30000);
	const sum = summarize(net.order, baseUrl);
	await ctx.close();
	return {
		mode: 'raw',
		dataset,
		label,
		requests: sum.requests,
		respBytes: sum.respBytes,
		postBytes: sum.postBytes,
		putCount: sum.list.filter((r) => r.method === 'PUT').length,
		byKey: sum.byKey,
		list: sum.list,
	};
}

async function measureCards(browser) {
	const api = await request.newContext({ baseURL: baseUrl });
	const cards = Array.from({ length: 50 }, (_, i) => ({
		front: `Bench front ${i} ${Date.now()}`,
		back: `Bench back ${i}`,
	}));
	const doc = {
		type: 'doc',
		content: [
			{ type: 'paragraph', content: [{ type: 'text', text: 'Fifty card deck' }] },
			...cards.map((c) => ({ type: 'flashcard', attrs: { front: c.front, back: c.back } })),
			{ type: 'paragraph' },
		],
	};
	const created = await api.post('/api/entities', {
		data: { type: 'note', title: `Bench 50 cards ${Date.now()}`, content: JSON.stringify(doc) },
	});
	const entity = await created.json();
	const id = entity.id;

	const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await ctx.newPage();
	const net = await attachNet(page);
	await page.goto(`${baseUrl}/entity/${id}`, { waitUntil: 'commit', timeout: 180000 });
	await waitEditorReady(page, 180000);
	await waitQuiet(page, net, 1200, 30000);
	// Warm-up save: first save always syncs cards (last-synced is unset).
	await placeCaret(page);
	await page.keyboard.type(' warm', { delay: 15 });
	await sleep(6000);
	await waitQuiet(page, net, 800, 10000);

	const runs = [];
	for (let i = 0; i < samples; i++) {
		await placeCaret(page);
		await sleep(250);
		net.reset();
		await page.keyboard.type(` c${i}${Date.now() % 10000}`, { delay: 15 });
		await sleep(4800);
		await waitQuiet(page, net, 800, 20000);
		const sum = summarize(net.order, baseUrl);
		const put = sum.list.find((r) => r.method === 'PUT');
		const cardSync = sum.list.find((r) => r.url === '/api/cards/sync');
		runs.push({
			requests: sum.requests,
			respBytes: sum.respBytes,
			postBytes: sum.postBytes,
			put: put ? { status: put.status, respBytes: put.bytes, reqBytes: put.postBytes, ms: put.ms } : null,
			cardSync: cardSync
				? { status: cardSync.status, respBytes: cardSync.bytes, reqBytes: cardSync.postBytes, ms: cardSync.ms }
				: null,
			byKey: sum.byKey,
		});
	}
	await ctx.close();
	await api.delete(`/api/entities/${id}/permanent`);
	await api.dispose();
	return { mode: 'cards', dataset: 'small', label, entityId: id, runs };
}

const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] });
const results = [];
try {
	for (const mode of modes) {
		if (mode === 'single') results.push(await measureAutosave(browser, 'single', IDS[dataset]));
		else if (mode === 'tabs') results.push(await measureAutosave(browser, 'tabs', IDS[dataset]));
		else if (mode === 'raw') results.push(await measureRaw(browser, IDS[dataset]));
		else if (mode === 'cards') results.push(await measureCards(browser));
	}
} finally {
	await browser.close();
}
function med(rows, pick) {
	const vals = rows.map(pick).filter((v) => typeof v === 'number').sort((a, b) => a - b);
	if (!vals.length) return null;
	const mid = Math.floor(vals.length / 2);
	return vals.length % 2 ? vals[mid] : Math.round((vals[mid - 1] + vals[mid]) / 2);
}
const summary = results.map((r) => {
	if (r.mode === 'raw') return { ...r, keyList: r.list };
	const rows = r.runs || [];
	return {
		mode: r.mode,
		dataset: r.dataset,
		label: r.label,
		samples: rows.length,
		medianRequests: med(rows, (x) => x.requests),
		medianRespBytes: med(rows, (x) => x.respBytes),
		medianPostBytes: med(rows, (x) => x.postBytes),
		medianPutMs: med(rows, (x) => x.put?.ms),
		medianCardSyncMs: med(rows, (x) => x.cardSync?.ms),
		cardSyncCalls: rows.filter((x) => x.cardSync).length,
		putCalls: rows.filter((x) => x.put).length,
	};
});
console.log(JSON.stringify({ label, dataset, baseUrl, results, summary }, null, 2));
