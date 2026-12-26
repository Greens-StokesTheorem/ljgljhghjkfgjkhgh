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
	const note = await createEntity(request, { type: "note", title });
	const target = await createEntity(request, { type: "note", title: targetTitle });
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

	// 3. tags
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
			(r) => r.method === "GET" && r.path === "/api/entities/options",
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
	expect(openReqs.some((r) => r.path === "/api/entities/options")).toBe(true);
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
