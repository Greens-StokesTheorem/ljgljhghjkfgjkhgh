import { test, expect } from '@playwright/test';

// 10WH page-double-mount regression: opening/navigating to a page must mount it
// once and fetch its data once (the old Route → URL-sync tab handoff mounted
// pages twice and issued duplicate full-list/note-list requests).

function trackApi(page) {
	const reqs = [];
	page.on('request', (r) => {
		const url = r.url();
		if (!url.includes('/api/')) return;
		const u = new URL(url);
		reqs.push({ method: r.method(), path: u.pathname + u.search });
	});
	return reqs;
}

function count(reqs, method, path) {
	return reqs.filter((r) => r.method === method && r.path === path).length;
}

async function gotoLanding(page) {
	await page.goto('/');
	await expect(page.locator('.dash-header-row')).toBeVisible();
	await page.waitForLoadState('networkidle').catch(() => {});
}

async function settle(page) {
	await page.waitForLoadState('networkidle').catch(() => {});
	await page.waitForTimeout(250);
}

test('cold /notes opens its tab up front and fetches notes + folders once', async ({ page }) => {
	const reqs = trackApi(page);
	await page.goto('/notes');
	await expect(page.locator('.notes-count')).toBeVisible();
	await settle(page);

	expect(count(reqs, 'GET', '/api/entities?type=note')).toBe(1);
	expect(count(reqs, 'GET', '/api/entities?type=folder')).toBe(1);
	await expect(page).toHaveURL(/\/notes$/);
	await expect(page.locator('.tab')).toHaveCount(1);
	await expect(page.locator('.tab.active')).toContainText('Notes');
});

test('cold /calendar mounts once and the mini calendar reuses the sidebar list', async ({
	page,
}) => {
	const reqs = trackApi(page);
	await page.goto('/calendar');
	await expect(page.locator('.cal-stream')).toBeVisible();
	await settle(page);

	// Sidebar tree fetches the full list once; CalendarView uses the due filter
	// once; MiniCalendar reuses the Sidebar list (no own fetch), and the
	// Route→tab handoff no longer remounts CalendarView. App's onboarding probe
	// asks for at most one limit=1 row.
	expect(count(reqs, 'GET', '/api/entities')).toBe(1);
	expect(count(reqs, 'GET', '/api/entities?due=1')).toBe(1);
	expect(count(reqs, 'GET', '/api/entities?limit=1')).toBeLessThanOrEqual(1);
	await expect(page).toHaveURL(/\/calendar$/);
	await expect(page.locator('.tab')).toHaveCount(1);
	await expect(page.locator('.tab.active')).toContainText('Calendar');
});

test('tab-less dashboard → sidebar Notes fetches notes once and mounts once', async ({ page }) => {
	const reqs = trackApi(page);
	await gotoLanding(page);
	await expect(page.locator('.tab-bar')).toHaveCount(0);
	const mark = reqs.length;

	await page.locator('.sidebar-link', { hasText: 'Notes' }).click();
	await expect(page).toHaveURL(/\/notes$/);
	await expect(page.locator('.notes-count')).toBeVisible();
	await settle(page);

	const nav = reqs.slice(mark);
	expect(count(nav, 'GET', '/api/entities?type=note')).toBe(1);
	expect(count(nav, 'GET', '/api/entities?type=folder')).toBe(1);
	await expect(page.locator('.tab')).toHaveCount(1);
	await expect(page.locator('.tab.active')).toContainText('Notes');
});

test('tab-less dashboard → sidebar Calendar fetches the entity list once', async ({ page }) => {
	const reqs = trackApi(page);
	await gotoLanding(page);
	const mark = reqs.length;

	await page.locator('.sidebar-link', { hasText: 'Calendar' }).click();
	await expect(page).toHaveURL(/\/calendar$/);
	await expect(page.locator('.cal-stream')).toBeVisible();
	await settle(page);

	const nav = reqs.slice(mark);
	expect(count(nav, 'GET', '/api/entities')).toBe(0);
	expect(count(nav, 'GET', '/api/entities?due=1')).toBe(1);
	expect(count(nav, 'GET', '/api/categories')).toBe(1);
	await expect(page.locator('.tab')).toHaveCount(1);
	await expect(page.locator('.tab.active')).toContainText('Calendar');
});

test('keyboard Alt+N / Alt+C open page tabs with single entity-list fetches', async ({ page }) => {
	const reqs = trackApi(page);
	await gotoLanding(page);
	let mark = reqs.length;

	await page.keyboard.press('Alt+N');
	await expect(page).toHaveURL(/\/notes$/);
	await expect(page.locator('.notes-count')).toBeVisible();
	await settle(page);
	let nav = reqs.slice(mark);
	expect(count(nav, 'GET', '/api/entities?type=note')).toBe(1);
	await expect(page.locator('.tab')).toHaveCount(1);
	await expect(page.locator('.tab.active')).toContainText('Notes');

	mark = reqs.length;
	await page.keyboard.press('Alt+C');
	await expect(page).toHaveURL(/\/calendar$/);
	await expect(page.locator('.cal-stream')).toBeVisible();
	await settle(page);
	nav = reqs.slice(mark);
	expect(count(nav, 'GET', '/api/entities')).toBe(0);
	expect(count(nav, 'GET', '/api/entities?due=1')).toBe(1);
	await expect(page.locator('.tab')).toHaveCount(1);
	await expect(page.locator('.tab.active')).toContainText('Calendar');
});

test('command palette navigation fetches the page data once', async ({ page }) => {
	const reqs = trackApi(page);
	await gotoLanding(page);
	const paletteFetch = page.waitForResponse((r) => {
		const u = new URL(r.url());
		return r.request().method() === 'GET' && u.pathname === '/api/entities/picker';
	});
	await page.keyboard.press('Alt+K');
	await expect(page.locator('.command-palette-input')).toBeVisible();
	await paletteFetch;
	await page.waitForTimeout(100);
	const mark = reqs.length;

	await page.keyboard.type('calendar');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/calendar$/);
	await expect(page.locator('.cal-stream')).toBeVisible();
	await settle(page);

	const nav = reqs.slice(mark);
	expect(count(nav, 'GET', '/api/entities')).toBe(0);
	expect(count(nav, 'GET', '/api/entities?due=1')).toBe(1);
	await expect(page.locator('.tab')).toHaveCount(1);
	await expect(page.locator('.tab.active')).toContainText('Calendar');
});

test('tab-less dashboard stays tab-less; back/forward, reuse, Alt+T and Alt+1 keep working', async ({
	page,
}) => {
	await gotoLanding(page);
	await expect(page.locator('.tab-bar')).toHaveCount(0);

	// Alt+D on the tab-less dashboard must not conjure a tab
	await page.keyboard.press('Alt+D');
	await expect(page).toHaveURL(/\/$/);
	await expect(page.locator('.tab-bar')).toHaveCount(0);

	// first page nav creates one tab
	await page.locator('.sidebar-link', { hasText: 'Notes' }).click();
	await expect(page).toHaveURL(/\/notes$/);
	await expect(page.locator('.notes-count')).toBeVisible();
	await expect(page.locator('.tab')).toHaveCount(1);
	await expect(page.locator('.tab.active')).toContainText('Notes');

	// sidebar nav reuses the active page tab
	await page.locator('.sidebar-link', { hasText: 'Calendar' }).click();
	await expect(page).toHaveURL(/\/calendar$/);
	await expect(page.locator('.cal-stream')).toBeVisible();
	await expect(page.locator('.tab')).toHaveCount(1);
	await expect(page.locator('.tab.active')).toContainText('Calendar');

	// URL sync on back/forward drives the same tab
	await page.goBack();
	await expect(page).toHaveURL(/\/notes$/);
	await expect(page.locator('.notes-count')).toBeVisible();
	await expect(page.locator('.tab')).toHaveCount(1);
	await expect(page.locator('.tab.active')).toContainText('Notes');
	await page.goForward();
	await expect(page).toHaveURL(/\/calendar$/);
	await expect(page.locator('.cal-stream')).toBeVisible();
	await expect(page.locator('.tab')).toHaveCount(1);
	await expect(page.locator('.tab.active')).toContainText('Calendar');

	// Alt+T opens a new Dashboard tab; Alt+1 switches back to the first tab
	await page.keyboard.press('Alt+T');
	await expect(page.locator('.tab')).toHaveCount(2);
	await expect(page.locator('.tab.active')).toContainText('Dashboard');
	await page.keyboard.press('Alt+1');
	await expect(page.locator('.tab').nth(0)).toHaveClass(/active/);
	await expect(page.locator('.tab.active')).toContainText('Calendar');
});

test('direct entity link opens one entity tab and fetches the entity once', async ({
	page,
	request,
}) => {
	const title = `PageMount Entity ${Date.now()}`;
	const create = await request.post('http://localhost:3001/api/entities', {
		data: { type: 'note', title },
	});
	expect(create.ok()).toBeTruthy();
	const { id } = await create.json();
	try {
		const reqs = trackApi(page);
		await page.goto(`/entity/${id}`);
		await expect(page.locator('.entity-detail-title')).toContainText(title);
		await expect(page.locator('.ProseMirror')).toBeVisible();
		await settle(page);

		expect(count(reqs, 'GET', `/api/entities/${id}`)).toBe(1);
		await expect(page).toHaveURL(new RegExp(`/entity/${id}$`));
		await expect(page.locator('.tab')).toHaveCount(1);
		await expect(page.locator('.tab.active')).toContainText(title);
	} finally {
		await request.delete(`http://localhost:3001/api/entities/${id}/permanent`);
	}
});
