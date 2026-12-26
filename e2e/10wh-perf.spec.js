import { test, expect } from "@playwright/test";

// 10WH regression: GET /api/graph must project only the node fields GraphView
// reads (id, title, type, status, tags) — never content / search_text / props —
// while keeping ?tag= filtering, deleted/daily exclusion, and edge pruning.
const stamp = Date.now();
const API = "http://localhost:3001/api";

async function create(request, data) {
	const res = await request.post(`${API}/entities`, { data });
	expect(res.ok()).toBeTruthy();
	return await res.json();
}

async function cleanup(request, ids) {
	for (const id of ids) {
		if (!id) continue;
		await request.delete(`${API}/entities/${id}/permanent`);
	}
}

test("GET /api/graph projects node columns, keeps edges, tag filter, and exclusions", async ({
	request,
}) => {
	const tag = `g10tag${stamp}`;
	const marker = `graph-secret-body-${stamp}`;
	const ids = [];
	try {
		const a = await create(request, {
			type: "note",
			title: `G10 A ${stamp}`,
			content: JSON.stringify({
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [{ type: "text", text: marker }],
					},
				],
			}),
			tags: [tag],
		});
		ids.push(a.id);
		const b = await create(request, {
			type: "note",
			title: `G10 B ${stamp}`,
			tags: [tag],
		});
		ids.push(b.id);
		const c = await create(request, {
			type: "note",
			title: `G10 C ${stamp}`,
		});
		ids.push(c.id);
		const d = await create(request, {
			type: "task",
			title: `G10 D ${stamp}`,
			tags: [tag],
		});
		ids.push(d.id);
		const daily = await create(request, {
			type: "note",
			title: "1999-01-02",
			tags: [tag],
		});
		ids.push(daily.id);
		expect(
			(
				await request.post(`${API}/entities/links`, {
					data: { sourceId: a.id, targetId: b.id },
				})
			).ok(),
		).toBeTruthy();
		// soft-delete C so it must be excluded from the graph
		expect(
			(await request.delete(`${API}/entities/${c.id}`)).ok(),
		).toBeTruthy();

		const res = await request.get(`${API}/graph`);
		expect(res.status()).toBe(200);
		const raw = await res.text();
		expect(raw).not.toContain(marker);
		const graph = JSON.parse(raw);
		const byId = new Map(graph.nodes.map((n) => [n.id, n]));
		expect(byId.has(a.id)).toBeTruthy();
		expect(byId.has(b.id)).toBeTruthy();
		expect(byId.has(d.id)).toBeTruthy();
		expect(byId.has(c.id)).toBeFalsy();
		expect(byId.has(daily.id)).toBeFalsy();
		for (const n of graph.nodes) {
			expect(Object.keys(n).sort()).toEqual([
				"id",
				"status",
				"tags",
				"title",
				"type",
			]);
			expect(n).not.toHaveProperty("content");
			expect(n).not.toHaveProperty("search_text");
			expect(n).not.toHaveProperty("props");
			expect(["note", "task"]).toContain(n.type);
			expect(/^\d{4}-\d{2}-\d{2}$/.test(n.title)).toBeFalsy();
		}
		expect(byId.get(a.id)).toEqual({
			id: a.id,
			title: a.title,
			type: "note",
			status: a.status,
			tags: JSON.stringify([tag]),
		});
		expect(byId.get(d.id).type).toBe("task");
		expect(
			graph.edges.some(
				(e) => e.source_id === a.id && e.target_id === b.id,
			),
		).toBeTruthy();
		expect(Object.keys(graph.edges[0]).sort()).toEqual([
			"source_id",
			"target_id",
		]);

		// ?tag= keeps only tagged nodes, and prunes edges touching them
		const taggedRes = await request.get(
			`${API}/graph?tag=${encodeURIComponent(tag)}`,
		);
		expect(taggedRes.status()).toBe(200);
		expect(await taggedRes.text()).not.toContain(marker);
		const tagged = await taggedRes.json();
		const taggedIds = tagged.nodes.map((n) => n.id).sort();
		expect(taggedIds).toEqual([a.id, b.id, d.id].sort());
		expect(
			tagged.nodes.every((n) => JSON.parse(n.tags).includes(tag)),
		).toBeTruthy();
		for (const n of tagged.nodes) {
			expect(n).not.toHaveProperty("content");
			expect(n).not.toHaveProperty("search_text");
		}
		expect(tagged.edges).toEqual([{ source_id: a.id, target_id: b.id }]);

		const none = await (
			await request.get(`${API}/graph?tag=no-such-tag-${stamp}`)
		).json();
		expect(none).toEqual({ nodes: [], edges: [] });
	} finally {
		await cleanup(request, ids);
	}
});

test("GraphView renders from projected nodes: filter, select, open", async ({
	page,
	request,
}) => {
	const tag = `g10ui${stamp}`;
	const titleA = `P${stamp}A`;
	const titleB = `P${stamp}B`;
	const titleC = `P${stamp}C`;
	const ids = [];
	try {
		const a = await create(request, {
			type: "note",
			title: titleA,
			tags: [tag],
		});
		ids.push(a.id);
		const b = await create(request, {
			type: "note",
			title: titleB,
			tags: [tag],
		});
		ids.push(b.id);
		const c = await create(request, { type: "note", title: titleC });
		ids.push(c.id);
		await request.post(`${API}/entities/links`, {
			data: { sourceId: a.id, targetId: b.id },
		});

		await page.goto("/graph");
		await expect(page.locator(".graph-stats")).toContainText("nodes");
		await expect(page.locator(".graph-stats")).toContainText("links");
		await expect(
			page.locator(".graph-svg text", { hasText: titleA }),
		).toBeVisible();
		await expect(
			page.locator(".graph-svg text", { hasText: titleB }),
		).toBeVisible();
		await expect(
			page.locator(".graph-svg text", { hasText: titleC }),
		).toBeVisible();

		// Tag filter chip -> only the two tagged notes (+ their link) remain
		await page.locator(".filter-chip", { hasText: `#${tag}` }).click();
		await expect(page.locator(".graph-stats")).toContainText("2 nodes");
		await expect(page.locator(".graph-stats")).toContainText("1 links");
		await expect(
			page.locator(".graph-svg text", { hasText: titleC }),
		).toHaveCount(0);

		// All chip restores the unfiltered graph
		await page.locator(".filter-chip", { hasText: "All" }).click();
		await expect(
			page.locator(".graph-svg text", { hasText: titleC }),
		).toBeVisible();

		// Select a node then open it from the detail pill
		await page.locator(".filter-chip", { hasText: `#${tag}` }).click();
		await expect(page.locator(".graph-stats")).toContainText("2 nodes");
		await page
			.locator(".graph-svg g", { hasText: titleA })
			.locator("circle")
			.click();
		await expect(page.locator(".graph-detail")).toBeVisible();
		await expect(page.locator(".graph-detail strong")).toHaveText(titleA);
		await page.locator(".graph-detail button", { hasText: "Open" }).click();
		await expect(page).toHaveURL(new RegExp(`/entity/${a.id}`));
		await expect(page.locator(".entity-detail-title")).toHaveText(titleA);
	} finally {
		await cleanup(request, ids);
	}
});
