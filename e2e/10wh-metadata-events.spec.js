import { test, expect } from "@playwright/test";

// 10WH metadata-events regression: favoriting, editing title/tags/category/
// icon/due date/completion/links must patch mounted views locally instead of
// refetching every collection (`GET /api/entities*`). Plain events keep the
// old refetch-everything semantics.
//
// All fixtures are created through the API and permanently deleted in
// afterEach, even when an assertion fails.

const API = "http://localhost:3001/api";
const stamp = Date.now();
const createdIds = [];

async function createEntity(request, data) {
	const res = await request.post(`${API}/entities`, { data });
	expect(res.ok()).toBeTruthy();
	const body = await res.json();
	createdIds.push(body.id);
	return body;
}

test.afterEach(async ({ request }) => {
	while (createdIds.length) {
		const id = createdIds.pop();
		await request
			.delete(`${API}/entities/${id}/permanent`)
			.catch(() => {});
	}
	// Catch side-effect rows whose ids weren't known up front (e.g. the next
	// occurrence created by completing a recurring task). Every fixture title
	// carries `stamp`, so a scoped FTS lookup cleans them all.
	try {
		const res = await request.get(`${API}/entities?q=${stamp}`);
		if (res.ok()) {
			const rows = await res.json();
			for (const e of rows) {
				if (String(e.title || "").includes(String(stamp))) {
					await request
						.delete(`${API}/entities/${e.id}/permanent`)
						.catch(() => {});
				}
			}
		}
	} catch {}
});

// Track /api requests so we can assert no collection-list refetches fired.
function trackRequests(page) {
	const list = [];
	page.on("request", (req) => {
		const u = new URL(req.url());
		if (u.pathname.startsWith("/api/")) {
			list.push({ method: req.method(), path: u.pathname + u.search });
		}
	});
	return {
		take() {
			return list.splice(0);
		},
		peek() {
			return list.slice();
		},
	};
}

// Collection list GETs: /api/entities, /api/entities?type=note, etc.
// (Excludes single-entity GETs /api/entities/:id and /api/entities/options.)
function listGets(reqs) {
	return reqs.filter(
		(r) =>
			r.method === "GET" &&
			(r.path === "/api/entities" || r.path.startsWith("/api/entities?")),
	);
}

function todayISO() {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
		d.getDate(),
	).padStart(2, "0")}`;
}

async function apiGet(request, id) {
	const res = await request.get(`${API}/entities/${id}`);
	expect(res.ok()).toBeTruthy();
	return res.json();
}

async function apiPut(request, id, data) {
	// PUT defaults to the compact {id, updated_at} response; these fixtures
	// assert against server fields, so request the full representation.
	const res = await request.put(`${API}/entities/${id}?full=1`, { data });
	expect(res.ok()).toBeTruthy();
	return res.json();
}

async function dispatchDetail(page, detail) {
	await page.evaluate((d) => {
		if (d === undefined) {
			window.dispatchEvent(new CustomEvent("entity-changed"));
		} else {
			window.dispatchEvent(new CustomEvent("entity-changed", { detail: d }));
		}
	}, detail);
}

function patchDetail(entity, patch, extra = {}) {
	return {
		entityId: entity.id,
		entityType: entity.type || "note",
		patch,
		entity: { ...entity, ...patch },
		source: "e2e",
		origin: `e2e-${stamp}`,
		...extra,
	};
}

async function openExtraPageTab(page, entityTab, label) {
	// Activate the entity tab first so sidebar nav opens a NEW page tab instead
	// of reusing the active page tab.
	await entityTab.click();
	await page.waitForTimeout(150);
	await page.locator(".sidebar-link", { hasText: label }).first().click();
	await page.waitForTimeout(700);
}

test("favorite toggle in Notes patches star + sidebar without list refetches", async ({
	page,
	request,
}) => {
	const title = `MetaFav ${stamp}`;
	const note = await createEntity(request, { type: "note", title });

	await page.goto("/notes");
	const card = page.locator(".note-card", { hasText: title }).first();
	await expect(card).toBeVisible();
	// Let the deferred QuickNote mount settle so only our action is tracked.
	await page.waitForTimeout(1500);
	const tracker = trackRequests(page);
	tracker.take();

	await card.locator(".note-star").click();
	await expect(card.locator(".note-star")).toHaveClass(/on/);
	await expect(
		page.locator(".sidebar-section", { hasText: "Favorites" }).first(),
	).toContainText(title);
	await page.waitForTimeout(200);
	const reqs = tracker.take();

	expect(
		reqs.some((r) => r.method === "PUT" && r.path === `/api/entities/${note.id}`),
	).toBeTruthy();
	expect(listGets(reqs)).toEqual([]);

	const res = await request.get(`${API}/entities/${note.id}`);
	expect((await res.json()).favorited).toBe(1);
});

test("EntityDetail metadata edits patch Sidebar, hidden Notes and Calendar locally", async ({
	page,
	request,
}) => {
	const title = `MetaDetail ${stamp}`;
	const newTitle = `MetaDetail Renamed ${stamp}`;
	const targetTitle = `MetaTarget ${stamp}`;
	const tag = `zzmeta${stamp}`;
	const sharedTag = `shared${stamp}`;
	const note = await createEntity(request, { type: "note", title });
	const target = await createEntity(request, {
		type: "note",
		title: targetTitle,
		tags: [sharedTag],
	});
	const catsRes = await request.get(`${API}/categories`);
	const cats = await catsRes.json();
	const cat = cats.find((c) => c.name === "Personal") || cats[0];

	await page.goto("/notes");
	const card = page.locator(".note-card", { hasText: title }).first();
	await expect(card).toBeVisible();
	await page.waitForTimeout(400);

	// Open the note as an entity tab, then mount Notes + Calendar page tabs
	// (hidden while we edit the entity tab) so all three views are live.
	await card.click();
	await expect(page.locator(".entity-detail-title")).toContainText(title);
	const entityTab = page.locator(".tab", { hasText: title }).first();
	await openExtraPageTab(page, entityTab, "Notes");
	await openExtraPageTab(page, entityTab, "Calendar");
	await expect(page.locator(".calendar-page")).toBeAttached();
	await entityTab.click();
	await page.waitForTimeout(600);

	const tracker = trackRequests(page);
	tracker.take();

	// 1. favorite
	await page.locator(".detail-star").click();
	await expect(page.locator(".detail-star svg.star-on")).toBeVisible();
	// sidebar favorites (sidebar stays visible across tabs)
	await expect(
		page.locator(".sidebar-section", { hasText: "Favorites" }).first(),
	).toContainText(title);

	// 2. title edit → tab + sidebar tree update immediately
	await page.locator(".entity-detail-title").click();
	const titleInput = page.locator(".detail-title-input");
	await titleInput.fill(newTitle);
	await titleInput.press("Enter");
	await expect(page.locator(".entity-detail-title")).toHaveText(newTitle);
	await expect(page.locator(".sidebar-tree")).toContainText(newTitle);

	// 3. tags — suggestions come from the lightweight picker endpoint
	await page.locator(".tag-input").fill(sharedTag.slice(0, 6));
	await expect(
		page.locator(".tag-suggest-item", { hasText: new RegExp(sharedTag, "i") }).first(),
	).toBeVisible();
	await page.locator(".tag-input").fill(tag);
	await page.locator(".tag-input").press("Enter");
	await expect(page.locator(".tag-chip", { hasText: new RegExp(tag, "i") })).toBeVisible();

	// 4. category (sidebar category count recomputes from the patched row)
	if (cat) {
		await page.locator(".detail-category-trigger").click();
		await page
			.locator(".detail-category-option", { hasText: cat.name })
			.first()
			.click();
		await expect(page.locator(".detail-category-trigger")).toContainText(cat.name);
	}

	// 5. icon
	await page.locator(".detail-more-btn").click();
	await page.locator(".detail-more-item", { hasText: "Icon / Cover" }).click();
	await page.locator(".detail-appearance-input").first().fill("🧪");
	await expect(page.locator(".entity-detail-icon")).toHaveText("🧪");
	// Close the appearance panel (outside click) so it stops covering the due pill.
	await page.locator(".detail-category-trigger").click();
	await expect(page.locator(".detail-appearance")).toHaveCount(0);
	await page.locator(".detail-category-trigger").click();

	// 6. due date → hidden Calendar tab gets the patch when activated
	await page.locator(".detail-due-trigger").click();
	const dateInput = page.locator(".detail-date");
	await dateInput.fill(todayISO());
	await expect(dateInput).toHaveValue(todayISO());
	await page.locator(".detail-due-trigger").click();

	// 7. link create/delete uses the lightweight options list, not the full one
	await page.locator(".detail-action", { hasText: "Links" }).click();
	await expect(page.locator(".link-dropdown-item").first()).toBeVisible();
	await page
		.locator(".link-dropdown-item", { hasText: targetTitle })
		.first()
		.click();
	const linkTag = page
		.locator(".detail-link-tags .link-tag", { hasText: targetTitle })
		.first();
	await expect(linkTag).toBeVisible();
	await linkTag.locator(".link-tag-remove").click();
	await expect(linkTag).toHaveCount(0);

	await page.waitForTimeout(250);
	const detailReqs = tracker.take();
	expect(detailReqs.some((r) => r.method === "PUT")).toBeTruthy();
	expect(
		detailReqs.some(
			(r) => r.method === "GET" && r.path === "/api/entities/picker",
		),
	).toBeTruthy();
	expect(
		detailReqs.some(
			(r) =>
				r.method === "POST" &&
				r.path === "/api/entities/links",
		),
	).toBeTruthy();
	expect(
		detailReqs.some(
			(r) =>
				r.method === "DELETE" &&
				r.path === "/api/entities/links",
		),
	).toBeTruthy();
	expect(listGets(detailReqs)).toEqual([]);

	// Hidden Calendar tab: activate → no list refetch, patched due event shown.
	await page.locator(".tab", { hasText: "Calendar" }).first().click();
	await expect(
		page
			.locator(".calendar-page .calendar-day-event", { hasText: newTitle })
			.first(),
	).toBeVisible();
	await page.waitForTimeout(250);
	const calSwitchReqs = tracker.take();
	expect(listGets(calSwitchReqs)).toEqual([]);

	// Hidden Notes tab: activate → no list refetch, patched title/tag/star shown.
	await page.locator(".tab", { hasText: "Notes" }).first().click();
	const patchedCard = page.locator(".note-card", { hasText: newTitle }).first();
	await expect(patchedCard).toBeVisible();
	await expect(patchedCard.locator(".note-star")).toHaveClass(/on/);
	await expect(
		patchedCard.locator(".note-tag-hash", { hasText: new RegExp(tag, "i") }),
	).toBeVisible();
	await page.waitForTimeout(250);
	expect(listGets(tracker.take())).toEqual([]);

	// Persisted server state confirms all six edits landed.
	const saved = await (await request.get(`${API}/entities/${note.id}`)).json();
	expect(saved.favorited).toBe(1);
	expect(saved.title).toBe(newTitle);
	expect(saved.tags).toContain(tag);
	expect(saved.icon).toBe("🧪");
	expect(saved.due_date).toBe(todayISO());
	if (cat) expect(saved.category_id).toBe(cat.id);
	expect(saved.links.some((l) => l.id === target.id)).toBe(false);
});

test("Kanban checkbox + subtask update card, pill and hidden Dashboard without list refetches", async ({
	page,
	request,
}) => {
	const cols = await (await request.get(`${API}/columns`)).json();
	const status = cols[0]?.name || "To Do";
	const parentTitle = `MetaParent ${stamp}`;
	const childTitle = `MetaChild ${stamp}`;
	const toggleTitle = `MetaToggle ${stamp}`;
	const noteTitle = `MetaBoardNote ${stamp}`;
	const parent = await createEntity(request, {
		type: "task",
		title: parentTitle,
		status,
	});
	await createEntity(request, {
		type: "task",
		title: childTitle,
		status,
		parent_id: parent.id,
	});
	await createEntity(request, {
		type: "task",
		title: toggleTitle,
		status,
	});
	await createEntity(request, { type: "note", title: noteTitle });

	await page.goto("/notes");
	const card = page.locator(".note-card", { hasText: noteTitle }).first();
	await expect(card).toBeVisible();
	await page.waitForTimeout(400);
	await card.click();
	await expect(page.locator(".entity-detail-title")).toContainText(noteTitle);
	const entityTab = page.locator(".tab", { hasText: noteTitle }).first();

	// Mount Tasks + Dashboard page tabs alongside the entity tab.
	await openExtraPageTab(page, entityTab, "Tasks");
	await entityTab.click();
	await page.waitForTimeout(150);
	await page.locator(".sidebar-brand-clickable").click();
	await page.waitForTimeout(700);
	await expect(page.locator(".tab", { hasText: "Dashboard" })).toBeVisible();

	// Read the dashboard's "Tasks completed" glance value while hidden.
	const completedStat = page.locator(
		".inverted-stats > div:nth-child(2) .inverted-stat-value",
	);
	const beforeCompleted = Number((await completedStat.textContent()) || "0");

	// Activate Tasks.
	await page.locator(".tab", { hasText: "Tasks" }).first().click();
	await page.waitForTimeout(600);
	const tracker = trackRequests(page);
	tracker.take();

	// Subtask toggle → parent pill updates 0/1 → 1/1, only a PUT fires.
	const parentCard = page.locator(".kanban-card", { hasText: parentTitle }).first();
	await expect(parentCard).toBeVisible();
	await expect(parentCard.locator(".kanban-sub-progress")).toHaveText("0/1");
	await parentCard.locator(".kanban-sub-progress").click();
	const childRow = parentCard.locator(".kanban-subtask-row", { hasText: childTitle });
	await childRow.locator(".kanban-checkbox-visual").click();
	await expect(parentCard.locator(".kanban-sub-progress")).toHaveText("1/1");
	await expect(parentCard.locator(".kanban-sub-progress")).toHaveClass(/all/);
	await page.waitForTimeout(200);
	const subtaskReqs = tracker.take();
	expect(subtaskReqs.some((r) => r.method === "PUT")).toBeTruthy();
	expect(listGets(subtaskReqs)).toEqual([]);

	// Top-level completion toggle → card leaves the open column, PUT only.
	const toggleCard = page.locator(".kanban-card", { hasText: toggleTitle }).first();
	await toggleCard
		.locator(".kanban-card-title-row .kanban-checkbox-visual")
		.click();
	await expect(page.locator(".kanban-card", { hasText: toggleTitle })).toHaveCount(0);
	await page.waitForTimeout(200);
	const toggleReqs = tracker.take();
	expect(toggleReqs.some((r) => r.method === "PUT")).toBeTruthy();
	expect(listGets(toggleReqs)).toEqual([]);

	// Sidebar stays in sync via its local patch.
	const savedParent = await (await request.get(`${API}/entities/${parent.id}`)).json();
	expect(savedParent.completed).toBe(0);

	// Hidden Dashboard catches up from queued patches on activation — no
	// collection refetch, and its completed count reflects the two toggles.
	await page.locator(".tab", { hasText: "Dashboard" }).first().click();
	await expect
		.poll(async () => Number((await completedStat.textContent()) || "0"))
		.toBe(beforeCompleted + 2);
	await page.waitForTimeout(250);
	const dashReqs = tracker.take();
	expect(listGets(dashReqs)).toEqual([]);
});

test("plain entity-changed still refreshes collections; metadata event does not", async ({
	page,
	request,
}) => {
	const existingTitle = `MetaPlainBase ${stamp}`;
	const freshTitle = `MetaPlainFresh ${stamp}`;
	await createEntity(request, { type: "note", title: existingTitle });

	await page.goto("/notes");
	await expect(
		page.locator(".note-card", { hasText: existingTitle }).first(),
	).toBeVisible();
	// Create the fresh note AFTER the page loaded; it is not in the grid yet.
	await createEntity(request, { type: "note", title: freshTitle });
	await expect(
		page.locator(".note-card", { hasText: freshTitle }),
	).toHaveCount(0);

	const tracker = trackRequests(page);
	tracker.take();
	await page.evaluate(() => window.dispatchEvent(new CustomEvent("entity-changed")));
	await expect(
		page.locator(".note-card", { hasText: freshTitle }).first(),
	).toBeVisible();
	await page.waitForTimeout(200);
	const plainReqs = tracker.take();
	const plainLists = listGets(plainReqs);
	expect(plainLists.some((r) => r.path === "/api/entities")).toBe(true);
	expect(plainLists.some((r) => r.path === "/api/entities?type=note")).toBe(true);

	// A scoped metadata event is still not a plain event: no list refetches.
	tracker.take();
	const freshCard = page.locator(".note-card", { hasText: freshTitle }).first();
	await freshCard.locator(".note-star").click();
	await expect(freshCard.locator(".note-star")).toHaveClass(/on/);
	await page.waitForTimeout(200);
	expect(listGets(tracker.take())).toEqual([]);
});

test("entity link picker + link create/delete never fetch full entity list", async ({
	page,
	request,
}) => {
	const aTitle = `MetaLinkA ${stamp}`;
	const bTitle = `MetaLinkB ${stamp}`;
	await createEntity(request, { type: "note", title: aTitle });
	await createEntity(request, { type: "note", title: bTitle });

	await page.goto("/notes");
	await page.locator(".note-card", { hasText: aTitle }).first().click();
	await expect(page.locator(".entity-detail-title")).toContainText(aTitle);
	await page.waitForTimeout(400);
	const tracker = trackRequests(page);
	tracker.take();

	await page.locator(".detail-action", { hasText: "Links" }).click();
	await expect(
		page.locator(".link-dropdown-item", { hasText: bTitle }).first(),
	).toBeVisible();
	await page.waitForTimeout(150);
	const openReqs = tracker.take();
	expect(openReqs.some((r) => r.path === "/api/entities/picker")).toBe(true);
	expect(listGets(openReqs)).toEqual([]);

	await page.locator(".link-dropdown-item", { hasText: bTitle }).first().click();
	const tag = page.locator(".detail-link-tags .link-tag", { hasText: bTitle }).first();
	await expect(tag).toBeVisible();
	await page.waitForTimeout(150);
	const createReqs = tracker.take();
	expect(createReqs.some((r) => r.method === "POST" && r.path === "/api/entities/links")).toBe(
		true,
	);
	expect(listGets(createReqs)).toEqual([]);

	await tag.locator(".link-tag-remove").click();
	await expect(tag).toHaveCount(0);
	await page.waitForTimeout(150);
	const deleteReqs = tracker.take();
	expect(
		deleteReqs.some((r) => r.method === "DELETE" && r.path === "/api/entities/links"),
	).toBe(true);
	expect(listGets(deleteReqs)).toEqual([]);
});

// ---------------------------------------------------------------------------
// Hardening coverage: malformed details, queue order/overflow, plain-event
// deferral across every mounted view, reparent, recurrence, conflict, offline.
// ---------------------------------------------------------------------------

async function expectFullRefresh(page, tracker, detail) {
	tracker.take();
	await dispatchDetail(page, detail);
	await expect
		.poll(() => {
			const paths = listGets(tracker.peek()).map((r) => r.path);
			return (
				paths.includes("/api/entities") &&
				paths.includes("/api/entities?type=note")
			);
		})
		.toBe(true);
	await page.waitForTimeout(120);
	tracker.take();
}

test("unknown or missing-field event details always fall back to a full refresh", async ({
	page,
	request,
}) => {
	const title = `MetaStrict ${stamp}`;
	const note = await createEntity(request, {
		type: "note",
		title,
		tags: ["strict"],
	});
	await page.goto("/notes");
	const card = page.locator(".note-card", { hasText: title }).first();
	await expect(card).toBeVisible();
	await page.waitForTimeout(1500);
	const tracker = trackRequests(page);
	tracker.take();

	const baseEntity = {
		id: note.id,
		type: "note",
		title,
		tags: JSON.stringify(["strict"]),
		favorited: 0,
	};
	const iso = new Date().toISOString();
	const malformed = [
		{},
		{ entityId: note.id },
		{ entityId: note.id, patch: {}, entity: baseEntity },
		{ entityId: note.id, patch: { content: "x" }, entity: baseEntity },
		{ entityId: note.id, patch: { title: "X" } },
		{ entityId: note.id, patch: { title: "X" }, entity: { ...baseEntity, id: "wrong" } },
		{ action: "bogus", entityId: note.id },
		{ action: "links", entityId: note.id },
		{ action: "links", entityId: note.id, targetId: note.id },
		{ action: "reorder", entityId: note.id, ids: [], updatedAt: iso },
		{ action: "reorder", entityId: note.id, ids: [note.id] },
		{
			action: "reorder",
			ids: [note.id],
			updatedAt: iso,
			updates: [{ id: note.id }],
		},
		{
			action: "reorder",
			ids: [note.id],
			updatedAt: iso,
			updates: [{ id: "other", position: 0, updated_at: iso }],
		},
		{
			action: "reorder",
			ids: [note.id],
			updatedAt: iso,
			updates: "nope",
		},
		{ action: "columns" },
		{ contentOnly: true },
		{ timelineOnly: true },
		{ contentOnly: "yes", entityId: note.id },
		{ timelineOnly: "yes", entityId: note.id },
		{ contentOnly: true, entityId: note.id, patch: { title: "x" } },
		{ timelineOnly: true, entityId: note.id, patch: { title: "x" } },
		{ contentOnly: true, timelineOnly: true, entityId: note.id },
	];
	for (const detail of malformed) {
		await expectFullRefresh(page, tracker, detail);
	}

	// Valid scoped patch applies locally with zero collection fetches.
	const fav = await apiPut(request, note.id, { favorited: 1 });
	tracker.take();
	await dispatchDetail(
		page,
		patchDetail(fav, { favorited: 1, updated_at: fav.updated_at }),
	);
	await expect(card.locator(".note-star")).toHaveClass(/on/);
	await page.waitForTimeout(200);
	expect(listGets(tracker.take())).toEqual([]);

	// Valid timelineOnly / links / reorder are ignored by Notes + Sidebar.
	await dispatchDetail(page, {
		entityId: note.id,
		source: "e2e",
		timelineOnly: true,
	});
	await dispatchDetail(page, {
		action: "links",
		entityId: note.id,
		targetId: "00000000-0000-0000-0000-000000000000",
		source: "e2e",
	});
	await dispatchDetail(page, {
		action: "reorder",
		entityType: "task",
		ids: [note.id],
		updatedAt: new Date().toISOString(),
		source: "kanban",
		origin: "e2e-kanban",
	});
	await dispatchDetail(page, {
		action: "columns",
		source: "kanban",
		origin: "e2e-kanban",
	});
	await page.waitForTimeout(250);
	expect(listGets(tracker.take())).toEqual([]);

	// Valid contentOnly refreshes Notes (previews/updated_at) but not Sidebar.
	await dispatchDetail(page, {
		entityId: note.id,
		source: "e2e",
		contentOnly: true,
	});
	await expect
		.poll(() =>
			listGets(tracker.peek()).some(
				(r) => r.path === "/api/entities?type=note",
			),
		)
		.toBe(true);
	await page.waitForTimeout(200);
	const contentPaths = listGets(tracker.take()).map((r) => r.path);
	expect(contentPaths).not.toContain("/api/entities");
});

test("hidden tabs replay queued patches in order and fall back to one refresh on overflow", async ({
	page,
	request,
}) => {
	const title = `MetaQueue ${stamp}`;
	const note = await createEntity(request, { type: "note", title });
	await page.goto("/notes");
	const card = page.locator(".note-card", { hasText: title }).first();
	await expect(card).toBeVisible();
	await page.waitForTimeout(400);
	await card.click();
	await expect(page.locator(".entity-detail-title")).toHaveText(title);
	const entityTab = page.locator(".tab", { hasText: title }).first();
	await openExtraPageTab(page, entityTab, "Notes");
	await openExtraPageTab(page, entityTab, "Tasks");
	await entityTab.click();
	await page.waitForTimeout(500);

	const tracker = trackRequests(page);
	tracker.take();

	// Two sequential title saves + a tag edit while Notes/Tasks are hidden.
	const titleA = `MetaQueue A ${stamp}`;
	const titleB = `MetaQueue B ${stamp}`;
	const qtag = `qtag${stamp}`;
	await page.locator(".entity-detail-title").click();
	let input = page.locator(".detail-title-input");
	await input.fill(titleA);
	await input.press("Enter");
	await expect(page.locator(".entity-detail-title")).toHaveText(titleA);
	await page.locator(".entity-detail-title").click();
	input = page.locator(".detail-title-input");
	await input.fill(titleB);
	await input.press("Enter");
	await expect(page.locator(".entity-detail-title")).toHaveText(titleB);
	await page.locator(".tag-input").fill(qtag);
	await page.locator(".tag-input").press("Enter");
	await expect(
		page.locator(".tag-chip", { hasText: new RegExp(qtag, "i") }),
	).toBeVisible();
	await page.waitForTimeout(200);
	expect(listGets(tracker.take())).toEqual([]);

	// Hidden Notes replays the queued patches in order (no list refetch).
	await page.locator(".tab", { hasText: "Notes" }).first().click();
	const finalCard = page.locator(".note-card", { hasText: titleB }).first();
	await expect(finalCard).toBeVisible();
	await expect(
		finalCard.locator(".note-tag-hash", { hasText: new RegExp(qtag, "i") }),
	).toBeVisible();
	await page.waitForTimeout(250);
	expect(listGets(tracker.take())).toEqual([]);
	// The earlier title must not have won (order preserved).
	await expect(page.locator(".note-card", { hasText: titleA })).toHaveCount(0);

	// Overflow the hidden queue (>200 events): activation does one refresh.
	const finalTitle = `MetaQueue Final ${stamp}`;
	const serverEntity = await apiPut(request, note.id, { title: finalTitle });
	await page.locator(".tab", { hasText: "Tasks" }).first().click();
	await page.waitForTimeout(500);
	tracker.take();
	await page.evaluate(
		({ id, ts }) => {
			for (let i = 0; i < 205; i++) {
				window.dispatchEvent(
					new CustomEvent("entity-changed", {
						detail: {
							entityId: id,
							entityType: "note",
							patch: { updated_at: ts },
							entity: { id, type: "note", title: "queued" },
							source: "e2e-overflow",
							origin: "e2e-overflow",
						},
					}),
				);
			}
		},
		{ id: note.id, ts: new Date().toISOString() },
	);
	await page.waitForTimeout(250);
	expect(listGets(tracker.take())).toEqual([]);
	await page.locator(".tab", { hasText: "Notes" }).first().click();
	await expect(
		page.locator(".note-card", { hasText: finalTitle }).first(),
	).toBeVisible();
	await expect
		.poll(() =>
			listGets(tracker.peek()).some(
				(r) => r.path === "/api/entities?type=note",
			),
		)
		.toBe(true);
	await page.waitForTimeout(250);
	const overflowPaths = listGets(tracker.take()).map((r) => r.path);
	expect(
		overflowPaths.filter((p) => p === "/api/entities?type=note").length,
	).toBe(1);
	expect(overflowPaths).not.toContain("/api/entities");
	expect(serverEntity.title).toBe(finalTitle);
});

test("plain events refresh active views immediately and hidden tabs once on activation; UI create/delete stay clean", async ({
	page,
	request,
}) => {
	const noteTitle = `MetaBroadcast ${stamp}`;
	const note = await createEntity(request, { type: "note", title: noteTitle });
	await page.goto("/notes");
	const card = page.locator(".note-card", { hasText: noteTitle }).first();
	await expect(card).toBeVisible();
	await page.waitForTimeout(400);
	await card.click();
	await expect(page.locator(".entity-detail-title")).toHaveText(noteTitle);
	const entityTab = page.locator(".tab", { hasText: noteTitle }).first();
	await openExtraPageTab(page, entityTab, "Notes");
	await openExtraPageTab(page, entityTab, "Calendar");
	await expect(page.locator(".calendar-page")).toBeAttached();
	await page.waitForTimeout(500);
	await openExtraPageTab(page, entityTab, "Tasks");
	await expect(page.locator(".kanban-board")).toBeAttached();
	await page.waitForTimeout(500);
	await entityTab.click();
	await page.waitForTimeout(150);
	await page.locator(".sidebar-brand-clickable").click();
	await expect(page.locator(".summary-grid").first()).toBeAttached();
	await page.waitForTimeout(600);
	await page.locator(".tab", { hasText: "Notes" }).first().click();
	await page.waitForTimeout(500);

	const tracker = trackRequests(page);
	tracker.take();

	// Plain broadcast after a server-side metadata change: active Sidebar +
	// Notes refresh; hidden Calendar/Tasks/Dashboard/EntityDetail defer.
	await apiPut(request, note.id, { favorited: 1 });
	await dispatchDetail(page, undefined);
	await expect(card.locator(".note-star")).toHaveClass(/on/);
	await expect(page.locator(".sidebar")).toContainText(noteTitle);
	await expect
		.poll(() => {
			const paths = listGets(tracker.peek()).map((r) => r.path);
			return (
				paths.includes("/api/entities") &&
				paths.includes("/api/entities?type=note")
			);
		})
		.toBe(true);
	await page.waitForTimeout(300);
	const updatePaths = listGets(tracker.take()).map((r) => r.path);
	expect(updatePaths.filter((p) => p === "/api/entities").length).toBe(1);
	expect(updatePaths).not.toContain("/api/entities?type=task");

	// Hidden EntityDetail: activation does GET /:id only (no list fetches) and
	// shows the favorited state.
	await entityTab.click();
	await expect(page.locator(".detail-star svg.star-on")).toBeVisible();
	await expect
		.poll(() =>
			tracker.peek().some((r) => r.path === `/api/entities/${note.id}`),
		)
		.toBe(true);
	await page.waitForTimeout(250);
	expect(listGets(tracker.take())).toEqual([]);

	// Each hidden page tab refreshes once when activated.
	await page.locator(".tab", { hasText: "Calendar" }).first().click();
	await expect
		.poll(() =>
			listGets(tracker.peek()).some(
				(r) => r.path === "/api/entities" || r.path === "/api/entities?due=1",
			),
		)
		.toBe(true);
	await page.waitForTimeout(250);
	tracker.take();
	await page.locator(".tab", { hasText: "Tasks" }).first().click();
	await expect
		.poll(() =>
			listGets(tracker.peek()).some(
				(r) => r.path === "/api/entities?type=task",
			),
		)
		.toBe(true);
	await page.waitForTimeout(250);
	tracker.take();
	await page.locator(".tab", { hasText: "Dashboard" }).first().click();
	await expect
		.poll(() =>
			listGets(tracker.peek()).some((r) => r.path === "/api/entities"),
		)
		.toBe(true);
	await page.waitForTimeout(250);
	tracker.take();

	// UI create (plain event) while other tabs are hidden: only active
	// Sidebar + Notes fetch; hidden tabs wait for activation.
	await page.locator(".tab", { hasText: "Notes" }).first().click();
	await page.waitForTimeout(400);
	tracker.take();
	const [createRes] = await Promise.all([
		page.waitForResponse(
			(r) =>
				r.request().method() === "POST" &&
				new URL(r.url()).pathname === "/api/entities",
		),
		page.locator(".new-note-btn").click(),
	]);
	const created = await createRes.json();
	createdIds.push(created.id);
	await expect(page.locator(".inline-editor-wrapper")).toBeVisible();
	await expect
		.poll(() => {
			const paths = listGets(tracker.peek()).map((r) => r.path);
			return (
				paths.includes("/api/entities") &&
				paths.includes("/api/entities?type=note")
			);
		})
		.toBe(true);
	await page.waitForTimeout(300);
	const createPaths = listGets(tracker.take()).map((r) => r.path);
	expect(createPaths.filter((p) => p === "/api/entities").length).toBe(1);
	expect(createPaths).not.toContain("/api/entities?type=task");

	await page.locator(".inline-editor-close").click();
	await expect(page.locator(".note-card", { hasText: noteTitle }).first()).toBeVisible();
	await page.waitForTimeout(350);
	tracker.take();

	// UI delete (plain event): active Notes + Sidebar update immediately;
	// hidden Calendar/Tasks/Dashboard/EntityDetail still defer.
	const fixtureCard = page.locator(".note-card", { hasText: noteTitle }).first();
	await fixtureCard.hover();
	await fixtureCard.locator(".note-delete").click();
	await page.locator(".confirm-modal .btn-danger").click();
	await expect(page.locator(".note-card", { hasText: noteTitle })).toHaveCount(0);
	await expect(page.locator(".sidebar")).not.toContainText(noteTitle);
	await expect
		.poll(() => {
			const paths = listGets(tracker.peek()).map((r) => r.path);
			return (
				paths.includes("/api/entities") &&
				paths.includes("/api/entities?type=note")
			);
		})
		.toBe(true);
	await page.waitForTimeout(300);
	const deletePaths = listGets(tracker.take()).map((r) => r.path);
	expect(deletePaths.filter((p) => p === "/api/entities").length).toBe(1);
	expect(deletePaths).not.toContain("/api/entities?type=task");

	// The hidden Tasks tab still has a deferred plain refresh from create/delete.
	await page.locator(".tab", { hasText: "Tasks" }).first().click();
	await expect
		.poll(() =>
			listGets(tracker.peek()).some(
				(r) => r.path === "/api/entities?type=task",
			),
		)
		.toBe(true);
});

test("reparent via Notes drag and Sidebar tree drag patches both views without list refetches", async ({
	page,
	request,
}) => {
	const folderTitle = `MetaFolder ${stamp}`;
	const noteTitle = `MetaReparent ${stamp}`;
	const parentTitle = `MetaTreeParent ${stamp}`;
	const childTitle = `MetaTreeChild ${stamp}`;
	const folder = await createEntity(request, { type: "folder", title: folderTitle });
	const note = await createEntity(request, { type: "note", title: noteTitle });
	const parent = await createEntity(request, { type: "note", title: parentTitle });
	const child = await createEntity(request, { type: "note", title: childTitle });

	await page.goto("/notes");
	await expect(page.locator(".note-card", { hasText: noteTitle }).first()).toBeVisible();
	await expect(
		page.locator(".notes-folder-card", { hasText: folderTitle }).first(),
	).toBeVisible();
	await page.waitForTimeout(1400);
	const tracker = trackRequests(page);
	tracker.take();

	// Notes drag: note card → folder card (moveToFolder scoped patch).
	await page
		.locator(".note-card", { hasText: noteTitle })
		.first()
		.dragTo(page.locator(".notes-folder-card", { hasText: folderTitle }).first());
	await expect(page.locator(".note-card", { hasText: noteTitle })).toHaveCount(0);
	await expect(
		page
			.locator(".notes-folder-card", { hasText: folderTitle })
			.first()
			.locator(".notes-folder-count"),
	).toHaveText("1");
	await page.waitForTimeout(250);
	const dragReqs = tracker.take();
	expect(dragReqs.some((r) => r.method === "PUT")).toBe(true);
	expect(listGets(dragReqs)).toEqual([]);

	// Sidebar tree drag: child page → parent page (drop handler scoped patch).
	const childRow = page.locator(".tree-row", { hasText: childTitle }).first();
	const parentRow = page.locator(".tree-row", { hasText: parentTitle }).first();
	await expect(childRow).toBeVisible();
	await childRow.dragTo(parentRow);
	// Child leaves the root Notes grid; Sidebar nests it under the parent.
	await expect(page.locator(".note-card", { hasText: childTitle })).toHaveCount(0);
	const parentNode = page.locator(".tree-node", { hasText: parentTitle }).first();
	await parentNode.locator(".tree-toggle").click();
	await expect(
		parentNode.locator(".tree-row", { hasText: childTitle }).first(),
	).toBeVisible();
	await page.waitForTimeout(250);
	const treeReqs = tracker.take();
	expect(treeReqs.some((r) => r.method === "PUT")).toBe(true);
	expect(listGets(treeReqs)).toEqual([]);
	expect((await apiGet(request, note.id)).parent_id).toBe(folder.id);
	expect((await apiGet(request, child.id)).parent_id).toBe(parent.id);
});

test("completing a recurring task falls back to a plain refresh and surfaces the next occurrence", async ({
	page,
	request,
}) => {
	const cols = await (await request.get(`${API}/columns`)).json();
	const status = cols[0]?.name || "To Do";
	const title = `MetaRecurring ${stamp}`;
	const task = await createEntity(request, { type: "task", title, status });
	const today = todayISO();
	const cur = new Date();
	cur.setDate(cur.getDate() + 1);
	const tomorrow = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(
		cur.getDate(),
	).padStart(2, "0")}`;
	await apiPut(request, task.id, { recurrence: "daily", due_date: today });

	await page.goto("/board");
	const card = page.locator(".kanban-card", { hasText: title }).first();
	await expect(card).toBeVisible();
	await page.waitForTimeout(600);
	const tracker = trackRequests(page);
	tracker.take();
	await card.locator(".kanban-card-title-row .kanban-checkbox-visual").click();
	// The completed card leaves the open column; the new occurrence stays.
	await expect(page.locator(".kanban-card", { hasText: title })).toHaveCount(1);
	await expect(page.locator(".kanban-card", { hasText: title }).first()).toBeVisible();
	await expect
		.poll(async () => {
			const rows = await (await request.get(`${API}/entities?type=task`)).json();
			return rows.filter((t) => t.title === title).length;
		})
		.toBe(2);
	const rows = await (await request.get(`${API}/entities?type=task`)).json();
	const copies = rows.filter((t) => t.title === title);
	expect(copies.some((t) => t.completed === 1)).toBe(true);
	const next = copies.find((t) => !t.completed);
	expect(next?.due_date).toBe(tomorrow);
	await expect
		.poll(() => {
			const paths = listGets(tracker.peek()).map((r) => r.path);
			return (
				paths.includes("/api/entities?type=task") &&
				paths.includes("/api/entities")
			);
		})
		.toBe(true);
});

test("content-save conflict prompt still works after external metadata bump", async ({
	page,
	request,
}) => {
	const title = `MetaConflict ${stamp}`;
	const note = await createEntity(request, { type: "note", title });
	await page.goto(`/entity/${note.id}`);
	await expect(page.locator(".entity-detail-title")).toHaveText(title);
	const editor = page.locator(".ProseMirror");
	await editor.click();
	await page.waitForTimeout(300);
	// Change updated_at behind this editor's back.
	await apiPut(request, note.id, { title: `${title} external` });
	await page.waitForTimeout(30);
	const marker = `conflict-marker-${stamp}`;
	await page.keyboard.type(marker);
	const modal = page.locator(".confirm-modal");
	await expect(modal).toBeVisible({ timeout: 10000 });
	await expect(modal).toContainText("Save conflict");
	await modal.locator(".btn-danger").click();
	await expect(page.locator(".editor-save-state")).toContainText("Saved", {
		timeout: 10000,
	});
	const saved = await apiGet(request, note.id);
	expect(saved.content).toContain(marker);
});

test("offline metadata change drafts and flushes on reconnect, refreshing other views", async ({
	page,
	request,
}) => {
	const title = `MetaOffline ${stamp}`;
	const note = await createEntity(request, { type: "note", title });
	await page.goto("/notes");
	const card = page.locator(".note-card", { hasText: title }).first();
	await expect(card).toBeVisible();
	await page.waitForTimeout(1500);

	await page.route("**/api/health", (route) => route.abort());
	await page.route("**/api/entities/*", (route) => {
		const url = route.request().url();
		if (route.request().method() === "PUT" && url.includes(note.id)) {
			return route.abort();
		}
		return route.continue();
	});

	await card.locator(".note-star").click();
	await expect(card.locator(".note-star")).toHaveClass(/on/);
	await expect(
		page
			.locator(".toast-warning", {
				hasText: "Offline — change kept locally and will sync",
			})
			.first(),
	).toBeVisible();
	await expect
		.poll(() =>
			page.evaluate(() => localStorage.getItem("syncedspace_drafts") || ""),
		)
		.toContain('"favorited":1');
	// Server still has the old value while offline.
	expect((await apiGet(request, note.id)).favorited).toBe(0);
	// Health poll notices the outage.
	await expect(page.locator(".offline-banner")).toBeVisible({ timeout: 12000 });

	const tracker = trackRequests(page);
	tracker.take();
	await page.unroute("**/api/health");
	await page.unroute("**/api/entities/*");
	await expect(page.locator(".offline-banner")).toBeHidden({ timeout: 12000 });
	await expect
		.poll(async () => (await apiGet(request, note.id)).favorited)
		.toBe(1);
	await expect
		.poll(() =>
			page.evaluate(() => localStorage.getItem("syncedspace_drafts") || ""),
		)
		.not.toContain('"favorited"');
	// Flush broadcasts a plain refresh so Sidebar + Notes reflect the server.
	await expect
		.poll(() => {
			const paths = listGets(tracker.peek()).map((r) => r.path);
			return (
				paths.includes("/api/entities") &&
				paths.includes("/api/entities?type=note")
			);
		})
		.toBe(true);
	await expect(card.locator(".note-star")).toHaveClass(/on/);
	await expect(page.locator(".sidebar-section", { hasText: "Favorites" }).first()).toContainText(title);
});

test("Review ignores favorite patches, refreshes cards on title only, and never fetches the entity list", async ({
	page,
	request,
}) => {
	const title = `MetaReview ${stamp}`;
	const note = await createEntity(request, { type: "note", title });
	const sync = await request.post(`${API}/cards/sync`, {
		data: { entity_id: note.id, cards: [{ front: "Q1", back: "A1" }] },
	});
	expect(sync.ok()).toBeTruthy();
	await page.goto("/review?mode=browse");
	await expect(page.locator(".cards-group-title", { hasText: title })).toBeVisible();
	await page.waitForTimeout(800);
	const tracker = trackRequests(page);
	tracker.take();

	// Sibling save-fanout contract: contentOnly without cardsChanged is ignored.
	await dispatchDetail(page, {
		entityId: note.id,
		source: "other-tab",
		contentOnly: true,
	});
	await page.waitForTimeout(250);
	expect(tracker.take().filter((r) => r.path.startsWith("/api/cards")).length).toBe(0);
	// ...with cardsChanged it refreshes the light cards endpoints (not entities).
	await dispatchDetail(page, {
		entityId: note.id,
		source: "other-tab",
		contentOnly: true,
		cardsChanged: true,
	});
	await expect
		.poll(() =>
			tracker.peek().some((r) => r.path.startsWith("/api/cards/due")),
		)
		.toBe(true);
	await page.waitForTimeout(200);
	expect(listGets(tracker.take())).toEqual([]);

	const fav = await apiPut(request, note.id, { favorited: 1 });
	await dispatchDetail(page, patchDetail(fav, { favorited: 1, updated_at: fav.updated_at }));
	await page.waitForTimeout(300);
	const ignored = tracker.take();
	expect(listGets(ignored)).toEqual([]);
	expect(ignored.filter((r) => r.path.startsWith("/api/cards")).length).toBe(0);

	const newTitle = `MetaReview Renamed ${stamp}`;
	const renamed = await apiPut(request, note.id, { title: newTitle });
	await dispatchDetail(page, patchDetail(renamed, { title: newTitle, updated_at: renamed.updated_at }));
	await expect(page.locator(".cards-group-title", { hasText: newTitle })).toBeVisible();
	await expect
		.poll(() =>
			tracker.peek().some((r) => r.path.startsWith("/api/cards/due")),
		)
		.toBe(true);
	await page.waitForTimeout(200);
	const titlePaths = listGets(tracker.take()).map((r) => r.path);
	expect(titlePaths).toEqual([]);
});

test("TimelinePanel auto due entries patch title and completion without list refetches", async ({
	page,
	request,
}) => {
	const cols = await (await request.get(`${API}/columns`)).json();
	const status = cols[0]?.name || "To Do";
	const sandbox = "2099-06-16";
	const title = `MetaAuto ${stamp}`;
	const task = await createEntity(request, {
		type: "task",
		title,
		status,
		due_date: `${sandbox}T09:00`,
	});
	const dailyRes = await request.get(`${API}/daily/${sandbox}`);
	expect(dailyRes.ok()).toBeTruthy();
	const daily = await dailyRes.json();
	if (daily?.id) {
		createdIds.push(daily.id);
		// Non-empty body so toggling an auto entry doesn't trigger DailyNote's
		// cleanup-if-empty (which intentionally broadcasts a plain refresh).
		await apiPut(request, daily.id, {
			content: JSON.stringify({
				type: "doc",
				content: [{ type: "paragraph", content: [{ type: "text", text: "plan" }] }],
			}),
		});
	}

	await page.goto(`/daily?date=${sandbox}`);
	await expect(page.locator(".daily-date-head")).toHaveText(sandbox);
	// Row text may have been renamed by the time we query, so locate by auto class.
	const anyAuto = page.locator(".timeline-entry.auto").first();
	await expect(anyAuto).toContainText(title);
	await page.waitForTimeout(800);
	const tracker = trackRequests(page);
	tracker.take();

	const newTitle = `MetaAuto Renamed ${stamp}`;
	const renamed = await apiPut(request, task.id, { title: newTitle });
	await dispatchDetail(page, patchDetail(renamed, { title: newTitle, updated_at: renamed.updated_at }));
	await expect(page.locator(".timeline-entry.auto").first()).toContainText(newTitle);
	await page.waitForTimeout(250);
	expect(listGets(tracker.take())).toEqual([]);

	const row = page.locator(".timeline-entry.auto").first();
	await row.locator(".timeline-check").click();
	await expect(row).toHaveClass(/done/);
	await expect
		.poll(async () => (await apiGet(request, task.id)).completed)
		.toBe(1);
	await page.waitForTimeout(250);
	expect(listGets(tracker.take())).toEqual([]);
});

test("CountdownPicker save patches Workspace countdowns without list refetches", async ({
	page,
	request,
}) => {
	const title = `MetaCountdown ${stamp}`;
	const note = await createEntity(request, { type: "note", title });
	await page.goto("/");
	await expect(page.locator(".summary-grid").first()).toBeVisible();
	await page.waitForTimeout(1500);
	const tracker = trackRequests(page);
	tracker.take();

	await page.locator(".countdown-add-btn").click();
	await page.locator(".countdown-picker-row", { hasText: title }).first().click();
	const fields = page.locator(".countdown-picker-form input");
	await fields.nth(0).fill("Exam");
	await fields.nth(1).fill("2099-12-31");
	tracker.take();
	await page.locator(".countdown-picker-actions .btn-primary").click();
	await expect(
		page.locator(".countdown-item", { hasText: "Exam" }).first(),
	).toContainText("2099-12-31");
	await page.waitForTimeout(250);
	const reqs = tracker.take();
	expect(listGets(reqs)).toEqual([]);
	expect(
		reqs.some((r) => r.method === "GET" && r.path === `/api/entities/${note.id}`),
	).toBe(true);
	expect(reqs.some((r) => r.method === "PUT")).toBe(true);
	expect((await apiGet(request, note.id)).props?.Exam).toBe("2099-12-31");
});

test("editor mention picker uses the lightweight picker endpoint", async ({
	page,
	request,
}) => {
	const targetTitle = `MetaMentionTarget ${stamp}`;
	const sourceTitle = `MetaMentionSource ${stamp}`;
	await createEntity(request, { type: "note", title: targetTitle });
	const source = await createEntity(request, { type: "note", title: sourceTitle });
	await page.goto(`/entity/${source.id}`);
	const editor = page.locator(".ProseMirror");
	await expect(editor).toBeVisible();
	await page.waitForTimeout(500);
	const tracker = trackRequests(page);
	tracker.take();
	await editor.click();
	await page.keyboard.type(`@MetaMentionTarget`);
	await expect(page.locator(".entity-link-popup")).toBeVisible();
	await expect(
		page.locator(".entity-link-item", { hasText: targetTitle }).first(),
	).toBeVisible();
	await expect
		.poll(() =>
			tracker.peek().some((r) => r.path === "/api/entities/picker"),
		)
		.toBe(true);
	await page.waitForTimeout(150);
	expect(listGets(tracker.take())).toEqual([]);
});


test("Kanban reorder updates Sidebar favorite order immediately without list refetches", async ({
	page,
	request,
}) => {
	const cols = await (await request.get(`${API}/columns`)).json();
	const status = cols[0]?.name || "To Do";
	const titleA = `MetaFavOrderA ${stamp}`;
	const titleB = `MetaFavOrderB ${stamp}`;
	const a = await createEntity(request, { type: "task", title: titleA, status });
	const b = await createEntity(request, { type: "task", title: titleB, status });
	await apiPut(request, a.id, { favorited: 1 });
	await apiPut(request, b.id, { favorited: 1 });

	await page.goto("/board");
	const cardA = page.locator(".kanban-card", { hasText: titleA }).first();
	const cardB = page.locator(".kanban-card", { hasText: titleB }).first();
	await expect(cardA).toBeVisible();
	await expect(cardB).toBeVisible();
	await page.waitForTimeout(700);

	const favoriteTitles = () =>
		page
			.locator(".sidebar-section", { hasText: "Favorites" })
			.first()
			.locator(".category-item-text")
			.allInnerTexts();
	await expect
		.poll(async () => {
			const list = await favoriteTitles();
			return list.indexOf(titleA) !== -1 && list.indexOf(titleA) < list.indexOf(titleB);
		})
		.toBe(true);

	const tracker = trackRequests(page);
	tracker.take();
	// Drag B above A in the same column → reorder ids [B, A].
	await cardB.dragTo(cardA, { targetPosition: { x: 20, y: 1 } });
	await expect
		.poll(async () => {
			const list = await favoriteTitles();
			return list.indexOf(titleB) !== -1 && list.indexOf(titleB) < list.indexOf(titleA);
		})
		.toBe(true);
	await page.waitForTimeout(250);
	const reqs = tracker.take();
	expect(
		reqs.some((r) => r.method === "POST" && r.path === "/api/entities/reorder"),
	).toBe(true);
	expect(listGets(reqs)).toEqual([]);
	const rows = await (await request.get(`${API}/entities?type=task`)).json();
	const byId = new Map(rows.map((t) => [t.id, t]));
	expect(byId.get(b.id).position).toBeLessThan(byId.get(a.id).position);
});

test("DatabaseView contentOnly bumps Updated + row order locally (incl. sibling detail without timestamp)", async ({
	page,
	request,
}) => {
	const title = `MetaDbView ${stamp}`;
	const otherTitle = `MetaDbOther ${stamp}`;
	const content = JSON.stringify({
		type: "doc",
		content: [{ type: "databaseView" }],
	});
	const note = await createEntity(request, { type: "note", title, content });
	// Created after the fixture so it sorts first initially.
	await createEntity(request, { type: "note", title: otherTitle });

	await page.goto(`/entity/${note.id}`);
	const block = page.locator(".database-block");
	await expect(block).toBeVisible();
	await expect(block.locator(".database-table tbody tr").first()).toContainText(
		otherTitle,
	);
	await page.waitForTimeout(800);
	const tracker = trackRequests(page);
	tracker.take();

	// Content save with a timestamp (our own/future contract): row moves to the
	// top and shows the new date without refetching every note.
	const future = "2030-01-05T12:00:00.000Z";
	await dispatchDetail(page, {
		entityId: note.id,
		source: "e2e-other-tab",
		contentOnly: true,
		updated_at: future,
	});
	await expect(block.locator(".database-table tbody tr").first()).toContainText(title);
	await expect(block.locator(".database-table tbody tr").first()).toContainText("Jan 5");
	await page.waitForTimeout(250);
	expect(listGets(tracker.take())).toEqual([]);

	// Sibling save-fanout detail: contentOnly with NO timestamp — the row is
	// stamped locally (fresh) and still no collection refetch fires.
	await dispatchDetail(page, {
		entityId: note.id,
		source: "other-tab",
		contentOnly: true,
	});
	await expect(block.locator(".database-table tbody tr").first()).toContainText(
		title,
	);
	await page.waitForTimeout(250);
	expect(listGets(tracker.take())).toEqual([]);
});
