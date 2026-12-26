import { test, expect } from "@playwright/test";

const stamp = Date.now();
const API = "http://localhost:3001";

async function createEntity(request, data) {
	const res = await request.post(`${API}/api/entities`, { data });
	expect(res.ok()).toBeTruthy();
	return await res.json();
}

async function cleanup(request, ids) {
	for (const id of ids) {
		await request
			.delete(`${API}/api/entities/${id}/permanent`)
			.catch(() => {});
	}
}

test("/api/tags returns sorted unique live tags and excludes trashed entities", async ({
	request,
}) => {
	const base = `10wh-tags-${stamp}`;
	const alpha = `${base}-alpha`;
	const beta = `${base}-beta`;
	const trashedTag = `${base}-trashed`;
	const ids = [];

	try {
		const a = await createEntity(request, {
			type: "note",
			title: `Tags API A ${stamp}`,
			tags: [alpha, beta, alpha],
		});
		ids.push(a.id);
		const b = await createEntity(request, {
			type: "note",
			title: `Tags API B ${stamp}`,
			tags: [beta],
		});
		ids.push(b.id);
		const trashed = await createEntity(request, {
			type: "note",
			title: `Tags API Trashed ${stamp}`,
			tags: [trashedTag],
		});
		ids.push(trashed.id);
		const del = await request.delete(`${API}/api/entities/${trashed.id}`);
		expect(del.ok()).toBeTruthy();

		const res = await request.get(`${API}/api/tags`);
		expect(res.ok()).toBeTruthy();
		expect(res.headers()["content-type"]).toContain("application/json");
		const tags = await res.json();
		expect(Array.isArray(tags)).toBeTruthy();
		expect(tags.every((t) => typeof t === "string")).toBeTruthy();
		expect(tags).toEqual([...tags].sort());
		expect(tags.filter((t) => t === alpha)).toHaveLength(1);
		expect(tags.filter((t) => t === beta)).toHaveLength(1);
		expect(tags).toContain(alpha);
		expect(tags).toContain(beta);
		expect(tags).not.toContain(trashedTag);
	} finally {
		await cleanup(request, ids);
	}
});

test("TagEditor suggestions come from /api/tags and adding a tag persists", async ({
	page,
	request,
}) => {
	const base = `10wh-ui-${stamp}`;
	const tagA = `${base}-alpha`;
	const tagB = `${base}-beta`;
	const tagC = `${base}-gamma`;
	const ids = [];

	try {
		const donor = await createEntity(request, {
			type: "note",
			title: `Tags Donor ${stamp}`,
			tags: [tagA, tagB],
		});
		ids.push(donor.id);
		const target = await createEntity(request, {
			type: "note",
			title: `Tags Target ${stamp}`,
		});
		ids.push(target.id);
		const next = await createEntity(request, {
			type: "note",
			title: `Tags Next ${stamp}`,
		});
		ids.push(next.id);

		// Cold entity page: TagEditor should call the tiny /api/tags endpoint.
		const tagsResponse = page.waitForResponse(
			(res) =>
				res.url().endsWith("/api/tags") &&
				res.request().method() === "GET",
		);
		await page.goto(`/entity/${target.id}`);
		const resp = await tagsResponse;
		expect(resp.status()).toBe(200);
		const body = await resp.json();
		expect(Array.isArray(body)).toBeTruthy();
		expect(body).toContain(tagA);
		expect(body).toContain(tagB);

		const input = page.locator(".tag-input");
		await expect(input).toBeVisible();

		// Typing filters the existing workspace tags into suggestions.
		await input.click();
		await input.fill(tagB);
		const suggestion = page.locator(".tag-suggest-item", { hasText: tagB });
		await expect(suggestion).toBeVisible();
		await suggestion.click();
		await expect(
			page.locator(".tag-chip", { hasText: tagB }).first(),
		).toBeVisible();

		const targetTags = async () => {
			const res = await request.get(`${API}/api/entities/${target.id}`);
			const entity = await res.json();
			return JSON.parse(entity.tags || "[]");
		};
		await expect.poll(targetTags).toContain(tagB);

		// Brand-new tag typed by hand also saves.
		await input.click();
		await input.fill(tagC);
		await input.press("Enter");
		await expect(
			page.locator(".tag-chip", { hasText: tagC }).first(),
		).toBeVisible();
		await expect.poll(targetTags).toContain(tagC);

		// Open another note in-app (no reload): the cached tag list was
		// invalidated by the save, so the new tag is now suggested too.
		await page.keyboard.press("Alt+K");
		const palette = page.locator(".command-palette-input");
		await expect(palette).toBeVisible();
		await palette.fill(`Tags Next ${stamp}`);
		await expect(
			page.locator(".command-palette-item", {
				hasText: `Tags Next ${stamp}`,
			}),
		).toBeVisible();
		await page.keyboard.press("Enter");
		await expect(
			page.locator(".entity-detail-title:visible"),
		).toContainText(`Tags Next ${stamp}`);
		const nextInput = page.locator(".tag-input:visible");
		await nextInput.click();
		await nextInput.fill(tagC);
		await expect(
			page.locator(".tag-suggest-item:visible", { hasText: tagC }),
		).toBeVisible();
	} finally {
		await cleanup(request, ids);
	}
});
