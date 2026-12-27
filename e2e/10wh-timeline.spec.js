import { test, expect } from '@playwright/test';

const API = 'http://localhost:3001/api';
const PREFIX = 'ZZTL';

async function deleteDaily(request, date) {
	const res = await request.get(`${API}/daily/${date}?create=0`);
	if (!res.ok()) return;
	const daily = await res.json();
	if (!daily?.id) return;
	const tl = await request.get(`${API}/entities/${daily.id}/timeline`);
	if (tl.ok()) {
		for (const r of await tl.json()) {
			await request.delete(`${API}/entities/${daily.id}/timeline/${r.id}`);
		}
	}
	await request.delete(`${API}/entities/${daily.id}/permanent`);
}

async function deleteTestEntities(request) {
	const res = await request.get(`${API}/entities?q=${PREFIX}`);
	if (!res.ok()) return;
	for (const e of await res.json()) {
		if (String(e.title || '').startsWith(`${PREFIX} `)) {
			await request.delete(`${API}/entities/${e.id}/permanent`);
		}
	}
}

async function createEntity(request, data) {
	const res = await request.post(`${API}/entities`, { data });
	expect(res.ok()).toBeTruthy();
	return res.json();
}

function trackApi(page) {
	const reqs = [];
	page.on('request', (r) => {
		let u;
		try {
			u = new URL(r.url());
		} catch {
			return;
		}
		if (!u.pathname.startsWith('/api/') || u.pathname === '/api/health') return;
		reqs.push({ method: r.method(), path: u.pathname, search: u.search });
	});
	return {
		reqs,
		clear: () => {
			reqs.length = 0;
		},
		entityLists: () => reqs.filter((r) => r.method === 'GET' && r.path === '/api/entities'),
		timelineGets: (dailyId) =>
			reqs.filter(
				(r) => r.method === 'GET' && r.path === `/api/entities/${dailyId}/timeline`,
			),
	};
}

function rowByText(page, text) {
	return page.locator('.timeline-entry', {
		has: page.locator('.timeline-text-view', { hasText: text }),
	});
}

test('timeline plan actions never refetch workspace entities or duplicate timeline GETs', async ({
	page,
	request,
}) => {
	const date = '2099-07-20';
	let dueId = null;
	await deleteDaily(request, date);
	await deleteTestEntities(request);
	try {
		const dailyRes = await request.post(`${API}/daily/${date}`);
		expect(dailyRes.ok()).toBeTruthy();
		const daily = await dailyRes.json();
		const mk = (body) => request.post(`${API}/entities/${daily.id}/timeline`, { data: body });
		expect(
			(await mk({ t: '09:00', text: `${PREFIX} plan alpha`, kind: 'timed' })).ok(),
		).toBeTruthy();
		expect(
			(await mk({ t: '11:00', text: `${PREFIX} plan beta`, kind: 'timed' })).ok(),
		).toBeTruthy();
		dueId = (
			await createEntity(request, {
				type: 'task',
				title: `${PREFIX} due task`,
				due_date: `${date}T14:00`,
			})
		).id;

		await page.goto(`/daily?date=${date}`);
		await expect(page.locator('.daily-date-head')).toHaveText(date);
		await expect(page.locator('.timeline-panel')).toBeVisible();
		await expect(rowByText(page, `${PREFIX} plan alpha`)).toBeVisible();
		await expect(rowByText(page, `${PREFIX} plan beta`)).toBeVisible();
		await expect(
			page.locator('.timeline-entry.auto', { hasText: `${PREFIX} due task` }),
		).toBeVisible();
		await page.locator('.quick-note-toggle').waitFor({ state: 'visible' });
		await page.waitForTimeout(400);

		const net = trackApi(page);

		// 1. Toggle a plan checkbox: PUT + UI flip from the response; only the
		// tiny daily-days/streak refresh may follow (Daily calendar markers).
		net.clear();
		const alpha = rowByText(page, `${PREFIX} plan alpha`);
		await alpha.locator('.timeline-check').click({ force: true });
		await expect(alpha).toHaveClass(/done/);
		await page.waitForTimeout(700);
		expect(net.entityLists()).toHaveLength(0);
		expect(net.timelineGets(daily.id)).toHaveLength(0);
		expect(net.reqs.filter((r) => r.method === 'PUT')).toHaveLength(1);
		expect(
			net.reqs.some(
				(r) =>
					r.method === 'PUT' && r.path.startsWith(`/api/entities/${daily.id}/timeline/`),
			),
		).toBe(true);
		expect(net.reqs.some((r) => r.method === 'GET' && r.path === '/api/daily/days')).toBe(true);
		const rowsAfterToggle = await (
			await request.get(`${API}/entities/${daily.id}/timeline`)
		).json();
		expect(rowsAfterToggle.some((r) => r.text === `${PREFIX} plan alpha` && r.done === 1)).toBe(
			true,
		);

		// 2. Inline edit text: PUT only + local row replace.
		net.clear();
		const beta = rowByText(page, `${PREFIX} plan beta`);
		await beta.locator('.timeline-text-view').click();
		const editor = page.locator(
			'.timeline-track .timeline-entry:not(.new-row) input.timeline-text',
		);
		await expect(editor).toBeVisible();
		await editor.fill(`${PREFIX} plan beta edited`);
		await page.keyboard.press('Enter');
		await expect(rowByText(page, `${PREFIX} plan beta edited`)).toBeVisible();
		await page.waitForTimeout(700);
		expect(net.entityLists()).toHaveLength(0);
		expect(net.timelineGets(daily.id)).toHaveLength(0);
		expect(net.reqs.filter((r) => r.method === 'PUT')).toHaveLength(1);
		const rowsAfterEdit = await (
			await request.get(`${API}/entities/${daily.id}/timeline`)
		).json();
		expect(rowsAfterEdit.some((r) => r.text === `${PREFIX} plan beta edited`)).toBe(true);

		// 3. Add an entry: POST response appended locally.
		net.clear();
		const track = page.locator('.timeline-track');
		const box = await track.boundingBox();
		await track.click({ position: { x: 60, y: (18 / 24) * box.height } });
		await expect(page.locator('.timeline-entry.new-row')).toBeVisible();
		await page.locator('.timeline-entry.new-row .timeline-text').fill(`${PREFIX} plan gamma`);
		await page.keyboard.press('Enter');
		await expect(rowByText(page, `${PREFIX} plan gamma`)).toBeVisible();
		await page.waitForTimeout(700);
		expect(net.entityLists()).toHaveLength(0);
		expect(net.timelineGets(daily.id)).toHaveLength(0);
		expect(
			net.reqs.filter((r) => r.method === 'POST' && r.path.endsWith('/timeline')),
		).toHaveLength(1);
		const rowsAfterAdd = await (
			await request.get(`${API}/entities/${daily.id}/timeline`)
		).json();
		expect(rowsAfterAdd.some((r) => r.text === `${PREFIX} plan gamma`)).toBe(true);

		// 4. Delete the entry: DELETE + local remove, no refetch.
		net.clear();
		const gamma = rowByText(page, `${PREFIX} plan gamma`);
		await gamma.hover();
		await gamma.locator('.timeline-entry-del').click();
		await expect(rowByText(page, `${PREFIX} plan gamma`)).toHaveCount(0);
		await page.waitForTimeout(700);
		expect(net.entityLists()).toHaveLength(0);
		expect(net.timelineGets(daily.id)).toHaveLength(0);
		expect(net.reqs.filter((r) => r.method === 'DELETE')).toHaveLength(1);
		const rowsAfterDelete = await (
			await request.get(`${API}/entities/${daily.id}/timeline`)
		).json();
		expect(rowsAfterDelete.some((r) => r.text === `${PREFIX} plan gamma`)).toBe(false);

		// A later external metadata event still refreshes this panel after its
		// own timeline-only broadcasts (own-event suppression doesn't stick).
		await request.put(`${API}/entities/${dueId}`, {
			data: { title: `${PREFIX} due task renamed` },
		});
		net.clear();
		await page.evaluate(() => {
			window.dispatchEvent(new CustomEvent('entity-changed'));
		});
		await expect(
			page.locator('.timeline-entry.auto', { hasText: `${PREFIX} due task renamed` }),
		).toBeVisible();
		await page.waitForTimeout(700);
		expect(net.timelineGets(daily.id)).toHaveLength(1);
		expect(net.entityLists()).toHaveLength(2); // Sidebar + TimelinePanel
	} finally {
		if (dueId) await request.delete(`${API}/entities/${dueId}/permanent`);
		await deleteDaily(request, date);
		await deleteTestEntities(request);
	}
});

test('auto due entry toggles the entity once and external event scopes still refresh', async ({
	page,
	request,
}) => {
	const date = '2099-07-21';
	let dueId = null;
	await deleteDaily(request, date);
	await deleteTestEntities(request);
	try {
		const daily = await (await request.post(`${API}/daily/${date}`)).json();
		await request.post(`${API}/entities/${daily.id}/timeline`, {
			data: { t: '09:00', text: `${PREFIX} plan one`, kind: 'timed' },
		});
		dueId = (
			await createEntity(request, {
				type: 'task',
				title: `${PREFIX} auto task`,
				due_date: `${date}T13:00`,
			})
		).id;

		await page.goto(`/daily?date=${date}`);
		await expect(page.locator('.timeline-panel')).toBeVisible();
		const autoRow = page
			.locator('.timeline-entry.auto', { hasText: `${PREFIX} auto task` })
			.first();
		await expect(autoRow).toBeVisible();
		await page.locator('.quick-note-toggle').waitFor({ state: 'visible' });
		await page.waitForTimeout(400);
		const net = trackApi(page);

		// Toggling the auto entry updates the entity (PUT) and refreshes the
		// other views ONCE via a normal-scoped event — TimelinePanel itself does
		// not re-fetch the entity list or the timeline.
		net.clear();
		await autoRow.locator('.timeline-check').click({ force: true });
		await expect(
			page.locator('.timeline-entry.auto.done', { hasText: `${PREFIX} auto task` }),
		).toBeVisible();
		await page.waitForTimeout(700);
		expect(net.timelineGets(daily.id)).toHaveLength(0);
		expect(net.entityLists()).toHaveLength(1); // Sidebar only
		expect((await (await request.get(`${API}/entities/${dueId}`)).json()).completed).toBe(1);

		// Toggle back
		const doneRow = page
			.locator('.timeline-entry.auto.done', { hasText: `${PREFIX} auto task` })
			.first();
		net.clear();
		await doneRow.locator('.timeline-check').click({ force: true });
		await expect(
			page.locator('.timeline-entry.auto', { hasText: `${PREFIX} auto task` }),
		).not.toHaveClass(/done/);
		await page.waitForTimeout(700);
		expect(net.timelineGets(daily.id)).toHaveLength(0);
		expect(net.entityLists()).toHaveLength(1);
		expect((await (await request.get(`${API}/entities/${dueId}`)).json()).completed).toBe(0);

		// External entity edit + plain (unscoped) event: TimelinePanel and the
		// Sidebar both refresh, and the renamed auto row appears.
		await request.put(`${API}/entities/${dueId}`, {
			data: { title: `${PREFIX} auto task renamed` },
		});
		net.clear();
		await page.evaluate(() => {
			window.dispatchEvent(new CustomEvent('entity-changed'));
		});
		await expect(
			page.locator('.timeline-entry.auto', { hasText: `${PREFIX} auto task renamed` }),
		).toBeVisible();
		await page.waitForTimeout(700);
		expect(net.timelineGets(daily.id)).toHaveLength(1);
		expect(net.entityLists()).toHaveLength(2); // Sidebar + TimelinePanel

		// External timeline-only event (e.g. Daily Prep added a row): the
		// timeline refreshes, due entities/Sidebar do NOT refetch.
		const external = await (
			await request.post(`${API}/entities/${daily.id}/timeline`, {
				data: { t: '15:00', text: `${PREFIX} external row`, kind: 'timed' },
			})
		).json();
		net.clear();
		await page.evaluate(
			(detail) => {
				window.dispatchEvent(new CustomEvent('entity-changed', { detail }));
			},
			{ entityId: daily.id, source: 'daily-prep', timelineOnly: true },
		);
		await expect(rowByText(page, `${PREFIX} external row`)).toBeVisible();
		await page.waitForTimeout(700);
		expect(net.timelineGets(daily.id)).toHaveLength(1);
		expect(net.entityLists()).toHaveLength(0);
		expect(net.reqs.some((r) => r.method === 'GET' && r.path === '/api/daily/days')).toBe(true);
		expect(external.id).toBeTruthy();

		// Unknown/partial detail (no timelineOnly flag) still behaves like a
		// plain refresh: entity metadata changes reach TimelinePanel + Sidebar.
		await request.put(`${API}/entities/${dueId}`, {
			data: { title: `${PREFIX} auto task unknown detail` },
		});
		net.clear();
		await page.evaluate((entityId) => {
			window.dispatchEvent(new CustomEvent('entity-changed', { detail: { entityId } }));
		}, dueId);
		await expect(
			page.locator('.timeline-entry.auto', { hasText: `${PREFIX} auto task unknown detail` }),
		).toBeVisible();
		await page.waitForTimeout(700);
		expect(net.timelineGets(daily.id)).toHaveLength(1);
		expect(net.entityLists()).toHaveLength(2);

		// A source: 'timeline' event from another panel (foreign origin, not
		// timelineOnly) is external to this instance and still refreshes both.
		await request.put(`${API}/entities/${dueId}`, {
			data: { title: `${PREFIX} auto task foreign source` },
		});
		net.clear();
		await page.evaluate(
			(detail) => {
				window.dispatchEvent(new CustomEvent('entity-changed', { detail }));
			},
			{ entityId: dueId, source: 'timeline', origin: 'another-panel' },
		);
		await expect(
			page.locator('.timeline-entry.auto', {
				hasText: `${PREFIX} auto task foreign source`,
			}),
		).toBeVisible();
		await page.waitForTimeout(700);
		expect(net.timelineGets(daily.id)).toHaveLength(1);
		expect(net.entityLists()).toHaveLength(2);

		// External soft-delete + plain event removes the auto entry and
		// refreshes TimelinePanel + Sidebar like before.
		await request.delete(`${API}/entities/${dueId}`);
		net.clear();
		await page.evaluate(() => {
			window.dispatchEvent(new CustomEvent('entity-changed'));
		});
		await expect(
			page.locator('.timeline-entry.auto', { hasText: `${PREFIX} auto task` }),
		).toHaveCount(0);
		await page.waitForTimeout(700);
		expect(net.timelineGets(daily.id)).toHaveLength(1);
		expect(net.entityLists()).toHaveLength(2);
	} finally {
		if (dueId) await request.delete(`${API}/entities/${dueId}/permanent`);
		await deleteDaily(request, date);
		await deleteTestEntities(request);
	}
});

test('empty-day first plan entry creates the daily and deleting the last row removes it', async ({
	page,
	request,
}) => {
	const date = '2099-07-22';
	await deleteDaily(request, date);
	await deleteTestEntities(request);
	try {
		// Virtual (non-persisted) daily: no entity row yet.
		const before = await (await request.get(`${API}/daily/${date}?create=0`)).json();
		expect(before.exists).toBe(false);

		await page.goto(`/daily?date=${date}`);
		await expect(page.locator('.daily-date-head')).toHaveText(date);
		await expect(page.locator('.timeline-panel')).toBeVisible();
		await page.locator('.quick-note-toggle').waitFor({ state: 'visible' });

		const cell = page.locator(`.daily-cal-cell[title^="${date}"]`);
		await page.locator('.daily-expand-btn').click();
		await expect(cell).toBeVisible();
		await expect(cell).not.toHaveClass(/has-note/);
		await page.locator('.daily-cal-close').click();

		// Add the first plan row → daily note is materialized.
		const track = page.locator('.timeline-track');
		const box = await track.boundingBox();
		await track.click({ position: { x: 60, y: (15 / 24) * box.height } });
		await expect(page.locator('.timeline-entry.new-row')).toBeVisible();
		await page.locator('.timeline-entry.new-row .timeline-text').fill(`${PREFIX} first entry`);
		await page.keyboard.press('Enter');
		await expect(rowByText(page, `${PREFIX} first entry`)).toBeVisible();
		await page.waitForTimeout(500);

		const created = await (await request.get(`${API}/daily/${date}?create=0`)).json();
		expect(created.exists).toBe(true);
		expect(created.id).toBeTruthy();
		const tl = await (await request.get(`${API}/entities/${created.id}/timeline`)).json();
		expect(tl.some((r) => r.text === `${PREFIX} first entry`)).toBe(true);

		// Daily calendar marker picked up the timeline-only refresh.
		await page.locator('.daily-expand-btn').click();
		await expect(cell).toHaveClass(/has-note/);
		await page.locator('.daily-cal-close').click();

		// Delete the only row → empty daily is cleaned up and marker disappears.
		const row = rowByText(page, `${PREFIX} first entry`);
		await row.hover();
		await row.locator('.timeline-entry-del').click();
		await expect(rowByText(page, `${PREFIX} first entry`)).toHaveCount(0);
		await expect
			.poll(
				async () => {
					const d = await (await request.get(`${API}/daily/${date}?create=0`)).json();
					return d.exists === false && d.id === null;
				},
				{ timeout: 5000 },
			)
			.toBe(true);

		await page.locator('.daily-expand-btn').click();
		await expect(cell).not.toHaveClass(/has-note/);
		await page.locator('.daily-cal-close').click();
	} finally {
		await deleteDaily(request, date);
		await deleteTestEntities(request);
	}
});
