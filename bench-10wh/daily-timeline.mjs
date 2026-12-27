#!/usr/bin/env node
// 10WH timeline-events benchmark: Daily page load + timeline actions.
//
// Measures network requests/bytes (CDP, encodedDataLength = headers+body) and
// main-thread task time for the daily timeline panel:
//   load, toggle plan checkbox, inline edit, add entry, delete entry,
//   toggle auto (due-dated entity) entry.
//
// Usage:
//   node bench-10wh/daily-timeline.mjs --base http://localhost:3984 \
//        --label base-large --trials 3 --out bench-10wh/results/base-large.json
//
// The script creates a sandbox daily note (2099-08-08), 3 plan rows and 2
// due-dated entities, resets them before each trial, and permanently deletes
// everything in a finally block. It only ever talks to the --base server.

import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
	const a = process.argv[i];
	if (a.startsWith('--')) {
		const k = a.slice(2);
		const v = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : true;
		args[k] = v;
	}
}
const BASE = String(args.base || 'http://localhost:3984').replace(/\/$/, '');
const LABEL = String(args.label || 'run');
const TRIALS = Number(args.trials || 3);
const OUT = args.out ? String(args.out) : null;
const CPU = Number(args.cpu || 1);
const SANDBOX_DATE = '2099-08-08';
const PREFIX = 'ZZ Bench 10wh';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n, d = 1) => +Number(n).toFixed(d);

async function api(p, opts = {}) {
	const res = await fetch(BASE + '/api' + p, {
		headers: { 'Content-Type': 'application/json' },
		...opts,
	});
	const text = await res.text();
	let data = null;
	try {
		data = text ? JSON.parse(text) : null;
	} catch {
		data = text;
	}
	if (!res.ok) throw new Error(`${opts.method || 'GET'} ${p} -> ${res.status} ${text.slice(0, 200)}`);
	return data;
}

async function cleanupFixture() {
	// Due entities created by this script (search excludes daily notes).
	try {
		const hits = await api(`/entities?q=${encodeURIComponent(PREFIX)}`);
		for (const e of hits || []) {
			if (String(e.title || '').startsWith(PREFIX)) {
				await api(`/entities/${e.id}/permanent`, { method: 'DELETE' }).catch(() => {});
			}
		}
	} catch {}
	// Sandbox daily + its timeline rows.
	try {
		const daily = await api(`/daily/${SANDBOX_DATE}?create=0`);
		if (daily?.id) {
			const rows = await api(`/entities/${daily.id}/timeline`).catch(() => []);
			for (const r of rows || []) {
				await api(`/entities/${daily.id}/timeline/${r.id}`, { method: 'DELETE' }).catch(() => {});
			}
			await api(`/entities/${daily.id}/permanent`, { method: 'DELETE' }).catch(() => {});
		}
	} catch {}
}

async function setupFixture() {
	await cleanupFixture();
	const daily = await api(`/daily/${SANDBOX_DATE}`, { method: 'POST' });
	const entries = [];
	for (const e of [
		{ t: '08:00', text: `${PREFIX} plan A`, kind: 'timed' },
		{ t: '10:00', text: `${PREFIX} plan B`, kind: 'timed' },
		{ t: '', text: `${PREFIX} ordered C`, kind: 'ordered', position: 960 },
	]) {
		entries.push(await api(`/entities/${daily.id}/timeline`, { method: 'POST', body: JSON.stringify(e) }));
	}
	const dueTask = await api('/entities', {
		method: 'POST',
		body: JSON.stringify({ type: 'task', title: `${PREFIX} due task`, due_date: `${SANDBOX_DATE}T13:00` }),
	});
	const dueEvent = await api('/entities', {
		method: 'POST',
		body: JSON.stringify({ type: 'event', title: `${PREFIX} due event`, due_date: SANDBOX_DATE }),
	});
	return { daily, entries, dueTask, dueEvent };
}

class Recorder {
	constructor(cdp) {
		this.reqs = new Map();
		this.seq = 0;
		this.active = false;
		cdp.on('Network.requestWillBeSent', (e) => {
			if (this.active) this.seq++;
			this.reqs.set(e.requestId, {
				id: e.requestId,
				url: e.request.url.replace(BASE, ''),
				method: e.request.method,
				type: e.type,
				start: e.timestamp,
				status: null,
				bytes: 0,
				done: false,
				failed: null,
			});
		});
		cdp.on('Network.responseReceived', (e) => {
			const r = this.reqs.get(e.requestId);
			if (r) {
				r.status = e.response.status;
				r.mime = e.response.mimeType;
			}
		});
		cdp.on('Network.loadingFinished', (e) => {
			if (this.active) this.seq++;
			const r = this.reqs.get(e.requestId);
			if (r) {
				r.bytes = e.encodedDataLength;
				r.done = true;
				r.end = e.timestamp;
			}
		});
		cdp.on('Network.loadingFailed', (e) => {
			if (this.active) this.seq++;
			const r = this.reqs.get(e.requestId);
			if (r) {
				r.failed = e.errorText;
				r.done = true;
				r.end = e.timestamp;
			}
		});
	}
	reset() {
		this.reqs = new Map();
		this.seq = 0;
		this.active = true;
	}
	pending() {
		let n = 0;
		for (const r of this.reqs.values()) if (!r.done) n++;
		return n;
	}
	list() {
		return [...this.reqs.values()];
	}
	summary({ includeHealth = false } = {}) {
		const all = this.list();
		const l = all.filter((r) => includeHealth || !/\/api\/health(\?|$)/.test(r.url));
		const byUrl = {};
		let total = 0;
		for (const r of l) {
			const p = r.url.split('?')[0];
			const k = `${r.method} ${p}`;
			if (!byUrl[k]) byUrl[k] = { n: 0, bytes: 0, ms: 0, status: 0 };
			byUrl[k].n++;
			byUrl[k].bytes += r.bytes || 0;
			byUrl[k].ms = Math.max(byUrl[k].ms, r.end && r.start ? Math.round((r.end - r.start) * 1000) : 0);
			byUrl[k].status = r.status || (r.failed ? r.failed : 0);
			total += r.bytes || 0;
		}
		return {
			requests: l.length,
			bytes: total,
			mb: round(total / 1048576, 3),
			byUrl,
			detail: l.map((r) => ({
				m: r.method,
				u: r.url,
				status: r.status,
				bytes: r.bytes || 0,
				ms: r.end && r.start ? Math.round((r.end - r.start) * 1000) : null,
			})),
		};
	}
}

async function waitQuiet(rec, { idle = 500, timeout = 120000 } = {}) {
	const start = Date.now();
	let lastChange = Date.now();
	let lastSeq = -1;
	while (Date.now() - start < timeout) {
		const pending = rec.pending();
		const seq = rec.seq;
		if (pending === 0 && seq === lastSeq) {
			if (Date.now() - lastChange >= idle) return true;
		} else {
			lastChange = Date.now();
			lastSeq = seq;
		}
		await sleep(40);
	}
	return false;
}

async function perfMetrics(cdp) {
	const { metrics } = await cdp.send('Performance.getMetrics');
	const o = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
	return {
		taskMs: o.TaskDuration * 1000,
		scriptMs: o.ScriptDuration * 1000,
		layoutMs: o.LayoutDuration * 1000,
		heapMB: round(o.JSHeapUsedSize / 1048576, 1),
		nodes: o.Nodes,
	};
}

async function longTasks(page) {
	return page.evaluate(() => (window.__longtasks || []).map((t) => ({ ...t })));
}

function rowByText(page, text) {
	return page.locator('.timeline-entry', {
		has: page.locator('.timeline-text-view', { hasText: text }),
	});
}

async function measure(page, cdp, rec, label, action, waitUi) {
	// Let any prior async work settle before marking the start.
	await sleep(300);
	await waitQuiet(rec, { idle: 350, timeout: 60000 });
	rec.reset();
	const before = await perfMetrics(cdp);
	const t0 = Date.now();
	await action();
	await waitUi();
	const uiEnd = Date.now();
	const afterUi = await perfMetrics(cdp);
	const uiMs = uiEnd - t0;
	const quiet = await waitQuiet(rec, { idle: 700, timeout: 180000 });
	const settleMs = Date.now() - t0;
	const after = await perfMetrics(cdp);
	const lt = await longTasks(page);
	const wallStart = t0 - 50;
	const inWindow = lt.filter((t) => {
		const startEpoch = (t.startEpoch ?? 0) >= wallStart && (t.startEpoch ?? 0) <= uiEnd + 20;
		return startEpoch;
	});
	const summary = rec.summary();
	return {
		label,
		uiMs,
		settleMs,
		quiet,
		requests: summary.requests,
		bytes: summary.bytes,
		mb: summary.mb,
		byUrl: summary.byUrl,
		taskMsToUi: round(afterUi.taskMs - before.taskMs, 1),
		scriptMsToUi: round(afterUi.scriptMs - before.scriptMs, 1),
		layoutMsToUi: round(afterUi.layoutMs - before.layoutMs, 1),
		taskMsSettle: round(after.taskMs - before.taskMs, 1),
		heapMB: after.heapMB,
		longTasksMs: round(inWindow.reduce((s, t) => s + t.dur, 0), 1),
		longTasksCount: inWindow.length,
		maxLongTaskMs: round(inWindow.reduce((s, t) => Math.max(s, t.dur), 0), 1),
		requestsDetail: summary.detail,
	};
}

async function runTrial(browser, trial) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	page.setDefaultTimeout(120000);
	const cdp = await context.newCDPSession(page);
	await cdp.send('Network.enable');
	await cdp.send('Performance.enable');
	if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
	await page.addInitScript(() => {
		window.__longtasks = [];
		try {
			const obs = new PerformanceObserver((list) => {
				for (const e of list.getEntries()) {
					window.__longtasks.push({
						startEpoch: performance.timeOrigin + e.startTime,
						dur: e.duration,
					});
				}
			});
			obs.observe({ entryTypes: ['longtask'] });
		} catch {}
	});
	const rec = new Recorder(cdp);

	// --- load ---
	rec.reset();
	const t0 = Date.now();
	await page.goto(`${BASE}/daily?date=${SANDBOX_DATE}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
	await page.locator('.timeline-panel').waitFor({ state: 'visible' });
	await page.locator('.daily-split-left .ProseMirror').waitFor({ state: 'visible' });
	await page.waitForFunction(
		() => document.querySelectorAll('.timeline-entry:not(.new-row)').length >= 5,
		null,
		{ timeout: 120000 },
	);
	// let QuickNote's deferred mount (1.2s timer) + any idle work finish
	await page.locator('.quick-note-toggle').waitFor({ state: 'visible' });
	await waitQuiet(rec, { idle: 1200, timeout: 180000 });
	await sleep(1200);
	await waitQuiet(rec, { idle: 1200, timeout: 180000 });
	const load = {
		label: 'load',
		wallMs: Date.now() - t0,
		...rec.summary(),
	};

	const actions = {};

	// --- 1. toggle plan checkbox (plan A) ---
	{
		const row = (await rowByText(page, `${PREFIX} plan A`)).first();
		actions.togglePlan = await measure(
			page,
			cdp,
			rec,
			'togglePlan',
			async () => {
				await row.locator('.timeline-check').click({ force: true });
			},
			async () => {
				await page.waitForFunction(
					(t) =>
						[...document.querySelectorAll('.timeline-entry.done')].some((el) =>
							el.textContent.includes(t),
						),
					`${PREFIX} plan A`,
					{ timeout: 120000 },
				);
			},
		);
		const persisted = await api(`/entities/${(await api(`/daily/${SANDBOX_DATE}?create=0`)).id}/timeline`);
		const rowA = persisted.find((r) => r.text === `${PREFIX} plan A`);
		actions.togglePlan.persistedDone = !!(rowA && rowA.done);
	}

	// --- 2. inline edit plan B text ---
	{
		const row = (await rowByText(page, `${PREFIX} plan B`)).first();
		const editedText = `${PREFIX} plan B edited`;
		actions.inlineEdit = await measure(
			page,
			cdp,
			rec,
			'inlineEdit',
			async () => {
				await row.locator('.timeline-text-view').click();
				const editor = page.locator(
					'.timeline-track .timeline-entry:not(.new-row) input.timeline-text',
				);
				await editor.waitFor({ state: 'visible' });
				await editor.fill(editedText);
				await page.keyboard.press('Enter');
			},
			async () => {
				await rowByText(page, editedText).first().waitFor({ state: 'visible' });
			},
		);
		const persisted = await api(`/entities/${(await api(`/daily/${SANDBOX_DATE}?create=0`)).id}/timeline`);
		actions.inlineEdit.persistedText = persisted.some((r) => r.text === editedText);
	}

	// --- 3. add entry (click left side of track at 18:00) ---
	{
		const newText = `${PREFIX} plan D`;
		actions.addEntry = await measure(
			page,
			cdp,
			rec,
			'addEntry',
			async () => {
				const track = page.locator('.timeline-track');
				const box = await track.boundingBox();
				await track.click({ position: { x: 60, y: (18 / 24) * box.height } });
				await page.locator('.timeline-entry.new-row').waitFor({ state: 'visible' });
				await page.locator('.timeline-entry.new-row .timeline-text').fill(newText);
				await page.keyboard.press('Enter');
			},
			async () => {
				await rowByText(page, newText).first().waitFor({ state: 'visible' });
			},
		);
		const persisted = await api(`/entities/${(await api(`/daily/${SANDBOX_DATE}?create=0`)).id}/timeline`);
		actions.addEntry.persistedText = persisted.some((r) => r.text === newText);
	}

	// --- 4. delete added entry ---
	{
		const newText = `${PREFIX} plan D`;
		const row = (await rowByText(page, newText)).first();
		actions.deleteEntry = await measure(
			page,
			cdp,
			rec,
			'deleteEntry',
			async () => {
				await row.hover();
				await row.locator('.timeline-entry-del').click();
			},
			async () => {
				await page.waitForFunction(
					(t) =>
						![...document.querySelectorAll('.timeline-entry .timeline-text-view')].some((el) =>
							el.textContent.includes(t),
						),
					newText,
					{ timeout: 120000 },
				);
			},
		);
		const persisted = await api(`/entities/${(await api(`/daily/${SANDBOX_DATE}?create=0`)).id}/timeline`);
		actions.deleteEntry.persistedGone = !persisted.some((r) => r.text === newText);
	}

	// --- 5. toggle auto (due-dated entity) checkbox ---
	{
		const row = page.locator('.timeline-entry.auto', { hasText: `${PREFIX} due task` }).first();
		actions.toggleAuto = await measure(
			page,
			cdp,
			rec,
			'toggleAuto',
			async () => {
				await row.locator('.timeline-check').click({ force: true });
			},
			async () => {
				await page.waitForFunction(
					(t) =>
						[...document.querySelectorAll('.timeline-entry.auto.done')].some((el) =>
							el.textContent.includes(t),
						),
					`${PREFIX} due task`,
					{ timeout: 120000 },
				);
			},
		);
		const hits = await api(`/entities?q=${encodeURIComponent(PREFIX + ' due task')}`);
		const task = (hits || []).find((e) => e.title === `${PREFIX} due task`);
		actions.toggleAuto.persistedCompleted = !!(task && task.completed);
	}

	await context.close();
	return { trial, load, actions };
}

function median(nums) {
	const a = [...nums].sort((x, y) => x - y);
	if (!a.length) return 0;
	const m = Math.floor(a.length / 2);
	return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function foldTrials(trials) {
	const out = { load: {}, actions: {} };
	const loads = trials.map((t) => t.load);
	out.load = {
		requests: median(loads.map((l) => l.requests)),
		bytes: median(loads.map((l) => l.bytes)),
		mb: round(median(loads.map((l) => l.mb)), 3),
		wallMs: round(median(loads.map((l) => l.wallMs))),
		byUrl: loads[0].byUrl,
	};
	for (const k of Object.keys(trials[0].actions)) {
		const rows = trials.map((t) => t.actions[k]);
		out.actions[k] = {
			requests: median(rows.map((r) => r.requests)),
			bytes: median(rows.map((r) => r.bytes)),
			mb: round(median(rows.map((r) => r.mb)), 3),
			uiMs: round(median(rows.map((r) => r.uiMs))),
			settleMs: round(median(rows.map((r) => r.settleMs))),
			taskMsToUi: round(median(rows.map((r) => r.taskMsToUi)), 1),
			scriptMsToUi: round(median(rows.map((r) => r.scriptMsToUi)), 1),
			longTasksMs: round(median(rows.map((r) => r.longTasksMs)), 1),
			maxLongTaskMs: round(median(rows.map((r) => r.maxLongTaskMs)), 1),
			byUrl: rows[0].byUrl,
			checks: {
				persisted: rows.every(
					(r) =>
						r.persistedDone !== false &&
						r.persistedText !== false &&
						r.persistedGone !== false &&
						r.persistedCompleted !== false &&
						r.quiet,
				),
			},
		};
	}
	return out;
}

async function main() {
	await setupFixture();
	const browser = await chromium.launch({ headless: true });
	const trials = [];
	try {
		for (let i = 0; i < TRIALS; i++) {
			await setupFixture();
			const t = await runTrial(browser, i + 1);
			trials.push(t);
			console.log(
				`[${LABEL}] trial ${i + 1}/${TRIALS}: load ${t.load.requests} req / ${t.load.mb} MB in ${t.load.wallMs}ms; ` +
					Object.entries(t.actions)
						.map(([k, a]) => `${k} ${a.requests}req/${a.mb}MB ui=${a.uiMs}ms settle=${a.settleMs}ms`)
						.join('; '),
			);
		}
	} finally {
		await browser.close().catch(() => {});
		await cleanupFixture().catch(() => {});
	}
	const folded = foldTrials(trials);
	const result = { label: LABEL, base: BASE, trials: TRIALS, cpu: CPU, folded, raw: trials, at: new Date().toISOString() };
	console.log(`\n=== ${LABEL} (median of ${TRIALS}${CPU > 1 ? `, cpu ${CPU}x` : ''}) ===`);
	console.log(`load: ${folded.load.requests} req, ${folded.load.mb} MB, wall ${folded.load.wallMs} ms`);
	for (const [k, a] of Object.entries(folded.actions)) {
		console.log(
			`${k}: req=${a.requests} bytes=${a.bytes} (${a.mb} MB) uiMs=${a.uiMs} settleMs=${a.settleMs} taskToUi=${a.taskMsToUi}ms longTasks=${a.longTasksMs}ms(max ${a.maxLongTaskMs}) checks=${a.checks.persisted}`,
		);
		for (const [u, v] of Object.entries(a.byUrl)) {
			console.log(`    ${u} x${v.n} ${v.bytes} B (${round(v.bytes / 1048576, 2)} MB)`);
		}
	}
	console.log('\nload breakdown:');
	for (const [u, v] of Object.entries(folded.load.byUrl)) {
		console.log(`    ${u} x${v.n} ${v.bytes} B (${round(v.bytes / 1048576, 2)} MB)`);
	}
	if (OUT) {
		fs.mkdirSync(path.dirname(OUT), { recursive: true });
		fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
		console.log(`saved ${OUT}`);
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
