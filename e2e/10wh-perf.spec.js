import { test, expect } from "@playwright/test";
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const require = createRequire(path.resolve("backend", "package.json"));
const Database = require("better-sqlite3");

// Async backup regression: POST /api/backups now awaits a worker thread, so
// verify the endpoint still produces a self-contained, openable snapshot,
// embeds referenced uploads, and coalesces concurrent callers into one fresh
// file (each explicit burst still creates a new backup).
test("10wh: async backup is valid, embeds uploads, and coalesces concurrent POSTs", async ({
	request,
}) => {
	const stamp = Date.now();
	const title = `10wh Backup ${stamp}`;
	const uploadName = `wh10-${stamp}.png`;
	const png = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
		"base64",
	);
	const backupFiles = [];
	let entityId = null;
	let uploadedFilename = null;

	try {
		const upRes = await request.post("http://localhost:3001/api/uploads", {
			data: { name: uploadName, data: png.toString("base64") },
		});
		expect(upRes.ok()).toBeTruthy();
		const { url } = await upRes.json();
		uploadedFilename = url.split("/").pop();

		const entRes = await request.post(
			"http://localhost:3001/api/entities",
			{
				data: {
					type: "note",
					title,
					content: JSON.stringify({
						type: "doc",
						content: [
							{
								type: "paragraph",
								content: [
									{ type: "image", attrs: { src: url } },
								],
							},
						],
					}),
				},
			},
		);
		expect(entRes.ok()).toBeTruthy();
		entityId = (await entRes.json()).id;

		const beforeList = await (
			await request.get("http://localhost:3001/api/backups")
		).json();

		const res = await request.post("http://localhost:3001/api/backups");
		expect(res.status()).toBe(201);
		const { file } = await res.json();
		expect(typeof file).toBe("string");
		backupFiles.push(file);

		const backupPath = path.join("backend", "backups", file);
		expect(fs.existsSync(backupPath)).toBe(true);
		const header = fs.readFileSync(backupPath).subarray(0, 16).toString();
		expect(header).toBe("SQLite format 3\u0000");

		const db = new Database(backupPath, { readonly: true });
		try {
			expect(db.pragma("quick_check", { simple: true })).toBe("ok");
			const row = db
				.prepare("SELECT COUNT(*) AS c FROM entities WHERE title = ?")
				.get(title);
			expect(row.c).toBe(1);
			const uploads = db
				.prepare(
					"SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(data)), 0) AS b FROM upload_files WHERE name = ?",
				)
				.get(uploadedFilename);
			expect(uploads.c).toBe(1);
			expect(uploads.b).toBe(png.length);
		} finally {
			db.close();
		}

		const afterList = await (
			await request.get("http://localhost:3001/api/backups")
		).json();
		expect(afterList.length).toBeGreaterThanOrEqual(beforeList.length + 1);
		expect(afterList[0].file).toBe(file);

		// Concurrent explicit POSTs while one is running share the same fresh file.
		const [a, b] = await Promise.all([
			request.post("http://localhost:3001/api/backups"),
			request.post("http://localhost:3001/api/backups"),
		]);
		expect(a.status()).toBe(201);
		expect(b.status()).toBe(201);
		const fileA = (await a.json()).file;
		const fileB = (await b.json()).file;
		expect(fileA).toBe(fileB);
		expect(fileA).not.toBe(file);
		if (!backupFiles.includes(fileA)) backupFiles.push(fileA);
		expect(fs.existsSync(path.join("backend", "backups", fileA))).toBe(
			true,
		);

		const db2 = new Database(path.join("backend", "backups", fileA), {
			readonly: true,
		});
		try {
			expect(db2.pragma("quick_check", { simple: true })).toBe("ok");
			expect(
				db2
					.prepare(
						"SELECT COUNT(*) AS c FROM entities WHERE title = ?",
					)
					.get(title).c,
			).toBe(1);
		} finally {
			db2.close();
		}
	} finally {
		if (entityId) {
			await request.delete(
				`http://localhost:3001/api/entities/${entityId}/permanent`,
			);
		}
		if (uploadedFilename) {
			const upPath = path.join("backend", "uploads", uploadedFilename);
			if (fs.existsSync(upPath)) fs.unlinkSync(upPath);
		}
		for (const f of backupFiles) {
			const p = path.join("backend", "backups", f);
			if (fs.existsSync(p)) fs.unlinkSync(p);
		}
	}
});

// Failure + recovery: an unwritable backups directory makes the worker fail
// (and its sync fallback fail too) with a clean 500 and no partial files, and
// the very next POST works once the directory is writable again.
test("10wh: backup failure returns 500 cleanly and the next request recovers", async ({
	request,
}) => {
	const backupDir = path.join("backend", "backups");
	fs.mkdirSync(backupDir, { recursive: true });
	const createdFiles = [];
	try {
		fs.chmodSync(backupDir, 0o555);
		const failRes = await request.post("http://localhost:3001/api/backups");
		expect(failRes.status()).toBe(500);
		expect(await failRes.json()).toEqual({ error: "Backup failed" });
		// Restore permissions before asserting recovery
		fs.chmodSync(backupDir, 0o755);

		const okRes = await request.post("http://localhost:3001/api/backups");
		expect(okRes.status()).toBe(201);
		const body = await okRes.json();
		const file = body.file;
		expect(typeof file).toBe("string");
		createdFiles.push(file);
		const backupPath = path.join(backupDir, file);
		expect(fs.existsSync(backupPath)).toBe(true);
		const header = fs.readFileSync(backupPath).subarray(0, 16).toString();
		expect(header).toBe("SQLite format 3\u0000");

		const health = await request.get("http://localhost:3001/api/health");
		expect(health.ok()).toBeTruthy();
		const leftovers = fs
			.readdirSync(backupDir)
			.filter((f) => !(f.startsWith("workspace-") && f.endsWith(".db")));
		expect(leftovers).toEqual([]);
	} finally {
		try {
			fs.chmodSync(backupDir, 0o755);
		} catch {}
		for (const f of createdFiles) {
			const p = path.join(backupDir, f);
			if (fs.existsSync(p)) fs.unlinkSync(p);
		}
	}
});
