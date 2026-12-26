import { test, expect } from "@playwright/test";

const stamp = Date.now();
const API = "http://localhost:3001/api";

async function createEntity(request, data) {
	const res = await request.post(`${API}/entities`, { data });
	expect(res.ok()).toBeTruthy();
	return res.json();
}

async function permDelete(request, id) {
	if (!id) return;
	await request
		.delete(`${API}/entities/${id}/permanent`)
		.catch(() => {});
}

test("entity list limit/offset/count and ?summary=1 contract", async ({
	request,
}) => {
	const created = [];
	try {
		const marker = `zebradbblocks${stamp}`;
		const target = await createEntity(request, {
			type: "note",
			title: `DbSummary ${stamp}`,
			icon: "📘",
			content: JSON.stringify({
				type: "doc",
				content: [
					{ type: "paragraph", content: [{ type: "text", text: marker }] },
				],
			}),
		});
		created.push(target.id);
		const source = await createEntity(request, {
			type: "note",
			title: `DbSummarySource ${stamp}`,
		});
		created.push(source.id);
		await request.post(`${API}/entities/links`, {
			data: { sourceId: source.id, targetId: target.id },
		});

		// --- list branch: limit / offset / count ---
		const fullRes = await request.get(`${API}/entities?type=note`);
		expect(fullRes.ok()).toBeTruthy();
		const full = await fullRes.json();
		expect(full.length).toBeGreaterThanOrEqual(3);

		const pageRes = await request.get(
			`${API}/entities?type=note&limit=2&offset=1&count=1`,
		);
		expect(pageRes.ok()).toBeTruthy();
		expect(pageRes.headers()["x-total-count"]).toBe(String(full.length));
		const page = await pageRes.json();
		expect(page.map((e) => e.id)).toEqual(full.slice(1, 3).map((e) => e.id));

		const zeroRes = await request.get(
			`${API}/entities?type=note&limit=0&count=1`,
		);
		expect(zeroRes.ok()).toBeTruthy();
		expect(zeroRes.headers()["x-total-count"]).toBe(String(full.length));
		expect(await zeroRes.json()).toEqual([]);

		const farRes = await request.get(
			`${API}/entities?type=note&offset=999999&count=1`,
		);
		expect(farRes.ok()).toBeTruthy();
		expect(farRes.headers()["x-total-count"]).toBe(String(full.length));
		expect(await farRes.json()).toEqual([]);

		for (const qs of [
			"limit=-1",
			"limit=abc",
			"limit=1.5",
			"offset=-2",
			"offset=xyz",
		]) {
			const bad = await request.get(`${API}/entities?type=note&${qs}`);
			expect(bad.status(), qs).toBe(400);
			expect((await bad.json()).error).toContain("non-negative integer");
		}

		// --- FTS branch: limit / offset / count ---
		const ftsRes = await request.get(
			`${API}/entities?q=${marker}&limit=1&count=1`,
		);
		expect(ftsRes.ok()).toBeTruthy();
		expect(ftsRes.headers()["x-total-count"]).toBe("1");
		const fts = await ftsRes.json();
		expect(fts).toHaveLength(1);
		expect(fts[0].id).toBe(target.id);
		const ftsPast = await request.get(
			`${API}/entities?q=${marker}&limit=1&offset=1&count=1`,
		);
		expect(ftsPast.ok()).toBeTruthy();
		expect(await ftsPast.json()).toEqual([]);

		// --- ?summary=1: metadata only ---
		const sumRes = await request.get(
			`${API}/entities/${target.id}?summary=1`,
		);
		expect(sumRes.ok()).toBeTruthy();
		const summary = await sumRes.json();
		expect(summary.id).toBe(target.id);
		expect(summary.title).toBe(`DbSummary ${stamp}`);
		expect(summary.type).toBe("note");
		expect(summary.icon).toBe("📘");
		expect(summary).not.toHaveProperty("content");
		expect(summary).not.toHaveProperty("search_text");
		expect(summary).not.toHaveProperty("props");
		expect(summary).not.toHaveProperty("links");
		expect(summary).not.toHaveProperty("backlinks");
		expect(summary).not.toHaveProperty("ancestors");
		expect(summary).not.toHaveProperty("children");
		expect(JSON.stringify(summary)).not.toContain(marker);

		// Full detail endpoint keeps its existing shape.
		const fullEntity = await (
			await request.get(`${API}/entities/${target.id}`)
		).json();
		expect(fullEntity.content).toContain(marker);
		expect(fullEntity.backlinks.map((b) => b.id)).toContain(source.id);
		expect(Array.isArray(fullEntity.children)).toBe(true);
		expect(Array.isArray(fullEntity.ancestors)).toBe(true);

		const missing = await request.get(
			`${API}/entities/does-not-exist?summary=1`,
		);
		expect(missing.status()).toBe(404);
		expect((await missing.json()).error).toBeTruthy();
	} finally {
		for (const id of created) await permDelete(request, id);
	}
});

test("database and embedded blocks share one request per event", async ({
	page,
	request,
}) => {
	const created = [];
	try {
		const target1 = await createEntity(request, {
			type: "note",
			title: `DbEmbedOne ${stamp}`,
			icon: "🧭",
		});
		created.push(target1.id);
		const target2 = await createEntity(request, {
			type: "note",
			title: `DbEmbedTwo ${stamp}`,
		});
		created.push(target2.id);
		for (let i = 0; i < 32; i++) {
			const f = await createEntity(request, {
				type: "note",
				title: `DbFill ${stamp} ${i}`,
			});
			created.push(f.id);
		}
		const fixture = await createEntity(request, {
			type: "note",
			title: `DbBlocks ${stamp}`,
			content: JSON.stringify({
				type: "doc",
				content: [
					{ type: "databaseView" },
					{ type: "databaseView" },
					{
						type: "embeddedPage",
						attrs: { id: target1.id, title: target1.title, type: "note" },
					},
					{
						type: "embeddedPage",
						attrs: { id: target1.id, title: target1.title, type: "note" },
					},
					{
						type: "embeddedPage",
						attrs: { id: target2.id, title: target2.title, type: "note" },
					},
				],
			}),
		});
		created.push(fixture.id);

		const full = await (await request.get(`${API}/entities?type=note`)).json();
		const expectedTotal = full.length;
		expect(expectedTotal).toBeGreaterThan(30);

		const listReqs = [];
		const summaryReqs = [];
		const fullEntityReqs = [];
		page.on("request", (req) => {
			const url = new URL(req.url());
			if (!url.pathname.startsWith("/api/entities")) return;
			if (url.pathname === "/api/entities") {
				if (url.searchParams.get("type") === "note") listReqs.push(url);
				return;
			}
			const id = url.pathname.split("/")[3];
			if (url.searchParams.get("summary") === "1") summaryReqs.push(id);
			else if (id === target1.id || id === target2.id) fullEntityReqs.push(id);
		});

		await page.goto(`/entity/${fixture.id}`);
		const dbBlocks = page.locator(".ProseMirror [data-database-view]");
		await expect(dbBlocks).toHaveCount(2);
		for (const title of await dbBlocks.locator(".database-block-title").all()) {
			await expect(title).toHaveText(`Database · ${expectedTotal} notes`);
		}
		await expect(dbBlocks.first().locator(".database-table tbody tr")).toHaveCount(
			30,
		);
		await expect(
			dbBlocks.nth(1).locator(".database-table tbody tr"),
		).toHaveCount(30);
		const embBlocks = page.locator(".ProseMirror [data-embedded-page]");
		await expect(embBlocks).toHaveCount(3);
		await expect(
			embBlocks.nth(0).locator(".embedded-page-icon"),
		).toHaveText("🧭");
		await expect(
			embBlocks.nth(0).locator(".embedded-page-title"),
		).toHaveText(target1.title);
		await expect(
			embBlocks.nth(1).locator(".embedded-page-title"),
		).toHaveText(target1.title);
		await expect(
			embBlocks.nth(2).locator(".embedded-page-title"),
		).toHaveText(target2.title);
		await page.waitForTimeout(300);

		// Mount: 2 database blocks -> 1 limited+count list request;
		// 3 embedded blocks (2 unique ids) -> 1 summary fetch per unique id.
		expect(listReqs).toHaveLength(1);
		expect(listReqs[0].searchParams.get("limit")).toBe("30");
		expect(listReqs[0].searchParams.get("count")).toBe("1");
		expect(summaryReqs.filter((id) => id === target1.id)).toHaveLength(1);
		expect(summaryReqs.filter((id) => id === target2.id)).toHaveLength(1);
		expect(summaryReqs).toHaveLength(2);
		expect(fullEntityReqs).toEqual([]);

		// One entity-changed event: one shared list refetch + one summary per id.
		const extra = await createEntity(request, {
			type: "note",
			title: `DbExtra ${stamp}`,
		});
		created.push(extra.id);
		const nextTotal = expectedTotal + 1;
		await page.evaluate(
			() => window.dispatchEvent(new CustomEvent("entity-changed")),
		);
		for (const title of await dbBlocks.locator(".database-block-title").all()) {
			await expect(title).toHaveText(`Database · ${nextTotal} notes`);
		}
		await expect(
			embBlocks.nth(2).locator(".embedded-page-title"),
		).toHaveText(target2.title);
		await page.waitForTimeout(300);
		expect(listReqs).toHaveLength(2);
		expect(summaryReqs.filter((id) => id === target1.id)).toHaveLength(2);
		expect(summaryReqs.filter((id) => id === target2.id)).toHaveLength(2);
		expect(fullEntityReqs).toEqual([]);

		// Rename target2: one entity-changed -> titles update via summaries only.
		const renamed = `DbEmbedTwoRenamed ${stamp}`;
		const put = await request.put(`${API}/entities/${target2.id}`, {
			data: { title: renamed },
		});
		expect(put.ok()).toBeTruthy();
		await page.evaluate(
			() => window.dispatchEvent(new CustomEvent("entity-changed")),
		);
		await expect(
			embBlocks.nth(2).locator(".embedded-page-title"),
		).toHaveText(renamed);
		await page.waitForTimeout(300);
		expect(listReqs).toHaveLength(3);
		expect(summaryReqs.filter((id) => id === target1.id)).toHaveLength(3);
		expect(summaryReqs.filter((id) => id === target2.id)).toHaveLength(3);
		expect(fullEntityReqs).toEqual([]);

		// Embedded page menu: "Remove block only" removes just that block.
		await embBlocks.first().hover();
		await embBlocks.first().locator(".database-block-delete").click();
		await expect(page.locator(".overlay-modal")).toBeVisible();
		await expect(page.locator(".overlay-header h2")).toHaveText("Embedded page");
		await page
			.locator(".overlay-modal button", { hasText: "Remove block only" })
			.click();
		await expect(embBlocks).toHaveCount(2);

		// Database block delete button removes its block.
		await dbBlocks.first().hover();
		await dbBlocks.first().locator(".database-block-delete").click();
		await expect(dbBlocks).toHaveCount(1);

		// Debounced save persists the block removals.
		await expect
			.poll(
				async () => {
					const res = await request.get(`${API}/entities/${fixture.id}`);
					const doc = JSON.parse((await res.json()).content);
					return doc.content.map((n) => n.type).join(",");
				},
				{ timeout: 8000 },
			)
			.toBe("databaseView,embeddedPage,embeddedPage");
	} finally {
		for (const id of created.reverse()) await permDelete(request, id);
	}
});
