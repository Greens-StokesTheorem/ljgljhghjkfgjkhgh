// 10WH offline-resilience benchmark: dropped connection + reconnect race,
// 35s offline request cadence, hung PUT (60s hang), slow PUT (10s), idle
// health polling (visible vs hidden / background tab), real 409 conflict.
//
// usage:
//   node bench-offline-resilience.mjs <baseUrl> <entityId> <label> [scenario...]
//   scenarios: offline-race offline-35s hung-60s slow-10s idle-health real-conflict
//
// Runs against a scratch env copy (never the canonical DB). Uses an existing
// bignote entity (~520 KB PUT payload) so payload cost is realistic.
import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';

const baseUrl = process.argv[2];
const entityId = process.argv[3];
const label = process.argv[4] || 'run';
const only = process.argv.slice(5);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.error(`[${label}]`, ...a);
const results = {};

async function launch() {
	return chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] });
}

async function openEditor(browser) {
	const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const page = await ctx.newPage();
	await page.goto(`${baseUrl}/entity/${entityId}`, { timeout: 60000 });
	await page.locator('.ProseMirror').waitFor({ state: 'visible', timeout: 30000 });
	await page.locator('.ProseMirror').click();
	// Let deferred lazy chunks (QuickNote mounts at 1.2s) finish loading before
	// any offline scenario cuts the network, matching hunter baseline timing.
	await sleep(2500);
	return { ctx, page };
}

async function uiState(page) {
	return page.evaluate(() => {
		const el = document.querySelector('.editor-save-state');
		const dialog = document.querySelector('.confirm-modal');
		const draft = localStorage.getItem('syncedspace_drafts') || '';
		return {
			saveState: el ? el.textContent.replace(/\s+/g, ' ').trim() : null,
			dialog: dialog ? dialog.innerText.replace(/\s+/g, ' ').trim() : null,
			draftBytes: draft.length,
			offlineBanner: !!document.querySelector('.offline-banner'),
		};
	});
}

async function entityFromApi() {
	const res = await fetch(`${baseUrl}/api/entities/${entityId}`);
	return res.json();
}

// 1) Dropped connection, then reconnect after 4 failed PUTs. Offline health polls
//    failed too, so the reconnect health check flushes the draft while the
//    editor's own retry loop is still holding the same content.
async function offlineRace(browser) {
	const { ctx, page } = await openEditor(browser);
	const t0 = Date.now();
	const events = [];
	const mark = (name, extra = {}) => events.push({ t: Date.now() - t0, name, ...extra });
	let failedPuts = 0;
	const putResponses = [];
	let refetchGets = 0;
	let reconnectMarkT = Infinity;
	page.on('requestfailed', (req) => {
		if (req.method() === 'PUT' && req.url().includes(`/api/entities/${entityId}`)) {
			failedPuts++;
			mark('put-failed', { n: failedPuts });
		}
	});
	page.on('response', (res) => {
		const req = res.request();
		const u = res.url();
		if (req.method() === 'PUT' && u.includes(`/api/entities/${entityId}`)) {
			putResponses.push({ t: Date.now() - t0, status: res.status() });
			mark('put-response', { status: res.status() });
		}
		if (
			req.method() === 'GET' &&
			(u.endsWith(`/api/entities/${entityId}`) ||
				u.endsWith('/api/entities') ||
				u.endsWith('/api/categories'))
		) {
			if (Date.now() - t0 >= reconnectMarkT) refetchGets++;
		}
	});
	const marker = ` RACE-${label}-${Date.now()} `;
	await ctx.setOffline(true);
	mark('offline');
	await page.keyboard.type(marker);
	while (failedPuts < 4 && Date.now() - t0 < 65000) await sleep(100);
	mark('reconnecting', { failedPuts });
	reconnectMarkT = Date.now() - t0;
	const onlineAt = Date.now();
	await ctx.setOffline(false);

	let conflict = false;
	let dialogAtMs = null;
	let savedMs = null;
	let overwriteClicks = 0;
	for (let i = 0; i < 120; i++) {
		await sleep(100);
		const st = await uiState(page);
		if (st.dialog) {
			conflict = true;
			dialogAtMs = Date.now() - onlineAt;
			mark('conflict-dialog', { text: st.dialog.slice(0, 120) });
			break;
		}
		if (st.saveState?.includes('Saved') && Date.now() - onlineAt > 300) {
			savedMs = Date.now() - onlineAt;
			mark('saved', { ms: savedMs });
			break;
		}
	}
	if (conflict) {
		await page.locator('.confirm-modal button', { hasText: 'Overwrite' }).click();
		overwriteClicks++;
		for (let i = 0; i < 100; i++) {
			await sleep(100);
			const st = await uiState(page);
			if (st.saveState?.includes('Saved')) {
				savedMs = Date.now() - onlineAt;
				mark('saved-after-overwrite', { ms: savedMs });
				break;
			}
		}
	}
	await sleep(1200);
	const reconnectT = events.find((e) => e.name === 'reconnecting')?.t || 0;
	const st = await uiState(page);
	const ent = await entityFromApi();
	const out = {
		failedPutsOffline: failedPuts,
		conflictDialogShown: conflict,
		dialogAtMs,
		overwriteClicks,
		reconnectToSavedMs: savedMs,
		putResponses: putResponses.map((r) => `${r.status}@${r.t}ms`),
		putCountAfterReconnect: putResponses.filter((r) => r.t >= reconnectT).length,
		refetchGetsAfterReconnect: refetchGets,
		finalSaveState: st.saveState,
		finalDraftBytes: st.draftBytes,
		contentPersisted: String(ent.content || '').includes(marker),
		events,
	};
	await ctx.close();
	return out;
}

// 2) 35s offline with a pending edit: count failed PUT/health requests, then
//    reconnect and measure recovery latency + conflict behavior.
async function offlineCadence(browser) {
	const { ctx, page } = await openEditor(browser);
	await sleep(1200);
	let failedPut = 0;
	let failedHealth = 0;
	let putAttempts = 0;
	let healthAttempts = 0;
	let counting = false;
	let put409 = false;
	page.on('request', (req) => {
		if (!counting) return;
		const u = req.url();
		if (u.includes('/api/health')) healthAttempts++;
		if (req.method() === 'PUT' && u.includes(`/api/entities/${entityId}`)) putAttempts++;
	});
	page.on('requestfailed', (req) => {
		if (!counting) return;
		const u = req.url();
		if (u.includes('/api/health')) failedHealth++;
		if (req.method() === 'PUT' && u.includes(`/api/entities/${entityId}`)) failedPut++;
	});
	page.on('response', (res) => {
		if (
			res.request().method() === 'PUT' &&
			res.url().includes(`/api/entities/${entityId}`) &&
			res.status() === 409
		) {
			put409 = true;
		}
	});
	const marker = ` CADENCE-${label}-${Date.now()} `;
	counting = true;
	const offlineAt = Date.now();
	await ctx.setOffline(true);
	await page.keyboard.type(marker);
	await sleep(Math.max(0, 35000 - (Date.now() - offlineAt)));
	const offlineMs = Date.now() - offlineAt;
	counting = false;
	const offlineStats = {
		offlineMs,
		failedPut,
		putAttempts,
		failedHealth,
		healthAttempts,
	};

	const onlineAt = Date.now();
	await ctx.setOffline(false);
	let conflictDialog = false;
	let savedMs = null;
	for (let i = 0; i < 120; i++) {
		await sleep(100);
		const st = await uiState(page);
		if (st.dialog) conflictDialog = true;
		if (st.saveState?.includes('Saved')) {
			savedMs = Date.now() - onlineAt;
			break;
		}
	}
	const st = await uiState(page);
	const ent = await entityFromApi();
	const out = {
		...offlineStats,
		reconnectToSavedMs: savedMs,
		saw409: put409,
		conflictDialog,
		finalSaveState: st.saveState,
		finalDraftBytes: st.draftBytes,
		contentPersisted: String(ent.content || '').includes(marker),
	};
	await ctx.close();
	return out;
}

// 3) Hung PUT: requests never answer until released. Baseline stays "Saving…"
//    for the whole 60s hang; fixed times out at ~15s → Unsaved + draft, then
//    retry saves after release. Releases at first Unsaved (or at 60s if no
//    timeout exists — i.e. the baseline 60s hang).
async function hung60(browser) {
	const { ctx, page } = await openEditor(browser);
	const t0 = Date.now();
	const events = [];
	const mark = (name, extra = {}) => events.push({ t: Date.now() - t0, name, ...extra });
	const heldRoutes = [];
	let releaseGateResolve;
	const releaseGate = new Promise((r) => {
		releaseGateResolve = r;
	});
	await page.route('**/api/entities/*', async (route) => {
		if (route.request().method() !== 'PUT') return route.continue();
		heldRoutes.push(route);
		mark('put-held', { n: heldRoutes.length });
		await releaseGate;
		try {
			await route.abort();
		} catch {}
	});
	const marker1 = ` HANG1-${label}-${Date.now()} `;
	const marker2 = ` HANG2-${label}-${Date.now()} `;
	await page.keyboard.type(marker1);
	const waitDeadline = Date.now() + 6000;
	while (!events.some((e) => e.name === 'put-held') && Date.now() < waitDeadline) {
		await sleep(50);
	}
	const putAt = Date.now();
	mark('put-start');
	const secondStart = Date.now();
	await page.keyboard.type(marker2);
	const secondEditAcceptedMs = Date.now() - secondStart;
	const editorText = await page.locator('.ProseMirror').innerText();
	const secondAccepted = editorText.includes(marker2.trim());
	mark('second-edit', { ms: secondEditAcceptedMs, accepted: secondAccepted });

	let unsavedAt = null;
	let draftAtUnsaved = 0;
	let savingObserved = false;
	let conflictDialog = false;
	while (Date.now() - putAt < 60000) {
		await sleep(200);
		const st = await uiState(page);
		if (st.saveState?.includes('Saving')) savingObserved = true;
		if (st.dialog) conflictDialog = true;
		if (st.saveState?.includes('Unsaved')) {
			unsavedAt = Date.now();
			draftAtUnsaved = st.draftBytes;
			mark('unsaved', { sincePut: unsavedAt - putAt, draftBytes: draftAtUnsaved });
			break;
		}
	}
	const timedOutBeforeRelease = unsavedAt !== null && unsavedAt - putAt < 59000;
	const releasedAt = Date.now();
	const releasedReason = timedOutBeforeRelease ? 'timeout-unsaved' : 'after-60s-hang';
	releaseGateResolve();
	await page.unroute('**/api/entities/*');
	mark('released', { reason: releasedReason, sincePut: releasedAt - putAt });

	let unsavedFinal = unsavedAt;
	let savedAt = null;
	for (let i = 0; i < 200; i++) {
		await sleep(100);
		const st = await uiState(page);
		if (st.dialog) conflictDialog = true;
		if (!unsavedFinal && st.saveState?.includes('Unsaved')) {
			unsavedFinal = Date.now();
			draftAtUnsaved = st.draftBytes;
			mark('unsaved-after-release', { sinceRelease: unsavedFinal - releasedAt });
		}
		if (st.saveState?.includes('Saved')) {
			savedAt = Date.now();
			mark('saved', { sinceRelease: savedAt - releasedAt, sinceEdit: savedAt - t0 });
			break;
		}
	}
	await sleep(600);
	const st = await uiState(page);
	const ent = await entityFromApi();
	const content = String(ent.content || '');
	const out = {
		timedOutBeforeRelease,
		savingObserved,
		secondEditAcceptedMs,
		secondEditAccepted: secondAccepted,
		releasedReason,
		timeToUnsavedMs: unsavedFinal ? unsavedFinal - putAt : null,
		draftBytesAtUnsaved: draftAtUnsaved,
		releaseToSavedMs: savedAt ? savedAt - releasedAt : null,
		editToSavedMs: savedAt ? savedAt - t0 : null,
		conflictDialog,
		finalSaveState: st.saveState,
		finalDraftBytes: st.draftBytes,
		contentPersisted:
			content.includes(marker1.trim()) && content.includes(marker2.trim()),
		events,
	};
	await ctx.close();
	return out;
}

// 4) Slow response: PUT answers after 10s — under the 15s timeout, so both
//    builds must simply wait and save without entering Unsaved.
async function slow10(browser) {
	const { ctx, page } = await openEditor(browser);
	const t0 = Date.now();
	let putArrived = null;
	await page.route('**/api/entities/*', async (route) => {
		if (route.request().method() !== 'PUT') return route.continue();
		putArrived = Date.now() - t0;
		await sleep(10000);
		try {
			await route.continue();
		} catch {}
	});
	const marker = ` SLOW-${label}-${Date.now()} `;
	await page.keyboard.type(marker);
	let sawSaving = false;
	let sawUnsaved = false;
	let savedAt = null;
	while (Date.now() - t0 < 20000) {
		await sleep(200);
		const st = await uiState(page);
		if (st.saveState?.includes('Saving')) sawSaving = true;
		if (st.saveState?.includes('Unsaved')) sawUnsaved = true;
		if (st.saveState?.includes('Saved')) {
			savedAt = Date.now() - t0;
			break;
		}
	}
	const st = await uiState(page);
	const ent = await entityFromApi();
	const out = {
		serverDelayMs: 10000,
		putArrivedMs: putArrived,
		timeToSavedMs: savedAt,
		sawSaving,
		sawUnsaved,
		finalSaveState: st.saveState,
		finalDraftBytes: st.draftBytes,
		contentPersisted: String(ent.content || '').includes(marker),
	};
	await ctx.close();
	return out;
}

// 5) Idle 60s: health requests with a visible tab vs a background (hidden) tab,
//    then simulate returning to the tab and time the next health check.
async function idleHealth(browser) {
	const initHidden = () => {
		window.__ssHidden = true;
		Object.defineProperty(Document.prototype, 'hidden', {
			configurable: true,
			get() {
				return !!window.__ssHidden;
			},
		});
		Object.defineProperty(Document.prototype, 'visibilityState', {
			configurable: true,
			get() {
				return window.__ssHidden ? 'hidden' : 'visible';
			},
		});
	};
	const visibleCtx = await browser.newContext();
	const hiddenCtx = await browser.newContext();
	const vp = await visibleCtx.newPage();
	const hp = await hiddenCtx.newPage();
	await hp.addInitScript(initHidden);
	let visHealth = 0;
	let hidHealth = 0;
	vp.on('request', (req) => {
		if (req.url().includes('/api/health')) visHealth++;
	});
	hp.on('request', (req) => {
		if (req.url().includes('/api/health')) hidHealth++;
	});
	const t0 = Date.now();
	await Promise.all([vp.goto(`${baseUrl}/`), hp.goto(`${baseUrl}/`)]);
	await Promise.all([
		vp.locator('.sidebar-brand-title').waitFor({ timeout: 30000 }),
		hp.locator('.sidebar-brand-title').waitFor({ timeout: 30000 }),
	]);
	await sleep(Math.max(0, 60000 - (Date.now() - t0)));
	const windowMs = Date.now() - t0;
	const beforeH = hidHealth;
	const revealAt = Date.now();
	await hp.evaluate(() => {
		window.__ssHidden = false;
		document.dispatchEvent(new Event('visibilitychange'));
	});
	let resumeMs = null;
	for (let i = 0; i < 70; i++) {
		await sleep(100);
		if (hidHealth > beforeH) {
			resumeMs = Date.now() - revealAt;
			break;
		}
	}
	const out = {
		windowMs,
		visibleHealthRequests: visHealth,
		hiddenHealthRequests: hidHealth - (hidHealth > beforeH ? 1 : 0),
		hiddenResumeHealthLatencyMs: resumeMs,
		hiddenResumeHealthRequests: hidHealth - beforeH,
	};
	await visibleCtx.close();
	await hiddenCtx.close();
	return out;
}

// 6) Correctness: a real external edit must still present the Save conflict
//    prompt; clicking Overwrite saves and keeps the external title.
async function realConflict(browser) {
	const { ctx, page } = await openEditor(browser);
	const putStatuses = [];
	page.on('response', (res) => {
		if (
			res.request().method() === 'PUT' &&
			res.url().includes(`/api/entities/${entityId}`)
		) {
			putStatuses.push(res.status());
		}
	});
	const marker = ` CONFLICT-${label}-${Date.now()} `;
	const externalTitle = `External ${label} ${Date.now()}`;
	await page.keyboard.type(marker);
	await sleep(800);
	const ext = await fetch(`${baseUrl}/api/entities/${entityId}`, {
		method: 'PUT',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ title: externalTitle }),
	});
	let conflictDialog = false;
	let dialogText = null;
	let saved = false;
	for (let i = 0; i < 80; i++) {
		await sleep(100);
		const st = await uiState(page);
		if (st.dialog) {
			conflictDialog = true;
			dialogText = st.dialog.slice(0, 140);
			break;
		}
	}
	if (conflictDialog) {
		await page.locator('.confirm-modal button', { hasText: 'Overwrite' }).click();
		for (let i = 0; i < 100; i++) {
			await sleep(100);
			const st = await uiState(page);
			if (st.saveState?.includes('Saved')) {
				saved = true;
				break;
			}
		}
	}
	const st = await uiState(page);
	const ent = await entityFromApi();
	const out = {
		externalStatus: ext.status,
		conflictDialogShown: conflictDialog,
		dialogText,
		overwriteSaved: saved,
		putStatuses,
		finalSaveState: st.saveState,
		finalDraftBytes: st.draftBytes,
		titleKept: ent.title === externalTitle,
		contentPersisted: String(ent.content || '').includes(marker),
	};
	await ctx.close();
	return out;
}

const scenarios = [
	['offline-race', offlineRace],
	['offline-35s', offlineCadence],
	['hung-60s', hung60],
	['slow-10s', slow10],
	['idle-health', idleHealth],
	['real-conflict', realConflict],
];

const browser = await launch();
for (const [name, fn] of scenarios) {
	if (only.length && !only.includes(name)) continue;
	log('running', name);
	const started = Date.now();
	try {
		results[name] = await fn(browser);
	} catch (err) {
		results[name] = { error: String((err && err.stack) || err) };
	}
	log('done', name, `${Date.now() - started}ms`, JSON.stringify(results[name]).slice(0, 240));
}
await browser.close();
console.log(JSON.stringify({ label, baseUrl, entityId, at: new Date().toISOString(), results }, null, 1));
