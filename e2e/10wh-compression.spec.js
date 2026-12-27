import { test, expect } from "@playwright/test";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";

// HTTP compression regression: API responses must negotiate brotli/gzip vs
// identity, decode back to identical bytes, carry Vary: Accept-Encoding and
// keep conditional GET (304) working. Uses raw node:http against the backend
// because Playwright's request API transparently decompresses bodies.
// Every entity created here is permanently deleted in `finally`.

// The isolated E2E runner rewrites localhost:3001 to its own API port.
const API_ORIGIN = "http://localhost:3001";
const API_HOST = new URL(API_ORIGIN).hostname;
const API_PORT = Number(new URL(API_ORIGIN).port);

function rawGet(path, headers = {}) {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{ hostname: API_HOST, port: API_PORT, path, method: "GET", headers, agent: false },
			(res) => {
				const chunks = [];
				res.on("data", (c) => chunks.push(c));
				res.on("end", () => {
					const wire = Buffer.concat(chunks);
					let body = wire;
					try {
						if (res.headers["content-encoding"] === "gzip")
							body = zlib.gunzipSync(wire);
						else if (res.headers["content-encoding"] === "br")
							body = zlib.brotliDecompressSync(wire);
					} catch (e) {
						return reject(e);
					}
					resolve({
						status: res.statusCode,
						headers: res.headers,
						wire,
						body,
					});
				});
			},
		);
		req.on("error", reject);
		req.end();
	});
}

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

// Regression guard for the service-worker cache bug: the asset matcher used
// [a-f0-9]{8}, which never matched Vite's base64url hashes (mixed case, "-"
// and "_"), so hashed chunks were never cached and offline boot was blank.
test("service worker asset matcher covers Vite content hashes", async () => {
	const src = fs.readFileSync(
		path.join(process.cwd(), "frontend", "public", "sw.js"),
		"utf8",
	);
	const cacheName = src.match(/const CACHE = '([^']+)'/)?.[1];
	expect(cacheName).toBeTruthy();
	expect(cacheName).not.toBe("syncedspace-v1");
	const reMatch = src.match(/const HASHED_ASSET = (\/.*\/);/);
	expect(reMatch).toBeTruthy();
	const HASHED_ASSET = eval(reMatch[1]);
	for (const p of [
		"/assets/index-DkbcyF2i.js",
		"/assets/editor-DU3islHy.js",
		"/assets/Notes-bp7H-xXW.js",
		"/assets/CalendarView-D_UJ-K5w.js",
		"/assets/Changelog-rmNBw20G.js",
		"/assets/index-DaSszKtL.css",
		"/assets/ai-C16ohkOp.css",
	]) {
		expect(HASHED_ASSET.test(p), p).toBe(true);
	}
	for (const p of ["/", "/sw.js", "/api/entities", "/assets/foo.js", "/manifest.webmanifest"]) {
		expect(HASHED_ASSET.test(p), p).toBe(false);
	}
	// API stays network-only; navigation falls back to the cached shell.
	expect(src).toMatch(/url\.pathname\.startsWith\('\/api\/'\)\)\s*return;/);
	expect(src).toMatch(/request\.mode === 'navigate'/);
	expect(src).not.toMatch(/request\.mode === 'same-origin'/);
});

test("API responses compress with br/gzip and round-trip unchanged", async ({
	request,
}) => {
	const stamp = Date.now();
	const title = `10wh-compress-${stamp}`;
	const bigText = "lorem ipsum dolor sit amet consectetur ".repeat(90);
	let id = null;

	try {
		const created = await request.post(`${API_ORIGIN}/api/entities`, {
			data: {
				type: "note",
				title,
				content: JSON.stringify({
					type: "doc",
					content: [
						{
							type: "paragraph",
							content: [{ type: "text", text: bigText }],
						},
					],
				}),
			},
		});
		expect(created.ok()).toBeTruthy();
		id = (await created.json()).id;
		expect(id).toBeTruthy();

		const url = `/api/entities/${id}`;
		const identity = await rawGet(url, { "Accept-Encoding": "identity" });
		expect(identity.status).toBe(200);
		expect(identity.headers["content-encoding"]).toBeUndefined();
		expect(identity.headers["vary"]).toMatch(/Accept-Encoding/i);
		expect(JSON.parse(identity.body.toString()).title).toBe(title);

		const gzip = await rawGet(url, { "Accept-Encoding": "gzip" });
		expect(gzip.status).toBe(200);
		expect(gzip.headers["content-encoding"]).toBe("gzip");
		expect(gzip.headers["vary"]).toMatch(/Accept-Encoding/i);
		expect(gzip.headers["content-length"]).toBeUndefined();
		expect(sha(gzip.body)).toBe(sha(identity.body));
		expect(gzip.wire.length).toBeLessThan(identity.body.length / 2);

		const br = await rawGet(url, { "Accept-Encoding": "gzip, br" });
		expect(br.status).toBe(200);
		expect(br.headers["content-encoding"]).toBe("br");
		expect(br.headers["vary"]).toMatch(/Accept-Encoding/i);
		expect(sha(br.body)).toBe(sha(identity.body));
		expect(br.wire.length).toBeLessThan(gzip.wire.length);

		// q-values: gzip preferred when br is declined.
		const q = await rawGet(url, { "Accept-Encoding": "br;q=0, gzip;q=1" });
		expect(q.headers["content-encoding"]).toBe("gzip");

		// List endpoint (search) with brotli decodes to valid JSON containing the note.
		// include=content keeps the row above the 1KB compression threshold now
		// that default list rows use the summary projection.
		const list = await rawGet(
			`/api/entities?q=${encodeURIComponent(title)}&include=content`,
			{ "Accept-Encoding": "br" },
		);
		expect(list.status).toBe(200);
		expect(list.headers["content-encoding"]).toBe("br");
		const rows = JSON.parse(list.body.toString());
		expect(Array.isArray(rows)).toBe(true);
		expect(rows.some((r) => r.id === id && r.title === title)).toBe(true);

		// Conditional GET still returns 304 with no body / no Content-Encoding.
		const etag = identity.headers["etag"];
		expect(etag).toBeTruthy();
		const notModified = await rawGet(url, {
			"Accept-Encoding": "br",
			"If-None-Match": etag,
		});
		expect(notModified.status).toBe(304);
		expect(notModified.wire.length).toBe(0);
		expect(notModified.headers["content-encoding"]).toBeUndefined();

		// Update still works and is visible through a compressed read.
		const updatedTitle = `${title}-edited`;
		const put = await request.put(`${API_ORIGIN}${url}`, {
			data: {
				title: updatedTitle,
				content: JSON.stringify({
					type: "doc",
					content: [
						{
							type: "paragraph",
							content: [{ type: "text", text: "edited ".repeat(200) }],
						},
					],
				}),
			},
		});
		expect(put.ok()).toBeTruthy();
		const reread = await rawGet(url, { "Accept-Encoding": "br" });
		expect(reread.headers["content-encoding"]).toBe("br");
		expect(JSON.parse(reread.body.toString()).title).toBe(updatedTitle);

		// Tiny bodies stay identity but still vary on Accept-Encoding.
		const health = await rawGet("/api/health", { "Accept-Encoding": "br, gzip" });
		expect(health.status).toBe(200);
		expect(health.headers["content-encoding"]).toBeUndefined();
		expect(health.headers["vary"]).toMatch(/Accept-Encoding/i);
		expect(JSON.parse(health.body.toString()).status).toBe("ok");
	} finally {
		if (id) {
			const del = await request.delete(
				`${API_ORIGIN}/api/entities/${id}/permanent`,
			);
			expect(del.ok()).toBeTruthy();
			const gone = await rawGet(`/api/entities/${id}`, {
				"Accept-Encoding": "br",
			});
			expect(gone.status).toBe(404);
		}
	}
});
