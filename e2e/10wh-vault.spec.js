import { test, expect } from "@playwright/test";
import fs from "fs";
import os from "os";
import path from "path";

// Vault export/import regression coverage for the optimization pass:
// - one grouped props query + async/parallel file writes must emit byte-identical
//   markdown files (frontmatter order, special chars, prop ordering);
// - filename collision suffixes (-2, -3) keep working, including cross-base
//   collisions (a title ending in -2 next to a duplicate title);
// - vault import restores metadata/content for existing notes by id and creates
//   brand-new notes from .md files (the INSERT used to fail with 500);
// - missing vault folder returns 404 on both export and import.
const API = "http://localhost:3001/api";
const stamp = Date.now();

function sanitizeFilename(name) {
	return String(name || "untitled")
		.replace(/[\\/:*?"<>|#%]+/g, "-")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 120);
}

async function createEntity(request, data) {
	const res = await request.post(`${API}/entities`, { data });
	expect(res.status()).toBe(201);
	return await res.json();
}

async function putEntity(request, id, data) {
	const res = await request.put(`${API}/entities/${id}`, { data });
	expect(res.ok()).toBeTruthy();
	return await res.json();
}

async function getEntity(request, id) {
	const res = await request.get(`${API}/entities/${id}`);
	expect(res.ok()).toBeTruthy();
	return await res.json();
}

async function deletePermanent(request, id) {
	try {
		await request.delete(`${API}/entities/${id}/permanent`);
	} catch {}
}

async function saveVaultState(request) {
	const res = await request.get(`${API}/vault/config`);
	expect(res.ok()).toBeTruthy();
	return (await res.json()).path || "";
}

async function restoreVaultState(request, prevPath) {
	if (prevPath) {
		await request.post(`${API}/vault/config`, { data: { path: prevPath } });
	} else {
		// No vault configured before the test — clear the setting again so the
		// shared test workspace is not left pointing at a deleted temp folder.
		await request.put(`${API}/settings`, { data: { vault_path: "" } });
	}
}

async function countAllEntities(request) {
	const res = await request.get(`${API}/entities?includeDaily=1`);
	expect(res.ok()).toBeTruthy();
	return (await res.json()).length;
}

test("vault export writes identical markdown and import round-trips metadata + creates", async ({
	request,
}) => {
	const ids = [];
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-vault-e2e-"));
	const prevPath = await saveVaultState(request);
	try {
		const titleA = `Vault Alpha ${stamp}`;
		const docA = {
			type: "doc",
			content: [
				{
					type: "heading",
					attrs: { level: 2 },
					content: [{ type: "text", text: `Heading ${stamp}` }],
				},
				{
					type: "paragraph",
					content: [
						{ type: "text", marks: [{ type: "bold" }], text: "Bold body" },
						{ type: "text", text: " and plain." },
					],
				},
				{
					type: "bulletList",
					content: [
						{
							type: "listItem",
							content: [
								{
									type: "paragraph",
									content: [{ type: "text", text: "item one" }],
								},
							],
						},
					],
				},
			],
		};
		const bodyA = `## Heading ${stamp}\n\n**Bold body** and plain.\n\n- item one`;

		const parent = await createEntity(request, {
			type: "note",
			title: `Vault Parent ${stamp}`,
			content: JSON.stringify({
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [{ type: "text", text: "parent body" }],
					},
				],
			}),
		});
		ids.push(parent.id);

		const noteA = await createEntity(request, {
			type: "note",
			title: titleA,
			content: JSON.stringify(docA),
			parent_id: parent.id,
		});
		ids.push(noteA.id);
		const specialValue = `He said "hi" & <tag> ✓ ${stamp}`;
		await putEntity(request, noteA.id, {
			tags: ["alpha", "beta"],
			icon: "🧪",
			due_date: "2027-03-15",
			favorited: 1,
			remind_at: "2027-03-14T09:30",
			// Inserted in non-alphabetical order on purpose: frontmatter order
			// must stay the key order the old per-entity lookup returned.
			props: { Zed: "last", Alpha: "first", "Note Quote": specialValue },
		});

		const noteB = await createEntity(request, {
			type: "note",
			title: titleA, // duplicate title -> filename suffix -2
			content: JSON.stringify({
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [{ type: "text", text: `duplicate note ${stamp}` }],
					},
				],
			}),
		});
		ids.push(noteB.id);

		const titleC = `Vault / Special: #${stamp}?`;
		const noteC = await createEntity(request, {
			type: "note",
			title: titleC,
			props: { Only: `value ✓ / "quoted"` },
		});
		ids.push(noteC.id);

		const total = await countAllEntities(request);
		const cfg = await request.post(`${API}/vault/config`, {
			data: { path: tmpDir },
		});
		expect(cfg.ok()).toBeTruthy();
		expect((await cfg.json()).path).toBe(tmpDir);

		const exp = await request.post(`${API}/vault/export`);
		expect(exp.status()).toBe(200);
		expect(await exp.json()).toEqual({ written: total });

		const files = fs.readdirSync(tmpDir).filter((f) => f.endsWith(".md"));
		expect(files.length).toBe(total);

		const fileA = path.join(tmpDir, `${sanitizeFilename(titleA)}.md`);
		const fileB = path.join(tmpDir, `${sanitizeFilename(titleA)}-2.md`);
		const fileC = path.join(tmpDir, `${sanitizeFilename(titleC)}.md`);
		const fileP = path.join(tmpDir, `${sanitizeFilename(parent.title)}.md`);
		expect(fs.existsSync(fileA)).toBeTruthy();
		expect(fs.existsSync(fileB)).toBeTruthy();
		expect(fs.existsSync(fileC)).toBeTruthy();
		expect(fs.existsSync(fileP)).toBeTruthy();

		const expectedA = [
			"---",
			`id: ${noteA.id}`,
			`title: ${JSON.stringify(titleA)}`,
			"type: note",
			`tags: ${JSON.stringify(["alpha", "beta"])}`,
			"due: 2027-03-15",
			`parent: ${parent.id}`,
			"icon: 🧪",
			"favorited: true",
			"remind_at: 2027-03-14T09:30",
			"Alpha: first",
			`Note Quote: ${specialValue}`,
			"Zed: last",
			"---",
			"",
			bodyA,
		].join("\n");
		expect(fs.readFileSync(fileA, "utf8")).toBe(expectedA);

		const contentB = fs.readFileSync(fileB, "utf8");
		expect(contentB).toContain(`id: ${noteB.id}`);
		expect(contentB).toContain(`duplicate note ${stamp}`);

		const contentC = fs.readFileSync(fileC, "utf8");
		expect(contentC).toContain(`id: ${noteC.id}`);
		expect(contentC).toContain('Only: value ✓ / "quoted"');

		const contentP = fs.readFileSync(fileP, "utf8");
		expect(contentP).toContain(`id: ${parent.id}`);
		expect(contentP).toContain("parent body");

		// Mutate note A so the import has something real to restore.
		await putEntity(request, noteA.id, {
			icon: "X",
			tags: ["mutated"],
			due_date: "2030-01-01",
			favorited: 0,
			content: '{"type":"doc","content":[]}',
		});
		const mutated = await getEntity(request, noteA.id);
		expect(mutated.icon).toBe("X");

		// Keep only our own exported files so the test never rewrites the
		// workspace's pre-existing notes, then add a brand-new note file.
		const keep = new Set([
			path.basename(fileA),
			path.basename(fileB),
			path.basename(fileC),
			path.basename(fileP),
		]);
		for (const f of fs.readdirSync(tmpDir)) {
			if (f.endsWith(".md") && !keep.has(f))
				fs.unlinkSync(path.join(tmpDir, f));
		}

		const importId = `10wh-vault-${stamp}-import`;
		ids.push(importId);
		const titleImport = `Vault Imported ${stamp}`;
		fs.writeFileSync(
			path.join(tmpDir, `${sanitizeFilename(titleImport)}.md`),
			[
				"---",
				`id: ${importId}`,
				`title: ${JSON.stringify(titleImport)}`,
				"type: note",
				'tags: ["imported","beta"]',
				"due: 2027-04-01",
				`parent: ${parent.id}`,
				"icon: 📥",
				"favorited: true",
				"---",
				"",
				`# Imported ${stamp}`,
				"",
				"Body from file.",
			].join("\n"),
		);

		const imp = await request.post(`${API}/vault/import`);
		expect(imp.status()).toBe(200);
		expect(await imp.json()).toEqual({ imported: 1, updated: 4 });

		const restoredA = await getEntity(request, noteA.id);
		expect(restoredA.title).toBe(titleA);
		expect(restoredA.icon).toBe("🧪");
		expect(JSON.parse(restoredA.tags)).toEqual(["alpha", "beta"]);
		expect(restoredA.due_date).toBe("2027-03-15");
		expect(restoredA.favorited).toBe(1);
		expect(restoredA.remind_at).toBe("2027-03-14T09:30");
		expect(restoredA.parent_id).toBe(parent.id);
		expect(restoredA.content).toBe(bodyA);

		const restoredB = await getEntity(request, noteB.id);
		expect(JSON.parse(restoredB.tags)).toEqual([]);
		expect(restoredB.content).toBe(`duplicate note ${stamp}`);

		const created = await getEntity(request, importId);
		expect(created.title).toBe(titleImport);
		expect(created.type).toBe("note");
		expect(JSON.parse(created.tags)).toEqual(["imported", "beta"]);
		expect(created.due_date).toBe("2027-04-01");
		expect(created.parent_id).toBe(parent.id);
		expect(created.icon).toBe("📥");
		expect(created.favorited).toBe(1);
		expect(created.content).toBe(`# Imported ${stamp}\n\nBody from file.`);
	} finally {
		for (const id of ids) await deletePermanent(request, id);
		fs.rmSync(tmpDir, { recursive: true, force: true });
		await restoreVaultState(request, prevPath);
	}
});

test("vault export keeps collision suffixes across overlapping titles and 404s missing folder", async ({
	request,
}) => {
	const ids = [];
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-vault-clash-"));
	const prevPath = await saveVaultState(request);
	try {
		const base = `Vault Clash ${stamp}`;
		const n1 = await createEntity(request, { type: "note", title: base });
		ids.push(n1.id);
		// This title's own filename IS `...-2.md`, so the next duplicate must
		// skip -2 and land on -3 (the suffix resume must not reuse -2).
		const n2 = await createEntity(request, {
			type: "note",
			title: `${base}-2`,
		});
		ids.push(n2.id);
		const n3 = await createEntity(request, { type: "note", title: base });
		ids.push(n3.id);

		const total = await countAllEntities(request);
		await request.post(`${API}/vault/config`, { data: { path: tmpDir } });
		const exp = await request.post(`${API}/vault/export`);
		expect(exp.status()).toBe(200);
		expect(await exp.json()).toEqual({ written: total });

		const read = (suffix) =>
			fs.readFileSync(path.join(tmpDir, `${base}${suffix}.md`), "utf8");
		expect(read("")).toContain(`id: ${n1.id}`);
		expect(read("-2")).toContain(`id: ${n2.id}`);
		expect(read("-3")).toContain(`id: ${n3.id}`);

		// Missing vault folder: both ends answer 404 without touching files.
		const missing = path.join(tmpDir, "does-not-exist");
		await request.post(`${API}/vault/config`, { data: { path: missing } });
		const exp404 = await request.post(`${API}/vault/export`);
		expect(exp404.status()).toBe(404);
		expect(await exp404.json()).toEqual({
			error: "Vault folder does not exist",
		});
		const imp404 = await request.post(`${API}/vault/import`);
		expect(imp404.status()).toBe(404);
		expect(await imp404.json()).toEqual({
			error: "Vault folder does not exist",
		});
	} finally {
		for (const id of ids) await deletePermanent(request, id);
		fs.rmSync(tmpDir, { recursive: true, force: true });
		await restoreVaultState(request, prevPath);
	}
});
