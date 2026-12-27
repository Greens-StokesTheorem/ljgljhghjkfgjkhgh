import { test, expect } from '@playwright/test';

const stamp = Date.now();
const API = 'http://localhost:3001/api';

function doc(text) {
	return JSON.stringify({
		type: 'doc',
		content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
	});
}

async function createNote(request, data) {
	const res = await request.post(`${API}/entities`, {
		data: { type: 'note', ...data },
	});
	expect(res.ok()).toBeTruthy();
	return (await res.json()).id;
}

async function cleanupNote(request, id) {
	await request.delete(`${API}/entities/${id}/permanent`);
}

test('categorized note renders previews in grid, list and gallery without crashing', async ({
	page,
	request,
}) => {
	const catName = `10whCat ${stamp}`;
	const catRes = await request.post(`${API}/categories`, {
		data: { name: catName },
	});
	expect(catRes.ok()).toBeTruthy();
	const catId = (await catRes.json()).id;
	const title = `10wh CatNote ${stamp}`;
	const marker = `catpreview${stamp}`;
	const id = await createNote(request, {
		title,
		category_id: catId,
		tags: ['10wh'],
		content: doc(`${marker} categorized note body`),
	});

	try {
		await page.goto('/notes');
		await expect(page.locator('.notes-primary-search input')).toBeVisible();
		// Filter down to the new category so the fixture stays on screen.
		await page.locator('.filter-chip', { hasText: catName }).click();
		const card = page.locator('.note-card', { hasText: title });
		await expect(card).toBeVisible();
		await expect(card.locator('.note-card-preview')).toContainText(marker);
		await expect(card.locator('.note-tag', { hasText: catName })).toBeVisible();
		await expect(page.locator('.error-boundary')).toHaveCount(0);

		// List view used to throw ReferenceError: ent is not defined on
		// categorized notes — it must render the row, preview and category dot.
		await page.locator('.view-toggle-btn', { hasText: 'List' }).click();
		const row = page.locator('.note-list-row', { hasText: title });
		await expect(row).toBeVisible();
		await expect(row.locator('.note-list-preview')).toContainText(marker);
		await expect(row.locator('.note-tag', { hasText: catName })).toBeVisible();
		await expect(page.locator('.error-boundary')).toHaveCount(0);

		// Gallery view hit the same crash path.
		await page.locator('.view-toggle-btn', { hasText: 'Gallery' }).click();
		const tile = page.locator('.gallery-card', { hasText: title });
		await expect(tile).toBeVisible();
		await expect(tile.locator('.note-tag', { hasText: catName })).toBeVisible();
		await expect(page.locator('.error-boundary')).toHaveCount(0);

		// Back to grid so persisted view state is clean.
		await page.locator('.view-toggle-btn', { hasText: 'Grid' }).click();
		await expect(page.locator('.note-card', { hasText: title })).toBeVisible();
	} finally {
		await cleanupNote(request, id);
		await request.delete(`${API}/categories/${catId}`);
	}
});

test('search filters notes by title and content, then clearing restores them', async ({
	page,
	request,
}) => {
	const titleA = `10wh Alpha ${stamp}`;
	const titleB = `10wh Beta ${stamp}`;
	const marker = `zephyrbody${stamp}`;
	const idA = await createNote(request, {
		title: titleA,
		tags: ['10whsearch'],
		content: doc(`${marker} searchable body text`),
	});
	const idB = await createNote(request, { title: titleB });

	try {
		await page.goto('/notes');
		await expect(page.locator('.note-card', { hasText: titleA })).toBeVisible();
		await expect(page.locator('.note-card', { hasText: titleB })).toBeVisible();

		// Body preview search hides the unrelated note (debounced filter).
		const input = page.locator('.notes-primary-search input');
		await input.fill(marker);
		await expect(input).toHaveValue(marker);
		await expect(page.locator('.note-card', { hasText: titleA })).toBeVisible();
		await expect(page.locator('.note-card', { hasText: titleB })).toHaveCount(0);
		await expect(page.locator('.notes-count')).toContainText('1 notes');

		// Title search still matches.
		await input.fill(titleB);
		await expect(page.locator('.note-card', { hasText: titleB })).toBeVisible();
		await expect(page.locator('.note-card', { hasText: titleA })).toHaveCount(0);

		// Clearing restores the full list.
		await input.fill('');
		await expect(page.locator('.note-card', { hasText: titleA })).toBeVisible();
		await expect(page.locator('.note-card', { hasText: titleB })).toBeVisible();
		await expect(page.locator('.error-boundary')).toHaveCount(0);
	} finally {
		await cleanupNote(request, idA);
		await cleanupNote(request, idB);
	}
});

test('sort toggle keeps cards clickable after re-order', async ({ page, request }) => {
	const titleA = `10wh SortA ${stamp}`;
	const titleB = `10wh SortB ${stamp}`;
	const idA = await createNote(request, { title: titleA });
	const idB = await createNote(request, { title: titleB });
	try {
		await page.goto('/notes');
		await page.locator('.notes-sort-select').selectOption('title');
		await page.locator('.notes-sort-dir').click(); // desc -> asc
		await expect(page.locator('.note-card', { hasText: titleA })).toBeVisible();
		await expect(page.locator('.note-card', { hasText: titleB })).toBeVisible();
		await page.locator('.note-card-title', { hasText: titleA }).click();
		await expect(page.locator('.entity-detail-title')).toContainText(titleA);
	} finally {
		await cleanupNote(request, idA);
		await cleanupNote(request, idB);
	}
});
