import { test, expect } from "@playwright/test";

const stamp = Date.now();

// Helper: create a note via the API and return its id + title
async function createNote(request, title) {
	const res = await request.post("http://localhost:3001/api/entities", {
		data: { type: "note", title },
	});
	expect(res.ok()).toBeTruthy();
	return (await res.json()).id;
}

async function cleanupNote(request, id) {
	await request.delete(`http://localhost:3001/api/entities/${id}/permanent`);
}

test("app loads with sidebar navigation", async ({ page }) => {
	await page.goto("/");
	await expect(page.locator(".sidebar-brand-title")).toContainText(
		"SyncedSpace",
	);
	await expect(
		page.locator(".sidebar-brand.sidebar-brand-clickable"),
	).toBeVisible();
	await expect(
		page.locator(".sidebar-link", { hasText: "Notes" }),
	).toBeVisible();
	await expect(
		page.locator(".sidebar-link", { hasText: "Tasks" }),
	).toBeVisible();
	await expect(
		page.locator(".sidebar-link", { hasText: "Calendar" }),
	).toBeVisible();
});

test("app renders when Google Fonts is unreachable (offline internet)", async ({
	page,
	context,
}) => {
	// localhost works but Google Fonts is blocked — the app must still render
	await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) =>
		route.abort(),
	);
	await page.goto("/");
	await expect(page.locator(".sidebar-brand-title")).toContainText(
		"SyncedSpace",
	);
});

test("create note via API appears in Notes grid and opens in editor", async ({
	page,
	request,
}) => {
	const title = `Smoke Note ${stamp}`;
	const id = await createNote(request, title);

	await page.goto("/notes");
	await expect(
		page.locator(".note-card-title", { hasText: title }),
	).toBeVisible();

	await page.locator(".note-card-title", { hasText: title }).click();
	await expect(page.locator(".entity-detail-title")).toContainText(title);
	await expect(page.locator(".ProseMirror")).toBeVisible();

	await cleanupNote(request, id);
});

test("edit a note and verify content persists", async ({ page, request }) => {
	const title = `Persist Note ${stamp}`;
	const id = await createNote(request, title);
	const marker = `persist-marker-${stamp}`;

	await page.goto(`/entity/${id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();
	await page.keyboard.type(marker);

	// Wait for the debounced save (1.5s) + network
	await expect(page.locator(".editor-save-state")).toContainText("Saved", {
		timeout: 8000,
	});

	// Re-fetch from API to confirm it hit the backend
	const res = await request.get(`http://localhost:3001/api/entities/${id}`);
	const body = await res.json();
	expect(body.content).toContain(marker);

	await cleanupNote(request, id);
});

test("dark mode toggle applies data-theme", async ({ page }) => {
	await page.goto("/");
	await page.locator('.sidebar-help-btn[title="Appearance"]').click();
	await expect(page.locator(".sidebar-appearance")).toBeVisible();
	await page.locator('.sidebar-appearance button[title="Dark"]').click();
	await expect(page.locator("body")).toHaveAttribute("data-theme", "dark");
	// Toggle back to light to not persist
	await page.locator('.sidebar-appearance button[title="Light"]').click();
	await expect(page.locator("body")).toHaveAttribute("data-theme", "light");
});

test("command palette opens with Alt+K and navigates to a page", async ({
	page,
}) => {
	await page.goto("/");
	await page.keyboard.press("Alt+K");
	await expect(page.locator(".command-palette-input")).toBeVisible();
	await page.keyboard.type("calendar");
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/\/calendar/);
});

test("slash menu opens when typing /", async ({ page, request }) => {
	const title = `Slash Note ${stamp}`;
	const id = await createNote(request, title);
	await page.goto(`/entity/${id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();
	await page.keyboard.type("/");
	await expect(page.locator(".slash-menu")).toBeVisible();
	await expect(
		page.locator(".slash-menu-item", { hasText: "Heading 1" }),
	).toBeVisible();
	await cleanupNote(request, id);
});

test("kanban loads columns", async ({ page }) => {
	await page.goto("/board");
	// At least 1 column renders (default seed is 3, users may add more)
	await expect(page.locator(".kanban-column").first()).toBeVisible();
});

test("calendar renders month grid", async ({ page }) => {
	await page.goto("/calendar");
	await expect(page.locator(".cal-stream")).toBeVisible();
	await expect(page.locator(".cal-week").first()).toBeVisible();
	await expect(page.locator(".calendar-day-header")).toHaveCount(7);
});

test("Alt+Shift+Arrow switches between tabs", async ({ page }) => {
	await page.goto("/");
	await page.locator(".sidebar-link", { hasText: "Notes" }).click();
	// Wait for the Notes tab to be created (via URL sync) before adding another
	const tabs = page.locator(".tab");
	await expect(tabs).toHaveCount(1);
	await expect(tabs.nth(0)).toHaveClass(/active/);
	// The sidebar reuses one page-tab slot, so use the + button for a second tab
	await page.locator(".tab-add").click();
	await expect(tabs).toHaveCount(2);
	await expect(tabs.nth(1)).toHaveClass(/active/);
	await page.keyboard.press("Alt+Shift+ArrowLeft");
	await expect(tabs.nth(0)).toHaveClass(/active/);
	await page.keyboard.press("Alt+Shift+ArrowRight");
	await expect(tabs.nth(1)).toHaveClass(/active/);
});

test("soft-deleted entity appears in trash and can be restored", async ({
	page,
	request,
}) => {
	const title = `Trash Note ${stamp}`;
	const id = await createNote(request, title);
	await request.delete(`http://localhost:3001/api/entities/${id}`);

	await page.goto("/");
	await page.locator('.sidebar-action-btn[title="Trash"]').click();
	await expect(page.locator(".overlay")).toBeVisible();
	const row = page.locator(".trash-row", { hasText: title });
	await expect(row).toBeVisible();

	await row.locator(".trash-btn.restore").click();
	await expect(page.locator(".trash-row", { hasText: title })).toHaveCount(0);

	const res = await request.get(`http://localhost:3001/api/entities/${id}`);
	expect((await res.json()).deleted_at).toBeNull();

	await cleanupNote(request, id);
});

test("dragging a card to another column updates its status", async ({
	page,
	request,
}) => {
	const titleA = `Drag A ${stamp}`;
	const titleB = `Drag B ${stamp}`;
	const resA = await request.post("http://localhost:3001/api/entities", {
		data: { type: "task", title: titleA, status: "To Do" },
	});
	const idA = (await resA.json()).id;
	const resB = await request.post("http://localhost:3001/api/entities", {
		data: { type: "task", title: titleB, status: "In Progress" },
	});
	const idB = (await resB.json()).id;

	await page.goto("/board");
	const source = page.locator(".kanban-card", { hasText: titleA });
	const target = page.locator(".kanban-column", { hasText: "In Progress" });
	await expect(source).toBeVisible();
	await source.dragTo(target);

	await expect
		.poll(async () => {
			const r = await request.get(
				`http://localhost:3001/api/entities/${idA}`,
			);
			return (await r.json()).status;
		})
		.toBe("In Progress");

	await request.delete(`http://localhost:3001/api/entities/${idA}/permanent`);
	await request.delete(`http://localhost:3001/api/entities/${idB}/permanent`);
});

test("failed save drafts to localStorage and flushes when backend returns", async ({
	page,
	request,
}) => {
	const title = `Offline Note ${stamp}`;
	const id = await createNote(request, title);
	const marker = `offline-marker-${stamp}`;

	await page.goto(`/entity/${id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();

	// Block PUTs to simulate the backend being unreachable for saves
	await page.route("**/api/entities/*", (route) => {
		if (route.request().method() === "PUT") return route.abort();
		return route.continue();
	});

	await page.keyboard.type(marker);
	// Debounced save fails -> save state shows Unsaved and a draft is persisted
	await expect(page.locator(".editor-save-state")).toContainText("Unsaved", {
		timeout: 10000,
	});
	const draft = await page.evaluate(() =>
		localStorage.getItem("syncedspace_drafts"),
	);
	expect(draft).toContain(marker);

	// Unblock saves; the editor's retry loop should flush the draft
	await page.unroute("**/api/entities/*");
	await expect(page.locator(".editor-save-state")).toContainText("Saved", {
		timeout: 10000,
	});

	const res = await request.get(`http://localhost:3001/api/entities/${id}`);
	expect((await res.json()).content).toContain(marker);
	const draftAfter = await page.evaluate(() =>
		localStorage.getItem("syncedspace_drafts"),
	);
	expect(draftAfter).not.toContain(marker);

	await cleanupNote(request, id);
});

test("tags render as chips and filter the notes grid", async ({
	page,
	request,
}) => {
	const tagA = `zzzuni${stamp}`;
	const titleA = `Tagged A ${stamp}`;
	const titleB = `Tagged B ${stamp}`;
	const r1 = await request.post("http://localhost:3001/api/entities", {
		data: { type: "note", title: titleA, tags: [tagA] },
	});
	const idA = (await r1.json()).id;
	const r2 = await request.post("http://localhost:3001/api/entities", {
		data: { type: "note", title: titleB, tags: ["cooking"] },
	});
	const idB = (await r2.json()).id;

	await page.goto("/notes");
	await expect(
		page.locator(".filter-chip-tag", { hasText: `#${tagA}` }),
	).toBeVisible();
	await expect(
		page.locator(".note-tag-hash", { hasText: `#${tagA}` }),
	).toBeVisible();

	await page.locator(".filter-chip-tag", { hasText: `#${tagA}` }).click();
	await expect(
		page.locator(".note-card-title", { hasText: titleA }),
	).toBeVisible();
	await expect(
		page.locator(".note-card-title", { hasText: titleB }),
	).toHaveCount(0);

	await cleanupNote(request, idA);
	await cleanupNote(request, idB);
});

test("editor blocks: highlight, callout, toggle, table, and image upload", async ({
	page,
	request,
}) => {
	const title = `Blocks ${stamp}`;
	const id = await createNote(request, title);
	await page.goto(`/entity/${id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();

	// All blocks are inserted via the slash menu so focus never leaves the editor
	async function slash(term) {
		await page.keyboard.type(term);
		await page.keyboard.press("Enter");
	}

	// Highlight
	await slash("/highlight");
	await page.keyboard.type("marked text");
	await expect(editor.locator("mark")).toBeVisible();

	// Callout — verify it saved, then exit (which legitimately unwraps it)
	await page.keyboard.press("Enter");
	await slash("/callout");
	await page.keyboard.type("callout body");
	await expect(editor.locator(".callout")).toBeVisible();
	// Let the debounced save (1.5s capture + 1.5s flush) settle before reading it
	await page.waitForTimeout(3500);
	const midRes = await request.get(
		`http://localhost:3001/api/entities/${id}`,
	);
	expect((await midRes.json()).content).toContain('"type":"callout"');
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	await expect(page.locator(".callout")).toHaveCount(0);

	// Toggle list (details) — Enter after summary creates a paragraph below
	await slash("/details");
	await page.keyboard.type("toggle summary");
	await expect(editor.locator('[data-type="details"]')).toBeVisible();
	await page.keyboard.press("Enter");

	// Table
	await slash("/table");
	await expect(editor.locator("table")).toBeVisible();
	await page.keyboard.type("A1");

	// Image upload via the hidden file input
	const png = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
		"base64",
	);
	await page.locator('input[type="file"][accept="image/*"]').setInputFiles({
		name: "pixel.png",
		mimeType: "image/png",
		buffer: png,
	});
	await expect(editor.locator("img.tiptap-image")).toBeVisible();
	const src = await editor.locator("img.tiptap-image").getAttribute("src");
	expect(src).toMatch(/^\/uploads\/.+\.png$/);

	// Settle the final debounced save before verifying the backend content
	await page.waitForTimeout(3500);
	const res = await request.get(`http://localhost:3001/api/entities/${id}`);
	const content = (await res.json()).content;
	expect(content).toContain('"type":"highlight"');
	expect(content).toContain('"type":"details"');
	expect(content).toContain('"type":"table"');
	expect(content).toContain('"type":"image"');

	if (src) {
		const fs = await import("fs");
		const path = await import("path");
		fs.unlink(
			path.join("backend", "uploads", path.basename(src)),
			() => {},
		);
	}

	await cleanupNote(request, id);
});

test("slash menu inserts a web link and an image by URL", async ({
	page,
	request,
}) => {
	const title = `UrlBlocks ${stamp}`;
	const id = await createNote(request, title);
	await page.goto(`/entity/${id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();

	// /link — empty selection inserts the URL as linked text
	await page.keyboard.type("/link");
	await page.keyboard.press("Enter");
	const linkInput = page.locator(".editor-url-input");
	await expect(linkInput).toBeVisible();
	await linkInput.fill("example.com");
	await linkInput.press("Enter");
	await expect(linkInput).toBeHidden();
	// Let the popup unmount and editor refocus before the next keystroke
	await page.waitForTimeout(150);
	await expect(editor.locator('a[href="https://example.com"]')).toBeVisible();

	// /image-url — embeds an image by URL without uploading
	await page.keyboard.press("Enter");
	await page.keyboard.type("/image-url");
	await page.keyboard.press("Enter");
	const urlInput = page.locator(".editor-url-input");
	await expect(urlInput).toBeVisible();
	await urlInput.fill("https://example.com/pic.png");
	await urlInput.press("Enter");
	await expect(urlInput).toBeHidden();
	await page.waitForTimeout(150);
	await expect(
		editor.locator('img[src="https://example.com/pic.png"]'),
	).toBeVisible();

	// Settle the debounced save, then confirm the backend content
	await page.waitForTimeout(3500);
	const res = await request.get(`http://localhost:3001/api/entities/${id}`);
	const content = (await res.json()).content;
	expect(content).toContain("https://example.com/pic.png");
	expect(content).toContain('"type":"image"');
	expect(content).toContain('"href":"https://example.com"');

	await cleanupNote(request, id);
});

test("nested pages show breadcrumb and sub-pages", async ({
	page,
	request,
}) => {
	const parentTitle = `Nest Parent ${stamp}`;
	const childTitle = `Nest Child ${stamp}`;
	const pRes = await request.post("http://localhost:3001/api/entities", {
		data: { type: "note", title: parentTitle },
	});
	const parentId = (await pRes.json()).id;
	const cRes = await request.post("http://localhost:3001/api/entities", {
		data: { type: "note", title: childTitle, parent_id: parentId },
	});
	const childId = (await cRes.json()).id;

	await page.goto(`/entity/${childId}`);
	const crumb = page.locator(".entity-breadcrumb");
	await expect(crumb).toBeVisible();
	await expect(
		crumb.locator(".crumb-link", { hasText: parentTitle }),
	).toBeVisible();

	// Navigate to the parent via the breadcrumb
	await crumb.locator(".crumb-link", { hasText: parentTitle }).click();
	await expect(page.locator(".entity-detail-title")).toHaveText(parentTitle);

	// Expand the parent in the sidebar tree to reveal its child
	const parentTreeNode = page.locator(".tree-node", { hasText: parentTitle });
	await parentTreeNode.locator(".tree-toggle").click();
	await expect(
		page.locator(".tree-row", { hasText: childTitle }),
	).toBeVisible();

	// Create a subpage from the More menu
	await page.locator(".detail-more-btn").click();
	await page.locator(".detail-more-item", { hasText: "New subpage" }).click();
	await expect(page.locator(".entity-detail-title")).toHaveText("Untitled");
	await expect(
		page.locator(".entity-breadcrumb .crumb-link", {
			hasText: parentTitle,
		}),
	).toBeVisible();

	// Cleanup: the parent, the child, and any newly created subpage
	const children = await (
		await request.get(
			`http://localhost:3001/api/entities/${parentId}/children`,
		)
	).json();
	for (const c of children) await cleanupNote(request, c.id);
	await cleanupNote(request, parentId);
});

test("notes list view, sorting, and property filters persist", async ({
	page,
	request,
}) => {
	const tag = `view${stamp}`;
	const tA = `View A ${stamp}`;
	const tB = `View B ${stamp}`;
	const resA = await request.post("http://localhost:3001/api/entities", {
		data: {
			type: "note",
			title: tA,
			tags: [tag],
			props: { Rank: "1", done: "true" },
		},
	});
	const idA = (await resA.json()).id;
	const resB = await request.post("http://localhost:3001/api/entities", {
		data: {
			type: "note",
			title: tB,
			tags: [tag],
			props: { Rank: "2", done: "false" },
		},
	});
	const idB = (await resB.json()).id;

	await page.goto("/notes");
	// Scope to just the two fixtures
	await page.locator(".filter-chip-tag", { hasText: `#${tag}` }).click();
	await expect(
		page.locator(".note-card-title", { hasText: tA }),
	).toBeVisible();

	// Switch to list view
	await page.locator(".view-toggle-btn", { hasText: "List" }).click();
	await expect(page.locator(".notes-list")).toBeVisible();
	await expect(page.locator(".note-list-row", { hasText: tB })).toBeVisible();

	// Sort by the Rank property, ascending
	await page.locator(".notes-sort-select").selectOption("prop:Rank");
	await page.locator(".notes-sort-dir").click(); // desc -> asc
	let titles = await page.locator(".note-list-title").allTextContents();
	expect(titles).toEqual([tA, tB]);

	// Checkbox filter: only "done: checked" (open Filters panel first — prop filters are now collapsed)
	await page.locator(".notes-filters-toggle").click();
	await page.locator(".prop-filter-select").selectOption("checked");
	await expect(page.locator(".note-list-row", { hasText: tA })).toBeVisible();
	await expect(page.locator(".note-list-row", { hasText: tB })).toHaveCount(
		0,
	);

	// View mode + sort persist across reload
	await page.reload();
	await expect(page.locator(".notes-list")).toBeVisible();
	await expect(page.locator(".notes-sort-select")).toHaveValue("prop:Rank");

	await cleanupNote(request, idA);
	await cleanupNote(request, idB);
});

test("backup and restore preserve uploaded images", async ({ request }) => {
	const before = await (
		await request.get("http://localhost:3001/api/export")
	).json();

	const png = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
		"base64",
	).toString("base64");
	const upRes = await request.post("http://localhost:3001/api/uploads", {
		data: { name: "bk.png", data: png },
	});
	const { url } = await upRes.json();
	const filename = url.split("/").pop();
	const entRes = await request.post("http://localhost:3001/api/entities", {
		data: {
			type: "note",
			title: `BkImg ${stamp}`,
			content: JSON.stringify({
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [{ type: "image", attrs: { src: url } }],
					},
				],
			}),
		},
	});
	const id = (await entRes.json()).id;

	const bk = await (
		await request.post("http://localhost:3001/api/backups")
	).json();

	const fs = await import("fs");
	const path = await import("path");
	const filePath = path.join("backend", "uploads", filename);
	fs.unlinkSync(filePath);
	expect(fs.existsSync(filePath)).toBe(false);

	const restore = await (
		await request.post("http://localhost:3001/api/backups/restore", {
			data: { file: bk.file },
		})
	).json();
	// Restore rewrites every embedded upload (clearUploads + re-materialize),
	// so the count reflects the whole workspace — assert our file round-trips
	expect(restore.restoredFiles).toBeGreaterThanOrEqual(1);
	expect(fs.existsSync(filePath)).toBe(true);

	const note = await (
		await request.get(`http://localhost:3001/api/entities/${id}`)
	).json();
	expect(note.content).toContain(filename);

	// Cleanup: restore the pre-test state and drop the backup file
	await request.post("http://localhost:3001/api/export", { data: before });
	const backupPath = path.join("backend", "backups", bk.file);
	if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
});

test("sidebar shows page tree and favorites", async ({ page, request }) => {
	const parentTitle = `Tree Parent ${stamp}`;
	const childTitle = `Tree Child ${stamp}`;
	const p = await (
		await request.post("http://localhost:3001/api/entities", {
			data: { type: "note", title: parentTitle },
		})
	).json();
	const c = await (
		await request.post("http://localhost:3001/api/entities", {
			data: { type: "note", title: childTitle, parent_id: p.id },
		})
	).json();
	await request.put(`http://localhost:3001/api/entities/${p.id}`, {
		data: { favorited: 1 },
	});

	await page.goto("/");

	// Pages tree: parent is a top-level node; child appears after expanding
	const parentRow = page.locator(".tree-row", { hasText: parentTitle });
	await expect(parentRow).toBeVisible();
	await expect(
		page.locator(".tree-row", { hasText: childTitle }),
	).toHaveCount(0);
	await parentRow.locator(".tree-toggle").click();
	await expect(
		page.locator(".tree-row", { hasText: childTitle }),
	).toBeVisible();

	// Favorites section shows the starred page
	await expect(
		page
			.locator(".sidebar-section", { hasText: "Favorites" })
			.locator(".category-item", { hasText: parentTitle }),
	).toBeVisible();

	// Star is lit on the entity page; toggling it off un-favorites
	await page.goto(`/entity/${p.id}`);
	await expect(page.locator(".detail-star .star-on")).toBeVisible();
	await page.locator(".detail-star").click();
	await expect
		.poll(async () => {
			const r = await request.get(
				`http://localhost:3001/api/entities/${p.id}`,
			);
			return (await r.json()).favorited;
		})
		.toBe(0);

	await cleanupNote(request, c.id);
	await cleanupNote(request, p.id);
});

test("changelog route renders", async ({ page }) => {
	await page.goto("/");
	// The sidebar button navigates to the changelog
	await page.locator('.sidebar-help-btn[title="Changelog"]').click();
	await expect(
		page.locator(".page-title", { hasText: "Changelog" }),
	).toBeVisible();
	await expect(page.locator(".changelog-release").first()).toBeVisible();
	await expect(
		page.locator(".changelog-title", { hasText: "Reliability" }),
	).toBeVisible();
});

test("star on a note card favorites it without opening the note", async ({
	page,
	request,
}) => {
	const title = `FavCard ${stamp}`;
	const id = await createNote(request, title);
	await page.goto("/notes");

	const card = page.locator(".note-card", { hasText: title });
	await expect(card).toBeVisible();
	await expect(card.locator(".note-star")).not.toHaveClass(/on/);

	await card.locator(".note-star").click();
	await expect
		.poll(async () => {
			const r = await request.get(
				`http://localhost:3001/api/entities/${id}`,
			);
			return (await r.json()).favorited;
		})
		.toBe(1);

	// Star reflects the saved state after the entity-changed refetch
	await expect(card.locator(".note-star")).toHaveClass(/on/);

	// The card click (not the star) still opens the note
	await card.locator(".note-card-title").click();
	await expect(page.locator(".entity-detail-title")).toHaveText(title);

	await cleanupNote(request, id);
});

test("toolbar labels and table row/column controls", async ({
	page,
	request,
}) => {
	const id = await createNote(request, `TableCtrl ${stamp}`);
	await page.goto(`/entity/${id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();

	// The entity toolbar owns save status; the editor footer stays clear.
	await expect(page.locator(".entity-detail-topbar")).toBeVisible();

	// Insert a table via the slash menu
	await page.keyboard.type("/table");
	await page.keyboard.press("Enter");
	const table = editor.locator("table");
	await expect(table).toBeVisible();
	await expect(page.locator(".table-controls")).toBeVisible();

	const headerCols = () => page.locator("table th").count();
	const rows = () => page.locator("table tr").count();
	expect(await headerCols()).toBe(3);
	expect(await rows()).toBe(3);

	// Add a column, add a row, then remove a column
	await page.locator(".table-ctl", { hasText: "Column" }).first().click();
	await expect.poll(headerCols).toBe(4);
	await page.locator(".table-ctl", { hasText: "Row" }).first().click();
	await expect.poll(rows).toBe(4);
	await page.locator(".table-ctl", { hasText: "Column" }).nth(1).click();
	await expect.poll(headerCols).toBe(3);

	// Delete the whole table
	await page.locator(".table-ctl-danger").click();
	await expect(page.locator(".table-controls")).toHaveCount(0);
	await expect(editor.locator("table")).toHaveCount(0);

	await cleanupNote(request, id);
});

test("clicking a web link opens a popup to open / remove it", async ({
	page,
	request,
}) => {
	const id = await createNote(request, `LinkClick ${stamp}`);
	await page.goto(`/entity/${id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();

	// Insert a link via the slash menu
	await page.keyboard.type("/link");
	await page.keyboard.press("Enter");
	const input = page.locator(".editor-url-input");
	await expect(input).toBeVisible();
	// The popup must appear next to the cursor, not at the top-left of the page
	const box = await page.locator(".editor-url-popup").boundingBox();
	expect(box.x).toBeGreaterThan(50);
	expect(box.y).toBeGreaterThan(50);
	await input.fill("https://example.com");
	await input.press("Enter");
	await expect(input).toBeHidden();
	await page.waitForTimeout(150);

	const link = editor.locator('a[href="https://example.com"]');
	await expect(link).toBeVisible();

	// Clicking the link shows the popup with Open + Remove (instead of editing)
	await link.click();
	await expect(page.locator(".editor-url-popup")).toBeVisible();
	await expect(
		page.locator(".editor-url-action", { hasText: "Open" }),
	).toBeVisible();
	await expect(
		page.locator(".editor-url-action.danger", { hasText: "Remove" }),
	).toBeVisible();

	// "Open" opens the URL in a new tab
	const [newPage] = await Promise.all([
		page.waitForEvent("popup"),
		page.locator(".editor-url-action", { hasText: "Open" }).click(),
	]);
	expect(newPage.url()).toBe("https://example.com/");
	await newPage.close();

	// Shift+click opens the link directly (no popup UI)
	const [shiftPage] = await Promise.all([
		page.waitForEvent("popup"),
		link.click({ modifiers: ["Shift"] }),
	]);
	expect(shiftPage.url()).toBe("https://example.com/");
	await shiftPage.close();
	await expect(page.locator(".editor-url-popup")).toHaveCount(0);

	// Remove the link (text stays, but no longer a link)
	await link.click();
	await page.locator(".editor-url-action", { hasText: "Remove" }).click();
	await expect(link).toHaveCount(0);
	await expect(
		editor.locator("p", { hasText: "https://example.com" }),
	).toBeVisible();

	await cleanupNote(request, id);
});

test("deleting a sub-page redirects to its parent", async ({
	page,
	request,
}) => {
	const parentTitle = `DelParent ${stamp}`;
	const childTitle = `DelChild ${stamp}`;
	const p = await (
		await request.post("http://localhost:3001/api/entities", {
			data: { type: "note", title: parentTitle },
		})
	).json();
	const c = await (
		await request.post("http://localhost:3001/api/entities", {
			data: { type: "note", title: childTitle, parent_id: p.id },
		})
	).json();

	await page.goto(`/entity/${c.id}`);
	await expect(page.locator(".entity-detail-title")).toHaveText(childTitle);

	// Delete the sub-page and confirm we land on the parent (not the dashboard)
	await page.locator(".detail-delete").click();
	await page.locator(".confirm-modal .btn-danger").click();
	await expect(page.locator(".entity-detail-title")).toHaveText(parentTitle);

	// The child is now in trash
	const trashed = await (
		await request.get("http://localhost:3001/api/entities?trashed=1")
	).json();
	expect(trashed.some((e) => e.id === c.id)).toBe(true);

	// Soft-deleted children survive a permanent parent delete — purge explicitly
	await cleanupNote(request, p.id);
	await cleanupNote(request, c.id);
});

test("typing after a link stays outside the link", async ({
	page,
	request,
}) => {
	const id = await createNote(request, `LinkType ${stamp}`);
	await page.goto(`/entity/${id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();

	await page.keyboard.type("/link");
	await page.keyboard.press("Enter");
	const input = page.locator(".editor-url-input");
	await expect(input).toBeVisible();
	await input.fill("https://example.com");
	await input.press("Enter");
	await expect(input).toBeHidden();
	await page.waitForTimeout(150);

	// The cursor is parked just after the link — typing must NOT extend the link
	await page.keyboard.type(" tail");
	await page.waitForTimeout(3500);
	const res = await request.get(`http://localhost:3001/api/entities/${id}`);
	const content = JSON.parse((await res.json()).content);
	const texts = [];
	(function walk(node) {
		if (node.text !== undefined) texts.push(node);
		if (node.content) node.content.forEach(walk);
	})(content);
	const tail = texts.find((t) => t.text.includes(" tail"));
	const urlNode = texts.find((t) => t.text === "https://example.com");
	expect(tail).toBeTruthy();
	expect(tail.marks).toBeFalsy(); // tail text is NOT linked
	expect(urlNode?.marks?.[0]?.type).toBe("link");

	await cleanupNote(request, id);
});

test("typing after clicking a link and closing its popup goes outside the link", async ({
	page,
	request,
}) => {
	const id = await createNote(request, `LinkClickType ${stamp}`);
	await page.goto(`/entity/${id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();

	await page.keyboard.type("/link");
	await page.keyboard.press("Enter");
	const input = page.locator(".editor-url-input");
	await expect(input).toBeVisible();
	await input.fill("https://example.com");
	await input.press("Enter");
	await expect(input).toBeHidden();
	await page.waitForTimeout(150);

	// Click the link -> popup opens, then close it
	await editor.locator('a[href="https://example.com"]').click();
	await expect(page.locator(".editor-url-popup")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.locator(".editor-url-popup")).toHaveCount(0);

	// Typing must go AFTER the link, unlinked, in the SAME paragraph
	await page.keyboard.type(" tail");
	await page.waitForTimeout(3500);
	const res = await request.get(`http://localhost:3001/api/entities/${id}`);
	const content = JSON.parse((await res.json()).content);
	const para = content.content.find((n) => n.type === "paragraph");
	const tail = para.content.find((t) => t.text.includes(" tail"));
	expect(tail).toBeTruthy();
	expect(tail.marks).toBeFalsy(); // tail text is NOT linked
	expect(para.content.some((t) => t.text === "https://example.com")).toBe(
		true,
	);

	await cleanupNote(request, id);
});

test("mentions insert a page chip and create a backlink", async ({
	page,
	request,
}) => {
	const targetTitle = `MentionTarget ${stamp}`;
	const target = await (
		await request.post("http://localhost:3001/api/entities", {
			data: { type: "note", title: targetTitle },
		})
	).json();
	const sourceTitle = `MentionSource ${stamp}`;
	const source = await (
		await request.post("http://localhost:3001/api/entities", {
			data: { type: "note", title: sourceTitle },
		})
	).json();

	await page.goto(`/entity/${source.id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();

	// "@" opens the mention popup inline; type a query and pick the target
	await page.keyboard.type("@MentionTarget");
	await expect(page.locator(".entity-link-popup")).toBeVisible();
	const item = page.locator(".entity-link-item", { hasText: targetTitle });
	await expect(item).toBeVisible();
	await page.keyboard.press("Enter");

	// The mention text is replaced by a chip
	await expect(editor.locator("[data-entity-chip]")).toBeVisible();
	await expect(
		editor.locator("p", { hasText: "@MentionTarget" }),
	).toHaveCount(0);

	// The chip's trailing space lets typing continue normally
	await page.keyboard.type(" tail");
	await page.waitForTimeout(3500);

	// A backlink was created: the target shows this note under "Linked from"
	await expect
		.poll(async () => {
			const r = await request.get(
				`http://localhost:3001/api/entities/${target.id}`,
			);
			const data = await r.json();
			return data.backlinks.some((b) => b.id === source.id);
		})
		.toBe(true);

	await cleanupNote(request, source.id);
	await cleanupNote(request, target.id);
});

test("[[ opens the mention popup", async ({ page, request }) => {
	const title = `DoubleBracket ${stamp}`;
	const t = await (
		await request.post("http://localhost:3001/api/entities", {
			data: { type: "note", title },
		})
	).json();
	const src = await (
		await request.post("http://localhost:3001/api/entities", {
			data: { type: "note", title: `BracketSource ${stamp}` },
		})
	).json();

	await page.goto(`/entity/${src.id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();
	await page.keyboard.type("[[DoubleBracket");
	await expect(page.locator(".entity-link-popup")).toBeVisible();
	await expect(
		page.locator(".entity-link-item", { hasText: title }),
	).toBeVisible();
	await page.keyboard.press("Enter");
	await expect(editor.locator("[data-entity-chip]")).toBeVisible();

	await cleanupNote(request, src.id);
	await cleanupNote(request, t.id);
});

test("icons and covers render on the page and cards", async ({
	page,
	request,
}) => {
	const id = await createNote(request, `IconNote ${stamp}`);
	await request.put(`http://localhost:3001/api/entities/${id}`, {
		data: { icon: "📝", cover: "/uploads/icon-test.png" },
	});

	// On the notes grid card (visit /notes first — the tab system syncs to it)
	await page.goto("/notes");
	const card = page.locator(".note-card", { hasText: `IconNote ${stamp}` });
	await expect(card.locator(".note-card-icon")).toHaveText("📝");
	await expect(card.locator(".note-card-cover")).toBeVisible();

	// On the entity page (open via the card, like a user would)
	await card.locator(".note-card-title").click({ force: true });
	await expect(page.locator(".entity-detail-icon")).toHaveText("📝");
	await expect(page.locator(".entity-cover")).toBeVisible();

	await cleanupNote(request, id);
});

test("gallery view renders note cards", async ({ page, request }) => {
	const id = await createNote(request, `GalleryNote ${stamp}`);
	await page.goto("/notes");
	await page.locator(".view-toggle-btn", { hasText: "Gallery" }).click();
	await expect(page.locator(".notes-gallery")).toBeVisible();
	await expect(page.locator(".gallery-card").first()).toBeVisible();
	await cleanupNote(request, id);
});

test("inline database block embeds a notes table", async ({
	page,
	request,
}) => {
	const id = await createNote(request, `DbBlock ${stamp}`);
	await page.goto(`/entity/${id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();
	await page.keyboard.type("/database");
	await page.keyboard.press("Enter");
	await expect(editor.locator(".database-block")).toBeVisible();
	await expect(
		editor.locator(".database-table tbody tr").first(),
	).toBeVisible();
	await expect(page.locator(".database-block-title")).toContainText("note");
	await cleanupNote(request, id);
});

test("conflict detection returns 409 when updated_at mismatches", async ({
	request,
}) => {
	const id = await createNote(request, `ConflictNote ${stamp}`);
	const res = await request.put(`http://localhost:3001/api/entities/${id}`, {
		data: { title: "changed", ifUpdatedAt: "1970-01-01T00:00:00.000Z" },
	});
	expect(res.status()).toBe(409);
	await cleanupNote(request, id);
});

test("search supports operators and full-text queries", async ({ request }) => {
	const id = await createNote(request, `FtsSearchable ${stamp}`);
	await request.put(`http://localhost:3001/api/entities/${id}`, {
		data: {
			content: JSON.stringify({
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [
							{ type: "text", text: "zebra stripes are unique" },
						],
					},
				],
			}),
		},
	});
	// full-text match against content
	const byWord = await (
		await request.get("http://localhost:3001/api/entities?q=zebra")
	).json();
	expect(byWord.some((e) => e.id === id)).toBe(true);
	// operator
	const byType = await (
		await request.get("http://localhost:3001/api/entities?q=type:note")
	).json();
	expect(byType.every((e) => e.type === "note")).toBe(true);
	await cleanupNote(request, id);
});

test("templates: create from template copies content", async ({ request }) => {
	const tpl = await (
		await request.get("http://localhost:3001/api/templates")
	).json();
	expect(tpl.length).toBeGreaterThan(0);
	const e = await (
		await request.post("http://localhost:3001/api/entities", {
			data: { type: "note", template_id: tpl[0].id },
		})
	).json();
	expect(e.content).toContain('"type":"doc"');
	await cleanupNote(request, e.id);
});

test("duplicate page copies content and props", async ({ request }) => {
	const res = await request.post("http://localhost:3001/api/entities", {
		data: {
			type: "note",
			title: `DupMe ${stamp}`,
			content: JSON.stringify({
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [{ type: "text", text: "original body" }],
					},
				],
			}),
			props: { Rank: "1" },
		},
	});
	const id = (await res.json()).id;
	const dup = await (
		await request.post(`http://localhost:3001/api/entities/${id}/duplicate`)
	).json();
	expect(dup.title).toContain("(copy)");
	expect(dup.content).toContain("original body");
	expect(dup.props?.Rank).toBe("1");
	await cleanupNote(request, id);
	await cleanupNote(request, dup.id);
});

test("markdown export returns frontmatter and body", async ({ request }) => {
	const res = await request.post("http://localhost:3001/api/entities", {
		data: {
			type: "note",
			title: `MdExport ${stamp}`,
			content: JSON.stringify({
				type: "doc",
				content: [
					{
						type: "heading",
						attrs: { level: 1 },
						content: [{ type: "text", text: "Big Header" }],
					},
				],
			}),
		},
	});
	const id = (await res.json()).id;
	const md = await (
		await request.get(`http://localhost:3001/api/export/markdown/${id}`)
	).text();
	expect(md).toContain(`title: "MdExport ${stamp}"`);
	expect(md).toContain("# Big Header");
	await cleanupNote(request, id);
});

test("/page creates a sub-page and embeds it as a clickable block", async ({
	page,
	request,
}) => {
	const parentId = await createNote(request, `EmbedParent ${stamp}`);
	await page.goto(`/entity/${parentId}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();

	// /page -> picker -> create a new note from the query
	await page.keyboard.type("/page");
	await page.keyboard.press("Enter");
	await expect(page.locator(".entity-link-popup")).toBeVisible();
	await page.keyboard.type("Embedded Child");
	await expect(
		page.locator(".entity-link-create", { hasText: "Embedded Child" }),
	).toBeVisible();
	await page.keyboard.press("Enter");

	// The embedded block appears
	const block = editor.locator("[data-embedded-page]");
	await expect(block).toBeVisible();
	await expect(
		page.locator(".embedded-page-title", { hasText: "Embedded Child" }),
	).toBeVisible();

	// It's a real child of the parent
	const children = await (
		await request.get(
			`http://localhost:3001/api/entities/${parentId}/children`,
		)
	).json();
	expect(children.some((c) => c.title === "Embedded Child")).toBe(true);

	// Clicking the block opens the page
	await block.click();
	await expect(page.locator(".entity-detail-title")).toHaveText(
		"Embedded Child",
	);

	await cleanupNote(request, parentId);
});

test("/page embeds an existing note and creates a backlink", async ({
	page,
	request,
}) => {
	const target = await (
		await request.post("http://localhost:3001/api/entities", {
			data: { type: "note", title: `EmbedTarget ${stamp}` },
		})
	).json();
	const sourceId = await createNote(request, `EmbedSource ${stamp}`);

	await page.goto(`/entity/${sourceId}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();
	await page.keyboard.type("/page");
	await page.keyboard.press("Enter");
	await expect(page.locator(".entity-link-popup")).toBeVisible();
	await page.keyboard.type(`EmbedTarget ${stamp}`);
	const item = page.locator(".entity-link-item:not(.entity-link-create)", {
		hasText: `EmbedTarget ${stamp}`,
	});
	await expect(item).toBeVisible();
	await item.click();

	await expect(editor.locator("[data-embedded-page]")).toBeVisible();

	// Backlink on the target
	await expect
		.poll(async () => {
			const r = await request.get(
				`http://localhost:3001/api/entities/${target.id}`,
			);
			return (await r.json()).backlinks.some((b) => b.id === sourceId);
		})
		.toBe(true);

	await cleanupNote(request, sourceId);
	await cleanupNote(request, target.id);
});

test("/cloze expands into one card per blank and syncs", async ({
	page,
	request,
}) => {
	const id = await createNote(request, `Cloze ${stamp}`);
	await page.goto(`/entity/${id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();
	await page.keyboard.type("/cloze");
	await page.keyboard.press("Enter");
	const input = page.locator('input[placeholder*="Passage with blanks"]');
	await expect(input).toBeVisible();
	await input.fill(
		"The {{c1::mitochondria}} is the {{c2::powerhouse}} of the cell",
	);
	await expect(page.locator(".cloze-preview")).toContainText("2 cards");

	// Debounced save (1.5s capture + 1.5s flush) + card sync
	await page.waitForTimeout(3500);
	const due = await (
		await request.get("http://localhost:3001/api/cards/due")
	).json();
	const mine = due.filter((c) => c.entity_id === id);
	expect(mine).toHaveLength(2);
	expect(mine.map((c) => c.front).sort()).toEqual([
		"The [...] is the powerhouse of the cell",
		"The mitochondria is the [...] of the cell",
	]);
	for (const c of mine)
		expect(c.back).toBe("The mitochondria is the powerhouse of the cell");

	await cleanupNote(request, id);
});

test("cards export returns Anki-importable TSV", async ({ request }) => {
	const id = await createNote(request, `AnkiExport ${stamp}`);
	await request.post("http://localhost:3001/api/cards/sync", {
		data: { entity_id: id, cards: [{ front: "Q anki", back: "A anki" }] },
	});
	const res = await request.get("http://localhost:3001/api/cards/export");
	expect(res.ok()).toBe(true);
	expect(res.headers()["content-disposition"]).toContain(".txt");
	const text = await res.text();
	expect(text).toContain("Q anki\tA anki");
	await cleanupNote(request, id);
});

test("countdown widget shows upcoming date properties", async ({
	page,
	request,
}) => {
	const res = await request.post("http://localhost:3001/api/entities", {
		data: { type: "event", title: `ExamCountdown ${stamp}` },
	});
	const id = (await res.json()).id;
	await request.put(`http://localhost:3001/api/entities/${id}`, {
		data: { props: { Exam: "2027-01-15" } },
	});
	await page.goto("/");
	await expect(page.locator(".countdown-badge").first()).toHaveText(
		/in \d+d|Today|Tomorrow/,
	);
	await expect(
		page.locator(".countdown-item", { hasText: `ExamCountdown ${stamp}` }),
	).toBeVisible();
	await cleanupNote(request, id);
});

test("dashboard customize hides a section and survives reload", async ({
	page,
}) => {
	await page.goto("/");
	await page.locator(".dash-customize-btn").click();
	const firstRow = page.locator(".dash-customize-row").first();
	await firstRow.locator(".dash-customize-eye").click();
	await expect(page.locator(".dash-customize-row.off")).toHaveCount(1);
	await page.reload();
	await page.locator(".dash-customize-btn").click();
	await expect(page.locator(".dash-customize-row.off")).toHaveCount(1);
});

test("Alt+; opens command mode and :notes navigates", async ({ page }) => {
	await page.goto("/");
	await page.keyboard.press("Alt+;");
	await expect(page.locator(".command-palette-input")).toBeVisible();
	await expect(page.locator(".command-palette-input")).toBeFocused();
	await expect(page.locator(".command-palette-input")).toHaveValue(":");
	await expect(page.locator(".command-palette-prompt")).toBeVisible();
	await page.keyboard.type("notes");
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/\/notes/);
});

test("leading ':' inside the palette switches to command mode", async ({
	page,
}) => {
	await page.goto("/");
	await page.keyboard.press("Alt+k");
	await expect(page.locator(".command-palette-input")).toBeVisible();
	await expect(page.locator(".command-palette-input")).toBeFocused();
	await page.keyboard.type(":graph");
	await expect(page.locator(".command-palette-prompt")).toBeVisible();
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/\/graph/);
});

test(":new note creates and opens a note", async ({ page, request }) => {
	const title = `ExCreated ${stamp}`;
	await page.goto("/");
	await page.keyboard.press("Alt+;");
	await expect(page.locator(".command-palette-input")).toBeFocused();
	await expect(page.locator(".command-palette-input")).toHaveValue(":");
	await page.keyboard.type(`new note ${title}`);
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/\/entity\//, { timeout: 10000 });
	await expect(page.locator(".entity-detail-title")).toHaveText(title, {
		timeout: 10000,
	});
	// cleanup
	const ents = await (
		await request.get("http://localhost:3001/api/entities")
	).json();
	const created = ents.find((e) => e.title === title);
	if (created) await cleanupNote(request, created.id);
});

test(":e opens an existing note", async ({ page, request }) => {
	const title = `ExOpen ${stamp}`;
	const id = await createNote(request, title);
	await page.goto("/");
	await page.keyboard.press("Alt+;");
	await expect(page.locator(".command-palette-input")).toBeFocused();
	await expect(page.locator(".command-palette-input")).toHaveValue(":");
	await page.keyboard.type(`e ${title}`);
	// Wait for the entity candidate (fetch race safety)
	await expect(
		page.locator(".command-palette-item", { hasText: title }),
	).toBeVisible({ timeout: 10000 });
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(new RegExp(`/entity/${id}$`));
	await cleanupNote(request, id);
});

test(":w force-saves pending editor content", async ({ page, request }) => {
	const title = `ExSave ${stamp}`;
	const id = await createNote(request, title);
	await page.goto(`/entity/${id}`);
	const editor = page.locator(".ProseMirror");
	await editor.click();
	const body = await page
		.locator(".ProseMirror p")
		.first()
		.textContent()
		.catch(() => "");
	if (body) {
		await page.keyboard.press("Control+a");
		await page.keyboard.press("Backspace");
	}
	await page.keyboard.type("saved by twin colon");
	// :w — flush before the 1.5s+1.5s debounce would fire
	await page.keyboard.press("Alt+;");
	await expect(page.locator(".command-palette-input")).toBeFocused();
	await expect(page.locator(".command-palette-input")).toHaveValue(":");
	await page.keyboard.type("w");
	await page.keyboard.press("Enter");
	await expect
		.poll(async () => {
			const r = await request.get(
				`http://localhost:3001/api/entities/${id}`,
			);
			return (
				JSON.parse((await r.json()).content).content?.[0]?.content?.[0]
					?.text || ""
			);
		})
		.toContain("saved by twin colon");
	await cleanupNote(request, id);
});

test("typing ':' lists the full command set", async ({ page }) => {
	await page.goto("/");
	await page.keyboard.press("Alt+;");
	await expect(page.locator(".command-palette-input")).toBeFocused();
	await expect(page.locator(".command-palette-input")).toHaveValue(":");
	await expect(
		page.locator(".command-palette-item", { hasText: ":notes" }),
	).toBeVisible();
	await expect(
		page.locator(".command-palette-item", { hasText: ":graph" }),
	).toBeVisible();
	await expect(
		page.locator(".command-palette-item", { hasText: ":view" }),
	).toBeVisible();
	await expect(
		page.locator(".command-palette-item", { hasText: ":sync" }),
	).toBeVisible();
	await page.keyboard.press("Escape");
});

test(":tag filters Notes by tag", async ({ page, request }) => {
	const tA = `TagBio ${stamp}`;
	const tB = `NoTag ${stamp}`;
	const resA = await request.post("http://localhost:3001/api/entities", {
		data: { type: "note", title: tA, tags: ["biology"] },
	});
	const idA = (await resA.json()).id;
	const idB = await createNote(request, tB);
	await page.goto("/");
	await page.keyboard.press("Alt+;");
	await expect(page.locator(".command-palette-input")).toBeFocused();
	await expect(page.locator(".command-palette-input")).toHaveValue(":");
	await page.keyboard.type("tag biology");
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/\/notes/);
	await expect(page.locator(".note-card", { hasText: tA })).toBeVisible();
	await expect(page.locator(".note-card", { hasText: tB })).toHaveCount(0);
	await cleanupNote(request, idA);
	await cleanupNote(request, idB);
});

test(":view applies a saved smart view", async ({ page, request }) => {
	const vname = `ExView ${stamp}`;
	const vid = (
		await (
			await request.post("http://localhost:3001/api/views", {
				data: {
					name: vname,
					query: { search: "mitochondria", mode: "grid" },
				},
			})
		).json()
	).id;
	await page.goto("/");
	await page.keyboard.press("Alt+;");
	await expect(page.locator(".command-palette-input")).toBeFocused();
	await expect(page.locator(".command-palette-input")).toHaveValue(":");
	await page.keyboard.type(`view ${vname}`);
	const item = page.locator(".command-palette-item", { hasText: vname });
	await expect(item).toBeVisible({ timeout: 10000 });
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/\/notes/);
	await expect(page.locator(".notes-primary-search input")).toHaveValue(
		"mitochondria",
	);
	await request.delete(`http://localhost:3001/api/views/${vid}`);
});

test(":e shows a live preview of the highlighted match", async ({
	page,
	request,
}) => {
	const title = `PreviewNote ${stamp}`;
	const id = await createNote(request, title);
	await request.put(`http://localhost:3001/api/entities/${id}`, {
		data: {
			content: JSON.stringify({
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "mitochondria is the powerhouse",
							},
						],
					},
				],
			}),
		},
	});
	await page.goto("/");
	await page.keyboard.press("Alt+;");
	await expect(page.locator(".command-palette-input")).toBeFocused();
	await expect(page.locator(".command-palette-input")).toHaveValue(":");
	await page.keyboard.type(`e ${title}`);
	const item = page.locator(".command-palette-item", { hasText: title });
	await expect(item).toBeVisible({ timeout: 10000 });
	// Live preview pane shows the highlighted match with an excerpt.
	await expect(page.locator(".command-palette-preview")).toBeVisible();
	await expect(page.locator(".cp-preview-title")).toHaveText(title);
	await expect(page.locator(".cp-preview-excerpt")).toContainText(
		"mitochondria",
	);
	await page.keyboard.press("Escape");
	await cleanupNote(request, id);
});

test(":tag completes existing tags with a preview", async ({
	page,
	request,
}) => {
	const t1 = `TagOne ${stamp}`;
	await request.post("http://localhost:3001/api/entities", {
		data: { type: "note", title: t1, tags: ["examprep"] },
	});
	await request.post("http://localhost:3001/api/entities", {
		data: { type: "note", title: `TagTwo ${stamp}`, tags: ["examprep"] },
	});
	await page.goto("/");
	await page.keyboard.press("Alt+;");
	await expect(page.locator(".command-palette-input")).toBeFocused();
	await expect(page.locator(".command-palette-input")).toHaveValue(":");
	await page.keyboard.type("tag ex");
	await expect(
		page.locator(".command-palette-item", { hasText: "#examprep" }),
	).toBeVisible();
	await expect(
		page.locator(".cp-preview-title", { hasText: "examprep" }),
	).toBeVisible();
	await expect(page.locator(".cp-preview-count")).toHaveText("2 notes");
	// (cleanup)
	const ents = await (
		await request.get("http://localhost:3001/api/entities")
	).json();
	const mine = ents.filter(
		(e) => e.title === t1 || e.title === `TagTwo ${stamp}`,
	);
	for (const e of mine) await cleanupNote(request, e.id);
});

test(":search suggests content matches with preview and applies", async ({
	page,
	request,
}) => {
	const title = `GeoNote ${stamp}`;
	const id = await createNote(request, title);
	await request.put(`http://localhost:3001/api/entities/${id}`, {
		data: {
			content: JSON.stringify({
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [
							{ type: "text", text: "geothermal core lesson" },
						],
					},
				],
			}),
		},
	});
	await page.goto("/");
	await page.keyboard.press("Alt+;");
	await expect(page.locator(".command-palette-input")).toBeFocused();
	await expect(page.locator(".command-palette-input")).toHaveValue(":");
	await page.keyboard.type("search geothermal");
	const item = page.locator(".command-palette-item", { hasText: title });
	await expect(item).toBeVisible({ timeout: 10000 });
	// preview shows the matching excerpt
	await expect(
		page.locator(".cp-preview-excerpt", { hasText: "geothermal" }),
	).toBeVisible();
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/\/notes/);
	await expect(page.locator(".notes-primary-search input")).toHaveValue(
		"geothermal",
	);
	await cleanupNote(request, id);
});

test("daily page splits notes + timeline and persists entries", async ({
	page,
	request,
}) => {
	// NOTE: this test uses a fixed sandbox date (2099-06-15), never today:
	// an earlier version resolved today's real daily note and wiped its
	// timeline, destroying the user's actual plan on every suite run.
	const sandbox = "2099-06-15";

	// Resolve the sandbox daily entity id (find-or-create) and wipe its
	// timeline so the test is idempotent across runs.
	const daily = await (
		await request.get(`http://localhost:3001/api/daily/${sandbox}`)
	).json();
	const existing = await (
		await request.get(
			`http://localhost:3001/api/entities/${daily.id}/timeline`,
		)
	).json();
	for (const r of existing) {
		await request.delete(
			`http://localhost:3001/api/entities/${daily.id}/timeline/${r.id}`,
		);
	}

	await page.goto(`/daily?date=${sandbox}`);
	await expect(page.locator(".daily-date-head")).toHaveText(sandbox);
	await expect(page.locator(".daily-split-left .ProseMirror")).toBeVisible();
	await expect(page.locator(".timeline-panel")).toBeVisible();

	// Flip the halves — editor (in .daily-split-left) moves to the right column
	await page.locator(".daily-flip-btn").click();
	await expect(page.locator(".daily-split")).toHaveClass(/flipped/);
	const editorBox = await page.locator(".daily-split-left").boundingBox();
	const planBox = await page.locator(".daily-split-right").boundingBox();
	expect(editorBox.x).toBeGreaterThan(planBox.x);
	await page.locator(".daily-flip-btn").click();

	// Type into the plan column — saved rows render text in a read-view div
	// (click to edit), while the open draft row keeps a real input
	const rowByText = (t) =>
		page.locator(".timeline-entry", {
			has: page.locator(".timeline-text-view", { hasText: t }),
		});

	// Click the wall to drop entries at specific times
	await page
		.locator(".timeline-track")
		.click({ position: { x: 80, y: 120 } });
	await expect(page.locator(".timeline-entry.new-row")).toBeVisible();
	await page.locator(".timeline-entry.new-row .timeline-time").fill("09:30");
	await page
		.locator(".timeline-entry.new-row .timeline-text")
		.fill("block review");
	await page.keyboard.press("Enter");
	await expect(rowByText("block review")).toBeVisible();

	await page
		.locator(".timeline-track")
		.click({ position: { x: 80, y: 400 } });
	await expect(page.locator(".timeline-entry.new-row")).toBeVisible();
	await page.locator(".timeline-entry.new-row .timeline-time").fill("13:00");
	await page
		.locator(".timeline-entry.new-row .timeline-text")
		.fill("flashcards");
	await page.keyboard.press("Enter");
	await expect(rowByText("flashcards")).toBeVisible();

	// Click on the right side to add an ordered entry between times.
	// Timed rows span the full track width, so aim at an empty evening slot
	// (a click landing on an existing row intentionally opens no draft).
	await page
		.locator(".timeline-track")
		.click({ position: { x: 300, y: 450 } });
	await expect(page.locator(".timeline-entry.new-row.ordered")).toBeVisible();
	await page
		.locator(".timeline-entry.new-row .timeline-text")
		.fill("ordered mid");
	await page.keyboard.press("Enter");
	await expect(rowByText("ordered mid")).toBeVisible();
	await expect(
		page.locator(".timeline-entry.ordered", {
			has: page.locator(".timeline-text-view", {
				hasText: "ordered mid",
			}),
		}),
	).toBeVisible();

	// Mark one done via the plan checkbox → stays in place, struck, persisted
	await rowByText("block review")
		.locator(".timeline-check")
		.click({ force: true });
	await expect(
		page.locator(".timeline-entry.done", {
			has: page.locator(".timeline-text-view", {
				hasText: "block review",
			}),
		}),
	).toBeVisible();
	await expect(rowByText("block review")).toBeVisible();

	// Persisted via the API
	const rows = await (
		await request.get(
			`http://localhost:3001/api/entities/${daily.id}/timeline`,
		)
	).json();
	expect(rows.some((r) => r.text === "block review" && r.done)).toBe(true);

	// Delete one via the rail ×
	const first = rowByText("block review");
	await first.hover();
	await first.locator(".timeline-entry-del").click();
	await expect(rowByText("block review")).toHaveCount(0);

	// Survives reload
	await page.reload();
	await expect(rowByText("flashcards")).toBeVisible();

	// Cleanup: remove all sandbox timeline rows, then remove the sandbox
	// daily note itself (unconditional — it exists only for this test).
	const rows2 = await (
		await request.get(
			`http://localhost:3001/api/entities/${daily.id}/timeline`,
		)
	).json();
	for (const r of rows2) {
		await request.delete(
			`http://localhost:3001/api/entities/${daily.id}/timeline/${r.id}`,
		);
	}
	await cleanupNote(request, daily.id);
});

test("timeline long text wraps with a more toggle and click-to-edit", async ({
	page,
	request,
}) => {
	const daily = await (
		await request.get("http://localhost:3001/api/daily/today")
	).json();
	const longText = `ZZTEST long plan item ${stamp} with plenty of extra words so it definitely passes the hundred character mark and must wrap instead of hiding`;
	const created = await (
		await request.post(
			`http://localhost:3001/api/entities/${daily.id}/timeline`,
			{ data: { t: "15:00", text: longText, kind: "timed" } },
		)
	).json();
	try {
		await page.goto("/daily");
		const row = page.locator(".timeline-entry", {
			has: page.locator(".timeline-text-view", {
				hasText: `ZZTEST long plan item ${stamp}`,
			}),
		});
		await expect(row).toBeVisible();
		// read view clamps with a more button; expanding reveals the tail
		await expect(row.locator(".timeline-text-more")).toBeVisible();
		await row.locator(".timeline-text-more").click();
		await expect(row.locator(".timeline-text-view.expanded")).toBeVisible();
		// click the text swaps in the editor; Enter commits. (Scope the
		// editor search to the track: once editing starts, the read view
		// unmounts and `row` no longer resolves.)
		await row.locator(".timeline-text-view").click();
		const editor = page.locator(
			".timeline-track .timeline-entry:not(.new-row) input.timeline-text",
		);
		await expect(editor).toBeVisible();
		await editor.fill(`${longText} edited`);
		await page.keyboard.press("Enter");
		await expect(
			page.locator(".timeline-entry", {
				has: page.locator(".timeline-text-view", { hasText: "edited" }),
			}),
		).toBeVisible();
	} finally {
		await request.delete(
			`http://localhost:3001/api/entities/${daily.id}/timeline/${created.id}`,
		);
	}
});

test("AI config never leaks the key and generation is gated when unconfigured", async ({
	request,
}) => {
	const cfgRes = await request.get("http://localhost:3001/api/ai/config");
	expect(cfgRes.ok()).toBeTruthy();
	const cfg = await cfgRes.json();
	expect(cfg).toHaveProperty("baseUrl");
	expect(cfg).toHaveProperty("model");
	expect(typeof cfg.configured).toBe("boolean");
	// The secret must never round-trip to the browser
	expect(cfg).not.toHaveProperty("apiKey");

	const bad = await request.post("http://localhost:3001/api/ai/flashcards", {
		data: {},
	});
	expect(bad.status()).toBe(400);
});

test("AI flashcards on an empty note returns no cards without calling the model", async ({
	request,
}) => {
	const title = `Smoke Empty Deck ${stamp}`;
	const id = await createNote(request, title);
	try {
		const res = await request.post(
			"http://localhost:3001/api/ai/flashcards",
			{ data: { entity_id: id } },
		);
		expect(res.ok()).toBeTruthy();
		expect(await res.json()).toEqual({ cards: [] });
	} finally {
		await cleanupNote(request, id);
	}
});

test("AI prep validates its date without calling the model", async ({
	request,
}) => {
	const bad = await request.post("http://localhost:3001/api/ai/prep", {
		data: { date: "not-a-date" },
	});
	expect(bad.status()).toBe(400);
	expect((await bad.json()).error).toMatch(/YYYY-MM-DD/);
});

test("2357 study plan computes exact session dates, no model needed", async ({
	request,
}) => {
	// Missing entity_id and missing Exam prop both 400 without touching the model
	const noId = await request.post("http://localhost:3001/api/ai/study-plan", {
		data: {},
	});
	expect(noId.status()).toBe(400);

	const title = `Smoke 2357 ${stamp}`;
	const id = await createNote(request, title);
	try {
		const noExam = await request.post(
			"http://localhost:3001/api/ai/study-plan",
			{ data: { entity_id: id } },
		);
		expect(noExam.status()).toBe(400);

		// Exam 2026-10-01 → E-18, E-11, E-6, E-3, E-1
		const put = await request.put(
			`http://localhost:3001/api/entities/${id}`,
			{ data: { props: { Exam: "2026-10-01" } } },
		);
		expect(put.ok()).toBeTruthy();

		const res = await request.post(
			"http://localhost:3001/api/ai/study-plan",
			{ data: { entity_id: id } },
		);
		expect(res.ok()).toBeTruthy();
		const plan = await res.json();
		expect(plan.exam_date).toBe("2026-10-01");
		expect(plan.sessions.map((s) => s.date)).toEqual([
			"2026-09-13",
			"2026-09-20",
			"2026-09-25",
			"2026-09-28",
			"2026-09-30",
		]);
		expect(plan.sessions.map((s) => s.n)).toEqual([1, 2, 3, 4, 5]);
		// past flags stay correct as the calendar moves (computed, not fixed)
		const today = new Date().toISOString().slice(0, 10);
		for (const s of plan.sessions) {
			expect(s.past).toBe(s.date < today);
		}
	} finally {
		await cleanupNote(request, id);
	}
});

test("Daily page shows the Prep my day trigger", async ({ page }) => {
	await page.goto("/daily");
	await expect(page.locator(".daily-date-head")).toBeVisible();
	await expect(page.locator(".prep-trigger")).toBeVisible();
});

test("Ask page renders", async ({ page }) => {
	await page.goto("/ask");
	await expect(page.locator(".ask-page")).toBeVisible();
	await expect(page.locator(".ask-input")).toBeVisible();
	await expect(page.locator(".page-title")).toContainText(
		"Ask your workspace",
	);
});

