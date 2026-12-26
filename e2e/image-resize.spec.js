import { test, expect } from "@playwright/test";

// 1px PNG — inline base64 so the test needs no upload round-trip
const PIXEL =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

// Uploaded images must actually LOAD (not just insert with a plausible src).
// Regression: the Vite dev proxy only covered /api, so /uploads/* 404d in
// dev while working in prod — every upload rendered as a broken glyph.
test("uploaded images load instead of rendering broken", async ({
	page,
	request,
}) => {
	const title = `Smoke imgload ${Date.now()}`;
	const create = await request.post("http://localhost:3001/api/entities", {
		data: { type: "note", title },
	});
	expect(create.ok()).toBeTruthy();
	const id = (await create.json()).id;
	let uploaded = null;

	try {
		await page.goto(`/entity/${id}`);
		await page.locator(".ProseMirror").click();
		await page
			.locator('input[type="file"][accept="image/*"]')
			.setInputFiles({
				name: "pixel.png",
				mimeType: "image/png",
				buffer: Buffer.from(
					"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
					"base64",
				),
			});
		const img = page.locator("img.tiptap-image");
		await expect(img).toBeVisible();
		const src = await img.getAttribute("src");
		expect(src).toMatch(/^\/uploads\/.+\.png$/);
		await expect
			.poll(() => img.evaluate((el) => el.naturalWidth), {
				timeout: 8000,
			})
			.toBeGreaterThan(0);
		uploaded = src.split("/").pop();
	} finally {
		await request.delete(
			`http://localhost:3001/api/entities/${id}/permanent`,
		);
		if (uploaded) {
			const fs = await import("fs");
			fs.unlink(`backend/uploads/${uploaded}`, () => {});
		}
	}
});

// Image resize: clicking an image reveals the size bar; picking 50% narrows
// the rendered image and persists the width through save + reload.
test("image size bar resizes and persists", async ({ page, request }) => {
	const title = `Smoke imgsize ${Date.now()}`;
	const create = await request.post("http://localhost:3001/api/entities", {
		data: {
			type: "note",
			title,
			content: JSON.stringify({
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [{ type: "text", text: "pic below" }],
					},
					{ type: "image", attrs: { src: PIXEL } },
				],
			}),
		},
	});
	expect(create.ok()).toBeTruthy();
	const id = (await create.json()).id;

	try {
		await page.goto(`/entity/${id}`);
		const img = page.locator("img.tiptap-image");
		await expect(img).toBeVisible();

		// Select the image → size bar appears with 100% active (default)
		await img.click();
		const bar = page.locator(".img-size-bar");
		await expect(bar).toBeVisible();
		await expect(
			bar.locator(".table-ctl", { hasText: "100%" }),
		).toHaveClass(/active/);

		// Pick 50% → rendered image narrows immediately
		await bar.locator(".table-ctl", { hasText: "50%" }).click();
		await expect(img).toHaveAttribute("style", /width:\s*50%/);

		// Debounced save persists the width attr to the backend…
		await page.waitForTimeout(4000);
		const saved = await (
			await request.get(`http://localhost:3001/api/entities/${id}`)
		).json();
		const savedImg = JSON.parse(saved.content).content.find(
			(n) => n.type === "image",
		);
		expect(String(savedImg.attrs.width)).toBe("50");

		// …and it survives a full reload via data-width parsing
		await page.reload();
		await expect(page.locator("img.tiptap-image")).toHaveAttribute(
			"style",
			/width:\s*50%/,
		);
	} finally {
		await request.delete(
			`http://localhost:3001/api/entities/${id}/permanent`,
		);
	}
});
