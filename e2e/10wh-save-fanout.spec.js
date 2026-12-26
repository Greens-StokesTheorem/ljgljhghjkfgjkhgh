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

		// Hidden Notes tab is stale: switching back refetches once and shows the edit.
		reqs.length = 0;
		await page.locator(".tab", { hasText: "Notes" }).click();
		await expect(
			page.locator(".note-card", { hasText: title }),
		).toContainText(marker, { timeout: 8000 });
		const noteCardReads = reqs.filter(
			(r) =>
				r.method === "GET" &&
				r.path === "/api/entities" &&
				r.search.includes("type=note"),
		);
		expect(noteCardReads.length).toBeGreaterThanOrEqual(1);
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
		expect(
			reqs.filter((r) => r.method === "GET" && r.path === "/api/entities")
				.length,
		).toBeGreaterThanOrEqual(1);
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
