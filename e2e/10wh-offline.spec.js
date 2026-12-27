import { test, expect } from "@playwright/test";

const stamp = Date.now();

async function createNote(request, title) {
	const res = await request.post("http://localhost:3001/api/entities", {
		data: { type: "note", title },
	});
	expect(res.ok()).toBeTruthy();
	return (await res.json()).id;
}

async function cleanupNote(request, id) {
	try {
		await request.delete(`http://localhost:3001/api/entities/${id}/permanent`);
	} catch {}
}

test("offline edit reconnects without a self-conflict dialog", async ({
	page,
	request,
}) => {
	const id = await createNote(request, `Offline Race ${stamp}`);
	const marker = `reconnect-marker-${stamp}`;
	try {
		await page.goto(`/entity/${id}`);
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible();
		await editor.click();

		const putStatuses = [];
		page.on("response", (res) => {
			if (
				res.request().method() === "PUT" &&
				res.url().includes(`/api/entities/${id}`)
			) {
				putStatuses.push(res.status());
			}
		});

		// Dropped connection: every save PUT fails and the draft is kept locally.
		await page.route("**/api/entities/*", (route) => {
			if (route.request().method() === "PUT") return route.abort();
			return route.continue();
		});
		await page.keyboard.type(marker);
		await expect(page.locator(".editor-save-state")).toContainText("Unsaved", {
			timeout: 10000,
		});
		const draftBefore = await page.evaluate(
			() => localStorage.getItem("syncedspace_drafts") || "",
		);
		expect(draftBefore).toContain(marker);
		expect(draftBefore).toContain("baseUpdatedAt");

		// Reconnect: the draft is replayed with its expected revision, the editor
		// adopts it, and no self-conflict prompt appears.
		await page.unroute("**/api/entities/*");
		await expect(page.locator(".editor-save-state")).toContainText("Saved", {
			timeout: 10000,
		});
		await page.waitForTimeout(1500);
		await expect(page.locator(".confirm-modal")).toHaveCount(0);
		expect(putStatuses).not.toContain(409);
		const draftAfter = await page.evaluate(
			() => localStorage.getItem("syncedspace_drafts") || "",
		);
		expect(draftAfter).not.toContain(marker);
		const res = await request.get(`http://localhost:3001/api/entities/${id}`);
		expect((await res.json()).content).toContain(marker);
	} finally {
		await cleanupNote(request, id);
	}
});

test("hung PUT times out to Unsaved, stays responsive, and retries after release", async ({
	page,
	request,
}) => {
	test.setTimeout(70000);
	const id = await createNote(request, `Hung Save ${stamp}`);
	const marker1 = `hang-first-${stamp}`;
	const marker2 = `hang-second-${stamp}`;
	let release;
	const gate = new Promise((resolve) => {
		release = resolve;
	});
	let firstPut = true;
	try {
		await page.goto(`/entity/${id}`);
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible();
		await editor.click();

		// Backend accepts the connection but never answers the first PUT.
		await page.route("**/api/entities/*", async (route) => {
			if (route.request().method() !== "PUT") return route.continue();
			if (firstPut) {
				firstPut = false;
				await gate;
				try {
					await route.abort();
				} catch {}
				return;
			}
			return route.continue();
		});

		await page.keyboard.type(marker1);
		const saveState = page.locator(".editor-save-state");
		await expect(saveState).toContainText("Saving", { timeout: 5000 });

		// A second edit while the PUT is hung must still be accepted by the editor.
		await page.keyboard.type(marker2);
		await expect(editor).toContainText(marker2, { timeout: 2000 });

		// Request timeout (20s) aborts the hung PUT → Unsaved + draft persisted.
		await expect(saveState).toContainText("Unsaved", { timeout: 26000 });
		const draft = await page.evaluate(
			() => localStorage.getItem("syncedspace_drafts") || "",
		);
		expect(draft).toContain(marker1);

		// Release the hung request; the retry saves the newest content.
		release();
		await page.unroute("**/api/entities/*");
		await expect(saveState).toContainText("Saved", { timeout: 10000 });
		const res = await request.get(`http://localhost:3001/api/entities/${id}`);
		const content = (await res.json()).content;
		expect(content).toContain(marker1);
		expect(content).toContain(marker2);
		const draftAfter = await page.evaluate(
			() => localStorage.getItem("syncedspace_drafts") || "",
		);
		expect(draftAfter).not.toContain(marker1);
	} finally {
		release();
		await cleanupNote(request, id);
	}
});

test("offline retries back off and reconnect flushes promptly", async ({
	page,
	context,
	request,
}) => {
	test.setTimeout(70000);
	const id = await createNote(request, `Offline Backoff ${stamp}`);
	const marker = `backoff-marker-${stamp}`;
	let failedHealth = 0;
	let failedPut = 0;
	const onFailed = (req) => {
		const url = req.url();
		if (url.includes("/api/health")) failedHealth++;
		else if (
			req.method() === "PUT" &&
			url.includes(`/api/entities/${id}`)
		) {
			failedPut++;
		}
	};
	try {
		await page.goto(`/entity/${id}`);
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible();
		await editor.click();
		// Let deferred dev chunks (QuickNote etc.) finish loading before cutting the network
		await page.waitForTimeout(2500);

		page.on("requestfailed", onFailed);
		await context.setOffline(true);
		const offlineAt = Date.now();
		await page.keyboard.type(marker);
		await expect(page.locator(".editor-save-state")).toContainText("Unsaved", {
			timeout: 10000,
		});
		await expect(page.locator(".offline-banner")).toBeVisible({
			timeout: 10000,
		});

		// Watch a fixed 28s offline window: exponential backoff means at most
		// 4 failed PUTs (1.5s, +4s, +8s, +16s) and 3 failed health polls.
		const remaining = 28000 - (Date.now() - offlineAt);
		if (remaining > 0) await page.waitForTimeout(remaining);
		expect(failedPut).toBeGreaterThanOrEqual(2);
		expect(failedPut).toBeLessThanOrEqual(4);
		expect(failedHealth).toBeGreaterThanOrEqual(1);
		expect(failedHealth).toBeLessThanOrEqual(3);

		// Network returns: `online` triggers an immediate health check + flush.
		const onlineAt = Date.now();
		await context.setOffline(false);
		await expect(page.locator(".editor-save-state")).toContainText("Saved", {
			timeout: 4000,
		});
		const recoveryMs = Date.now() - onlineAt;
		expect(recoveryMs).toBeLessThan(4000);
		await page.waitForTimeout(500);
		await expect(page.locator(".confirm-modal")).toHaveCount(0);
		const res = await request.get(`http://localhost:3001/api/entities/${id}`);
		expect((await res.json()).content).toContain(marker);
		const draftAfter = await page.evaluate(
			() => localStorage.getItem("syncedspace_drafts") || "",
		);
		expect(draftAfter).not.toContain(marker);
	} finally {
		page.off("requestfailed", onFailed);
		try {
			await context.setOffline(false);
		} catch {}
		await cleanupNote(request, id);
	}
});

test("route-aborted API recovers after reconnect without a browser online event", async ({
	page,
	request,
}) => {
	test.setTimeout(50000);
	const id = await createNote(request, `Route Abort Reconnect ${stamp}`);
	const marker = `route-abort-${stamp}`;
	const putStatuses = [];
	try {
		await page.goto(`/entity/${id}`);
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible();
		await editor.click();
		// Let deferred dev chunks finish loading before cutting the API
		await page.waitForTimeout(2500);
		page.on("response", (res) => {
			if (
				res.request().method() === "PUT" &&
				res.url().includes(`/api/entities/${id}`)
			) {
				putStatuses.push(res.status());
			}
		});

		// Dropped backend: every API request (saves + health) fails while
		// navigator.onLine stays true, so no browser `online` event will fire.
		await page.route("**/api/**", (route) => route.abort());
		await page.keyboard.type(marker);
		const saveState = page.locator(".editor-save-state");
		await expect(saveState).toContainText("Unsaved", { timeout: 10000 });
		await expect(page.locator(".offline-banner")).toBeVisible({
			timeout: 10000,
		});
		const draftBefore = await page.evaluate(
			() => localStorage.getItem("syncedspace_drafts") || "",
		);
		expect(draftBefore).toContain(marker);
		expect(draftBefore).toContain("baseUpdatedAt");

		// Route restored only: recovery must come from the retry loop / health
		// check, with no self-conflict and the draft applied once.
		const onlineAt = Date.now();
		await page.unroute("**/api/**");
		await expect(saveState).toContainText("Saved", { timeout: 10000 });
		expect(Date.now() - onlineAt).toBeLessThan(10000);
		await page.waitForTimeout(1500);
		await expect(page.locator(".confirm-modal")).toHaveCount(0);
		expect(putStatuses).not.toContain(409);
		const draftAfter = await page.evaluate(
			() => localStorage.getItem("syncedspace_drafts") || "",
		);
		expect(draftAfter).not.toContain(marker);
		const res = await request.get(`http://localhost:3001/api/entities/${id}`);
		expect((await res.json()).content).toContain(marker);
	} finally {
		await cleanupNote(request, id);
	}
});

test("a real external edit still raises the 409 conflict prompt", async ({
	page,
	request,
}) => {
	const id = await createNote(request, `Real Conflict ${stamp}`);
	const marker = `conflict-mine-${stamp}`;
	const externalTitle = `External Edit ${stamp}`;
	try {
		await page.goto(`/entity/${id}`);
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible();
		await editor.click();
		await page.route("**/api/entities/*", (route) => {
			if (route.request().method() === "PUT") return route.abort();
			return route.continue();
		});
		await page.keyboard.type(marker);
		await expect(page.locator(".editor-save-state")).toContainText("Unsaved", {
			timeout: 10000,
		});

		// Another device changes the note while ours is unsaved.
		const ext = await request.put(
			`http://localhost:3001/api/entities/${id}`,
			{ data: { title: externalTitle } },
		);
		expect(ext.ok()).toBeTruthy();
		await page.unroute("**/api/entities/*");

		await expect(page.locator(".confirm-modal")).toBeVisible({
			timeout: 10000,
		});
		await expect(page.locator(".confirm-modal")).toContainText("Save conflict");
		await page
			.locator(".confirm-modal button", { hasText: "Overwrite" })
			.click();
		await expect(page.locator(".editor-save-state")).toContainText("Saved", {
			timeout: 10000,
		});
		await expect(page.locator(".confirm-modal")).toHaveCount(0);
		const res = await request.get(`http://localhost:3001/api/entities/${id}`);
		const data = await res.json();
		expect(data.title).toBe(externalTitle);
		expect(data.content).toContain(marker);
	} finally {
		await cleanupNote(request, id);
	}
});
