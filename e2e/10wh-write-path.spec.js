import { test, expect } from "@playwright/test";
import path from "node:path";
import { pathToFileURL } from "node:url";

const stamp = Date.now();
const API = "http://localhost:3001/api";

function doc(text) {
	return JSON.stringify({
		type: "doc",
		content: [
			{ type: "paragraph", content: [{ type: "text", text }] },
		],
	});
}

const createdIds = new Set();

async function createEntity(request, data) {
	const res = await request.post(`${API}/entities`, { data });
	expect(res.ok()).toBeTruthy();
	const body = await res.json();
	createdIds.add(body.id);
	return body;
}

test.afterEach(async ({ request }) => {
	for (const id of createdIds) {
		await request.delete(`${API}/entities/${id}/permanent`);
	}
	createdIds.clear();
});

async function searchIds(request, q) {
	const res = await request.get(`${API}/entities?q=${encodeURIComponent(q)}`);
	expect(res.ok()).toBeTruthy();
	const rows = await res.json();
	return rows.map((r) => r.id);
}

test("PUT returns a compact {id, updated_at} body instead of the whole entity", async ({
	request,
}) => {
	const note = await createEntity(request, {
		type: "note",
		title: `WritePath Compact ${stamp}`,
	});

	const meta = await request.put(`${API}/entities/${note.id}`, {
		data: { favorited: 1 },
	});
	expect(meta.status()).toBe(200);
	const metaText = await meta.text();
	expect(metaText.length).toBeLessThan(250);
	const metaBody = JSON.parse(metaText);
	expect(Object.keys(metaBody).sort()).toEqual(["id", "updated_at"]);
	expect(metaBody.id).toBe(note.id);
	expect(typeof metaBody.updated_at).toBe("string");
	expect(metaBody.content).toBeUndefined();
	expect(metaBody.search_text).toBeUndefined();

	const body = doc("compact response body marker");
	const saved = await request.put(`${API}/entities/${note.id}`, {
		data: { content: body },
	});
	expect(saved.status()).toBe(200);
	const savedBody = await saved.json();
	expect(Object.keys(savedBody).sort()).toEqual(["id", "updated_at"]);
	expect(savedBody.updated_at >= metaBody.updated_at).toBe(true);

	// The compact response didn't lose the actual data.
	const fetched = await (
		await request.get(`${API}/entities/${note.id}`)
	).json();
	expect(fetched.content).toBe(body);
	expect(fetched.favorited).toBe(1);
});

test("409 conflict body carries compact current metadata, not content", async ({
	request,
}) => {
	const marker = `conflictmarker${stamp}`;
	const note = await createEntity(request, {
		type: "note",
		title: `WritePath Conflict ${stamp}`,
	});
	await request.put(`${API}/entities/${note.id}`, {
		data: { content: doc(marker) },
	});

	const res = await request.put(`${API}/entities/${note.id}`, {
		data: { title: "stale write", ifUpdatedAt: "1970-01-01T00:00:00.000Z" },
	});
	expect(res.status()).toBe(409);
	const text = await res.text();
	expect(text.length).toBeLessThan(1500);
	expect(text).not.toContain(marker);
	const body = JSON.parse(text);
	expect(body.error).toBeTruthy();
	expect(body.current).toBeTruthy();
	expect(body.current.id).toBe(note.id);
	expect(body.current.title).toBe(`WritePath Conflict ${stamp}`);
	expect(typeof body.current.updated_at).toBe("string");
	expect(body.current.status).toBeNull();
	expect(body.current.completed).toBe(0);
	expect(body.current.content).toBeUndefined();
	expect(body.current.search_text).toBeUndefined();

	// The stale write did not apply.
	const fetched = await (
		await request.get(`${API}/entities/${note.id}`)
	).json();
	expect(fetched.title).toBe(`WritePath Conflict ${stamp}`);

	// Compatibility opt-in restores the old full 409 current shape.
	const fullRes = await request.put(`${API}/entities/${note.id}?full=1`, {
		data: { title: "stale write", ifUpdatedAt: "1970-01-01T00:00:00.000Z" },
	});
	expect(fullRes.status()).toBe(409);
	const fullBody = await fullRes.json();
	expect(fullBody.current.content).toContain(marker);
	expect(fullBody.current.search_text).toContain(marker);
});

test("PUT compatibility opt-ins return the full entity while default stays compact", async ({
	request,
}) => {
	const title = `WritePath Compat ${stamp}`;
	const note = await createEntity(request, { type: "note", title });
	const content = doc("compat full body marker");

	// ?full=1
	let res = await request.put(`${API}/entities/${note.id}?full=1`, {
		data: { content, props: { Mode: "full" } },
	});
	expect(res.status()).toBe(200);
	let full = await res.json();
	expect(full.id).toBe(note.id);
	expect(full.type).toBe("note");
	expect(full.title).toBe(title);
	expect(full.content).toBe(content);
	expect(full.props).toEqual({ Mode: "full" });
	expect(full.search_text).toContain("compat full body marker");
	expect(typeof full.updated_at).toBe("string");
	expect(full).toHaveProperty("status");
	expect(full).toHaveProperty("favorited");

	// ?include=content (also applies to metadata-only updates)
	res = await request.put(`${API}/entities/${note.id}?include=content`, {
		data: { favorited: 1 },
	});
	expect(res.status()).toBe(200);
	full = await res.json();
	expect(full.content).toBe(content);
	expect(full.favorited).toBe(1);

	// Prefer: return=representation
	res = await request.put(`${API}/entities/${note.id}`, {
		headers: { Prefer: "return=representation" },
		data: { icon: "🧪" },
	});
	expect(res.status()).toBe(200);
	full = await res.json();
	expect(full.content).toBe(content);
	expect(full.icon).toBe("🧪");

	// Prefer: return=minimal (and default) stay compact {id, updated_at}
	for (const headers of [{ Prefer: "return=minimal" }, {}]) {
		res = await request.put(`${API}/entities/${note.id}`, {
			headers,
			data: { completed: 1 },
		});
		expect(res.status()).toBe(200);
		const text = await res.text();
		expect(text.length).toBeLessThan(250);
		const compact = JSON.parse(text);
		expect(Object.keys(compact).sort()).toEqual(["id", "updated_at"]);
		expect(compact.content).toBeUndefined();
		expect(compact.search_text).toBeUndefined();
	}
});

test("version-history cap defaults to 50 and is configurable via env", async () => {
	const mod = await import(
		pathToFileURL(path.join(process.cwd(), "backend", "version-limit.js"))
			.href
	);
	expect(mod.resolveVersionLimit(undefined)).toBe(50);
	expect(mod.resolveVersionLimit("")).toBe(50);
	expect(mod.resolveVersionLimit("100")).toBe(100);
	expect(mod.resolveVersionLimit(" 7 ")).toBe(7);
	expect(mod.resolveVersionLimit("unlimited")).toBe(0);
	expect(mod.resolveVersionLimit("0")).toBe(0);
	expect(mod.resolveVersionLimit("-5")).toBe(50);
	expect(mod.resolveVersionLimit("bogus")).toBe(50);
});

test("FTS index stays in sync across content, title, tags and metadata updates", async ({
	request,
}) => {
	const oldTitleTok = `oldtitle${stamp}`;
	const newTitleTok = `newtitle${stamp}`;
	const bodyTok = `quokka${stamp}`;
	const tagTok = `tagtok${stamp}`;
	const note = await createEntity(request, {
		type: "note",
		title: `WritePath FTS ${oldTitleTok}`,
	});
	expect(await searchIds(request, oldTitleTok)).toContain(note.id);

	// Content update → search_text reindexed.
	const content = doc(`body ${bodyTok} words`);
	expect(
		(
			await request.put(`${API}/entities/${note.id}`, {
				data: { content },
			})
		).ok(),
	).toBeTruthy();
	expect(await searchIds(request, bodyTok)).toContain(note.id);

	// Identical content re-save is a no-op for versions/FTS but still works.
	const versionsBefore = await (
		await request.get(`${API}/entities/${note.id}/versions`)
	).json();
	expect(
		(
			await request.put(`${API}/entities/${note.id}`, {
				data: { content },
			})
		).ok(),
	).toBeTruthy();
	const versionsAfter = await (
		await request.get(`${API}/entities/${note.id}/versions`)
	).json();
	expect(versionsAfter.length).toBe(versionsBefore.length);
	expect(await searchIds(request, bodyTok)).toContain(note.id);

	// Metadata updates must not drop the row from FTS.
	expect(
		(
			await request.put(`${API}/entities/${note.id}`, {
				data: { favorited: 1 },
			})
		).ok(),
	).toBeTruthy();
	expect(
		(
			await request.put(`${API}/entities/${note.id}`, {
				data: { completed: 1 },
			})
		).ok(),
	).toBeTruthy();
	expect(await searchIds(request, bodyTok)).toContain(note.id);
	expect(await searchIds(request, oldTitleTok)).toContain(note.id);

	// Title update → title reindexed, body still searchable, old title gone.
	expect(
		(
			await request.put(`${API}/entities/${note.id}`, {
				data: { title: `WritePath FTS ${newTitleTok}` },
			})
		).ok(),
	).toBeTruthy();
	expect(await searchIds(request, newTitleTok)).toContain(note.id);
	expect(await searchIds(request, bodyTok)).toContain(note.id);
	expect(await searchIds(request, oldTitleTok)).not.toContain(note.id);

	// Tags update → tags reindexed in FTS.
	expect(
		(
			await request.put(`${API}/entities/${note.id}`, {
				data: { tags: [tagTok] },
			})
		).ok(),
	).toBeTruthy();
	expect(await searchIds(request, tagTok)).toContain(note.id);
	expect(await searchIds(request, newTitleTok)).toContain(note.id);
});

test("version history retains newest 50 snapshots and restore still works", async ({
	request,
}) => {
	const note = await createEntity(request, {
		type: "note",
		title: `WritePath Versions ${stamp}`,
	});
	for (let i = 1; i <= 55; i++) {
		const res = await request.put(`${API}/entities/${note.id}`, {
			data: { content: doc(`v-${i}`) },
		});
		expect(res.status()).toBe(200);
	}
	const versions = await (
		await request.get(`${API}/entities/${note.id}/versions`)
	).json();
	expect(versions.length).toBe(50);
	expect(versions[0].content).toContain('"v-54"');
	expect(versions[49].content).toContain('"v-5"');
	expect(versions.some((v) => v.content.includes('"v-4"'))).toBe(false);
	for (const v of [versions[0], versions[49]]) {
		expect(v.id).toBeTruthy();
		expect(v.title).toBe(`WritePath Versions ${stamp}`);
		expect(v.created_at).toBeTruthy();
	}

	// Restore an older retained snapshot: current content is snapshotted first,
	// still capped at 50, and the entity reverts to the chosen version.
	const target = versions[10];
	const restore = await request.post(
		`${API}/entities/${note.id}/restore-version`,
		{ data: { versionId: target.id } },
	);
	expect(restore.ok()).toBeTruthy();
	const fetched = await (
		await request.get(`${API}/entities/${note.id}`)
	).json();
	expect(fetched.content).toBe(target.content);
	const after = await (
		await request.get(`${API}/entities/${note.id}/versions`)
	).json();
	expect(after.length).toBe(50);
	expect(after[0].content).toContain('"v-55"');
});

test("completing a recurring task still clones the next occurrence", async ({
	request,
}) => {
	const title = `WritePath Recurring ${stamp}`;
	const task = await createEntity(request, {
		type: "task",
		title,
		status: "todo",
		due_date: "2026-12-26",
		props: { Tag: "repeat" },
	});
	expect(
		(
			await request.put(`${API}/entities/${task.id}`, {
				data: { recurrence: "daily" },
			})
		).ok(),
	).toBeTruthy();
	const res = await request.put(`${API}/entities/${task.id}`, {
		data: { completed: 1 },
	});
	expect(res.status()).toBe(200);
	const body = await res.json();
	expect(Object.keys(body).sort()).toEqual(["id", "updated_at"]);

	const tasks = await (await request.get(`${API}/entities?type=task`)).json();
	const next = tasks.find((t) => t.title === title && t.id !== task.id);
	expect(next).toBeTruthy();
	createdIds.add(next.id);
	expect(next.due_date).toBe("2026-12-27");
	expect(next.completed).toBe(0);
	expect(next.props.Tag).toBe("repeat");
});
