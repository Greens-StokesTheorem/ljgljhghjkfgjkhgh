import { test, expect } from "@playwright/test";

// July 4th and Thanksgiving are dashboard countdowns derived from date math,
// not calendar events. The rule under test: the card points at the occurrence
// ON the day (hero slot reads "Today"), and rolls to NEXT YEAR the day after —
// with no writes, no job, and no reload required beyond a re-render.
//
// Time is faked per step with page.clock, so these assertions never depend on
// the real calendar date. Read-only test: creates nothing, deletes nothing.

const at = (iso) => new Date(`${iso}T12:00:00`);

test("yearly countdowns read Today on the day and roll the day after", async ({ page }) => {
	// --- July 4th, 2026: the day itself ---
	await page.clock.install({ time: at("2026-07-04") });
	await page.goto("/");
	const july = page.locator(".countdown-item.usa");
	await expect(july).toBeVisible();
	await expect(july.locator(".countdown-date")).toHaveText("2026-07-04");
	await expect(july.locator(".countdown-badge")).toContainText("Today");
	await expect(july.locator(".countdown-big-num")).toHaveText("Today");
	await expect(july.locator(".countdown-big-label")).toHaveText("is here");
	// Thanksgiving is still ahead this year
	await expect(page.locator(".countdown-item.thanks .countdown-date")).toHaveText(
		"2026-11-26",
	);

	// --- July 5th, 2026: the day after → next year, no click needed ---
	await page.clock.setFixedTime(at("2026-07-05"));
	await page.reload();
	await expect(page.locator(".countdown-item.usa .countdown-date")).toHaveText("2027-07-04");
	await expect(page.locator(".countdown-item.usa .countdown-big-num")).toHaveText("364");
	await expect(page.locator(".countdown-item.thanks .countdown-date")).toHaveText(
		"2026-11-26",
	);

	// --- Thanksgiving day itself, then the day after ---
	await page.clock.setFixedTime(at("2026-11-26"));
	await page.reload();
	await expect(page.locator(".countdown-item.thanks .countdown-date")).toHaveText(
		"2026-11-26",
	);
	await expect(page.locator(".countdown-item.thanks .countdown-big-num")).toHaveText("Today");

	await page.clock.setFixedTime(at("2026-11-27"));
	await page.reload();
	await expect(page.locator(".countdown-item.thanks .countdown-date")).toHaveText(
		"2027-11-25",
	);
	await expect(page.locator(".countdown-item.usa .countdown-date")).toHaveText("2027-07-04");
});

// Both yearly cards are pinned: a pile of nearer prop countdowns fills the
// remaining slots but can never squeeze the two holidays out of the list.
test("yearly countdowns stay visible when nearer countdowns fill the list", async ({
	page,
	request,
}) => {
	const stamp = Date.now();
	const titles = Array.from({ length: 7 }, (_, i) => `ZZCOUNT ${i} ${stamp}`);
	const created = [];
	try {
		for (const title of titles) {
			const res = await request.post("http://localhost:3001/api/entities", {
				data: { title, type: "note", props: { Countdown: "2026-10-01" } },
			});
			expect(res.ok()).toBeTruthy();
			created.push((await res.json()).id);
		}

		await page.clock.install({ time: at("2026-09-23") });
		await page.goto("/");
		await expect(page.locator(".countdown-item")).toHaveCount(6);
		await expect(page.locator(".countdown-item.usa")).toBeVisible();
		await expect(page.locator(".countdown-item.thanks")).toBeVisible();
	} finally {
		for (const id of created) {
			await request.delete(`http://localhost:3001/api/entities/${id}/permanent`);
		}
	}
});
