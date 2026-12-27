import { test, expect } from "@playwright/test";

// Graph view regression coverage for the Barnes-Hut layout rewrite.
// 1) Small graphs keep the original SVG DOM structure: one <line> per edge and
//    <g>/<circle>/<text> per node, orphan coloring, title labels,
//    click-to-select + detail panel, double-click-to-open, tag filter.
// 2) Graphs over 400 nodes switch to the canvas renderer (worker layout).
//    Canvas mode stays keyboard-operable (arrows/Home/End/Enter/Space/Escape),
//    announces the selection through a live region, keeps mouse click-select /
//    detail panel / double-click-open, and tag filtering still switches
//    between canvas and SVG subsets. Every entity created here is permanently
//    deleted in a finally block.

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

test("graph view: SVG nodes/lines, orphan coloring, click/double-click, tag filter", async ({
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
		// Original SVG DOM structure: one <line> per edge, one <g> per node.
		await expect(page.locator(".graph-svg line")).toHaveCount(graph.edges.length);
		await expect(page.locator(".graph-svg g")).toHaveCount(graph.nodes.length);
		await expect(page.locator(".graph-svg path")).toHaveCount(0);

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

test("graph view: 400+ nodes canvas supports keyboard, mouse, a11y, tag filter", async ({
	page,
	request,
	browser,
}) => {
	test.setTimeout(60000);
	const stamp = Date.now();
	const suffix = String(stamp).slice(-6);
	const tag = `glbig${suffix}`;
	const ids = [];
	try {
		// 401 notes triggers the canvas renderer (> SVG_NODE_LIMIT 400); the
		// first one carries a unique tag for the canvas -> SVG filter switch.
		for (let start = 0; start < 401; start += 40) {
			const batch = [];
			for (let i = start; i < Math.min(401, start + 40); i++) {
				const data = { type: "note", title: `GL${i} ${suffix}` };
				if (i === 0) data.tags = [tag];
				batch.push(
					createEntity(request, data).then((id) => {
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

		const openGraphFromSidebar = async () => {
			await page.locator(".sidebar-link", { hasText: "Graph" }).click();
			await expect(page).toHaveURL(/\/graph/);
			await expect(page.locator(".graph-canvas-wrap")).toHaveAttribute(
				"data-graph-ready",
				"true",
			);
			await expect(page.locator("canvas.graph-canvas")).toBeVisible();
		};

		await page.goto("/graph");
		await expect(page.locator(".graph-canvas-wrap")).toHaveAttribute(
			"data-graph-ready",
			"true",
		);
		const canvas = page.locator("canvas.graph-canvas");
		await expect(canvas).toBeVisible();
		await expect(page.locator(".graph-svg")).toHaveCount(0);
		await expect(page.locator(".graph-stats")).toContainText(expectedStats);
		// Accessible semantics: focusable graph widget + help text + live region.
		await expect(canvas).toHaveAttribute("tabindex", "0");
		await expect(canvas).toHaveAttribute("role", "application");
		await expect(canvas).toHaveAttribute(
			"aria-label",
			`Graph of ${graph.nodes.length} nodes and ${graph.edges.length} links`,
		);
		await expect(canvas).toHaveAttribute("aria-describedby", /.+/);
		await expect(page.locator(".graph-help")).toContainText("Left and Right arrow keys");
		await expect(page.locator(".graph-live")).toHaveText("");

		// Keyboard: arrows select a node, live region announces it, Escape clears.
		await canvas.focus();
		await expect(canvas).toBeFocused();
		await page.keyboard.press("ArrowRight");
		await expect(page.locator(".graph-detail")).toBeVisible();
		const kbFirst = (await page.locator(".graph-detail strong").textContent())?.trim();
		expect(kbFirst).toBeTruthy();
		await expect(page.locator(".graph-live")).toContainText(`Selected ${kbFirst}`);
		await page.keyboard.press("Escape");
		await expect(page.locator(".graph-detail")).toHaveCount(0);
		await expect(page.locator(".graph-live")).toHaveText("");
		// ArrowLeft with no selection lands on the last node; Enter opens it.
		await page.keyboard.press("ArrowLeft");
		await expect(page.locator(".graph-detail")).toBeVisible();
		const kbLast = (await page.locator(".graph-detail strong").textContent())?.trim();
		expect(kbLast).toBeTruthy();
		await expect(page.locator(".graph-live")).toContainText(`Selected ${kbLast}`);
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(/\/entity\//);
		await expect(page.locator(".entity-detail-title:visible")).toContainText(kbLast);

		// Mouse: clicking a node selects it; the detail panel's Open works.
		await openGraphFromSidebar();
		const box = await canvas.boundingBox();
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
		await expect(page.locator(".graph-live")).toContainText(`Selected ${selectedTitle}`);
		await page.locator(".graph-detail button").click();
		await expect(page).toHaveURL(/\/entity\//);
		await expect(page.locator(".entity-detail-title:visible")).toContainText(selectedTitle);

		// Double-clicking a node on the canvas opens it directly.
		await openGraphFromSidebar();
		await page.mouse.dblclick(hit.cx, hit.cy);
		await expect(page).toHaveURL(/\/entity\//);
		await expect(page.locator(".entity-detail-title:visible")).toContainText(selectedTitle);

		// Tag filter on the large graph: 1 tagged node -> SVG subset, All -> canvas.
		await openGraphFromSidebar();
		await expect(page.locator(".filter-chip", { hasText: `#${tag}` })).toBeVisible();
		await page.locator(".filter-chip", { hasText: `#${tag}` }).click();
		const tagged = await (await request.get(`${API}/graph?tag=${tag}`)).json();
		expect(tagged.nodes.length).toBe(1);
		await expect(page.locator(".graph-stats")).toContainText(
			`${tagged.nodes.length} nodes · ${tagged.edges.length} links`,
		);
		await expect(page.locator(".graph-svg g", { hasText: `GL0 ${suffix}` })).toBeVisible();
		await expect(page.locator("canvas.graph-canvas")).toHaveCount(0);
		await page.locator(".filter-chip", { hasText: "All" }).click();
		await expect(page.locator(".graph-stats")).toContainText(expectedStats);
		await expect(page.locator("canvas.graph-canvas")).toBeVisible();

		// Rapid filter switching: a slow earlier response must not overwrite the
		// later "All" result once it finally arrives.
		await page.route("**/api/graph?tag=*", async (route) => {
			await new Promise((r) => setTimeout(r, 250));
			await route.continue();
		});
		await page.locator(".filter-chip", { hasText: `#${tag}` }).click();
		await page.locator(".filter-chip", { hasText: "All" }).click();
		await expect(page.locator(".graph-stats")).toContainText(expectedStats);
		await page.waitForTimeout(450);
		await expect(page.locator(".graph-stats")).toContainText(expectedStats);
		await expect(page.locator("canvas.graph-canvas")).toBeVisible();

		const origin = new URL(page.url()).origin;

		// Worker unavailable (Worker === undefined): sync main-thread fallback
		// still renders the canvas and keyboard selection works.
		const noWorkerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
		try {
			await noWorkerCtx.addInitScript(() => {
				Object.defineProperty(window, "Worker", {
					value: undefined,
					configurable: true,
					writable: true,
				});
			});
			const fp = await noWorkerCtx.newPage();
			const errors = [];
			fp.on("pageerror", (e) => errors.push(String(e)));
			await fp.goto(`${origin}/graph`);
			await expect(fp.locator(".graph-canvas-wrap")).toHaveAttribute(
				"data-graph-ready",
				"true",
				{ timeout: 15000 },
			);
			await expect(fp.locator("canvas.graph-canvas")).toBeVisible();
			await expect(fp.locator(".graph-stats")).toContainText(expectedStats);
			await fp.locator("canvas.graph-canvas").focus();
			await fp.keyboard.press("ArrowRight");
			await expect(fp.locator(".graph-detail")).toBeVisible();
			await expect(fp.locator(".graph-live")).toContainText("Selected ");
			expect(errors).toEqual([]);
		} finally {
			await noWorkerCtx.close();
		}

		// Worker constructor throws: catch path falls back to sync too.
		const throwWorkerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
		try {
			await throwWorkerCtx.addInitScript(() => {
				window.Worker = function () {
					throw new Error("workers disabled");
				};
			});
			const tp = await throwWorkerCtx.newPage();
			const errors = [];
			tp.on("pageerror", (e) => errors.push(String(e)));
			await tp.goto(`${origin}/graph`);
			await expect(tp.locator(".graph-canvas-wrap")).toHaveAttribute(
				"data-graph-ready",
				"true",
				{ timeout: 15000 },
			);
			await expect(tp.locator("canvas.graph-canvas")).toBeVisible();
			await expect(tp.locator(".graph-stats")).toContainText(expectedStats);
			expect(errors).toEqual([]);
		} finally {
			await throwWorkerCtx.close();
		}

		// Forced-colors + reduced-motion: canvas paints with resolved system
		// colors (non-blank pixels) and no page errors.
		const hcCtx = await browser.newContext({
			viewport: { width: 1280, height: 800 },
			forcedColors: "active",
			reducedMotion: "reduce",
		});
		try {
			const hp = await hcCtx.newPage();
			const errors = [];
			hp.on("pageerror", (e) => errors.push(String(e)));
			await hp.goto(`${origin}/graph`);
			await expect(hp.locator(".graph-canvas-wrap")).toHaveAttribute(
				"data-graph-ready",
				"true",
				{ timeout: 15000 },
			);
			const hc = await hp.evaluate(() => {
				const c = document.querySelector("canvas.graph-canvas");
				const g = c.getContext("2d");
				const forced = matchMedia("(forced-colors: active)").matches;
				const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
				const data = g.getImageData(0, 0, c.width, c.height).data;
				let nonEmpty = 0;
				for (let i = 3; i < data.length; i += 4 * 97) if (data[i] !== 0) nonEmpty++;
				return { forced, reduce, nonEmpty };
			});
			expect(hc.forced).toBe(true);
			expect(hc.reduce).toBe(true);
			expect(hc.nonEmpty).toBeGreaterThan(0);
			expect(errors).toEqual([]);
		} finally {
			await hcCtx.close();
		}
	} finally {
		await cleanupEntities(request, ids);
	}
});
