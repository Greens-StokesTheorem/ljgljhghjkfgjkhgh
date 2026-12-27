import { test, expect } from "@playwright/test";
import fs from "fs";
import path from "path";

const stamp = Date.now();
const API = "http://localhost:3001/api";

async function permDelete(request, id) {
	if (!id) return;
	await request.delete(`${API}/entities/${id}/permanent`);
}

async function createEntity(request, data) {
	const res = await request.post(`${API}/entities`, {
		data: { type: "note", ...data },
	});
	expect(res.ok()).toBeTruthy();
	return (await res.json()).id;
}

async function checkUploads(request) {
	const res = await request.get(`${API}/uploads/check`);
	expect(res.ok()).toBeTruthy();
	return (await res.json()).missing;
}

test("uploads check returns [] on a clean workspace", async ({ request }) => {
	const missing = await checkUploads(request);
	expect(missing).toEqual([]);
});

test("uploads check finds missing content + cover refs, keeps valid files, ignores external URLs", async ({
	request,
}) => {
	const ids = [];
	let uploadedFile = null;
	try {
		// A real upload in backend/uploads must not be reported missing.
		const png =
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
		const upRes = await request.post(`${API}/uploads`, {
			data: { name: `10wh-valid-${stamp}.png`, data: png },
		});
		expect(upRes.status()).toBe(201);
		const validUrl = (await upRes.json()).url;
		uploadedFile = validUrl.split("/").pop();

		const missingContent = `10wh-missing-content-${stamp}.png`;
		const missingCover = `10wh-missing-cover-${stamp}.jpg`;
		const missingTrashed = `10wh-trashed-${stamp}.gif`;

		// Missing ref inside content.
		ids.push(
			await createEntity(request, {
				title: `10WH Missing Content ${stamp}`,
				content: JSON.stringify({
					type: "doc",
					content: [
						{
							type: "image",
							attrs: { src: `/uploads/${missingContent}` },
						},
					],
				}),
			}),
		);

		// Missing ref in the cover column.
		ids.push(
			await createEntity(request, {
				title: `10WH Missing Cover ${stamp}`,
				cover: `/uploads/${missingCover}`,
			}),
		);

		// Valid upload referenced from both content and cover -> not missing.
		ids.push(
			await createEntity(request, {
				title: `10WH Valid Upload ${stamp}`,
				content: JSON.stringify({
					type: "doc",
					content: [
						{
							type: "image",
							attrs: { src: validUrl },
						},
					],
				}),
				cover: validUrl,
			}),
		);

		// External cover URL -> ignored.
		ids.push(
			await createEntity(request, {
				title: `10WH External Cover ${stamp}`,
				cover: "https://example.com/not-an-upload.png",
			}),
		);

		// Non-image /uploads/ path -> ignored (same regex semantics as before).
		ids.push(
			await createEntity(request, {
				title: `10WH Non-Image Path ${stamp}`,
				content: JSON.stringify({
					type: "doc",
					content: [{ type: "text", text: "/uploads/readme.txt" }],
				}),
			}),
		);

		// Trashed entities are still scanned (preserves existing behavior).
		const trashedId = await createEntity(request, {
			title: `10WH Trashed Missing ${stamp}`,
			content: JSON.stringify({
				type: "doc",
				content: [
					{
						type: "image",
						attrs: { src: `/uploads/${missingTrashed}` },
					},
				],
			}),
		});
		ids.push(trashedId);
		const delRes = await request.delete(`${API}/entities/${trashedId}`);
		expect(delRes.ok()).toBeTruthy();

		const missing = await checkUploads(request);
		expect([...missing].sort()).toEqual(
			[missingContent, missingCover, missingTrashed].sort(),
		);
		expect(missing).not.toContain(uploadedFile);
	} finally {
		for (const id of ids) await permDelete(request, id);
		if (uploadedFile) {
			try {
				fs.unlinkSync(path.resolve("backend/uploads", uploadedFile));
			} catch {}
		}
	}

	// Everything cleaned up -> back to a clean workspace.
	expect(await checkUploads(request)).toEqual([]);
});
