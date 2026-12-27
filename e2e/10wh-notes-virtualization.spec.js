import { test, expect } from "@playwright/test";

// 10WH notes virtualization: large note sets render incrementally (bounded
// DOM), scroll/load-more appends chunks, search resets to the first chunk and
// finds far notes, and favorite toggles stay fast and bounded. Small accounts
// keep rendering every card (no load-more sentinel).
test.describe.configure({ timeout: 120000 });

const stamp = Date.now();
const API = "http://localhost:3001/api";

function doc(text) {
	return JSON.stringify({
		type: "doc",
		content: [{ type: "paragraph", content: [{ type: "text", text }] }],
	});
}

async function createManyNotes(request, count, prefix) {
	const ids = [];
	const batch = 20;
	for (let start = 0; start < count; start += batch) {
		const end = Math.min(count, start + batch);
		const reqs = [];
		for (let i = start; i < end; i++) {
			reqs.push(
				request.post(`${API}/entities`, {
					data: {
						type: "note",
						title: `${prefix} ${String(i).padStart(3, "0")}`,
						content: doc(`virtbody${stamp} note body ${i}`),
					},
				}),
			);
		}
		const resList = await Promise.all(reqs);
		for (const res of resList) {
			expect(res.ok()).toBeTruthy();
			ids.push((await res.json()).id);
		}
	}
	return ids;
}

async function deleteAll(request, ids) {
	for (let i = 0; i < ids.length; i += 25) {
		await Promise.all(
			ids
				.slice(i, i + 25)
				.map((id) =>
					request
						.delete(`${API}/entities/${id}/permanent`)
						.catch(() => {}),
				),
		);
	}
}

test("large note sets render a bounded window, append chunks, reset/search, and favorite fast", async ({
	page,
	request,
}) => {
	const prefix = `10whVirt ${stamp}`;
	const ids = await createManyNotes(request, 330, prefix);
	try {
		await page.goto("/notes");
		await expect(
			page.locator(".notes-grid .note-card").first(),
		).toBeVisible();

		// Only the first chunk mounts; the header still reports the full total.
		await expect(page.locator(".notes-grid .note-card")).toHaveCount(80);
		await expect(page.locator(".notes-loadmore")).toBeVisible();
		await expect(page.locator(".notes-loadmore-status")).toContainText(
			"Showing 80 of",
		);
		const countText = await page.locator(".notes-count").textContent();
		const total = Number((countText.match(/(\d+)\s+notes/) || [])[1]);
		expect(total).toBeGreaterThanOrEqual(330);
		expect(total).toBeGreaterThan(300);

		// Scrolling the sentinel into view appends the next chunk.
		await page.locator(".notes-loadmore").scrollIntoViewIfNeeded();
		await expect(page.locator(".notes-grid .note-card")).toHaveCount(160);
		await expect(page.locator(".notes-loadmore-status")).toContainText(
			"Showing 160 of",
		);

		// Explicit Load more fallback appends another chunk.
		await page.locator(".notes-load-more").click();
		await expect(page.locator(".notes-grid .note-card")).toHaveCount(240);
		await expect(page.locator(".notes-loadmore-status")).toContainText(
			"Showing 240 of",
		);

		// Search finds the oldest fixture note even though it is far beyond the
		// rendered window, and renders only the matching result.
		const farTitle = `${prefix} 000`;
		const searchInput = page.locator(".notes-primary-search input");
		await searchInput.fill(farTitle);
		await expect(page.locator(".notes-grid .note-card")).toHaveCount(1);
		await expect(page.locator(".notes-grid .note-card")).toContainText(
			farTitle,
		);
		await expect(page.locator(".notes-count")).toContainText("1 notes");
		await expect(page.locator(".notes-loadmore")).toHaveCount(0);

		// Clearing search resets the rendered window back to the first chunk.
		await searchInput.fill("");
		await expect(page.locator(".notes-grid .note-card")).toHaveCount(80);
		await expect(page.locator(".notes-count")).toContainText(
			`${total} notes`,
		);

		// Favorite toggle only patches the bounded window and stays responsive.
		await page.evaluate(() => window.scrollTo(0, 0));
		const star = page.locator(".notes-grid .note-card .note-star").first();
		const wasOn = await star.evaluate((el) => el.classList.contains("on"));
		const waitStar = (expectedOn) =>
			page.waitForFunction(
				({ expectedOn }) => {
					const el = document.querySelector(
						".notes-grid .note-card .note-star",
					);
					return !!el && el.classList.contains("on") === expectedOn;
				},
				{ expectedOn },
				{ timeout: 10000 },
			);
		const t0 = Date.now();
		await star.click();
		await waitStar(!wasOn);
		const favMs = Date.now() - t0;
		expect(favMs).toBeLessThan(3000);
		await expect(page.locator(".notes-grid .note-card")).toHaveCount(80);
		// Toggle back to the original state.
		await page.locator(".notes-grid .note-card .note-star").first().click();
		await waitStar(wasOn);
		await expect(page.locator(".notes-grid .note-card")).toHaveCount(80);

		// List and Gallery views are chunked too.
		await page.locator(".view-toggle-btn", { hasText: "List" }).click();
		await expect(page.locator(".notes-list .note-list-row")).toHaveCount(
			80,
		);
		await expect(page.locator(".notes-loadmore-status")).toContainText(
			"Showing 80 of",
		);
		await page.locator(".view-toggle-btn", { hasText: "Gallery" }).click();
		await expect(page.locator(".notes-gallery .gallery-card")).toHaveCount(
			80,
		);
		await page.locator(".view-toggle-btn", { hasText: "Grid" }).click();
		await expect(page.locator(".notes-grid .note-card")).toHaveCount(80);
		await expect(page.locator(".error-boundary")).toHaveCount(0);
	} finally {
		await deleteAll(request, ids);
	}
});

test("small note sets keep rendering every card without a load-more sentinel", async ({
	page,
}) => {
	await page.goto("/notes");
	await expect(page.locator(".notes-grid .note-card").first()).toBeVisible();
	const countText = await page.locator(".notes-count").textContent();
	const total = Number((countText.match(/(\d+)\s+notes/) || [])[1]);
	expect(total).toBeLessThanOrEqual(300);
	await expect(page.locator(".notes-grid .note-card")).toHaveCount(total);
	await expect(page.locator(".notes-loadmore")).toHaveCount(0);
	await expect(page.locator(".error-boundary")).toHaveCount(0);
});
