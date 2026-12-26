import { test, expect } from "@playwright/test";

const stamp = Date.now();
const API = "http://localhost:3001";
const CAP = 80;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function cleanupNote(request, id) {
	await request.delete(`${API}/api/entities/${id}/permanent`);
}

async function createRoots(request, prefix, count, extra) {
	const titles = Array.from(
		{ length: count },
		(_, i) => `${prefix} ${stamp} ${String(i).padStart(3, "0")}`,
	);
	const responses = await Promise.all(
		titles.map((title) =>
			request.post(`${API}/api/entities`, {
				data: { type: "note", title },
			}),
		),
	);
	const entities = await Promise.all(
		responses.map(async (r) => {
			expect(r.ok()).toBeTruthy();
			return r.json();
		}),
	);
	if (extra) await extra(entities);
	return entities;
}

async function rootCountOf(request) {
	const all = await (await request.get(`${API}/api/entities`)).json();
	const notes = all.filter(
		(e) => e.type === "note" && !DATE_RE.test(e.title || ""),
	);
	const noteIds = new Set(notes.map((e) => e.id));
	return {
		roots: notes.filter((e) => !e.parent_id || !noteIds.has(e.parent_id)),
	};
}

test("sidebar page tree caps rendered roots, persists Show all, and reveals the rest on demand", async ({
	page,
	request,
}) => {
	const createdIds = [];
	try {
		// Create enough root pages to push past the default cap (small.db has ~23)
		const created = await createRoots(request, "Zzz Cap", 110);
		createdIds.push(...created.map((e) => e.id));
		const farParent = created[created.length - 1];
		const farTitle = farParent.title;

		// Child under the page that sorts past the cap, and a favorite on it
		const childTitle = `Zzz Cap Child ${stamp}`;
		const childRes = await request.post(`${API}/api/entities`, {
			data: { type: "note", title: childTitle, parent_id: farParent.id },
		});
		expect(childRes.ok()).toBeTruthy();
		const child = await childRes.json();
		createdIds.push(child.id);
		await request.put(`${API}/api/entities/${farParent.id}`, {
			data: { favorited: 1 },
		});

		// Compute the exact expected root count from the API
		const { roots } = await rootCountOf(request);
		const rootCount = roots.length;
		expect(rootCount).toBeGreaterThan(CAP);

		await page.goto("/");

		// Default: only the first CAP root rows render, with a Show all button
		await expect(page.locator(".tree-row")).toHaveCount(CAP);
		await expect(
			page.locator(".tree-row", { hasText: farTitle }),
		).toHaveCount(0);
		const showAllBtn = page.locator(".tree-show-all");
		await expect(showAllBtn).toBeVisible();
		await expect(showAllBtn).toHaveText(`Show all ${rootCount} pages`);

		// Favorites still lists the starred page even though its tree row is capped
		await expect(
			page
				.locator(".sidebar-section", { hasText: "Favorites" })
				.locator(".category-item", { hasText: farTitle }),
		).toBeVisible();

		// Show all reveals every root and survives a reload (ss-tree-show-all)
		await showAllBtn.click();
		await expect(showAllBtn).toHaveText("Show less");
		await expect(page.locator(".tree-row")).toHaveCount(rootCount);
		expect(
			await page.evaluate(() => localStorage.getItem("ss-tree-show-all")),
		).toBe("1");
		await page.reload();
		await expect(showAllBtn).toHaveText("Show less");
		await expect(page.locator(".tree-row")).toHaveCount(rootCount);

		// The far page opens from the expanded list
		const farRow = page.locator(".tree-row", { hasText: farTitle });
		await expect(farRow).toHaveCount(1);
		await farRow.click();
		await expect(page).toHaveURL(new RegExp(`/entity/${farParent.id}$`));
		await expect(page.locator(".entity-detail-title")).toHaveText(farTitle);

		// Show less collapses to the capped slice, but the selected page past
		// the cap stays pinned into the visible roots
		await showAllBtn.click();
		await expect(showAllBtn).toHaveText(`Show all ${rootCount} pages`);
		await expect(page.locator(".tree-row")).toHaveCount(CAP + 1);
		await expect(page.locator(".tree-row", { hasText: farTitle })).toHaveCount(
			1,
		);
		expect(
			await page.evaluate(() => localStorage.getItem("ss-tree-show-all")),
		).toBe("0");

		// Back to the dashboard (no selected page): the slice is just the cap again
		await page.locator(".sidebar-brand").click();
		await expect(page.locator(".tree-row")).toHaveCount(CAP);
		await expect(
			page.locator(".tree-row", { hasText: farTitle }),
		).toHaveCount(0);

		// A reload keeps the collapsed choice (Show less persisted)
		await page.reload();
		await expect(showAllBtn).toHaveText(`Show all ${rootCount} pages`);
		await expect(page.locator(".tree-row")).toHaveCount(CAP);

		// A persisted expanded page past the cap pins its root into the slice
		await page.addInitScript((id) => {
			try {
				localStorage.setItem("ss-tree-expanded", JSON.stringify([id]));
			} catch {}
		}, farParent.id);
		await page.reload();
		// 80 capped roots + the pinned root + its expanded child
		await expect(page.locator(".tree-row")).toHaveCount(CAP + 2);
		await expect(page.locator(".tree-row", { hasText: farTitle })).toHaveCount(
			1,
		);
		await expect(
			page.locator(".tree-row", { hasText: childTitle }),
		).toHaveCount(1);
	} finally {
		// Permanent cleanup of everything created above (child first, then roots)
		for (const id of [...createdIds].reverse()) {
			await cleanupNote(request, id).catch(() => {});
		}
	}
});

test("a selected page beyond the cap is pinned into the sidebar slice", async ({
	page,
	request,
}) => {
	const createdIds = [];
	try {
		const created = await createRoots(request, "Zzz Pin", 110);
		createdIds.push(...created.map((e) => e.id));
		const beyondA = created[created.length - 1];
		const beyondB = created[created.length - 2];
		// Favorite beyondB so we can switch to it from the Favorites section
		await request.put(`${API}/api/entities/${beyondB.id}`, {
			data: { favorited: 1 },
		});

		// Both chosen pages must sort past the cap so pinning is what shows them
		const { roots } = await rootCountOf(request);
		const sorted = [...roots].sort((a, b) =>
			(a.title || "").localeCompare(b.title || ""),
		);
		const rootCount = sorted.length;
		expect(rootCount).toBeGreaterThan(CAP);
		expect(
			sorted.findIndex((e) => e.id === beyondA.id),
		).toBeGreaterThanOrEqual(CAP);
		expect(
			sorted.findIndex((e) => e.id === beyondB.id),
		).toBeGreaterThanOrEqual(CAP);

		// Opening a page past the cap (fresh tab, deep link) pins its root row
		await page.goto(`/entity/${beyondA.id}`);
		await expect(page.locator(".entity-detail-title")).toHaveText(
			beyondA.title,
		);
		await expect(page.locator(".tree-row")).toHaveCount(CAP + 1);
		await expect(
			page.locator(".tree-row", { hasText: beyondA.title }),
		).toHaveCount(1);
		const showAllBtn = page.locator(".tree-show-all");
		await expect(showAllBtn).toHaveText(`Show all ${rootCount} pages`);

		// The selected pin survives a reload (active tab is persisted)
		await page.reload();
		await expect(page.locator(".entity-detail-title")).toHaveText(
			beyondA.title,
		);
		await expect(page.locator(".tree-row")).toHaveCount(CAP + 1);
		await expect(
			page.locator(".tree-row", { hasText: beyondA.title }),
		).toHaveCount(1);

		// Switching to another page past the cap (from Favorites) moves the pin
		await page
			.locator(".sidebar-section", { hasText: "Favorites" })
			.locator(".category-item", { hasText: beyondB.title })
			.click();
		await expect(page).toHaveURL(new RegExp(`/entity/${beyondB.id}$`));
		await expect(page.locator(".entity-detail-title")).toHaveText(
			beyondB.title,
		);
		await expect(page.locator(".tree-row")).toHaveCount(CAP + 1);
		await expect(
			page.locator(".tree-row", { hasText: beyondB.title }),
		).toHaveCount(1);
		await expect(
			page.locator(".tree-row", { hasText: beyondA.title }),
		).toHaveCount(0);
	} finally {
		for (const id of [...createdIds].reverse()) {
			await cleanupNote(request, id).catch(() => {});
		}
	}
});
