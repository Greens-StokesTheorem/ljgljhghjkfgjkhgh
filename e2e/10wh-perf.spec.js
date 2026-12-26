import { test, expect } from "@playwright/test";

const stamp = Date.now();
const API = "http://localhost:3001/api";

async function createEntity(request, data) {
	const res = await request.post(`${API}/entities`, { data });
	expect(res.ok()).toBeTruthy();
	return await res.json();
}

async function cleanup(request, id) {
	if (!id) return;
	await request.delete(`${API}/entities/${id}/permanent`).catch(() => {});
}

const doc = (...blocks) => JSON.stringify({ type: "doc", content: blocks });
const para = (text) => ({
	type: "paragraph",
	content: [{ type: "text", text }],
});
const image = (src) => ({ type: "image", attrs: { src } });

test("entity list projects summary fields (no content/search_text) with include=content and limit", async ({
	request,
}) => {
	const created = [];
	try {
		const longText = `PreviewLead ${stamp} ` + "x".repeat(260);
		const imgSrc = `/uploads/10wh-proj-${stamp}.png`;
		const createdNote = await createEntity(request, {
			type: "note",
			title: `ProjectionNote ${stamp}`,
			content: doc(para(longText), { type: "paragraph", content: [image(imgSrc)] }),
		});
		created.push(createdNote.id);
		// Two extra rows so limit/offset pagination has enough rows even on an
		// otherwise empty test database.
		for (const n of [1, 2]) {
			const filler = await createEntity(request, {
				type: "note",
				title: `ProjectionFiller${n} ${stamp}`,
			});
			created.push(filler.id);
		}

		// POST populates cached preview fields (and still returns full content).
		expect(createdNote.excerpt).toBe(longText.slice(0, 200));
		expect(createdNote.first_image).toBe(imgSrc);
		expect(createdNote.content).toContain("PreviewLead");

		// Default list: summary shape only.
		const listRes = await request.get(`${API}/entities?limit=1000`);
		expect(listRes.ok()).toBeTruthy();
		const list = await listRes.json();
		expect(list.length).toBeGreaterThan(0);
		expect(list.every((e) => !("content" in e))).toBe(true);
		expect(list.every((e) => !("search_text" in e))).toBe(true);
		expect(list.every((e) => "excerpt" in e && "first_image" in e)).toBe(true);
		const row = list.find((e) => e.id === createdNote.id);
		expect(row).toBeTruthy();
		expect(row.excerpt).toBe(longText.slice(0, 200));
		expect(row.first_image).toBe(imgSrc);
		expect(row.props && typeof row.props).toBe("object");

		// Escape hatch: ?include=content returns the legacy full-row shape.
		const fullRes = await request.get(`${API}/entities?include=content&limit=1000`);
		const full = await fullRes.json();
		const fullRow = full.find((e) => e.id === createdNote.id);
		expect(fullRow.content).toContain("PreviewLead");
		expect(fullRow).toHaveProperty("search_text");

		// ?full=1 is an alias.
		const full2 = await (
			await request.get(`${API}/entities?full=1&limit=1000`)
		).json();
		expect(full2.find((e) => e.id === createdNote.id).content).toContain(
			"PreviewLead",
		);

		// limit / offset validation + pagination.
		const lim1 = await (await request.get(`${API}/entities?limit=1`)).json();
		expect(lim1.length).toBe(1);
		expect(lim1[0].id).toBe(list[0].id);
		const lim2off1 = await (
			await request.get(`${API}/entities?limit=2&offset=1`)
		).json();
		expect(lim2off1.map((e) => e.id)).toEqual([
			list[1].id,
			list[2].id,
		]);
		for (const bad of ["limit=-1", "limit=abc", "offset=-2", "offset=x"]) {
			const badRes = await request.get(`${API}/entities?${bad}`);
			expect(badRes.status()).toBe(400);
		}

		// Entity detail keeps full content.
		const detail = await (await request.get(`${API}/entities/${createdNote.id}`)).json();
		expect(detail.content).toContain("PreviewLead");
		expect(detail.excerpt).toBe(longText.slice(0, 200));
		expect(detail.first_image).toBe(imgSrc);

		// PUT content refreshes excerpt / first_image.
		const newImg = `/uploads/10wh-proj2-${stamp}.png`;
		const updated = await (
			await request.put(`${API}/entities/${createdNote.id}`, {
				data: {
					content: doc(
						para(`Updated preview ${stamp}`),
						{ type: "paragraph", content: [image(newImg)] },
					),
				},
			})
		).json();
		expect(updated.excerpt).toBe(`Updated preview ${stamp}`);
		expect(updated.first_image).toBe(newImg);
		const listAfter = await (await request.get(`${API}/entities?limit=1000`)).json();
		const rowAfter = listAfter.find((e) => e.id === createdNote.id);
		expect(rowAfter.excerpt).toBe(`Updated preview ${stamp}`);
		expect(rowAfter.first_image).toBe(newImg);
		expect("content" in rowAfter).toBe(false);

		// Duplicate copies the cached preview fields.
		const dup = await (
			await request.post(`${API}/entities/${createdNote.id}/duplicate`)
		).json();
		created.push(dup.id);
		expect(dup.excerpt).toBe(`Updated preview ${stamp}`);
		expect(dup.first_image).toBe(newImg);

		// FTS branch is summary-only too and finds body terms beyond the excerpt.
		const needle = `deepneedle${stamp}`;
		const deep = await createEntity(request, {
			type: "note",
			title: `DeepBody ${stamp}`,
			content: doc(para("a".repeat(260) + " " + needle)),
		});
		created.push(deep.id);
		const hits = await (
			await request.get(`${API}/entities?q=${needle}`)
		).json();
		const hit = hits.find((e) => e.id === deep.id);
		expect(hit).toBeTruthy();
		expect("content" in hit).toBe(false);
		expect("search_text" in hit).toBe(false);
		expect(hit.excerpt.slice(0, 200)).toBe("a".repeat(200));
	} finally {
		for (const id of created.reverse()) await cleanup(request, id);
	}
});

test("Notes grid/list previews render from excerpt, gallery from first_image, and body search finds deep matches", async ({
	page,
	request,
}) => {
	const created = [];
	const previewTitle = `ProjPreview ${stamp}`;
	const bodyTitle = `ProjBody ${stamp}`;
	const bodyNeedle = `bodyneedle${stamp}`;
	try {
		const previewText = `PreviewNeedle${stamp} ` + "y".repeat(260);
		const imgSrc = `/uploads/10wh-gallery-${stamp}.png`;
		const a = await createEntity(request, {
			type: "note",
			title: previewTitle,
			content: doc(
				para(previewText),
				{ type: "paragraph", content: [image(imgSrc)] },
			),
		});
		created.push(a.id);
		const b = await createEntity(request, {
			type: "note",
			title: bodyTitle,
			content: doc(para("b".repeat(260) + " " + bodyNeedle)),
		});
		created.push(b.id);
		expect(a.excerpt).toBe(previewText.slice(0, 200));
		expect(a.first_image).toBe(imgSrc);
		expect(b.excerpt).not.toContain(bodyNeedle);

		await page.goto("/notes");
		const cardA = page.locator(".note-card", { hasText: previewTitle });
		await expect(cardA).toBeVisible();
		await expect(cardA.locator(".note-card-preview")).toContainText(
			`PreviewNeedle${stamp}`,
		);
		await expect(page.locator(".note-card", { hasText: bodyTitle })).toBeVisible();

		// List view preview comes from the projected excerpt too.
		await page.locator(".view-toggle-btn", { hasText: "List" }).click();
		await expect(page.locator(".notes-list")).toBeVisible();
		const listRowA = page.locator(".note-list-row", { hasText: previewTitle });
		await expect(listRowA.locator(".note-list-preview")).toContainText(
			`PreviewNeedle${stamp}`,
		);

		// Gallery view falls back to the projected first_image when no cover is set.
		await page.locator(".view-toggle-btn", { hasText: "Gallery" }).click();
		await expect(page.locator(".notes-gallery")).toBeVisible();
		const galleryA = page.locator(".gallery-card", { hasText: previewTitle });
		await expect(galleryA).toBeVisible();
		await expect(galleryA.locator(".gallery-cover")).toHaveAttribute(
			"style",
			new RegExp(`10wh-gallery-${stamp}\\.png`),
		);

		// Back to grid for search: server FTS finds a body term past the excerpt.
		await page.locator(".view-toggle-btn", { hasText: "Grid" }).click();
		const searchInput = page.locator(".notes-primary-search input");
		await searchInput.fill(bodyNeedle);
		await expect(
			page.locator(".note-card-title", { hasText: bodyTitle }),
		).toBeVisible({ timeout: 10000 });
		await expect(
			page.locator(".note-card-title", { hasText: previewTitle }),
		).toHaveCount(0);

		// Local title search still works immediately.
		await searchInput.fill(previewTitle);
		await expect(
			page.locator(".note-card-title", { hasText: previewTitle }),
		).toBeVisible();
		await searchInput.fill("");
		await expect(
			page.locator(".note-card-title", { hasText: bodyTitle }),
		).toBeVisible();
	} finally {
		for (const id of created.reverse()) await cleanup(request, id);
	}
});
