import { test, expect } from "@playwright/test";

const stamp = Date.now();
const API = "http://localhost:3001/api";

async function createNote(request, title, content) {
	const res = await request.post(`${API}/entities`, {
		data: { type: "note", title, ...(content ? { content } : {}) },
	});
	expect(res.ok()).toBeTruthy();
	return (await res.json()).id;
}

async function cleanupNote(request, id) {
	await request.delete(`${API}/entities/${id}/permanent`);
}

async function apiEntity(request, id) {
	const res = await request.get(`${API}/entities/${id}`);
	return res.json();
}

function trackRequests(page) {
	const reqs = [];
	page.on("request", (r) => {
		const url = new URL(r.url());
		if (!url.pathname.startsWith("/api/") || url.pathname === "/api/health")
			return;
		reqs.push({
			method: r.method(),
			path: url.pathname,
			search: url.search,
			postData: r.postData(),
		});
	});
	return reqs;
}

function putsFor(reqs, id) {
	return reqs.filter(
		(r) => r.method === "PUT" && r.path === `/api/entities/${id}`,
	);
}

function cardSyncs(reqs) {
	return reqs.filter(
		(r) => r.method === "POST" && r.path === "/api/cards/sync",
	);
}

test("content-only autosave skips Sidebar/self refetches and Notes catches up on tab activation", async ({
	page,
	request,
}) => {
	const title = `Fanout Note ${stamp}`;
	const id = await createNote(request, title);
	try {
		// Open Notes page first so a Notes tab stays mounted behind the editor tab.
		await page.goto("/notes");
		const card = page.locator(".note-card", { hasText: title });
		await expect(card).toBeVisible();
		// Shift-click opens the note in a new tab, keeping Notes mounted (hidden).
		await card.click({ modifiers: ["Shift"] });
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible();
		await expect(page).toHaveURL(new RegExp(`/entity/${id}$`));
		// Let initial mount fetches (sidebar, TagEditor suggestions, etc.) settle.
		await page.waitForTimeout(2500);

		const reqs = trackRequests(page);
		const marker = `fanout-marker-${stamp}`;
		await editor.click();
		const saved = page.waitForResponse(
			(r) =>
				r.request().method() === "PUT" &&
				new URL(r.url()).pathname === `/api/entities/${id}` &&
				r.ok(),
			{ timeout: 12000 },
		);
		await page.keyboard.type(marker);
		await saved;
		await page.waitForTimeout(1200);

		// Only the PUT (+ one-time first card sync) — no fan-out reads.
		expect(putsFor(reqs, id)).toHaveLength(1);
		expect(
			reqs.filter(
				(r) => r.method === "GET" && r.path === "/api/entities",
			),
		).toHaveLength(0);
		expect(
			reqs.filter(
				(r) => r.method === "GET" && r.path === `/api/entities/${id}`,
			),
		).toHaveLength(0);
		expect(
			reqs.filter(
				(r) => r.method === "GET" && r.path === "/api/categories",
			),
		).toHaveLength(0);

		// Hidden Notes was patched from the save summary: switching back shows the
		// edit immediately with no whole-list refetch.
		reqs.length = 0;
		await page.locator(".tab", { hasText: "Notes" }).click();
		await expect(
			page.locator(".tab-content:visible .note-card", { hasText: title }),
		).toContainText(marker, { timeout: 8000 });
		expect(
			reqs.filter(
				(r) =>
					r.method === "GET" &&
					r.path === "/api/entities" &&
					r.search.includes("type=note"),
			),
		).toHaveLength(0);
		expect((await apiEntity(request, id)).content).toContain(marker);

		// Metadata edits still fan out as before (Sidebar refreshes the tree title).
		await page.locator(".note-card", { hasText: title }).click();
		const detailTitle = page.locator(".entity-detail-title:visible");
		await expect(detailTitle).toContainText(title);
		await page.waitForTimeout(800);
		reqs.length = 0;
		const renamed = `${title} ren`;
		await detailTitle.click();
		const titleInput = page.locator(".detail-title-input:visible");
		await titleInput.fill(renamed);
		const metaPut = page.waitForResponse(
			(r) =>
				r.request().method() === "PUT" &&
				new URL(r.url()).pathname === `/api/entities/${id}` &&
				r.ok(),
			{ timeout: 8000 },
		);
		await titleInput.press("Enter");
		await metaPut;
		await page.waitForTimeout(1000);
		// Scoped metadata patches update the Sidebar tree locally — no list refetch.
		expect(
			reqs.filter((r) => r.method === "GET" && r.path === "/api/entities")
				.length,
		).toBe(0);
		await expect(detailTitle).toContainText(renamed);
		await expect(
			page.locator(".tree-row", { hasText: renamed }),
		).toBeVisible({
			timeout: 5000,
		});
	} finally {
		await cleanupNote(request, id);
	}
});

test("cards/sync only fires when the note's card set changes", async ({
	page,
	request,
}) => {
	const title = `Cards Fanout ${stamp}`;
	const id = await createNote(request, title);
	try {
		await page.goto(`/entity/${id}`);
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible();
		await page.waitForTimeout(2500);
		const reqs = trackRequests(page);
		await editor.click();

		const waitPut = () =>
			page.waitForResponse(
				(r) =>
					r.request().method() === "PUT" &&
					new URL(r.url()).pathname === `/api/entities/${id}` &&
					r.ok(),
				{ timeout: 12000 },
			);

		// First save establishes the synced card set (empty note -> one sync).
		let put = waitPut();
		await page.keyboard.type(`first-${stamp}`);
		await put;
		await page.waitForTimeout(700);
		expect(cardSyncs(reqs)).toHaveLength(1);

		// Next save with unchanged cards: PUT only, no /api/cards/sync.
		reqs.length = 0;
		put = waitPut();
		await page.keyboard.type(" more");
		await put;
		await page.waitForTimeout(700);
		expect(putsFor(reqs, id)).toHaveLength(1);
		expect(cardSyncs(reqs)).toHaveLength(0);

		// Add a cloze card -> card set changed -> sync posts the new card.
		reqs.length = 0;
		put = waitPut();
		await page.keyboard.type("/cloze");
		await page.keyboard.press("Enter");
		const input = page
			.locator("[data-cloze-card] input.flashcard-input")
			.first();
		await expect(input).toBeVisible();
		await input.fill("The {{c1::mito}} is the {{c2::powerhouse}}");
		await put;
		await page.waitForTimeout(900);
		let syncs = cardSyncs(reqs);
		expect(syncs).toHaveLength(1);
		expect(JSON.parse(syncs[0].postData).cards).toHaveLength(2);
		let due = await (await request.get(`${API}/cards/due?all=1`)).json();
		expect(due.filter((c) => c.entity_id === id)).toHaveLength(2);

		// Unchanged cards again: no sync.
		reqs.length = 0;
		await page.locator(".ProseMirror p").last().click();
		put = waitPut();
		await page.keyboard.type(" tail");
		await put;
		await page.waitForTimeout(700);
		expect(cardSyncs(reqs)).toHaveLength(0);

		// Remove the cloze block -> card set becomes empty -> sync clears cards.
		reqs.length = 0;
		put = waitPut();
		await page
			.locator("[data-cloze-card]")
			.click({ position: { x: 4, y: 4 } });
		await page.keyboard.press("Backspace");
		await expect(page.locator("[data-cloze-card]")).toHaveCount(0);
		await put;
		await page.waitForTimeout(900);
		syncs = cardSyncs(reqs);
		expect(syncs).toHaveLength(1);
		expect(JSON.parse(syncs[0].postData).cards).toHaveLength(0);
		due = await (await request.get(`${API}/cards/due?all=1`)).json();
		expect(due.filter((c) => c.entity_id === id)).toHaveLength(0);
	} finally {
		await cleanupNote(request, id);
	}
});

test("Alt+P raw toggle without edits issues no PUT, raw edits still save", async ({
	page,
	request,
}) => {
	const title = `Raw Toggle ${stamp}`;
	const content = JSON.stringify({
		type: "doc",
		content: [
			{
				type: "paragraph",
				content: [
					{ type: "text", text: "Raw toggle baseline paragraph." },
				],
			},
		],
	});
	const id = await createNote(request, title, content);
	try {
		await page.goto(`/entity/${id}`);
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible();
		await expect(editor).toContainText("Raw toggle baseline paragraph.");
		await page.waitForTimeout(2500);
		const reqs = trackRequests(page);

		// display -> raw -> display with zero edits must not save anything.
		await page.keyboard.press("Alt+KeyP");
		const textarea = page.locator("textarea.editor-markdown");
		await expect(textarea).toBeVisible();
		await expect(textarea).toHaveValue(/Raw toggle baseline paragraph/);
		await page.waitForTimeout(3800);
		await page.keyboard.press("Alt+KeyP");
		await expect(editor).toBeVisible();
		await page.waitForTimeout(3800);
		expect(putsFor(reqs, id)).toHaveLength(0);
		expect(cardSyncs(reqs)).toHaveLength(0);

		// Editing raw markdown and switching back still saves.
		const marker = `raw-edit-${stamp}`;
		await page.keyboard.press("Alt+KeyP");
		await expect(textarea).toBeVisible();
		const put = page.waitForResponse(
			(r) =>
				r.request().method() === "PUT" &&
				new URL(r.url()).pathname === `/api/entities/${id}` &&
				r.ok(),
			{ timeout: 12000 },
		);
		await textarea.fill(`# ${title}\n\n${marker}`);
		await page.keyboard.press("Alt+KeyP");
		await put;
		await page.waitForTimeout(800);
		expect(putsFor(reqs, id)).toHaveLength(1);
		const body = await apiEntity(request, id);
		expect(body.content).toContain(marker);
	} finally {
		await cleanupNote(request, id);
	}
});

async function seedTabs(page, tabs, activeId) {
	await page.addInitScript(
		({ tabs, activeId }) => {
			localStorage.setItem(
				"syncedspace_tabs",
				JSON.stringify({ tabs, activeTabId: activeId }),
			);
			localStorage.setItem("syncedspace_drafts", "{}");
		},
		{ tabs, activeId },
	);
}

async function waitPut(page, id) {
	return page.waitForResponse(
		(r) =>
			r.request().method() === "PUT" &&
			new URL(r.url()).pathname === `/api/entities/${id}` &&
			r.ok(),
		{ timeout: 12000 },
	);
}

async function settle(page) {
	await page.waitForLoadState("networkidle");
	await page.waitForTimeout(400);
}

const notesReads = (reqs) =>
	reqs.filter(
		(r) =>
			r.method === "GET" &&
			r.path === "/api/entities" &&
			r.search.includes("type=note"),
	);
const allEntityReads = (reqs) =>
	reqs.filter(
		(r) =>
			r.method === "GET" &&
			r.path === "/api/entities" &&
			!r.search.includes("type="),
	);
const selfReads = (reqs, id) =>
	reqs.filter(
		(r) =>
			r.method === "GET" && r.path === `/api/entities/${id}` && !r.search,
	);
const cardReads = (reqs) =>
	reqs.filter(
		(r) =>
			r.method === "GET" &&
			(r.path === "/api/cards/due" || r.path === "/api/cards/stats"),
	);

test("content save patches hidden Notes/Dashboard without refetch; Review refreshes only when cards change", async ({
	page,
	request,
}) => {
	const titleOld = `Hidden Old ${stamp}`;
	const titleNew = `Hidden New ${stamp}`;
	const idOld = await createNote(request, titleOld);
	await new Promise((r) => setTimeout(r, 30));
	const idNew = await createNote(request, titleNew);
	try {
		await seedTabs(
			page,
			[
				{
					id: "tab_notes",
					type: "page",
					page: "notes",
					title: "Notes",
				},
				{
					id: "tab_dash",
					type: "page",
					page: "dashboard",
					title: "Dashboard",
				},
				{
					id: "tab_review",
					type: "page",
					page: "review",
					title: "Review",
				},
				{
					id: "tab_ent",
					type: "entity",
					entityId: idOld,
					title: titleOld,
					entityType: "note",
					status: null,
				},
			],
			"tab_ent",
		);
		await page.goto(`/entity/${idOld}`);
		const editor = page.locator(".ProseMirror:visible");
		await expect(editor).toBeVisible();
		// Hidden Notes mounted with both cards; hidden Dashboard recent starts New first.
		await expect(
			page.locator(".note-card", { hasText: titleOld }),
		).toHaveCount(1);
		await expect(
			page.locator(".note-card", { hasText: titleNew }),
		).toHaveCount(1);
		await expect(page.locator(".feed-item").first()).toContainText(
			titleNew,
		);
		await settle(page);

		// Warm-up save: first save after load syncs the card set once (Review
		// refreshes then because cardsChanged=true). Subsequent unchanged saves
		// must not touch Review.
		await editor.click();
		let saved = waitPut(page, idOld);
		await page.keyboard.type(" warm");
		await saved;
		await page.waitForTimeout(1200);

		const reqs = trackRequests(page);
		const marker = `hidden-marker-${stamp}`;
		saved = waitPut(page, idOld);
		await page.keyboard.type(marker);
		await saved;
		await page.waitForTimeout(900);

		// Content-only save without card changes: just the PUT — hidden
		// Notes/Dashboard/Review issue no requests (not even on activation).
		expect(putsFor(reqs, idOld)).toHaveLength(1);
		expect(notesReads(reqs)).toHaveLength(0);
		expect(allEntityReads(reqs)).toHaveLength(0);
		expect(cardReads(reqs)).toHaveLength(0);
		expect(selfReads(reqs, idOld)).toHaveLength(0);

		// Notes activation merges the summary: preview + updated_at order are
		// fresh (Old now newest) with no whole-list refetch.
		reqs.length = 0;
		await page.locator(".tab", { hasText: "Notes" }).click();
		const notesTab = page.locator(".tab-content:visible");
		await expect(notesTab.locator(".note-card").first()).toContainText(
			titleOld,
			{ timeout: 8000 },
		);
		await expect(
			notesTab.locator(".note-card", { hasText: titleOld }),
		).toContainText(marker);
		expect(notesReads(reqs)).toHaveLength(0);
		// Dashboard was still hidden and did not refresh during the Notes visit.
		expect(allEntityReads(reqs)).toHaveLength(0);
		expect(cardReads(reqs)).toHaveLength(0);

		// Dashboard activation merges the same summary: recent list shows Old
		// first with no entity-list refetch.
		reqs.length = 0;
		await page.locator(".tab", { hasText: "Dashboard" }).click();
		await expect(
			page.locator(".tab-content:visible .feed-item").first(),
		).toContainText(titleOld, { timeout: 8000 });
		expect(allEntityReads(reqs)).toHaveLength(0);
		expect(notesReads(reqs)).toHaveLength(0);
		expect(cardReads(reqs)).toHaveLength(0);

		// Review stayed quiet because nothing card-related changed. Now change
		// the card set while still on the editor tab: Review refreshes
		// immediately even though its tab is hidden.
		await page.locator(".tab", { hasText: titleOld }).click();
		const editor2 = page.locator(".ProseMirror:visible");
		await expect(editor2).toBeVisible();
		reqs.length = 0;
		await editor2.locator("p").last().click();
		await page.keyboard.press("End");
		saved = waitPut(page, idOld);
		await page.keyboard.type("/cloze");
		await page.keyboard.press("Enter");
		const clozeInput = page
			.locator("[data-cloze-card] input.flashcard-input")
			.first();
		await expect(clozeInput).toBeVisible();
		await clozeInput.fill("The {{c1::mito}} is the {{c2::powerhouse}}");
		await saved;
		await page.waitForTimeout(900);
		expect(cardSyncs(reqs)).toHaveLength(1);
		await expect
			.poll(() => cardReads(reqs).length, { timeout: 8000 })
			.toBeGreaterThanOrEqual(2);
	} finally {
		await cleanupNote(request, idOld);
		await cleanupNote(request, idNew);
	}
});

test("metadata save propagates immediately to hidden Notes/Dashboard while the editing tab stays put", async ({
	page,
	request,
}) => {
	const titleOld = `MetaProp ${stamp}`;
	const titleNew = `${titleOld} Renamed`;
	const id = await createNote(request, titleOld);
	try {
		await seedTabs(
			page,
			[
				{
					id: "tab_notes",
					type: "page",
					page: "notes",
					title: "Notes",
				},
				{
					id: "tab_dash",
					type: "page",
					page: "dashboard",
					title: "Dashboard",
				},
				{
					id: "tab_ent",
					type: "entity",
					entityId: id,
					title: titleOld,
					entityType: "note",
					status: null,
				},
			],
			"tab_ent",
		);
		await page.goto(`/entity/${id}`);
		await expect(page.locator(".ProseMirror:visible")).toBeVisible();
		await expect(
			page.locator(".note-card", { hasText: titleOld }),
		).toHaveCount(1);
		await settle(page);

		const reqs = trackRequests(page);
		const detailTitle = page.locator(".entity-detail-title:visible");
		await detailTitle.click();
		const input = page.locator(".detail-title-input:visible");
		await input.fill(titleNew);
		const saved = waitPut(page, id);
		await input.press("Enter");
		await saved;

		// Still on the entity tab: scoped metadata patch updates the Sidebar tree
		// immediately with no list refetch and no self-GET; hidden Notes/Dashboard
		// defer the patch until their tabs activate.
		await expect(detailTitle).toContainText(titleNew);
		await expect(page.locator(".tab", { hasText: titleNew })).toBeVisible();
		await expect(
			page.locator(".tree-row", { hasText: titleNew }),
		).toBeVisible();
		await page.waitForTimeout(400);
		expect(notesReads(reqs)).toHaveLength(0);
		expect(allEntityReads(reqs)).toHaveLength(0);
		expect(selfReads(reqs, id)).toHaveLength(0);
		expect(cardReads(reqs)).toHaveLength(0);

		// Hidden Notes tab: activation replays the queued patch locally (no
		// refetch) and shows the renamed card.
		await page.locator(".tab", { hasText: "Notes" }).click();
		await expect(
			page.locator(".tab-content:visible .note-card", {
				hasText: titleNew,
			}),
		).toBeVisible({ timeout: 8000 });
		await expect(
			page.locator(".tab-content:visible .note-card-title", {
				hasText: new RegExp(`^${titleOld}$`),
			}),
		).toHaveCount(0);
		await page.waitForTimeout(300);
		expect(notesReads(reqs)).toHaveLength(0);

		// Hidden Dashboard: activation replays the queued patch locally too.
		await page.locator(".tab", { hasText: "Dashboard" }).click();
		await expect(
			page.locator(".tab-content:visible .feed-item", { hasText: titleNew }),
		).toBeVisible({ timeout: 8000 });
		await page.waitForTimeout(300);
		expect(allEntityReads(reqs)).toHaveLength(0);
		expect((await apiEntity(request, id)).title).toBe(titleNew);
	} finally {
		await cleanupNote(request, id);
	}
});

test("metadata change in one entity's tab catches up a hidden detail tab on activation without a background GET", async ({
	page,
	request,
}) => {
	const titleA = `MetaLinkA ${stamp}`;
	const titleA2 = `${titleA} Renamed`;
	const titleB = `MetaLinkB ${stamp}`;
	const idA = await createNote(request, titleA);
	const idB = await createNote(request, titleB);
	const linkRes = await request.post(`${API}/entities/links`, {
		data: { sourceId: idB, targetId: idA },
	});
	expect(linkRes.ok()).toBeTruthy();
	try {
		await seedTabs(
			page,
			[
				{
					id: "tab_a",
					type: "entity",
					entityId: idA,
					title: titleA,
					entityType: "note",
					status: null,
				},
				{
					id: "tab_b",
					type: "entity",
					entityId: idB,
					title: titleB,
					entityType: "note",
					status: null,
				},
			],
			"tab_a",
		);
		await page.goto(`/entity/${idA}`);
		await expect(page.locator(".ProseMirror:visible")).toBeVisible();
		await settle(page);

		const reqs = trackRequests(page);
		const detailTitle = page.locator(".entity-detail-title:visible");
		await detailTitle.click();
		const input = page.locator(".detail-title-input:visible");
		await input.fill(titleA2);
		const saved = waitPut(page, idA);
		await input.press("Enter");
		await saved;
		await page.waitForTimeout(600);

		// Own tab never self-GETs; hidden B does not refetch in the background.
		expect(selfReads(reqs, idA)).toHaveLength(0);
		expect(selfReads(reqs, idB)).toHaveLength(0);
		await expect(detailTitle).toContainText(titleA2);

		// Activating B refreshes its detail once, picking up A's new link title.
		await page.locator(".tab", { hasText: titleB }).click();
		const visible = page.locator(".tab-content:visible");
		await expect(visible.locator(".entity-detail-title")).toContainText(
			titleB,
		);
		await expect
			.poll(() => selfReads(reqs, idB).length, { timeout: 8000 })
			.toBeGreaterThanOrEqual(1);
		await expect(
			visible.locator(".link-tag", { hasText: titleA2 }),
		).toBeVisible({
			timeout: 8000,
		});
		expect(selfReads(reqs, idA)).toHaveLength(0);
	} finally {
		await cleanupNote(request, idA);
		await cleanupNote(request, idB);
	}
});

test("rapid tab switch before autosave flushes refreshes active Notes when the save lands", async ({
	page,
	request,
}) => {
	const title = `RapidSwitch ${stamp}`;
	const id = await createNote(request, title);
	try {
		await seedTabs(
			page,
			[
				{
					id: "tab_notes",
					type: "page",
					page: "notes",
					title: "Notes",
				},
				{
					id: "tab_ent",
					type: "entity",
					entityId: id,
					title,
					entityType: "note",
					status: null,
				},
			],
			"tab_ent",
		);
		await page.goto(`/entity/${id}`);
		await expect(page.locator(".ProseMirror:visible")).toBeVisible();
		await expect(
			page.locator(".note-card", { hasText: title }),
		).toHaveCount(1);
		await settle(page);

		const reqs = trackRequests(page);
		const marker = `rapid-marker-${stamp}`;
		await page.locator(".ProseMirror:visible").click();
		await page.keyboard.type(marker);
		// Switch immediately — before the 1.5s capture + 1.5s flush debounce.
		await page.locator(".tab", { hasText: "Notes" }).click();
		const notesTab = page.locator(".tab-content:visible");
		await expect(
			notesTab.locator(".note-card", { hasText: title }),
		).toBeVisible();
		expect(notesReads(reqs)).toHaveLength(0);

		// Save still fires from the mounted editor tab while Notes is active; the
		// content-only summary patches Notes immediately — no whole-list refetch.
		const saved = waitPut(page, id);
		await saved;
		await expect(
			notesTab.locator(".note-card", { hasText: title }),
		).toContainText(marker, { timeout: 8000 });
		expect(notesReads(reqs)).toHaveLength(0);
		expect((await apiEntity(request, id)).content).toContain(marker);
	} finally {
		await cleanupNote(request, id);
	}
});

test("deleting the open note propagates immediately to hidden Notes/Dashboard", async ({
	page,
	request,
}) => {
	const title = `DeleteProp ${stamp}`;
	const id = await createNote(request, title);
	try {
		await seedTabs(
			page,
			[
				{
					id: "tab_notes",
					type: "page",
					page: "notes",
					title: "Notes",
				},
				{
					id: "tab_dash",
					type: "page",
					page: "dashboard",
					title: "Dashboard",
				},
				{
					id: "tab_ent",
					type: "entity",
					entityId: id,
					title,
					entityType: "note",
					status: null,
				},
			],
			"tab_ent",
		);
		await page.goto(`/entity/${id}`);
		await expect(page.locator(".ProseMirror:visible")).toBeVisible();
		await expect(
			page.locator(".note-card", { hasText: title }),
		).toHaveCount(1);
		await settle(page);

		const reqs = trackRequests(page);
		const del = page.waitForResponse(
			(r) =>
				r.request().method() === "DELETE" &&
				new URL(r.url()).pathname === `/api/entities/${id}` &&
				r.ok(),
		);
		await page.locator(".detail-delete").click();
		await page.locator(".confirm-modal .btn-danger").click();
		await del;

		// Plain deletion event refreshes only the view that becomes active (the
		// hidden tab defers its refresh until activation).
		await expect
			.poll(() => allEntityReads(reqs).length, { timeout: 8000 })
			.toBeGreaterThanOrEqual(1);
		expect(notesReads(reqs)).toHaveLength(0);
		await expect(
			page.locator(".tab-content:visible .feed-item", { hasText: title }),
		).toHaveCount(0);
		await page.locator(".tab", { hasText: "Notes" }).click();
		await expect
			.poll(() => notesReads(reqs).length, { timeout: 8000 })
			.toBeGreaterThanOrEqual(1);
		await expect(
			page.locator(".tab-content:visible .note-card", { hasText: title }),
		).toHaveCount(0);
		const active = await (await request.get(`${API}/entities`)).json();
		expect(active.some((e) => e.id === id)).toBe(false);
		const trashed = await (
			await request.get(`${API}/entities?trashed=1`)
		).json();
		expect(trashed.some((e) => e.id === id)).toBe(true);
	} finally {
		await cleanupNote(request, id);
	}
});

test("inline database block updates from the save summary: active immediately, hidden on return, never refetched", async ({
	page,
	request,
}) => {
	const titleA = `DbHost ${stamp}`;
	const contentA = JSON.stringify({
		type: "doc",
		content: [
			{
				type: "paragraph",
				content: [{ type: "text", text: "Database host note" }],
			},
			{ type: "databaseView" },
			{ type: "paragraph" },
		],
	});
	const idA = await createNote(request, titleA, contentA);
	await new Promise((r) => setTimeout(r, 30));
	const titleB = `DbOther ${stamp}`;
	const idB = await createNote(request, titleB);
	try {
		await seedTabs(
			page,
			[
				{
					id: "tab_a",
					type: "entity",
					entityId: idA,
					title: titleA,
					entityType: "note",
					status: null,
				},
				{
					id: "tab_b",
					type: "entity",
					entityId: idB,
					title: titleB,
					entityType: "note",
					status: null,
				},
			],
			"tab_a",
		);
		await page.goto(`/entity/${idA}`);
		await expect(page.locator(".ProseMirror:visible")).toBeVisible();
		// Table loaded with the newer note (B) first.
		await expect(
			page
				.locator(".tab-content:visible .database-table tbody tr")
				.first(),
		).toContainText(titleB);
		await settle(page);

		const reqs = trackRequests(page);
		// Editing the active host note (A) patches A's updated_at locally: the
		// table re-sorts to put A first immediately with no notes refetch.
		await page.locator(".ProseMirror:visible p").first().click();
		await page.keyboard.press("End");
		let saved = waitPut(page, idA);
		await page.keyboard.type(` active-a-${stamp}`);
		await saved;
		await expect(
			page
				.locator(".tab-content:visible .database-table tbody tr")
				.first(),
		).toContainText(titleA, { timeout: 8000 });
		expect(notesReads(reqs)).toHaveLength(0);
		expect(selfReads(reqs, idA)).toHaveLength(0);

		// Edit B in its own tab while A's database block is hidden: no fetch and
		// no stale frame — returning to A merges B's summary and moves B first.
		await page.locator(".tab", { hasText: titleB }).click();
		await expect(page.locator(".ProseMirror:visible")).toBeVisible();
		reqs.length = 0;
		await page.locator(".ProseMirror:visible").click();
		saved = waitPut(page, idB);
		await page.keyboard.type(` other-b-${stamp}`);
		await saved;
		await page.waitForTimeout(500);
		expect(putsFor(reqs, idB)).toHaveLength(1);
		expect(notesReads(reqs)).toHaveLength(0);

		await page.locator(".tab", { hasText: titleA }).click();
		await expect(
			page
				.locator(".tab-content:visible .database-table tbody tr")
				.first(),
		).toContainText(titleB, { timeout: 8000 });
		expect(notesReads(reqs)).toHaveLength(0);
		expect(selfReads(reqs, idA)).toHaveLength(0);
	} finally {
		await cleanupNote(request, idA);
		await cleanupNote(request, idB);
	}
});

test("409 conflict overwrite still patches hidden Notes locally and saves the content", async ({
	page,
	request,
}) => {
	const title = `ConflictFanout ${stamp}`;
	const id = await createNote(request, title);
	try {
		await seedTabs(
			page,
			[
				{
					id: "tab_notes",
					type: "page",
					page: "notes",
					title: "Notes",
				},
				{
					id: "tab_ent",
					type: "entity",
					entityId: id,
					title,
					entityType: "note",
					status: null,
				},
			],
			"tab_ent",
		);
		await page.goto(`/entity/${id}`);
		const editor = page.locator(".ProseMirror:visible");
		await expect(editor).toBeVisible();
		await expect(
			page.locator(".note-card", { hasText: title }),
		).toHaveCount(1);
		await settle(page);

		// Another writer moves the note forward so the editor's ifUpdatedAt mismatches.
		await new Promise((r) => setTimeout(r, 30));
		const external = await request.put(`${API}/entities/${id}`, {
			data: {
				content: JSON.stringify({
					type: "doc",
					content: [
						{
							type: "paragraph",
							content: [{ type: "text", text: "external edit" }],
						},
					],
				}),
			},
		});
		expect(external.ok()).toBeTruthy();

		const reqs = trackRequests(page);
		const marker = `conflict-marker-${stamp}`;
		await editor.click();
		await page.keyboard.type(marker);
		const modal = page.locator(".confirm-modal");
		await expect(modal).toBeVisible({ timeout: 10000 });
		await expect(modal).toContainText("Save conflict");
		const overwrite = page.waitForResponse(
			(r) =>
				r.request().method() === "PUT" &&
				new URL(r.url()).pathname === `/api/entities/${id}` &&
				r.status() === 200,
			{ timeout: 10000 },
		);
		await modal
			.locator(".confirm-actions button", { hasText: "Overwrite" })
			.click();
		await overwrite;
		await page.waitForTimeout(900);

		// Hidden Notes patched from the successful overwrite's summary: no list
		// refetch and no self GET, yet the preview is already fresh.
		expect(notesReads(reqs)).toHaveLength(0);
		expect(selfReads(reqs, id)).toHaveLength(0);
		expect((await apiEntity(request, id)).content).toContain(marker);
		await page.locator(".tab", { hasText: "Notes" }).click();
		await expect(
			page.locator(".tab-content:visible .note-card", { hasText: title }),
		).toContainText(marker, { timeout: 8000 });
		expect(notesReads(reqs)).toHaveLength(0);
	} finally {
		await cleanupNote(request, id);
	}
});
