import { test, expect } from "@playwright/test";

// Opening a page whose content mounts React node views (toc block) must not
// trip React's "flushSync called from inside a lifecycle method" warning —
// the initial setContent runs deferred past the commit phase.
test("opening a page with node views logs no flushSync warning", async ({
	page,
	request,
}) => {
	const title = `Smoke flushsync ${Date.now()}`;
	const create = await request.post("http://localhost:3001/api/entities", {
		data: {
			type: "note",
			title,
			content: JSON.stringify({
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [{ type: "text", text: "hello" }],
					},
					{ type: "toc" },
				],
			}),
		},
	});
	expect(create.ok()).toBeTruthy();
	const id = (await create.json()).id;

	const warnings = [];
	page.on("console", (msg) => {
		if (msg.type() === "warning" || msg.type() === "error") {
			warnings.push(msg.text());
		}
	});
	page.on("pageerror", (err) => warnings.push(String(err)));

	try {
		await page.goto(`/entity/${id}`);
		// Editor + node view mounted
		await expect(page.locator(".ProseMirror")).toBeVisible();
		await expect(page.locator(".ProseMirror")).toContainText("hello");
		await page.waitForTimeout(1000);
		expect(warnings.filter((w) => /flushSync/.test(w))).toEqual([]);
	} finally {
		await request.delete(
			`http://localhost:3001/api/entities/${id}/permanent`,
		);
	}
});
