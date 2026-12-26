import { test, expect } from "@playwright/test";

// Graph view regression coverage for the Barnes-Hut layout rewrite.
// 1) Small graphs keep the SVG renderer: edge path, orphan coloring, title
//    labels, click-to-select + detail panel, double-click-to-open, tag filter.
// 2) Graphs over 400 nodes switch to the canvas renderer (worker layout):
//    still click-selects and double-click-opens. Every entity created here is
//    permanently deleted in a finally block.

const API = "http://localhost:3001/api";

async function createEntity(request, data) {
	const res = await request.post(`${API}/entities`, { data });
	expect(res.ok()).toBeTruthy();
	return (await res.json()).id;
}

async function cleanupEntities(request, ids) {
	for (let i = 0; i < ids.length; i += 40) {
		await Promise.all(
			ids
				.slice(i, i + 40)
				.map((id) => request.delete(`${API}/entities/${id}/permanent`)),
		);
	}
}

test("graph view: SVG nodes, orphan coloring, click/double-click, tag filter", async ({
	page,
	request,
}) => {
	const stamp = Date.now();
	const suffix = String(stamp).slice(-6);
	const titleA = `GA ${suffix}`;
	const titleB = `GB ${suffix}`;
	const titleC = `GC ${suffix}`;
	const tag = `gltag${suffix}`;
	const ids = [];
	try {
		ids.push(await createEntity(request, { type: "note", title: titleA, tags: [tag] }));
		ids.push(await createEntity(request, { type: "note", title: titleB }));
		ids.push(await createEntity(request, { type: "note", title: titleC }));
		const [idA, idB, idC] = ids;
		const link = await request.post(`${API}/entities/links`, {
			data: { sourceId: idA, targetId: idB },
		});
		expect(link.ok()).toBeTruthy();

		// Expected graph payload after creating (includes whatever else exists).
		const graph = await (await request.get(`${API}/graph`)).json();
		expect(graph.nodes.length).toBeLessThanOrEqual(400); // keep this test in SVG mode
		const expectedStats = `${graph.nodes.length} nodes · ${graph.edges.length} links`;

		await page.goto("/graph");
		await expect(page.locator(".graph-canvas-wrap")).toHaveAttribute(
			"data-graph-ready",
			"true",
		);
		await expect(page.locator(".graph-svg")).toBeVisible();
		await expect(page.locator("canvas.graph-canvas")).toHaveCount(0);
		await expect(page.locator(".graph-stats")).toContainText(expectedStats);
		// All edges live in ONE <path>, not thousands of <line> elements.
		await expect(page.locator(".graph-svg line")).toHaveCount(0);
		await expect(page.locator(".graph-svg path.graph-edges")).toHaveCount(1);

		const groupA = page.locator(".graph-svg g", { hasText: titleA });
		const groupB = page.locator(".graph-svg g", { hasText: titleB });
		const groupC = page.locator(".graph-svg g", { hasText: titleC });
		await expect(groupA).toBeVisible();
		await expect(groupB).toBeVisible();
		await expect(groupC).toBeVisible();
		// Labels are the title truncated to 18 chars.
		await expect(groupA.locator("text")).toHaveText(titleA);
		// Linked node = card fill; orphan = muted fill.
		await expect(groupA.locator("circle")).toHaveAttribute("fill", "var(--card)");
		await expect(groupB.locator("circle")).toHaveAttribute("fill", "var(--card)");
		await expect(groupC.locator("circle")).toHaveAttribute("fill", "var(--muted-fg)");

		// Click selects → detail panel + selected styling.
		await groupA.locator("circle").click();
		await expect(page.locator(".graph-detail")).toBeVisible();
		await expect(page.locator(".graph-detail strong")).toHaveText(titleA);
		await expect(page.locator(".graph-detail-type")).toHaveText("note");
		await expect(groupA.locator("circle")).toHaveAttribute("r", "18");
		await expect(groupA.locator("circle")).toHaveAttribute("fill", "var(--accent)");

		// Detail panel "Open" navigates to the entity.
		await page.locator(".graph-detail button").click();
		await expect(page).toHaveURL(new RegExp(`/entity/${idA}`));
		await expect(page.locator(".entity-detail-title:visible")).toContainText(titleA);

		// Back to Graph via the sidebar (the active tab is the entity page).
		await page.locator(".sidebar-link", { hasText: "Graph" }).click();
		await expect(page).toHaveURL(/\/graph/);
		await expect(page.locator(".graph-canvas-wrap")).toHaveAttribute(
			"data-graph-ready",
			"true",
		);
		// Double-click a node opens it directly.
		await page.locator(".graph-svg g", { hasText: titleA }).dblclick();
		await expect(page).toHaveURL(new RegExp(`/entity/${idA}`));
		await expect(page.locator(".entity-detail-title:visible")).toContainText(titleA);

		// Tag filter re-fetches /api/graph?tag=… and re-lays out the subset.
		await page.locator(".sidebar-link", { hasText: "Graph" }).click();
		await expect(page).toHaveURL(/\/graph/);
		await expect(page.locator(".graph-canvas-wrap")).toHaveAttribute(
			"data-graph-ready",
			"true",
		);
		await expect(page.locator(".filter-chip", { hasText: `#${tag}` })).toBeVisible();
		await page.locator(".filter-chip", { hasText: `#${tag}` }).click();
		const tagged = await (await request.get(`${API}/graph?tag=${tag}`)).json();
		expect(tagged.nodes.length).toBe(1);
		await expect(page.locator(".graph-stats")).toContainText(
			`${tagged.nodes.length} nodes · ${tagged.edges.length} links`,
		);
		await expect(page.locator(".graph-svg g", { hasText: titleA })).toBeVisible();
		await expect(page.locator(".graph-svg g", { hasText: titleB })).toHaveCount(0);
		await page.locator(".filter-chip", { hasText: "All" }).click();
		await expect(page.locator(".graph-svg g", { hasText: titleB })).toBeVisible();
		void idB;
		void idC;
	} finally {
		await cleanupEntities(request, ids);
	}
});

test("graph view: 400+ nodes paints on canvas and still selects/opens", async ({
	page,
	request,
}) => {
	test.setTimeout(60000);
	const stamp = Date.now();
	const suffix = String(stamp).slice(-6);
	const ids = [];
	try {
		// 401 unlinked notes triggers the canvas renderer (> SVG_NODE_LIMIT 400).
		for (let start = 0; start < 401; start += 40) {
			const batch = [];
			for (let i = start; i < Math.min(401, start + 40); i++) {
				batch.push(
					createEntity(request, { type: "note", title: `GL${i} ${suffix}` }).then((id) => {
						ids.push(id);
						return id;
					}),
				);
			}
			await Promise.all(batch);
		}
		// One real link so edges are drawn and the two endpoints aren't orphans.
		const link = await request.post(`${API}/entities/links`, {
			data: { sourceId: ids[0], targetId: ids[1] },
		});
		expect(link.ok()).toBeTruthy();

		const graph = await (await request.get(`${API}/graph`)).json();
		expect(graph.nodes.length).toBeGreaterThan(400);
		const expectedStats = `${graph.nodes.length} nodes · ${graph.edges.length} links`;

		await page.goto("/graph");
		await expect(page.locator(".graph-canvas-wrap")).toHaveAttribute(
			"data-graph-ready",
			"true",
		);
		await expect(page.locator("canvas.graph-canvas")).toBeVisible();
		await expect(page.locator(".graph-svg")).toHaveCount(0);
		await expect(page.locator(".graph-stats")).toContainText(expectedStats);

		// The layout is too dense to address a specific node from the DOM, so
		// probe a small grid around the middle of the canvas until a node is hit.
		const box = await page.locator("canvas.graph-canvas").boundingBox();
		expect(box).toBeTruthy();
		let hit = null;
		const fx = [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7];
		const fy = [0.5, 0.42, 0.58, 0.34, 0.66];
		for (const y of fy) {
			for (const x of fx) {
				const cx = box.x + box.width * x;
				const cy = box.y + box.height * y;
				await page.mouse.click(cx, cy);
				if (await page.locator(".graph-detail").isVisible().catch(() => false)) {
					hit = { cx, cy };
					break;
				}
			}
			if (hit) break;
		}
		expect(hit, "clicking a node on the canvas selects it").toBeTruthy();
		const selectedTitle = (await page.locator(".graph-detail strong").textContent())?.trim();
		expect(selectedTitle).toBeTruthy();
		// Selected node is drawn larger on canvas; the detail panel's Open works.
		await page.locator(".graph-detail button").click();
		await expect(page).toHaveURL(/\/entity\//);
		await expect(page.locator(".entity-detail-title:visible")).toContainText(selectedTitle);

		// Double-clicking a node on the canvas opens it directly.
		await page.locator(".sidebar-link", { hasText: "Graph" }).click();
		await expect(page).toHaveURL(/\/graph/);
		await expect(page.locator(".graph-canvas-wrap")).toHaveAttribute(
			"data-graph-ready",
			"true",
		);
		await page.mouse.dblclick(hit.cx, hit.cy);
		await expect(page).toHaveURL(/\/entity\//);
		await expect(page.locator(".entity-detail-title:visible")).toContainText(selectedTitle);
	} finally {
		await cleanupEntities(request, ids);
	}
});
