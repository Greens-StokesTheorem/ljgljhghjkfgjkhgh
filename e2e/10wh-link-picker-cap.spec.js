import { test, expect } from "@playwright/test";

const API = "http://localhost:3001/api";
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;

async function createNote(request, title) {
	const res = await request.post(`${API}/entities`, {
		data: { type: "note", title },
	});
	expect(res.ok()).toBeTruthy();
	return (await res.json()).id;
}

async function permanentDelete(request, id) {
	await request.delete(`${API}/entities/${id}/permanent`);
}

test("link picker caps rendered rows at 50, filters all candidates, and creates a link", async ({
	page,
	request,
}) => {
	const created = [];
	try {
		const sourceId = await createNote(request, `LinkCap Source ${stamp}`);
		created.push(sourceId);
		const targets = [];
		for (let i = 1; i <= 60; i++) {
			const id = await createNote(
				request,
				`LinkCap Target ${stamp} [${i}]`,
			);
			created.push(id);
			targets.push({ id, title: `LinkCap Target ${stamp} [${i}]` });
		}
		// The first target is the oldest of the batch, so it sorts past the cap.
		const first = targets[0];
		const last = targets[targets.length - 1];

		await page.goto(`/entity/${sourceId}`);
		await expect(page.locator(".entity-detail-title")).toContainText(
			`LinkCap Source ${stamp}`,
		);

		// Open the Links popover: only the first 50 candidates render, with a count line.
		await page.locator(".detail-action", { hasText: "Links" }).click();
		await expect(page.locator(".link-dropdown-item")).toHaveCount(50);
		await expect(page.locator(".link-dropdown-count")).toContainText(
			"Showing first 50 of",
		);
		await expect(page.locator(".link-dropdown-count")).toContainText(
			"type to filter",
		);

		// Typing filters ALL candidates (including ones beyond the rendered 50).
		const search = page.locator(".link-dropdown-search");
		await search.fill(first.title);
		await expect(page.locator(".link-dropdown-item")).toHaveCount(1);
		await expect(page.locator(".link-dropdown-item")).toContainText(
			first.title,
		);
		await expect(page.locator(".link-dropdown-count")).toHaveCount(0);

		// Clicking the searched target creates the link and closes the popover.
		await page.locator(".link-dropdown-item").click();
		await expect(page.locator(".link-dropdown-menu")).toHaveCount(0);
		await expect(
			page.locator(".detail-action", { hasText: "Links (1)" }),
		).toBeVisible();
		const srcRes = await request.get(`${API}/entities/${sourceId}`);
		const src = await srcRes.json();
		expect(src.links.map((l) => l.id)).toContain(first.id);

		// Backlink on the target is present too.
		const tgtRes = await request.get(`${API}/entities/${first.id}`);
		const tgt = await tgtRes.json();
		expect(tgt.backlinks.map((l) => l.id)).toContain(sourceId);

		// Reopen: the linked target is no longer a candidate; empty search shows "No matches".
		await page.locator(".detail-action", { hasText: "Links" }).click();
		await expect(page.locator(".link-dropdown-item")).toHaveCount(50);
		await search.fill(`zzz-no-such-entity-${stamp}`);
		await expect(page.locator(".link-dropdown-item")).toHaveCount(0);
		await expect(page.locator(".link-dropdown-empty")).toHaveText(
			"No matches",
		);
		await expect(page.locator(".link-dropdown-count")).toHaveCount(0);

		// Searching a generic prefix that matches > 50 candidates caps the matches too.
		await search.fill(`LinkCap Target ${stamp}`);
		await expect(page.locator(".link-dropdown-item")).toHaveCount(50);
		await expect(page.locator(".link-dropdown-count")).toContainText(
			"Showing first 50 of 59 matches",
		);
		// The linked target is excluded from the available set.
		await search.fill(last.title);
		await expect(page.locator(".link-dropdown-item")).toHaveCount(1);
	} finally {
		for (const id of created.reverse()) {
			await permanentDelete(request, id).catch(() => {});
		}
	}
});

test("link picker on a small workspace shows no cap line and links via search", async ({
	page,
	request,
}) => {
	const created = [];
	try {
		const sourceId = await createNote(request, `LinkSmall Source ${stamp}`);
		created.push(sourceId);
		const targetId = await createNote(request, `LinkSmall Target ${stamp}`);
		created.push(targetId);

		await page.goto(`/entity/${sourceId}`);
		await expect(page.locator(".entity-detail-title")).toContainText(
			`LinkSmall Source ${stamp}`,
		);
		await page.locator(".detail-action", { hasText: "Links" }).click();
		await expect(page.locator(".link-dropdown-item").first()).toBeVisible();
		const count = await page.locator(".link-dropdown-item").count();
		expect(count).toBeGreaterThan(0);
		expect(count).toBeLessThanOrEqual(50);
		await expect(page.locator(".link-dropdown-count")).toHaveCount(0);

		await page
			.locator(".link-dropdown-search")
			.fill(`LinkSmall Target ${stamp}`);
		await expect(page.locator(".link-dropdown-item")).toHaveCount(1);
		await expect(page.locator(".link-dropdown-item")).toContainText(
			`LinkSmall Target ${stamp}`,
		);
		await page.locator(".link-dropdown-item").click();
		await expect(page.locator(".link-dropdown-menu")).toHaveCount(0);
		const src = await (
			await request.get(`${API}/entities/${sourceId}`)
		).json();
		expect(src.links.map((l) => l.id)).toContain(targetId);
	} finally {
		for (const id of created.reverse()) {
			await permanentDelete(request, id).catch(() => {});
		}
	}
});
