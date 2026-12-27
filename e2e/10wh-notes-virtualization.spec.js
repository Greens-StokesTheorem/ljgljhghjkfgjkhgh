import { test, expect } from '@playwright/test';

// 10WH notes virtualization: large note sets render incrementally (bounded
// DOM), scroll/load-more appends chunks, search resets to the first chunk and
// finds far notes, the remembered Show all toggle / Load all button renders all
// cards on demand, and favorite/delete/DnD/folder/entity-changed flows stay
// bounded. Small accounts keep rendering every card with no sentinel/toggle.
test.describe.configure({ timeout: 120000 });

const stamp = Date.now();
const API = 'http://localhost:3001/api';

function doc(text) {
	return JSON.stringify({
		type: 'doc',
		content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
	});
}

async function createFolder(request, title) {
	const res = await request.post(`${API}/entities`, { data: { type: 'folder', title } });
	expect(res.ok()).toBeTruthy();
	return (await res.json()).id;
}

async function createManyNotes(request, count, prefix, parentId = null) {
	const ids = [];
	const batch = 20;
	for (let start = 0; start < count; start += batch) {
		const end = Math.min(count, start + batch);
		const reqs = [];
		for (let i = start; i < end; i++) {
			reqs.push(
				request.post(`${API}/entities`, {
					data: {
						type: 'note',
						title: `${prefix} ${String(i).padStart(3, '0')}`,
						content: doc(`virtbody${stamp} note body ${i}`),
						...(parentId ? { parent_id: parentId } : {}),
					},
				}),
			);
		}
		const resList = await Promise.all(reqs);
		for (const res of resList) {
			expect(res.ok()).toBeTruthy();
			ids.push((await res.json()).id);
		}
	}
	return ids;
}

async function deleteAll(request, ids) {
	for (let i = 0; i < ids.length; i += 25) {
		await Promise.all(
			ids
				.slice(i, i + 25)
				.map((id) => request.delete(`${API}/entities/${id}/permanent`).catch(() => {})),
		);
	}
}

async function noteTotal(page) {
	const text = await page.locator('.notes-count').textContent();
	return Number((text.match(/(\d+)\s+notes/) || [])[1]);
}

test('large note sets render bounded, append chunks, Show all/Load all, and keep card flows working', async ({
	page,
	request,
}) => {
	const prefix = `10whVirt ${stamp}`;
	const folderTitle = `10whVirtFolder ${stamp}`;
	const ids = await createManyNotes(request, 330, prefix);
	let folderId = null;
	try {
		folderId = await createFolder(request, folderTitle);
		await page.goto('/notes');
		await expect(page.locator('.notes-grid .note-card').first()).toBeVisible();

		// Only the first chunk mounts; the header still reports the full total.
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);
		await expect(page.locator('.notes-loadmore')).toBeVisible();
		await expect(page.locator('.notes-loadmore-status')).toBeVisible();
		await expect(page.locator('.notes-loadmore-status')).toContainText('Showing 80 of');
		await expect(page.locator('.notes-loadmore-status')).toHaveAttribute('role', 'status');
		await expect(page.locator('.notes-loadmore-status')).toHaveAttribute('aria-live', 'polite');
		const total = await noteTotal(page);
		expect(total).toBeGreaterThanOrEqual(330);
		expect(total).toBeGreaterThan(300);
		await expect(page.locator('.notes-show-all-btn')).toBeVisible();
		await expect(page.locator('.notes-show-all-btn')).toHaveAttribute('aria-pressed', 'false');
		await expect(page.locator('.notes-show-all-btn')).toContainText(`Show all ${total} notes`);

		// Scrolling the sentinel into view appends the next chunk.
		await page.locator('.notes-loadmore').scrollIntoViewIfNeeded();
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(160);
		await expect(page.locator('.notes-loadmore-status')).toContainText('Showing 160 of');

		// Explicit Load more fallback appends another chunk.
		await page.locator('.notes-load-more').click();
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(240);
		await expect(page.locator('.notes-loadmore-status')).toContainText('Showing 240 of');
		await page.evaluate(() => window.scrollTo(0, 0));

		// Search finds the oldest fixture note even though it is far beyond the
		// rendered window, and renders only the matching result.
		const farTitle = `${prefix} 000`;
		const searchInput = page.locator('.notes-primary-search input');
		await searchInput.fill(farTitle);
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(1);
		await expect(page.locator('.notes-grid .note-card')).toContainText(farTitle);
		await expect(page.locator('.notes-count')).toContainText('1 notes');
		await expect(page.locator('.notes-loadmore')).toHaveCount(0);
		await expect(page.locator('.notes-show-all-btn')).toHaveCount(0);

		// Clearing search resets the rendered window back to the first chunk.
		await searchInput.fill('');
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);
		await expect(page.locator('.notes-count')).toContainText(`${total} notes`);

		// Remembered Show all toggle: renders every card, persists across reload.
		await page.locator('.notes-show-all-btn').click();
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(total);
		await expect(page.locator('.notes-loadmore')).toHaveCount(0);
		await expect(page.locator('.notes-show-all-btn')).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('.notes-show-all-btn')).toContainText('Show fewer notes');
		expect(await page.evaluate(() => localStorage.getItem('ss-notes-show-all'))).toBe('1');
		// Reduced-motion users get no transition on the toggle.
		await page.emulateMedia({ reducedMotion: 'reduce' });
		expect(
			await page
				.locator('.notes-show-all-btn')
				.evaluate((el) => getComputedStyle(el).transitionDuration),
		).toBe('0s');
		await page.emulateMedia({ reducedMotion: 'no-preference' });

		await page.reload();
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(total);
		await expect(page.locator('.notes-loadmore')).toHaveCount(0);
		await expect(page.locator('.notes-show-all-btn')).toHaveAttribute('aria-pressed', 'true');
		await page.locator('.notes-show-all-btn').click();
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);
		await expect(page.locator('.notes-show-all-btn')).toHaveAttribute('aria-pressed', 'false');
		expect(await page.evaluate(() => localStorage.getItem('ss-notes-show-all'))).toBeNull();
		await expect(page.locator('.notes-loadmore')).toBeVisible();

		// Keyboard activation of the Show all toggle works both ways.
		await page.locator('.notes-show-all-btn').focus();
		await page.keyboard.press('Enter');
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(total);
		await page.locator('.notes-show-all-btn').focus();
		await page.keyboard.press('Enter');
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);

		// Load all in the sentinel also renders everything, remembers it, and
		// moves keyboard focus to the header toggle instead of losing it.
		await page.locator('.notes-load-all').scrollIntoViewIfNeeded();
		await page.locator('.notes-load-all').click();
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(total);
		await expect(page.locator('.notes-show-all-btn')).toBeFocused();
		await expect(page.locator('.notes-show-all-btn')).toHaveAttribute('aria-pressed', 'true');
		expect(await page.evaluate(() => localStorage.getItem('ss-notes-show-all'))).toBe('1');
		await page.locator('.notes-show-all-btn').click();
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);
		await page.evaluate(() => window.scrollTo(0, 0));

		// entity-changed refetch patches the mounted window without expanding it.
		const firstCardTitle = (
			await page.locator('.notes-grid .note-card-title').first().textContent()
		).trim();
		const match = firstCardTitle.match(new RegExp(`^${prefix} (\\d{3})$`));
		expect(match).toBeTruthy();
		const firstId = ids[Number(match[1])];
		const renamed = `${firstCardTitle} renamed`;
		const putRes = await request.put(`${API}/entities/${firstId}`, {
			data: { title: renamed },
		});
		expect(putRes.ok()).toBeTruthy();
		await page.evaluate(() => window.dispatchEvent(new CustomEvent('entity-changed')));
		await expect(page.locator('.notes-grid .note-card', { hasText: renamed })).toBeVisible();
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);

		// Favorite toggle only patches the bounded window and stays responsive.
		const star = page.locator('.notes-grid .note-card .note-star').first();
		const wasOn = await star.evaluate((el) => el.classList.contains('on'));
		const waitStar = (expectedOn) =>
			page.waitForFunction(
				({ expectedOn }) => {
					const el = document.querySelector('.notes-grid .note-card .note-star');
					return !!el && el.classList.contains('on') === expectedOn;
				},
				{ expectedOn },
				{ timeout: 10000 },
			);
		const t0 = Date.now();
		await star.click();
		await waitStar(!wasOn);
		const favMs = Date.now() - t0;
		expect(favMs).toBeLessThan(3000);
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);
		await page.locator('.notes-grid .note-card .note-star').first().click();
		await waitStar(wasOn);
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);

		// Delete a card from the mounted window: total drops, window stays bounded.
		const cardToDelete = page.locator('.notes-grid .note-card').first();
		await cardToDelete.hover();
		await cardToDelete.locator('.note-delete').click();
		await expect(page.locator('.confirm-modal')).toBeVisible();
		await page.locator('.confirm-modal .btn-danger').click();
		await expect(page.locator('.notes-count')).toContainText(`${total - 1} notes`);
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);
		const remainingTotal = total - 1;

		// Drag a rendered card into the fixture folder (moves out of root view).
		const draggedTitle = (
			await page.locator('.notes-grid .note-card-title').first().textContent()
		).trim();
		const dragged = page.locator('.notes-grid .note-card', { hasText: draggedTitle }).first();
		const targetFolder = page.locator('.notes-folder-card', { hasText: folderTitle }).first();
		await dragged.scrollIntoViewIfNeeded();
		await dragged.dragTo(targetFolder);
		await expect(page.locator('.notes-count')).toContainText(`${remainingTotal - 1} notes`);
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);

		// Deep link into the folder shows the moved note and drops the sentinel;
		// leaving the folder returns to root and resets the chunk window.
		await page.goto(`/notes?folder=${folderId}`);
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(1);
		await expect(page.locator('.notes-grid .note-card')).toContainText(draggedTitle);
		await expect(page.locator('.notes-loadmore')).toHaveCount(0);
		await expect(page.locator('.notes-show-all-btn')).toHaveCount(0);
		await page.locator('.notes-folder-crumb', { hasText: 'All notes' }).click();
		await expect(page.locator('.notes-count')).toContainText(`${remainingTotal - 1} notes`);
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);
		await expect(page.locator('.notes-loadmore')).toBeVisible();

		// List and Gallery views are chunked too.
		await page.locator('.view-toggle-btn', { hasText: 'List' }).click();
		await expect(page.locator('.notes-list .note-list-row')).toHaveCount(80);
		await expect(page.locator('.notes-loadmore-status')).toContainText('Showing 80 of');
		await page.locator('.view-toggle-btn', { hasText: 'Gallery' }).click();
		await expect(page.locator('.notes-gallery .gallery-card')).toHaveCount(80);
		await page.locator('.view-toggle-btn', { hasText: 'Grid' }).click();
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);
		await expect(page.locator('.error-boundary')).toHaveCount(0);
	} finally {
		await deleteAll(request, ids);
		if (folderId) {
			await request.delete(`${API}/entities/${folderId}/permanent`).catch(() => {});
		}
	}
});

test('deep link into a folder with >300 notes is chunked and leaving resets', async ({
	page,
	request,
}) => {
	const prefix = `10whVirtF ${stamp}`;
	const folderTitle = `10whVirtBigFolder ${stamp}`;
	let folderId = null;
	let ids = [];
	try {
		folderId = await createFolder(request, folderTitle);
		ids = await createManyNotes(request, 310, prefix, folderId);
		await page.goto(`/notes?folder=${folderId}`);
		await expect(page.locator('.notes-count')).toContainText('310 notes');
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);
		await expect(page.locator('.notes-loadmore-status')).toContainText('Showing 80 of 310');
		await expect(page.locator('.notes-show-all-btn')).toContainText('Show all 310 notes');

		// Scroll sentinel appends inside the folder; search resets the window.
		await page.locator('.notes-loadmore').scrollIntoViewIfNeeded();
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(160);
		await page.locator('.notes-primary-search input').fill(`${prefix} 000`);
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(1);
		await expect(page.locator('.notes-grid .note-card')).toContainText(`${prefix} 000`);
		await page.locator('.notes-primary-search input').fill('');
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);

		// Leaving the folder returns to the small root view: all cards, no controls.
		await page.locator('.notes-folder-crumb', { hasText: 'All notes' }).click();
		const rootTotal = await noteTotal(page);
		expect(rootTotal).toBeLessThanOrEqual(300);
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(rootTotal);
		await expect(page.locator('.notes-loadmore')).toHaveCount(0);
		await expect(page.locator('.notes-show-all-btn')).toHaveCount(0);

		// Re-entering via the deep link starts from the first chunk again.
		await page.goto(`/notes?folder=${folderId}`);
		await expect(page.locator('.notes-count')).toContainText('310 notes');
		await expect(page.locator('.notes-grid .note-card')).toHaveCount(80);
		await expect(page.locator('.notes-loadmore')).toBeVisible();
		await expect(page.locator('.error-boundary')).toHaveCount(0);
	} finally {
		await deleteAll(request, ids);
		if (folderId) {
			await request.delete(`${API}/entities/${folderId}/permanent`).catch(() => {});
		}
	}
});

test('small note sets keep rendering every card without a load-more sentinel', async ({ page }) => {
	await page.goto('/notes');
	await expect(page.locator('.notes-grid .note-card').first()).toBeVisible();
	const total = await noteTotal(page);
	expect(total).toBeLessThanOrEqual(300);
	await expect(page.locator('.notes-grid .note-card')).toHaveCount(total);
	await expect(page.locator('.notes-loadmore')).toHaveCount(0);
	await expect(page.locator('.notes-show-all-btn')).toHaveCount(0);
	await expect(page.locator('.notes-load-all')).toHaveCount(0);
	await expect(page.locator('.error-boundary')).toHaveCount(0);
});
