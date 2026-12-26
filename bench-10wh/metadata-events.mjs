#!/usr/bin/env node
// 10WH metadata-events benchmark: metadata edits with multiple mounted views.
//
// Measures CDP network (encodedDataLength = headers + body) and wall time for
// single metadata actions:
//   notesFavorite, titleEdit, tagAdd, dueDate, openLinkPicker, linkCreate,
//   linkDelete, boardToggle, subtaskToggle, multiTabFavorite, multiTabDueDate,
//   multiTabBoardToggle.
//
// Usage:
//   node bench-10wh/metadata-events.mjs --base http://localhost:3986 \
//        --label base-large --trials 3 --out bench-10wh/results/base-large.json
//   --flows notes,detail,board,multitab  (default all)
//
// Fixtures are created via the API and permanently deleted in a finally block.
// NEVER run this against the canonical app / real workspace DB.

import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';
import fs from 'node:fs';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
	const a = process.argv[i];
	if (a.startsWith('--')) {
		const k = a.slice(2);
		const v = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : true;
		args[k] = v;
	}
}
const BASE = String(args.base || 'http://localhost:3986').replace(/\/$/, '');
const LABEL = String(args.label || 'run');
const TRIALS = Math.max(1, Number(args.trials || 3));
const CPU = Math.max(1, Number(args.cpu || 1));
const OUT = args.out ? String(args.out) : null;
const FLOWS = String(args.flows || 'notes,detail,board,multitab').split(',').map((s) => s.trim()).filter(Boolean);
const PREFIX = `ZZMETA10WH ${Date.now()}`;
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

const fixtures = { ids: [] };
async function createEntity(data) {
	const e = await api('/entities', { method: 'POST', body: JSON.stringify(data) });
	fixtures.ids.push(e.id);
	return e;
}

async function cleanupFixtures() {
	for (const id of fixtures.ids.splice(0)) {
		await api(`/entities/${id}/permanent`, { method: 'DELETE' }).catch(() => {});
	}
}

function localISO(d = new Date()) {
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
		d.getDate(),
	).padStart(2, '0')}`;
}
function addDaysISO(days) {
	const d = new Date();
	d.setDate(d.getDate() + days);
	return localISO(d);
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
				r.done = true;
				r.end = e.timestamp;
				r.failed = e.errorText;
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
	summary() {
		const all = [...this.reqs.values()].filter((r) => !/\/api\/health(\?|$)/.test(r.url));
		const apiReqs = all.filter((r) => r.url.startsWith('/api/'));
		const byUrl = {};
		let total = 0;
		for (const r of apiReqs) {
			const p = r.url.split('?')[0];
			const k = `${r.method} ${p}`;
			if (!byUrl[k]) byUrl[k] = { n: 0, bytes: 0 };
			byUrl[k].n++;
			byUrl[k].bytes += r.bytes || 0;
			total += r.bytes || 0;
		}
		const listGets = apiReqs.filter(
			(r) =>
				r.method === 'GET' &&
				(r.url === '/api/entities' || r.url.startsWith('/api/entities?')),
		);
		const listBytes = listGets.reduce((s, r) => s + (r.bytes || 0), 0);
		return {
			requests: apiReqs.length,
			apiBytes: total,
			apiMB: round(total / 1048576, 3),
			listGets: listGets.length,
			listBytes,
			listMB: round(listBytes / 1048576, 3),
			byUrl,
			detail: apiReqs.map((r) => ({
				m: r.method,
				u: r.url,
				s: r.status,
				bytes: r.bytes || 0,
			})),
		};
	}
}

async function waitQuiet(rec, { idle = 500, timeout = 240000 } = {}) {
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

async function measure(rec, label, action, waitUi) {
	await waitQuiet(rec, { idle: 350, timeout: 120000 });
	rec.reset();
	const t0 = Date.now();
	await action();
	await waitUi();
	const uiMs = Date.now() - t0;
	const quiet = await waitQuiet(rec, { idle: 500, timeout: 240000 });
	const settleMs = Date.now() - t0;
	const s = rec.summary();
	return {
		label,
		uiMs,
		settleMs,
		quiet,
		requests: s.requests,
		apiBytes: s.apiBytes,
		apiMB: s.apiMB,
		listGets: s.listGets,
		listBytes: s.listBytes,
		listMB: s.listMB,
		byUrl: s.byUrl,
		detail: s.detail,
	};
}

async function newPage(browser) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	page.setDefaultTimeout(180000);
	const cdp = await context.newCDPSession(page);
	await cdp.send('Network.enable');
	if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
	const rec = new Recorder(cdp);
	return { context, page, rec };
}

async function waitNoteCard(page, title, visible = true) {
	const card = page.locator('.note-card', { hasText: title }).first();
	if (visible) await card.waitFor({ state: 'visible', timeout: 180000 });
	return card;
}

async function waitStar(page, title, expectedOn) {
	await page.waitForFunction(
		({ title, expectedOn }) => {
			const cards = [...document.querySelectorAll('.note-card')];
			const c = cards.find((el) => (el.textContent || '').includes(title));
			if (!c) return false;
			const s = c.querySelector('.note-star');
			return !!s && s.classList.contains('on') === expectedOn;
		},
		{ title, expectedOn },
		{ timeout: 180000 },
	);
}

async function waitSidebarContains(page, text) {
	await page.waitForFunction(
		(t) => {
			const tree = document.querySelector('.sidebar-tree');
			const favs = [...document.querySelectorAll('.sidebar-section')].find((s) =>
				/text|favorites/i.test(s.querySelector('.sidebar-section-title')?.textContent || ''),
			);
			return (tree && tree.textContent.includes(t)) || (favs && favs.textContent.includes(t));
		},
		text,
		{ timeout: 180000 },
	);
}

async function setupFixtures() {
	const cols = await api('/columns').catch(() => []);
	const status = cols[0]?.name || 'To Do';
	fixtures.noteFav = await createEntity({ type: 'note', title: `${PREFIX} fav note` });
	fixtures.noteFlow = await createEntity({ type: 'note', title: `${PREFIX} flow note` });
	fixtures.noteTarget = await createEntity({ type: 'note', title: `${PREFIX} target note` });
	fixtures.noteMulti = await createEntity({ type: 'note', title: `${PREFIX} multi note` });
	fixtures.taskFlow = await createEntity({
		type: 'task',
		title: `${PREFIX} flow task`,
		status,
	});
	fixtures.childFlow = await createEntity({
		type: 'task',
		title: `${PREFIX} flow child`,
		status,
		parent_id: fixtures.taskFlow.id,
	});
	fixtures.taskMulti = await createEntity({
		type: 'task',
		title: `${PREFIX} multi task`,
		status,
	});
	fixtures.status = status;
}

async function resetNoteState(id, baseTitle) {
	await api(`/entities/${id}`, {
		method: 'PUT',
		body: JSON.stringify({
			favorited: 0,
			title: baseTitle,
			tags: [],
			due_date: null,
			icon: null,
			category_id: null,
		}),
	});
}

// --- Flow 1: favorite toggle in Notes (single active view + Sidebar) ---
async function flowNotes(browser) {
	const { context, page, rec } = await newPage(browser);
	const title = fixtures.noteFav.title;
	await resetNoteState(fixtures.noteFav.id, title);
	await page.goto(`${BASE}/notes`, { waitUntil: 'domcontentloaded', timeout: 180000 });
	await waitNoteCard(page, title);
	await sleep(1300);
	await waitQuiet(rec, { idle: 600, timeout: 240000 });
	const card = page.locator('.note-card', { hasText: title }).first();
	const actions = {};
	actions.notesFavorite = [];
	let on = false;
	for (let i = 0; i < TRIALS; i++) {
		on = !on;
		const expectedOn = on;
		const m = await measure(
			rec,
			'notesFavorite',
			async () => {
				await card.locator('.note-star').click();
			},
			async () => {
				await waitStar(page, title, expectedOn);
				await waitSidebarContains(page, title);
			},
		);
		const saved = await api(`/entities/${fixtures.noteFav.id}`);
		m.persisted = saved.favorited === (expectedOn ? 1 : 0);
		actions.notesFavorite.push(m);
	}
	await context.close();
	return actions;
}

// --- Flow 2: EntityDetail metadata edits (single active entity tab + Sidebar) ---
async function flowDetail(browser) {
	const { context, page, rec } = await newPage(browser);
	let title = `${PREFIX} flow note`;
	await resetNoteState(fixtures.noteFlow.id, title);
	const id = fixtures.noteFlow.id;
	await page.goto(`${BASE}/entity/${id}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
	await page.locator('.entity-detail-title').waitFor({ state: 'visible', timeout: 180000 });
	await waitQuiet(rec, { idle: 700, timeout: 240000 });
	const actions = {
		titleEdit: [],
		tagAdd: [],
		dueDate: [],
		openLinkPicker: [],
		linkCreate: [],
		linkDelete: [],
	};

	// title edits
	for (let i = 0; i < TRIALS; i++) {
		const nextTitle = i % 2 === 0 ? `${PREFIX} flow note A${i}` : `${PREFIX} flow note B${i}`;
		const m = await measure(
			rec,
			'titleEdit',
			async () => {
				await page.locator('.entity-detail-title').click();
				const input = page.locator('.detail-title-input');
				await input.waitFor({ state: 'visible' });
				await input.fill(nextTitle);
				await input.press('Enter');
			},
			async () => {
				await page.waitForFunction(
					(t) => document.querySelector('.entity-detail-title')?.textContent.includes(t),
					nextTitle,
					{ timeout: 180000 },
				);
				await waitSidebarContains(page, nextTitle);
			},
		);
		const saved = await api(`/entities/${id}`);
		m.persisted = saved.title === nextTitle;
		actions.titleEdit.push(m);
		title = nextTitle;
	}

	// tag adds
	for (let i = 0; i < TRIALS; i++) {
		const tag = `metatag${i}${Date.now()}`;
		const m = await measure(
			rec,
			'tagAdd',
			async () => {
				const input = page.locator('.tag-input');
				await input.fill(tag);
				await input.press('Enter');
			},
			async () => {
				await page.locator('.tag-chip', { hasText: new RegExp(tag, 'i') }).waitFor({
					state: 'visible',
					timeout: 180000,
				});
			},
		);
		const saved = await api(`/entities/${id}`);
		m.persisted = String(saved.tags || '').includes(tag);
		actions.tagAdd.push(m);
	}

	// due date edits (popover in EntityDetail)
	await page.locator('.detail-due-trigger').click();
	await page.locator('.detail-date').waitFor({ state: 'visible' });
	const dates = [addDaysISO(0), addDaysISO(1), addDaysISO(2)];
	for (let i = 0; i < TRIALS; i++) {
		const date = dates[i % dates.length];
		const m = await measure(
			rec,
			'dueDate',
			async () => {
				await page.locator('.detail-date').fill(date);
			},
			async () => {
				await page.waitForFunction(
					(d) => document.querySelector('.detail-date')?.value === d,
					date,
					{ timeout: 180000 },
				);
				await page.waitForTimeout(60);
			},
		);
		const saved = await api(`/entities/${id}`);
		m.persisted = String(saved.due_date || '').slice(0, 10) === date;
		actions.dueDate.push(m);
	}
	// close popover
	await page.locator('.detail-category-trigger').click({ force: true }).catch(() => {});
	await page.locator('.detail-due-trigger').click({ force: true }).catch(() => {});
	await sleep(200);

	// open link picker (lightweight options list after the fix; full GET before)
	for (let i = 0; i < Math.min(TRIALS, 2); i++) {
		await waitQuiet(rec, { idle: 400, timeout: 180000 });
		const m = await measure(
			rec,
			'openLinkPicker',
			async () => {
				await page.locator('.detail-action', { hasText: 'Links' }).click();
			},
			async () => {
				await page.locator('.link-dropdown-item').first().waitFor({
					state: 'visible',
					timeout: 180000,
				});
			},
		);
		actions.openLinkPicker.push(m);
		// close dropdown before next open
		await page.locator('.detail-action', { hasText: 'Links' }).click();
		await sleep(150);
	}

	// link create / delete: picker open is prepared before measuring each create
	const linkTrials = Math.min(TRIALS, 2);
	for (let i = 0; i < linkTrials; i++) {
		// make sure no link exists
		await api('/entities/links', {
			method: 'DELETE',
			body: JSON.stringify({ sourceId: id, targetId: fixtures.noteTarget.id }),
		}).catch(() => {});
		// open picker (not counted in create)
		await page.locator('.detail-action', { hasText: 'Links' }).click();
		const item = page
			.locator('.link-dropdown-item', { hasText: fixtures.noteTarget.title })
			.first();
		await item.waitFor({ state: 'visible', timeout: 180000 });
		await waitQuiet(rec, { idle: 400, timeout: 180000 });
		const mCreate = await measure(
			rec,
			'linkCreate',
			async () => {
				await item.click();
			},
			async () => {
				await page
					.locator('.detail-link-tags .link-tag', { hasText: fixtures.noteTarget.title })
					.first()
					.waitFor({ state: 'visible', timeout: 180000 });
			},
		);
		const linkSaved = await api(`/entities/${id}`);
		mCreate.persisted = linkSaved.links.some((l) => l.id === fixtures.noteTarget.id);
		actions.linkCreate.push(mCreate);

		const tagEl = page
			.locator('.detail-link-tags .link-tag', { hasText: fixtures.noteTarget.title })
			.first();
		const mDelete = await measure(
			rec,
			'linkDelete',
			async () => {
				await tagEl.locator('.link-tag-remove').click();
			},
			async () => {
				await page.waitForFunction(
					(t) => {
						const wrap = document.querySelector('.detail-link-tags');
						return !wrap || !wrap.textContent.includes(t);
					},
					fixtures.noteTarget.title,
					{ timeout: 180000 },
				);
			},
		);
		const delSaved = await api(`/entities/${id}`);
		mDelete.persisted = !delSaved.links.some((l) => l.id === fixtures.noteTarget.id);
		actions.linkDelete.push(mDelete);
	}
	await context.close();
	return actions;
}

// --- Flow 3: Kanban checkbox + subtask toggle (single active board + Sidebar) ---
async function flowBoard(browser) {
	const { context, page, rec } = await newPage(browser);
	await api(`/entities/${fixtures.taskFlow.id}`, {
		method: 'PUT',
		body: JSON.stringify({ completed: 0 }),
	});
	await api(`/entities/${fixtures.childFlow.id}`, {
		method: 'PUT',
		body: JSON.stringify({ completed: 0 }),
	});
	await page.goto(`${BASE}/board`, { waitUntil: 'domcontentloaded', timeout: 180000 });
	const taskTitle = fixtures.taskFlow.title;
	const parentCard = page.locator('.kanban-card', { hasText: taskTitle }).first();
	await parentCard.waitFor({ state: 'visible', timeout: 180000 });
	await sleep(700);
	await waitQuiet(rec, { idle: 600, timeout: 240000 });
	// keep done tasks visible so the same card can be toggled on/off
	await page.locator('.show-done-toggle').click();
	await sleep(150);
	const actions = { boardToggle: [], subtaskToggle: [] };

	let done = 0;
	for (let i = 0; i < TRIALS; i++) {
		done = done ? 0 : 1;
		const expectedDone = !!done;
		const m = await measure(
			rec,
			'boardToggle',
			async () => {
				await parentCard.locator('.kanban-card-title-row .kanban-checkbox-visual').click();
			},
			async () => {
				await page.waitForFunction(
					({ title, expectedDone }) => {
						const cards = [...document.querySelectorAll('.kanban-card')];
						const c = cards.find((el) => (el.textContent || '').includes(title));
						if (!c) return false;
						return c.classList.contains('done') === expectedDone;
					},
					{ title: taskTitle, expectedDone },
					{ timeout: 180000 },
				);
			},
		);
		const saved = await api(`/entities/${fixtures.taskFlow.id}`);
		m.persisted = !!saved.completed === expectedDone;
		actions.boardToggle.push(m);
	}

	// subtask toggle (parent pill 0/1 <-> 1/1)
	await parentCard.locator('.kanban-sub-progress').click();
	const childRow = parentCard.locator('.kanban-subtask-row', { hasText: fixtures.childFlow.title });
	await childRow.waitFor({ state: 'visible', timeout: 180000 });
	let childDone = false;
	for (let i = 0; i < TRIALS; i++) {
		childDone = !childDone;
		const expected = childDone;
		const m = await measure(
			rec,
			'subtaskToggle',
			async () => {
				await childRow.locator('.kanban-checkbox-visual').click();
			},
			async () => {
				await page.waitForFunction(
					({ title, expected }) => {
						const cards = [...document.querySelectorAll('.kanban-card')];
						const c = cards.find((el) => (el.textContent || '').includes(title));
						if (!c) return false;
						const pill = c.querySelector('.kanban-sub-progress');
						return !!pill && pill.textContent.trim() === (expected ? '1/1' : '0/1');
					},
					{ title: taskTitle, expected },
					{ timeout: 180000 },
				);
			},
		);
		const saved = await api(`/entities/${fixtures.childFlow.id}`);
		m.persisted = !!saved.completed === expected;
		actions.subtaskToggle.push(m);
	}
	await context.close();
	return actions;
}

// --- Flow 4: bad condition — multiple mounted tabs (Notes, Calendar, Tasks,
// Dashboard, EntityDetail) all live while metadata edits happen. ---
async function flowMultitab(browser) {
	const { context, page, rec } = await newPage(browser);
	const noteTitle = fixtures.noteMulti.title;
	const taskTitle = fixtures.taskMulti.title;
	await resetNoteState(fixtures.noteMulti.id, noteTitle);
	await api(`/entities/${fixtures.taskMulti.id}`, {
		method: 'PUT',
		body: JSON.stringify({ completed: 0, due_date: null }),
	});
	await page.goto(`${BASE}/notes`, { waitUntil: 'domcontentloaded', timeout: 180000 });
	await waitNoteCard(page, noteTitle);
	await sleep(500);
	await page.locator('.note-card', { hasText: noteTitle }).first().click();
	await page.locator('.entity-detail-title').waitFor({ state: 'visible', timeout: 180000 });
	const entityTab = page.locator('.tab', { hasText: noteTitle }).first();

	async function openPage(label, readySel) {
		await entityTab.click();
		await sleep(150);
		await page.locator('.sidebar-link', { hasText: label }).first().click();
		await page.locator(readySel).first().waitFor({ state: 'attached', timeout: 180000 });
		await sleep(400);
		await waitQuiet(rec, { idle: 600, timeout: 240000 });
	}
	await openPage('Notes', '.note-card');
	await openPage('Calendar', '.calendar-page .calendar');
	await openPage('Tasks', '.kanban-board');
	await entityTab.click();
	await sleep(150);
	await page.locator('.sidebar-brand-clickable').click();
	await page.locator('.summary-grid').first().waitFor({ state: 'attached', timeout: 180000 });
	await sleep(400);
	await waitQuiet(rec, { idle: 700, timeout: 240000 });

	// Active Notes tab; other four tabs are mounted and hidden.
	await page.locator('.tab', { hasText: 'Notes' }).first().click();
	await sleep(500);
	await waitQuiet(rec, { idle: 500, timeout: 240000 });

	const actions = {
		multiTabFavorite: [],
		multiTabDueDate: [],
		multiTabBoardToggle: [],
		multiTabActivateCalendar: [],
	};

	const noteCard = page.locator('.note-card', { hasText: noteTitle }).first();
	let on = false;
	for (let i = 0; i < TRIALS; i++) {
		on = !on;
		const expectedOn = on;
		const m = await measure(
			rec,
			'multiTabFavorite',
			async () => {
				await noteCard.locator('.note-star').click();
			},
			async () => {
				await waitStar(page, noteTitle, expectedOn);
				await waitSidebarContains(page, noteTitle);
			},
		);
		actions.multiTabFavorite.push(m);
	}

	// EntityDetail tab: due date edit while Calendar/Notes/Tasks/Dashboard hidden
	await entityTab.click();
	await sleep(500);
	await waitQuiet(rec, { idle: 500, timeout: 240000 });
	await page.locator('.detail-due-trigger').click();
	await page.locator('.detail-date').waitFor({ state: 'visible' });
	const dates = [addDaysISO(0), addDaysISO(1), addDaysISO(2)];
	for (let i = 0; i < TRIALS; i++) {
		const date = dates[i % dates.length];
		const m = await measure(
			rec,
			'multiTabDueDate',
			async () => {
				await page.locator('.detail-date').fill(date);
			},
			async () => {
				await page.waitForFunction(
					(d) => document.querySelector('.detail-date')?.value === d,
					date,
					{ timeout: 180000 },
				);
				await page.waitForTimeout(60);
			},
		);
		const saved = await api(`/entities/${fixtures.noteMulti.id}`);
		m.persisted = String(saved.due_date || '').slice(0, 10) === date;
		actions.multiTabDueDate.push(m);
	}

	// Switch to Calendar: queued patch must surface the event without a list GET.
	{
		const finalDate = dates[(TRIALS - 1) % dates.length];
		const m = await measure(
			rec,
			'multiTabActivateCalendar',
			async () => {
				await page.locator('.tab', { hasText: 'Calendar' }).first().click();
			},
			async () => {
				await page
					.locator('.calendar-page .calendar-day-event', { hasText: noteTitle })
					.first()
					.waitFor({ state: 'visible', timeout: 180000 });
			},
		);
		m.finalDate = finalDate;
		actions.multiTabActivateCalendar.push(m);
	}

	// Tasks tab: checkbox toggle while Notes/Calendar/Dashboard/EntityDetail hidden
	await page.locator('.tab', { hasText: 'Tasks' }).first().click();
	await sleep(500);
	await waitQuiet(rec, { idle: 500, timeout: 240000 });
	await page.locator('.show-done-toggle').click().catch(() => {});
	await sleep(150);
	const taskCard = page.locator('.kanban-card', { hasText: taskTitle }).first();
	await taskCard.waitFor({ state: 'visible', timeout: 180000 });
	let done = 0;
	for (let i = 0; i < TRIALS; i++) {
		done = done ? 0 : 1;
		const expectedDone = !!done;
		const m = await measure(
			rec,
			'multiTabBoardToggle',
			async () => {
				await taskCard.locator('.kanban-card-title-row .kanban-checkbox-visual').click();
			},
			async () => {
				await page.waitForFunction(
					({ title, expectedDone }) => {
						const cards = [...document.querySelectorAll('.kanban-card')];
						const c = cards.find((el) => (el.textContent || '').includes(title));
						if (!c) return false;
						return c.classList.contains('done') === expectedDone;
					},
					{ title: taskTitle, expectedDone },
					{ timeout: 180000 },
				);
			},
		);
		actions.multiTabBoardToggle.push(m);
	}
	await context.close();
	return actions;
}

function median(list) {
	const xs = [...list].sort((a, b) => a - b);
	if (!xs.length) return 0;
	const mid = Math.floor(xs.length / 2);
	return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

function summarize(actions) {
	const out = {};
	for (const [name, trials] of Object.entries(actions)) {
		if (!trials || !trials.length) continue;
		out[name] = {
			trials: trials.length,
			uiMs: round(median(trials.map((t) => t.uiMs))),
			settleMs: round(median(trials.map((t) => t.settleMs))),
			requests: round(median(trials.map((t) => t.requests))),
			apiBytes: round(median(trials.map((t) => t.apiBytes))),
			apiMB: round(median(trials.map((t) => t.apiMB)), 3),
			listGets: round(median(trials.map((t) => t.listGets))),
			listBytes: round(median(trials.map((t) => t.listBytes))),
			listMB: round(median(trials.map((t) => t.listMB)), 3),
			persistedAll: trials.every((t) => t.persisted !== false),
			sampleByUrl: trials[0]?.byUrl,
			samples: trials,
		};
	}
	return out;
}

const browser = await chromium.launch();
let result = { label: LABEL, base: BASE, cpu: CPU, trials: TRIALS, flows: FLOWS, stamp: PREFIX };
try {
	await setupFixtures();
	const actions = {};
	if (FLOWS.includes('notes')) Object.assign(actions, await flowNotes(browser));
	if (FLOWS.includes('detail')) Object.assign(actions, await flowDetail(browser));
	if (FLOWS.includes('board')) Object.assign(actions, await flowBoard(browser));
	if (FLOWS.includes('multitab')) Object.assign(actions, await flowMultitab(browser));
	const summary = summarize(actions);
	result.actions = summary;
	result.summary = Object.fromEntries(
		Object.entries(summary).map(([k, v]) => [
			k,
			{
				uiMs: v.uiMs,
				settleMs: v.settleMs,
				requests: v.requests,
				apiMB: v.apiMB,
				listGets: v.listGets,
				listMB: v.listMB,
				persistedAll: v.persistedAll,
			},
		]),
	);
	console.log(`\n=== ${LABEL} (cpu ${CPU}x, ${TRIALS} trials) ===`);
	console.log(
		'action'.padEnd(26) +
			'uiMs'.padStart(8) +
			'settleMs'.padStart(10) +
			'reqs'.padStart(6) +
			'apiMB'.padStart(9) +
			'listGETs'.padStart(9) +
			'listMB'.padStart(9) +
			'  persisted',
	);
	for (const [k, v] of Object.entries(result.summary)) {
		console.log(
			k.padEnd(26) +
				String(v.uiMs).padStart(8) +
				String(v.settleMs).padStart(10) +
				String(v.requests).padStart(6) +
				String(v.apiMB).padStart(9) +
				String(v.listGets).padStart(9) +
				String(v.listMB).padStart(9) +
				'  ' +
				v.persistedAll,
		);
	}
} finally {
	await browser.close().catch(() => {});
	await cleanupFixtures();
}

if (OUT) {
	fs.mkdirSync(OUT.replace(/\/[^/]+$/, ''), { recursive: true });
	fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
	console.log(`wrote ${OUT}`);
}
