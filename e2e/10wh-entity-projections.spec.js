import { test, expect } from "@playwright/test";

const API = "http://localhost:3001/api";
const stamp = Date.now();

async function cleanupEntity(request, id) {
	await request
		.delete(`${API}/entities/${id}/permanent`)
		.catch(() => {});
}

test("entity detail projections omit content/search_text and versions stay restorable", async ({
	request,
}) => {
	const created = [];
	const doc = (text) => ({
		type: "doc",
		content: [
			{ type: "paragraph", content: [{ type: "text", text }] },
		],
	});
	const tryCreate = async (data) => {
		const res = await request.post(`${API}/entities`, { data });
		expect(res.ok()).toBeTruthy();
		const body = await res.json();
		created.push(body.id);
		return body;
	};

	try {
		const parent = await tryCreate({
			type: "note",
			title: `10wh Parent ${stamp}`,
		});
		const child = await tryCreate({
			type: "note",
			title: `10wh Child ${stamp}`,
			parent_id: parent.id,
			props: { Course: "10wh" },
			content: JSON.stringify(doc("child secret body")),
		});
		const target = await tryCreate({
			type: "note",
			title: `10wh Target ${stamp}`,
			content: JSON.stringify(doc("target secret body")),
		});
		const source = await tryCreate({
			type: "note",
			title: `10wh Source ${stamp}`,
			content: JSON.stringify(doc("source secret body")),
		});

		// POST /entities responses keep public fields but never search_text.
		expect(target.content).toContain("target secret body");
		expect(target.search_text).toBeUndefined();

		const linkRes = await request.post(`${API}/entities/links`, {
			data: { sourceId: source.id, targetId: target.id },
		});
		expect(linkRes.ok()).toBeTruthy();

		// Detail response: links/backlinks are summaries, no content/search_text.
		const detailRes = await request.get(`${API}/entities/${target.id}`);
		expect(detailRes.ok()).toBeTruthy();
		const detail = await detailRes.json();
		expect(detail.content).toContain("target secret body");
		expect(detail.search_text).toBeUndefined();

		const backlink = detail.backlinks.find((b) => b.id === source.id);
		expect(backlink).toBeTruthy();
		expect(backlink.title).toBe(`10wh Source ${stamp}`);
		expect(backlink.type).toBe("note");
		expect(backlink.content).toBeUndefined();
		expect(backlink.search_text).toBeUndefined();
		expect(Object.keys(backlink).sort()).toEqual([
			"id",
			"status",
			"title",
			"type",
		]);

		const sourceDetail = await (
			await request.get(`${API}/entities/${source.id}`)
		).json();
		const link = sourceDetail.links.find((l) => l.id === target.id);
		expect(link).toBeTruthy();
		expect(link.title).toBe(`10wh Target ${stamp}`);
		expect(link.content).toBeUndefined();
		expect(link.search_text).toBeUndefined();
		expect(Object.keys(link).sort()).toEqual([
			"id",
			"status",
			"title",
			"type",
		]);

		// Children: both inline on the parent detail and via /children.
		const parentDetail = await (
			await request.get(`${API}/entities/${parent.id}`)
		).json();
		for (const list of [
			parentDetail.children,
			await (
				await request.get(`${API}/entities/${parent.id}/children`)
			).json(),
		]) {
			const c = list.find((x) => x.id === child.id);
			expect(c).toBeTruthy();
			expect(c.title).toBe(`10wh Child ${stamp}`);
			expect(c.type).toBe("note");
			expect(c.parent_id).toBe(parent.id);
			expect(c.props).toEqual({ Course: "10wh" });
			expect(c.content).toBeUndefined();
			expect(c.search_text).toBeUndefined();
			expect(c.deleted_at).toBeUndefined();
		}

		// Versions: metadata only, then restore through the server-side content.
		const before = JSON.stringify(doc("version one marker"));
		const after = JSON.stringify(doc("version two marker"));
		const versioned = await tryCreate({
			type: "note",
			title: `10wh Versioned ${stamp}`,
			content: before,
		});
		const putRes = await request.put(`${API}/entities/${versioned.id}`, {
			data: { content: after },
		});
		expect(putRes.ok()).toBeTruthy();
		const putBody = await putRes.json();
		// Default PUT is compact; detail GET keeps public content but never search_text.
		expect(putBody.content).toBeUndefined();
		const afterDetail = await (
			await request.get(`${API}/entities/${versioned.id}`)
		).json();
		expect(afterDetail.content).toBe(after);
		expect(afterDetail.search_text).toBeUndefined();

		const versionsRes = await request.get(
			`${API}/entities/${versioned.id}/versions`,
		);
		expect(versionsRes.ok()).toBeTruthy();
		const versions = await versionsRes.json();
		expect(versions.length).toBeGreaterThanOrEqual(1);
		// The snapshot holds the pre-edit content.
		expect(versions[0].size).toBe(Buffer.byteLength(before));
		for (const v of versions) {
			expect(v.content).toBeUndefined();
			expect(v.search_text).toBeUndefined();
			expect(v.id).toBeTruthy();
			expect(v.entity_id).toBe(versioned.id);
			expect(v.title).toBe(`10wh Versioned ${stamp}`);
			expect(typeof v.size).toBe("number");
			expect(v.size).toBeGreaterThan(0);
			expect(Object.keys(v).sort()).toEqual([
				"created_at",
				"entity_id",
				"id",
				"size",
				"title",
			]);
		}

		const restoreRes = await request.post(
			`${API}/entities/${versioned.id}/restore-version`,
			{ data: { versionId: versions[0].id } },
		);
		expect(restoreRes.ok()).toBeTruthy();
		const restored = await (
			await request.get(`${API}/entities/${versioned.id}`)
		).json();
		expect(restored.content).toBe(before);
		expect(restored.search_text).toBeUndefined();

		// Entity listing uses the summary projection (excerpt, no content/search_text).
		const list = await (await request.get(`${API}/entities`)).json();
		const listed = list.find((e) => e.id === target.id);
		expect(listed).toBeTruthy();
		expect(listed.excerpt).toContain("target secret body");
		expect(listed.content).toBeUndefined();
		expect(listed.search_text).toBeUndefined();
	} finally {
		for (const id of created.reverse()) {
			await cleanupEntity(request, id);
		}
	}
});

test("EntityDetail renders backlinks/links and version history from projections", async ({
	page,
	request,
}) => {
	const created = [];
	const tryCreate = async (data) => {
		const res = await request.post(`${API}/entities`, { data });
		expect(res.ok()).toBeTruthy();
		const body = await res.json();
		created.push(body.id);
		return body;
	};

	try {
		const source = await tryCreate({
			type: "note",
			title: `10wh UI Source ${stamp}`,
		});
		const target = await tryCreate({
			type: "note",
			title: `10wh UI Target ${stamp}`,
		});
		const linkRes = await request.post(`${API}/entities/links`, {
			data: { sourceId: source.id, targetId: target.id },
		});
		expect(linkRes.ok()).toBeTruthy();

		// Backlinks ("Linked from") render from the projected summary rows.
		await page.goto(`/entity/${target.id}`);
		await expect(page.locator(".entity-detail-title")).toContainText(
			`10wh UI Target ${stamp}`,
		);
		await expect(page.locator(".detail-backlinks")).toContainText(
			`10wh UI Source ${stamp}`,
		);

		// Outgoing link tag renders on the source page (clear restored tabs so
		// the URL-selected entity opens).
		await page.evaluate(() => localStorage.clear());
		await page.goto(`/entity/${source.id}`);
		await expect(page.locator(".entity-detail-title")).toContainText(
			`10wh UI Source ${stamp}`,
		);
		await expect(page.locator(".detail-link-tags")).toContainText(
			`10wh UI Target ${stamp}`,
		);

		// Version history panel lists the snapshot and restores it.
		const doc = (text) => ({
			type: "doc",
			content: [
				{ type: "paragraph", content: [{ type: "text", text }] },
			],
		});
		const original = JSON.stringify(doc("ui version one"));
		const edited = JSON.stringify(doc("ui version two"));
		const versioned = await tryCreate({
			type: "note",
			title: `10wh UI Versioned ${stamp}`,
			content: original,
		});
		const putRes = await request.put(`${API}/entities/${versioned.id}`, {
			data: { content: edited },
		});
		expect(putRes.ok()).toBeTruthy();

		await page.evaluate(() => localStorage.clear());
		await page.goto(`/entity/${versioned.id}`);
		await expect(page.locator(".entity-detail-title")).toContainText(
			`10wh UI Versioned ${stamp}`,
		);
		await page.locator(".detail-more-btn").click();
		await page
			.locator(".detail-more-item", { hasText: "History" })
			.click();
		await expect(page.locator(".history-panel")).toBeVisible();
		await expect(page.locator(".history-row").first()).toContainText(
			`10wh UI Versioned ${stamp}`,
		);
		const versions = await (
			await request.get(`${API}/entities/${versioned.id}/versions`)
		).json();
		expect(versions[0].size).toBe(Buffer.byteLength(original));

		await page.locator(".history-restore").first().click();
		await expect(page.locator(".history-panel")).toHaveCount(0);
		await expect
			.poll(async () => {
				const r = await request.get(`${API}/entities/${versioned.id}`);
				return (await r.json()).content;
			})
			.toBe(original);
	} finally {
		for (const id of created.reverse()) {
			await cleanupEntity(request, id);
		}
	}
});
