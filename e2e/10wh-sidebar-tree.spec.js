import { test, expect } from "@playwright/test";

const stamp = Date.now();
const API = "http://localhost:3001";
const CAP = 80;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function cleanupNote(request, id) {
	await request.delete(`${API}/api/entities/${id}/permanent`);
}

test("sidebar page tree caps rendered roots and reveals the rest on demand", async ({
	page,
	request,
}) => {
	const created = [];
	const createdIds = [];
	try {
		// Create enough root pages to push past the default cap (small.db has ~23)
		const titles = Array.from(
			{ length: 110 },
			(_, i) => `Zzz Cap ${stamp} ${String(i).padStart(3, "0")}`,
		);
		const responses = await Promise.all(
			titles.map((title) =>
				request.post(`${API}/api/entities`, {
					data: { type: "note", title },
				}),
			),
		);
		const createdEntities = await Promise.all(
			responses.map(async (r) => {
				expect(r.ok()).toBeTruthy();
				return r.json();
			}),
		);
		created.push(...createdEntities.map((e) => e.id));
		createdIds.push(...created.map((id) => id));
		const farParent = createdEntities[createdEntities.length - 1];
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
		const all = await (await request.get(`${API}/api/entities`)).json();
		const notes = all.filter((e) => e.type === "note" && !DATE_RE.test(e.title || ""));
		const noteIds = new Set(notes.map((e) => e.id));
		const rootCount = notes.filter(
			(e) => !e.parent_id || !noteIds.has(e.parent_id),
		).length;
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

		// Show all reveals every root, and the far page can be opened
		await showAllBtn.click();
		await expect(showAllBtn).toHaveText("Show less");
		await expect(page.locator(".tree-row")).toHaveCount(rootCount);
		const farRow = page.locator(".tree-row", { hasText: farTitle });
		await expect(farRow).toHaveCount(1);
		await farRow.click();
		await expect(page).toHaveURL(new RegExp(`/entity/${farParent.id}$`));
		await expect(page.locator(".entity-detail-title")).toHaveText(farTitle);

		// Show less collapses back to the capped slice
		await expect(showAllBtn).toHaveText("Show less");
		await showAllBtn.click();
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
		await expect(page.locator(".tree-row", { hasText: farTitle })).toHaveCount(1);
		await expect(page.locator(".tree-row", { hasText: childTitle })).toHaveCount(1);
	} finally {
		// Permanent cleanup of everything created above (child first, then roots)
		for (const id of [...createdIds].reverse()) {
			await cleanupNote(request, id).catch(() => {});
		}
	}
});
