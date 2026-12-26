import { test, expect } from "@playwright/test";

const stamp = Date.now();
const API = "http://localhost:3001/api";

async function createEntity(request, data) {
	const res = await request.post(`${API}/entities`, { data });
	expect(res.ok()).toBeTruthy();
	return (await res.json()).id;
}

async function cleanupEntity(request, id) {
	if (!id) return;
	try {
		await request.delete(`${API}/entities/${id}/permanent`);
	} catch {}
}

function contentDoc(text) {
	return JSON.stringify({
		type: "doc",
		content: [{ type: "paragraph", content: [{ type: "text", text }] }],
	});
}

// Track GET /api/entities (full list) vs GET /api/entities/picker calls.
function trackEntityListRequests(page) {
	const full = [];
	const picker = [];
	page.on("request", (req) => {
		if (req.method() !== "GET") return;
		try {
			const pathname = new URL(req.url()).pathname;
			if (pathname === "/api/entities") full.push(pathname);
			else if (pathname === "/api/entities/picker") picker.push(pathname);
		} catch {}
	});
	return {
		full,
		picker,
		reset() {
			full.length = 0;
			picker.length = 0;
		},
	};
}

test("GET /api/entities/picker returns minimal live summaries with an excerpt", async ({
	request,
}) => {
	const created = [];
	const longText =
		"Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega ".repeat(
			4,
		);
	try {
		const noteTitle = `PickerApi ${stamp}`;
		const noteId = await createEntity(request, {
			type: "note",
			title: noteTitle,
			content: contentDoc(longText),
			tags: ["picker-api", "correctness"],
			icon: "🧪",
		});
		created.push(noteId);
		const taskTitle = `PickerApiTask ${stamp}`;
		const taskId = await createEntity(request, {
			type: "task",
			title: taskTitle,
			status: "doing",
		});
		created.push(taskId);
		const dailyId = await createEntity(request, {
			type: "note",
			title: "2099-12-31",
		});
		created.push(dailyId);
		const trashedTitle = `PickerApiTrash ${stamp}`;
		const trashedId = await createEntity(request, {
			type: "note",
			title: trashedTitle,
		});
		created.push(trashedId);
		await request.delete(`${API}/entities/${trashedId}`); // soft-delete -> trash

		const res = await request.get(`${API}/entities/picker`);
		expect(res.ok()).toBeTruthy();
		const rows = await res.json();
		expect(Array.isArray(rows)).toBe(true);
		const expectedKeys = [
			"excerpt",
			"icon",
			"id",
			"status",
			"tags",
			"title",
			"type",
			"updated_at",
		];
		for (const row of rows) {
			expect(Object.keys(row).sort()).toEqual(expectedKeys);
		}

		const note = rows.find((r) => r.id === noteId);
		expect(note).toBeTruthy();
		expect(note.type).toBe("note");
		expect(note.title).toBe(noteTitle);
		expect(note.icon).toBe("🧪");
		expect(JSON.parse(note.tags)).toEqual(["picker-api", "correctness"]);
		expect(note.status).toBeNull();
		expect(note.updated_at).toBeTruthy();
		expect(note.excerpt).toBe(longText.slice(0, 160));

		const task = rows.find((r) => r.id === taskId);
		expect(task).toBeTruthy();
		expect(task.type).toBe("task");
		expect(task.status).toBe("doing");

		expect(rows.some((r) => r.id === dailyId)).toBe(false);
		expect(rows.some((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.title))).toBe(
			false,
		);
		expect(rows.some((r) => r.id === trashedId)).toBe(false);

		// Route ordering didn't shadow GET /api/entities/:id.
		const full = await request.get(`${API}/entities/${noteId}`);
		expect(full.ok()).toBeTruthy();
		const fullBody = await full.json();
		expect(fullBody.content).toContain("Alpha beta");
		expect(fullBody.title).toBe(noteTitle);
	} finally {
		for (const id of created.reverse()) await cleanupEntity(request, id);
	}
});

test("CommandPalette opens via picker endpoint and selects a note", async ({
	page,
	request,
}) => {
	const title = `PickerPalette ${stamp}`;
	const id = await createEntity(request, {
		type: "note",
		title,
		content: contentDoc("mitochondria powerhouse marker"),
	});
	try {
		await page.goto("/");
		await expect(page.locator(".sidebar-brand-title")).toBeVisible();
		await page.waitForLoadState("networkidle");
		const net = trackEntityListRequests(page);
		net.reset();

		await page.keyboard.press("Alt+K");
		const input = page.locator(".command-palette-input");
		await expect(input).toBeVisible();
		await expect(input).toBeFocused();
		await page.keyboard.type(title);
		const item = page.locator(".command-palette-item", { hasText: title });
		await expect(item).toBeVisible({ timeout: 10000 });
		expect(net.picker.length).toBeGreaterThanOrEqual(1);
		expect(net.full.length).toBe(0);
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(new RegExp(`/entity/${id}$`));
		await expect(page.locator(".entity-detail-title")).toContainText(title);
	} finally {
		await cleanupEntity(request, id);
	}
});

test(":e miss refetch and :e preview use the picker endpoint", async ({
	page,
	request,
}) => {
	const title = `PickerExOpen ${stamp}`;
	const id = await createEntity(request, {
		type: "note",
		title,
		content: contentDoc("mitochondria is the powerhouse"),
	});
	try {
		await page.goto("/");
		await expect(page.locator(".sidebar-brand-title")).toBeVisible();
		await page.waitForLoadState("networkidle");
		const net = trackEntityListRequests(page);
		net.reset();

		// Unknown title -> misses the current list and refetches once.
		await page.keyboard.press("Alt+;");
		const input = page.locator(".command-palette-input");
		await expect(input).toBeVisible();
		await expect(input).toBeFocused();
		await expect(input).toHaveValue(":");
		await page.keyboard.type(`e NoSuchPickerNote${stamp}`);
		await page.keyboard.press("Enter");
		await expect(
			page.locator(".toast-message", { hasText: "Nothing matches" }),
		).toBeVisible({ timeout: 10000 });
		expect(net.picker.length).toBeGreaterThanOrEqual(2);
		expect(net.full.length).toBe(0);

		net.reset();
		await page.keyboard.press("Alt+;");
		await expect(input).toBeVisible();
		await expect(input).toBeFocused();
		await expect(input).toHaveValue(":");
		await page.keyboard.type(`e ${title}`);
		const item = page.locator(".command-palette-item", { hasText: title });
		await expect(item).toBeVisible({ timeout: 10000 });
		await expect(page.locator(".command-palette-preview")).toBeVisible();
		await expect(page.locator(".cp-preview-title")).toHaveText(title);
		await expect(page.locator(".cp-preview-excerpt")).toContainText(
			"mitochondria",
		);
		expect(net.picker.length).toBeGreaterThanOrEqual(1);
		expect(net.full.length).toBe(0);
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(new RegExp(`/entity/${id}$`));
		await expect(page.locator(".entity-detail-title")).toContainText(title);
	} finally {
		await cleanupEntity(request, id);
	}
});

test(":search suggests content matches from picker excerpts and applies", async ({
	page,
	request,
}) => {
	const title = `PickerGeo ${stamp}`;
	const id = await createEntity(request, {
		type: "note",
		title,
		content: contentDoc("geothermal core lesson"),
	});
	try {
		await page.goto("/");
		await expect(page.locator(".sidebar-brand-title")).toBeVisible();
		await page.waitForLoadState("networkidle");
		const net = trackEntityListRequests(page);
		net.reset();

		await page.keyboard.press("Alt+;");
		const input = page.locator(".command-palette-input");
		await expect(input).toBeFocused();
		await expect(input).toHaveValue(":");
		await page.keyboard.type("search geothermal");
		const item = page.locator(".command-palette-item", { hasText: title });
		await expect(item).toBeVisible({ timeout: 10000 });
		await expect(
			page.locator(".cp-preview-excerpt", { hasText: "geothermal" }),
		).toBeVisible();
		expect(net.picker.length).toBeGreaterThanOrEqual(1);
		expect(net.full.length).toBe(0);
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(/\/notes/);
		await expect(page.locator(".notes-primary-search input")).toHaveValue(
			"geothermal",
		);
	} finally {
		await cleanupEntity(request, id);
	}
});

test(":tag completes tags from picker summaries and filters Notes", async ({
	page,
	request,
}) => {
	const title = `PickerTagNote ${stamp}`;
	const tag = `pickertag${stamp}`;
	const id = await createEntity(request, {
		type: "note",
		title,
		tags: [tag],
	});
	try {
		await page.goto("/");
		await expect(page.locator(".sidebar-brand-title")).toBeVisible();
		await page.waitForLoadState("networkidle");
		const net = trackEntityListRequests(page);
		net.reset();

		await page.keyboard.press("Alt+;");
		const input = page.locator(".command-palette-input");
		await expect(input).toBeFocused();
		await expect(input).toHaveValue(":");
		await page.keyboard.type(`tag ${tag}`);
		await expect(
			page.locator(".command-palette-item", { hasText: `#${tag}` }),
		).toBeVisible({ timeout: 10000 });
		await expect(page.locator(".cp-preview-count")).toHaveText("1 note");
		expect(net.picker.length).toBeGreaterThanOrEqual(1);
		expect(net.full.length).toBe(0);
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(/\/notes/);
		await expect(
			page.locator(".note-card", { hasText: title }),
		).toBeVisible();
	} finally {
		await cleanupEntity(request, id);
	}
});

test("entity link picker opens via picker endpoint and creates a link", async ({
	page,
	request,
}) => {
	const sourceTitle = `PickerLinkSrc ${stamp}`;
	const targetTitle = `PickerLinkTgt ${stamp}`;
	const sourceId = await createEntity(request, {
		type: "note",
		title: sourceTitle,
	});
	const targetId = await createEntity(request, {
		type: "note",
		title: targetTitle,
	});
	try {
		await page.goto(`/entity/${sourceId}`);
		await expect(page.locator(".entity-detail-title")).toContainText(
			sourceTitle,
		);
		await expect(page.locator(".ProseMirror")).toBeVisible();
		await page.waitForLoadState("networkidle");
		const net = trackEntityListRequests(page);
		net.reset();

		await page.locator(".link-dropdown .detail-action").click();
		await expect(page.locator(".link-dropdown-menu")).toBeVisible();
		const item = page.locator(".link-dropdown-item", {
			hasText: targetTitle,
		});
		await expect(item).toBeVisible({ timeout: 10000 });
		expect(net.picker.length).toBeGreaterThanOrEqual(1);
		expect(net.full.length).toBe(0);
		await item.click();
		await expect
			.poll(async () => {
				const r = await request.get(`${API}/entities/${sourceId}`);
				const data = await r.json();
				return (data.links || []).some((l) => l.id === targetId);
			})
			.toBe(true);
	} finally {
		await cleanupEntity(request, sourceId);
		await cleanupEntity(request, targetId);
	}
});

test("mention picker opens via picker endpoint and links the selected page", async ({
	page,
	request,
}) => {
	const prefix = `PickerMention${stamp}`;
	const targetTitle = `${prefix} Target`;
	const sourceTitle = `PickerMentionSrc ${stamp}`;
	const targetId = await createEntity(request, {
		type: "note",
		title: targetTitle,
	});
	const sourceId = await createEntity(request, {
		type: "note",
		title: sourceTitle,
	});
	try {
		await page.goto(`/entity/${sourceId}`);
		await expect(page.locator(".entity-detail-title")).toContainText(
			sourceTitle,
		);
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible();
		await page.waitForLoadState("networkidle");
		const net = trackEntityListRequests(page);
		net.reset();

		await editor.click();
		await page.keyboard.type(`@${prefix}`);
		await expect(page.locator(".entity-link-popup")).toBeVisible();
		const item = page.locator(".entity-link-item", {
			hasText: targetTitle,
		});
		await expect(item).toBeVisible({ timeout: 10000 });
		expect(net.picker.length).toBeGreaterThanOrEqual(1);
		expect(net.full.length).toBe(0);
		await page.keyboard.press("Enter");
		await expect(editor.locator("[data-entity-chip]")).toBeVisible();
		await expect
			.poll(async () => {
				const r = await request.get(`${API}/entities/${targetId}`);
				const data = await r.json();
				return (data.backlinks || []).some((b) => b.id === sourceId);
			})
			.toBe(true);
	} finally {
		await cleanupEntity(request, sourceId);
		await cleanupEntity(request, targetId);
	}
});
