import { test, expect } from "@playwright/test";

const stamp = Date.now();

async function createNote(request, title) {
	const res = await request.post("http://localhost:3001/api/entities", {
		data: { type: "note", title },
	});
	expect(res.ok()).toBeTruthy();
	return (await res.json()).id;
}

async function cleanupNote(request, id) {
	await request.delete(
		`http://localhost:3001/api/entities/${id}/permanent`,
	);
}

// Track ONLY /api/entities list GETs (not /api/entities/:id).
function countEntityListRequests(page) {
	const state = { count: 0 };
	page.on("request", (req) => {
		try {
			const u = new URL(req.url());
			if (u.pathname === "/api/entities" && req.method() === "GET") {
				state.count++;
			}
		} catch {}
	});
	return state;
}

test("mention picker fetches the entity list once per open and still inserts a chip + backlink", async ({
	page,
	request,
}) => {
	const targetTitle = `Lorem 10wh Target ${stamp}`;
	const target = await createNote(request, targetTitle);
	// Decoy is newer and matches the "lo" prefix, but NOT the full "lorem"
	// query — so target being first proves the final query was filtered.
	const decoy = await createNote(request, `Lo 10wh Zebra ${stamp}`);
	const source = await createNote(request, `10wh Mention Source ${stamp}`);
	const created = [target, decoy, source];

	try {
		await page.goto(`/entity/${source}`);
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible();
		await page.waitForLoadState("networkidle").catch(() => {});
		await page.waitForTimeout(400);

		const reqs = countEntityListRequests(page);
		await editor.click();

		// Open the mention popup and type across >200ms pauses so the debounce
		// would fire per query under the old refetch-per-query behavior.
		await page.keyboard.type("@");
		await page.waitForTimeout(320);
		await page.keyboard.type("lo");
		await page.waitForTimeout(320);
		await page.keyboard.type("rem");
		await expect(
			page.locator(".entity-link-item:not(.entity-link-create)").first(),
		).toContainText(targetTitle, { timeout: 10000 });
		expect(reqs.count).toBeLessThanOrEqual(1);

		// Close, create a new entity, reopen: the fresh open must refetch once
		// and see the newly created note.
		await page.keyboard.press("Escape");
		await expect(page.locator(".entity-link-popup")).toHaveCount(0);
		reqs.count = 0;
		const freshTitle = `10wh Fresh Mention ${stamp}`;
		const fresh = await createNote(request, freshTitle);
		created.push(fresh);

		await editor.click();
		await page.keyboard.press("End");
		await page.keyboard.type(" @");
		await page.waitForTimeout(320);
		await page.keyboard.type("10wh Fresh");
		await expect(
			page.locator(".entity-link-item:not(.entity-link-create)").first(),
		).toContainText(freshTitle, { timeout: 10000 });
		expect(reqs.count).toBeLessThanOrEqual(1);

		// Insert still replaces the mention text with a chip + creates a backlink.
		await page.keyboard.press("Enter");
		const chip = editor.locator("[data-entity-chip]");
		await expect(chip).toHaveCount(1);
		await expect(chip).toHaveAttribute("data-id", fresh);
		await expect
			.poll(async () => {
				const r = await request.get(
					`http://localhost:3001/api/entities/${fresh}`,
				);
				const data = await r.json();
				return data.backlinks.some((b) => b.id === source);
			})
			.toBe(true);
	} finally {
		for (const id of created) await cleanupNote(request, id);
	}
});

test("/entity and /page pickers also fetch the entity list once per open", async ({
	page,
	request,
}) => {
	const targetTitle = `Lorem 10wh Picker ${stamp}`;
	const target = await createNote(request, targetTitle);
	const decoy = await createNote(request, `Lo 10wh Picker Decoy ${stamp}`);
	const source = await createNote(request, `10wh Picker Source ${stamp}`);
	const created = [target, decoy, source];

	try {
		await page.goto(`/entity/${source}`);
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible();
		await page.waitForLoadState("networkidle").catch(() => {});
		await page.waitForTimeout(400);

		const reqs = countEntityListRequests(page);
		await editor.click();

		// /entity -> "Link Entity" picker
		await page.keyboard.type("/entity");
		await page.keyboard.press("Enter");
		await expect(page.locator(".entity-link-search")).toBeVisible();
		await page.waitForTimeout(320);
		await page.keyboard.type("lo");
		await page.waitForTimeout(320);
		await page.keyboard.type("rem");
		await expect(
			page.locator(".entity-link-item:not(.entity-link-create)").first(),
		).toContainText(targetTitle, { timeout: 10000 });
		expect(reqs.count).toBeLessThanOrEqual(1);
		await page.keyboard.press("Escape");
		await expect(page.locator(".entity-link-popup")).toHaveCount(0);

		// /page -> embed picker (notes only), fresh open refetches once.
		reqs.count = 0;
		await editor.click();
		await page.keyboard.press("Control+End").catch(() => {});
		await page.keyboard.press("End").catch(() => {});
		await page.keyboard.type("/page");
		await page.keyboard.press("Enter");
		await expect(page.locator(".entity-link-search")).toBeVisible();
		await page.waitForTimeout(320);
		await page.keyboard.type("lo");
		await page.waitForTimeout(320);
		await page.keyboard.type("rem");
		await expect(
			page.locator(".entity-link-item:not(.entity-link-create)").first(),
		).toContainText(targetTitle, { timeout: 10000 });
		expect(reqs.count).toBeLessThanOrEqual(1);
	} finally {
		for (const id of created) await cleanupNote(request, id);
	}
});
