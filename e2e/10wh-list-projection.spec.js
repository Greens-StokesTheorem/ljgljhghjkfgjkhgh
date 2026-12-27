import { test, expect } from "@playwright/test";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { createRequire } from "module";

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
		// search_text is an internal FTS mirror — never shipped.
		expect(fullRow.search_text).toBeUndefined();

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
		const putUpdated = await request.put(`${API}/entities/${createdNote.id}`, {
			data: {
				content: doc(
					para(`Updated preview ${stamp}`),
					{ type: "paragraph", content: [image(newImg)] },
				),
			},
		});
		expect(putUpdated.ok()).toBeTruthy();
		const updated = await (
			await request.get(`${API}/entities/${createdNote.id}`)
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

test("legacy escape hatch works across list, filter and FTS variants and responses advertise projection header", async ({
	request,
}) => {
	const created = [];
	let categoryId = null;
	const tag = `projvariant${stamp}`;
	const word = `variantword${stamp}`;
	try {
		const catRes = await request.post(`${API}/categories`, {
			data: { name: `ProjVariantCat ${stamp}`, color: "hsl(205 80% 45%)" },
		});
		expect(catRes.ok()).toBeTruthy();
		categoryId = (await catRes.json()).id;
		const note = await createEntity(request, {
			type: "note",
			title: `VariantNote ${stamp}`,
			tags: [tag],
			category_id: categoryId,
			content: doc(para(`${word} body text`), {
				type: "paragraph",
				content: [image(`/uploads/10wh-variant-${stamp}.png`)],
			}),
		});
		created.push(note.id);
		const trashed = await createEntity(request, {
			type: "note",
			title: `VariantTrash ${stamp}`,
			content: doc(para(`trashed body ${stamp}`)),
		});
		created.push(trashed.id);
		const delRes = await request.delete(`${API}/entities/${trashed.id}`);
		expect(delRes.ok()).toBeTruthy();

		const expectSummary = (res, json) => {
			expect(res.headers()["x-syncedspace-list-projection"]).toBe("summary");
			expect(json.every((e) => !("content" in e) && !("search_text" in e))).toBe(
				true,
			);
			expect(
				json.every((e) => "excerpt" in e && "first_image" in e),
			).toBe(true);
		};
		const expectFull = (res, json) => {
			expect(res.headers()["x-syncedspace-list-projection"]).toBe("full");
			expect(
				json.every(
					(e) => typeof e.content === "string" && !("search_text" in e),
				),
			).toBe(true);
		};

		// Default and explicit summary are projected.
		let res = await request.get(`${API}/entities?limit=5`);
		expectSummary(res, await res.json());
		res = await request.get(`${API}/entities?limit=5&include=summary`);
		expectSummary(res, await res.json());
		res = await request.get(`${API}/entities?limit=5&projection=summary`);
		expectSummary(res, await res.json());

		// include=content / full=1 across plain list, type, tag, category, trashed,
		// includeDaily and paginated requests.
		for (const qs of [
			"include=content",
			"full=1",
			"full=true",
			"type=note&include=content",
			"type=note&full=1",
			`tag=${tag}&include=content`,
			`tag=${tag}&full=1`,
			`category_id=${categoryId}&include=content`,
			"trashed=1&include=content",
			"trashed=1&full=1",
			"includeDaily=1&include=content&limit=5",
			"include=content&limit=1&offset=1",
			"type=note&full=1&limit=1&offset=1",
		]) {
			res = await request.get(`${API}/entities?${qs}`);
			expect(res.ok()).toBeTruthy();
			expectFull(res, await res.json());
		}
		let list = await (
			await request.get(`${API}/entities?tag=${tag}&include=content`)
		).json();
		expect(list.find((e) => e.id === note.id)?.content).toContain(word);
		list = await (
			await request.get(`${API}/entities?category_id=${categoryId}&include=content`)
		).json();
		expect(list.find((e) => e.id === note.id)?.content).toContain(word);
		list = await (
			await request.get(`${API}/entities?trashed=1&include=content`)
		).json();
		expect(list.find((e) => e.id === trashed.id)?.content).toContain(
			"trashed body",
		);

		// FTS branches: summary by default, full with either escape-hatch form.
		res = await request.get(`${API}/entities?q=${word}`);
		let json = await res.json();
		expectSummary(res, json);
		expect(json.some((e) => e.id === note.id)).toBe(true);
		for (const qs of [
			`q=${word}&include=content`,
			`q=${word}&full=1`,
			`q=type:note+${word}&include=content`,
			`q=tag:${tag}+${word}&full=1`,
			`q=${word}&type=note&include=content&limit=1`,
		]) {
			res = await request.get(`${API}/entities?${qs}`);
			expect(res.ok()).toBeTruthy();
			expectFull(res, await res.json());
		}
		list = await (
			await request.get(`${API}/entities?q=${word}&include=content`)
		).json();
		expect(list.find((e) => e.id === note.id)?.content).toContain(word);
	} finally {
		for (const id of created.reverse()) await cleanup(request, id);
		if (categoryId) {
			await request.delete(`${API}/categories/${categoryId}`).catch(() => {});
		}
	}
});

test("direct DB writes are self-healed via content trigger and read-time preview fallback", async ({
	request,
}) => {
	const dbPath = path.resolve("backend/workspace.db");
	test.skip(!fs.existsSync(dbPath), "backend/workspace.db not available");
	const Database = createRequire(path.resolve("backend/package.json"))(
		"better-sqlite3",
	);
	const ids = [];
	let raw = null;
	try {
		raw = new Database(dbPath);
		raw.pragma("busy_timeout = 5000");
		const bodyA = `db-selfheal A ${stamp}`;
		const imgA = `/uploads/10wh-db-a-${stamp}.png`;
		const imgB = `/uploads/10wh-db-b-${stamp}.png`;
		const imgC = `/uploads/10wh-db-c-${stamp}.png`;
		const note = await createEntity(request, {
			type: "note",
			title: `DbSelfHeal ${stamp}`,
			content: doc(para(bodyA), {
				type: "paragraph",
				content: [image(imgA)],
			}),
		});
		ids.push(note.id);
		expect(note.excerpt).toBe(bodyA);
		expect(note.first_image).toBe(imgA);

		// 1) raw content UPDATE only: trigger nulls stale cached previews.
		const bodyB = `db-selfheal B ${stamp}`;
		raw
			.prepare("UPDATE entities SET content = ? WHERE id = ?")
			.run(
				doc(para(bodyB), { type: "paragraph", content: [image(imgB)] }),
				note.id,
			);
		let cached = raw
			.prepare("SELECT excerpt, first_image FROM entities WHERE id = ?")
			.get(note.id);
		expect(cached.excerpt).toBe(null);
		expect(cached.first_image).toBe(null);

		// Detail read self-heals + persists.
		let res = await request.get(`${API}/entities/${note.id}`);
		expect(res.ok()).toBeTruthy();
		let ent = await res.json();
		expect(ent.excerpt).toBe(bodyB);
		expect(ent.first_image).toBe(imgB);
		cached = raw
			.prepare("SELECT excerpt, first_image FROM entities WHERE id = ?")
			.get(note.id);
		expect(cached.excerpt).toBe(bodyB);
		expect(cached.first_image).toBe(imgB);

		// 2) raw content UPDATE then list read self-heals.
		const bodyC = `db-selfheal C ${stamp}`;
		raw
			.prepare("UPDATE entities SET content = ? WHERE id = ?")
			.run(
				doc(para(bodyC), { type: "paragraph", content: [image(imgC)] }),
				note.id,
			);
		res = await request.get(`${API}/entities?limit=1000`);
		const list = await res.json();
		const row = list.find((e) => e.id === note.id);
		expect(row.excerpt).toBe(bodyC);
		expect(row.first_image).toBe(imgC);
		expect("content" in row).toBe(false);
		cached = raw
			.prepare("SELECT excerpt, first_image FROM entities WHERE id = ?")
			.get(note.id);
		expect(cached.excerpt).toBe(bodyC);
		expect(cached.first_image).toBe(imgC);

		// 3) raw INSERT without cached columns is hydrated on first detail read.
		const directId = crypto.randomUUID();
		ids.push(directId);
		const bodyD = `db-selfheal D ${stamp}`;
		const imgD = `/uploads/10wh-db-d-${stamp}.png`;
		raw
			.prepare(
				"INSERT INTO entities (id, type, title, content) VALUES (?, 'note', ?, ?)",
			)
			.run(
				directId,
				`DbRawInsert ${stamp}`,
				doc(para(bodyD), { type: "paragraph", content: [image(imgD)] }),
			);
		res = await request.get(`${API}/entities/${directId}`);
		expect(res.ok()).toBeTruthy();
		ent = await res.json();
		expect(ent.excerpt).toBe(bodyD);
		expect(ent.first_image).toBe(imgD);
		cached = raw
			.prepare("SELECT excerpt, first_image FROM entities WHERE id = ?")
			.get(directId);
		expect(cached.excerpt).toBe(bodyD);
		expect(cached.first_image).toBe(imgD);
	} finally {
		try {
			raw?.close();
		} catch {}
		for (const id of ids.reverse()) await cleanup(request, id);
	}
});

test("PUT title+content, restore-version, recurrence clone keep cached preview fields in sync", async ({
	request,
}) => {
	const created = [];
	const recurringTitle = `RecurringProj ${stamp}`;
	try {
		// PUT title + content together refreshes both preview fields and snapshots the old state.
		const imgA = `/uploads/10wh-ver-a-${stamp}.png`;
		const imgB = `/uploads/10wh-ver-b-${stamp}.png`;
		const bodyA = `Version body A ${stamp}`;
		const bodyB = `Version body B ${stamp}`;
		const originalTitle = `VersionedProj ${stamp}`;
		const note = await createEntity(request, {
			type: "note",
			title: originalTitle,
			content: doc(para(bodyA), {
				type: "paragraph",
				content: [image(imgA)],
			}),
		});
		created.push(note.id);
		expect(note.excerpt).toBe(bodyA);
		expect(note.first_image).toBe(imgA);

		const renamedTitle = `VersionedProj renamed ${stamp}`;
		const putRes = await request.put(`${API}/entities/${note.id}`, {
			data: {
				title: renamedTitle,
				content: doc(para(bodyB), {
					type: "paragraph",
					content: [image(imgB)],
				}),
			},
		});
		expect(putRes.ok()).toBeTruthy();
		// PUT defaults to compact {id, updated_at}; read the detail row.
		const updated = await (
			await request.get(`${API}/entities/${note.id}`)
		).json();
		expect(updated.title).toBe(renamedTitle);
		expect(updated.excerpt).toBe(bodyB);
		expect(updated.first_image).toBe(imgB);
		const listB = await (
			await request.get(`${API}/entities?limit=1000`)
		).json();
		const rowB = listB.find((e) => e.id === note.id);
		expect(rowB.title).toBe(renamedTitle);
		expect(rowB.excerpt).toBe(bodyB);
		expect(rowB.first_image).toBe(imgB);
		expect("content" in rowB).toBe(false);

		// Restoring the snapshot reverts title + excerpt + first_image.
		const versions = await (
			await request.get(`${API}/entities/${note.id}/versions`)
		).json();
		expect(versions.length).toBeGreaterThanOrEqual(1);
		const restoreRes = await request.post(
			`${API}/entities/${note.id}/restore-version`,
			{ data: { versionId: versions[0].id } },
		);
		expect(restoreRes.ok()).toBeTruthy();
		const restored = await (
			await request.get(`${API}/entities/${note.id}`)
		).json();
		expect(restored.title).toBe(originalTitle);
		expect(restored.content).toContain(bodyA);
		expect(restored.excerpt).toBe(bodyA);
		expect(restored.first_image).toBe(imgA);
		const listRestored = await (
			await request.get(`${API}/entities?limit=1000`)
		).json();
		const rowRestored = listRestored.find((e) => e.id === note.id);
		expect(rowRestored.title).toBe(originalTitle);
		expect(rowRestored.excerpt).toBe(bodyA);
		expect(rowRestored.first_image).toBe(imgA);

		// Content edits past the 200-char excerpt leave excerpt + first_image
		// unchanged (the trigger nulls the cache for raw writers); the PUT
		// response re-hydrates so neither response nor list exposes nulls.
		const tailImg = `/uploads/10wh-tail-${stamp}.png`;
		const tailPrefix = `TailEdit ${stamp} ` + "z".repeat(220);
		const tailNote = await createEntity(request, {
			type: "note",
			title: `TailEdit ${stamp}`,
			content: doc(para(`${tailPrefix} tailA`), {
				type: "paragraph",
				content: [image(tailImg)],
			}),
		});
		created.push(tailNote.id);
		expect(tailNote.excerpt).toBe(tailPrefix.slice(0, 200));
		expect(tailNote.first_image).toBe(tailImg);
		const tailPutRes = await request.put(`${API}/entities/${tailNote.id}`, {
			data: {
				content: doc(para(`${tailPrefix} tailB`), {
					type: "paragraph",
					content: [image(tailImg)],
				}),
			},
		});
		expect(tailPutRes.ok()).toBeTruthy();
		const tailPut = await (
			await request.get(`${API}/entities/${tailNote.id}`)
		).json();
		expect(tailPut.excerpt).toBe(tailPrefix.slice(0, 200));
		expect(tailPut.first_image).toBe(tailImg);
		const tailList = await (
			await request.get(`${API}/entities?limit=1000`)
		).json();
		const tailRow = tailList.find((e) => e.id === tailNote.id);
		expect(tailRow.excerpt).toBe(tailPrefix.slice(0, 200));
		expect(tailRow.first_image).toBe(tailImg);

		// Completing a recurring task creates the next occurrence with the cached preview.
		const recImg = `/uploads/10wh-rec-${stamp}.png`;
		const recBody = `Recurring body ${stamp}`;
		const task = await createEntity(request, {
			type: "task",
			title: recurringTitle,
			due_date: "2026-01-01",
			content: doc(para(recBody), {
				type: "paragraph",
				content: [image(recImg)],
			}),
		});
		created.push(task.id);
		const recPut = await request.put(`${API}/entities/${task.id}`, {
			data: { recurrence: "daily" },
		});
		expect(recPut.ok()).toBeTruthy();
		const beforeTasks = await (
			await request.get(`${API}/entities?type=task&limit=1000`)
		).json();
		const beforeIds = new Set(beforeTasks.map((e) => e.id));
		const doneRes = await request.put(`${API}/entities/${task.id}`, {
			data: { completed: 1 },
		});
		expect(doneRes.ok()).toBeTruthy();
		const afterTasks = await (
			await request.get(`${API}/entities?type=task&limit=1000`)
		).json();
		const clone = afterTasks.find(
			(e) => !beforeIds.has(e.id) && e.title === recurringTitle,
		);
		expect(clone).toBeTruthy();
		if (clone) {
			created.push(clone.id);
			expect(clone.excerpt).toBe(recBody);
			expect(clone.first_image).toBe(recImg);
			expect(clone.due_date.startsWith("2026-01-02")).toBe(true);
			expect(clone.completed).toBe(0);
			expect("content" in clone).toBe(false);
		}
	} finally {
		for (const id of created.reverse()) await cleanup(request, id);
		// Sweep any recurring clone left behind if an assertion failed mid-test.
		try {
			const tasks = await (
				await request.get(`${API}/entities?type=task&limit=1000`)
			).json();
			for (const t of tasks.filter((e) => e.title === recurringTitle)) {
				await cleanup(request, t.id);
			}
		} catch {}
	}
});

test("categorized notes render in list and gallery views without crashing", async ({
	page,
	request,
}) => {
	const categoryName = `CatProj ${stamp}`;
	const noteTitle = `CategorizedNote ${stamp}`;
	let categoryId = null;
	let noteId = null;
	const pageErrors = [];
	const consoleErrors = [];
	page.on("pageerror", (err) => pageErrors.push(String(err)));
	page.on("console", (msg) => {
		if (msg.type() === "error") consoleErrors.push(msg.text());
	});
	try {
		const catRes = await request.post(`${API}/categories`, {
			data: { name: categoryName, color: "hsl(145 80% 45%)" },
		});
		expect(catRes.ok()).toBeTruthy();
		const cat = await catRes.json();
		categoryId = cat.id;
		const note = await createEntity(request, {
			type: "note",
			title: noteTitle,
			category_id: categoryId,
			content: doc(para(`Categorized preview ${stamp}`)),
		});
		noteId = note.id;

		await page.goto("/notes");
		const gridCard = page.locator(".note-card", { hasText: noteTitle });
		await expect(gridCard).toBeVisible();
		await expect(
			gridCard.locator(".note-tag", { hasText: categoryName }),
		).toBeVisible();

		// Grid → List: category dot must use `note` (regression: ReferenceError: ent is not defined).
		await page.locator(".view-toggle-btn", { hasText: "List" }).click();
		await expect(page.locator(".notes-list")).toBeVisible();
		const listRow = page.locator(".note-list-row", { hasText: noteTitle });
		await expect(listRow).toBeVisible();
		await expect(
			listRow.locator(".note-tag", { hasText: categoryName }),
		).toBeVisible();
		await expect(page.locator(".error-boundary")).toHaveCount(0);

		// List → Gallery: same category dot path in gallery cards.
		await page.locator(".view-toggle-btn", { hasText: "Gallery" }).click();
		await expect(page.locator(".notes-gallery")).toBeVisible();
		const galleryCard = page.locator(".gallery-card", { hasText: noteTitle });
		await expect(galleryCard).toBeVisible();
		await expect(
			galleryCard.locator(".note-tag", { hasText: categoryName }),
		).toBeVisible();
		await expect(page.locator(".error-boundary")).toHaveCount(0);

		// Back to Grid remains healthy.
		await page.locator(".view-toggle-btn", { hasText: "Grid" }).click();
		await expect(gridCard).toBeVisible();
		await expect(page.locator(".error-boundary")).toHaveCount(0);

		const crashes = [...pageErrors, ...consoleErrors].filter((e) =>
			/ent is not defined|ErrorBoundary|crashed/i.test(e),
		);
		expect(crashes).toEqual([]);
	} finally {
		await cleanup(request, noteId);
		if (categoryId) {
			await request.delete(`${API}/categories/${categoryId}`).catch(() => {});
		}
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

		// Fail-safe offline: when the server FTS call fails, title/excerpt matches
		// still filter locally and the page never crashes.
		const ftsMatcher = (url) =>
			url.pathname === "/api/entities" &&
			url.searchParams.get("type") === "note" &&
			url.searchParams.has("q");
		const abortFts = (route) => route.abort();
		await page.route(ftsMatcher, abortFts);
		await searchInput.fill(`PreviewNeedle${stamp}`);
		await expect(
			page.locator(".note-card-title", { hasText: previewTitle }),
		).toBeVisible();
		await searchInput.fill(bodyNeedle);
		await page.waitForTimeout(400); // debounce + aborted FTS request settle
		await expect(
			page.locator(".note-card-title", { hasText: bodyTitle }),
		).toHaveCount(0);
		await expect(
			page.locator(".note-card-title", { hasText: previewTitle }),
		).toHaveCount(0);
		await expect(page.locator(".error-boundary")).toHaveCount(0);
		await page.unroute(ftsMatcher, abortFts);

		// Back online: the same deep body query resolves through server FTS again.
		await searchInput.fill("");
		await searchInput.fill(bodyNeedle);
		await expect(
			page.locator(".note-card-title", { hasText: bodyTitle }),
		).toBeVisible({ timeout: 10000 });
		await searchInput.fill("");
		await expect(
			page.locator(".note-card-title", { hasText: bodyTitle }),
		).toBeVisible();
		await expect(page.locator(".error-boundary")).toHaveCount(0);
	} finally {
		for (const id of created.reverse()) await cleanup(request, id);
	}
});
