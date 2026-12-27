import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';

const API = 'http://localhost:3001/api';
const stamp = Date.now();

const EXPORT_ENTITY_KEYS = [
	'id',
	'type',
	'title',
	'content',
	'status',
	'position',
	'completed',
	'due_date',
	'category_id',
	'created_at',
	'updated_at',
	'deleted_at',
	'recurrence',
	'tags',
	'parent_id',
	'favorited',
	'icon',
	'cover',
	'color',
	'remind_at',
];

const EXPORT_TOP_KEYS = [
	'entities',
	'categories',
	'columns',
	'links',
	'versions',
	'props',
	'cards',
	'reviews',
	'saved_views',
	'focus_sessions',
	'daily_timeline',
	'settings',
	'templates',
	'uploads',
];

const backupsDir = path.join('backend', 'backups');
const listBackups = () => {
	try {
		return new Set(fs.readdirSync(backupsDir));
	} catch {
		return new Set();
	}
};

test('JSON export omits derived search_text, stays valid, and round-trips through import', async ({
	request,
}) => {
	const backupsBefore = listBackups();
	const noteId = await (async () => {
		const res = await request.post(`${API}/entities`, {
			data: {
				type: 'note',
				title: `ExportFast ${stamp}`,
				content: JSON.stringify({
					type: 'doc',
					content: [
						{
							type: 'paragraph',
							content: [
								{ type: 'text', text: `roundtrip marker zqexp${stamp}token` },
							],
						},
					],
				}),
				tags: ['exportfast'],
				icon: '📦',
			},
		});
		expect(res.ok()).toBeTruthy();
		return (await res.json()).id;
	})();

	try {
		// 1. Export shape: valid JSON, all tables present, entity rows have every
		// public field and never the derived search_text column.
		const res = await request.get(`${API}/export`);
		expect(res.status()).toBe(200);
		expect(res.headers()['content-type']).toContain('application/json');
		expect(res.headers()['content-length']).toBeTruthy();
		const payload = JSON.parse(await res.text());
		expect(Object.keys(payload)).toEqual(EXPORT_TOP_KEYS);
		expect(payload.entities.length).toBeGreaterThan(0);
		for (const e of payload.entities) {
			expect(Object.prototype.hasOwnProperty.call(e, 'search_text')).toBe(false);
			expect(Object.keys(e).sort()).toEqual([...EXPORT_ENTITY_KEYS].sort());
		}

		const mine = payload.entities.find((e) => e.id === noteId);
		expect(mine).toBeTruthy();
		expect(mine.title).toBe(`ExportFast ${stamp}`);
		expect(mine.content).toContain(`zqexp${stamp}token`);
		expect(JSON.parse(mine.tags)).toContain('exportfast');
		expect(mine.icon).toBe('📦');

		// Content-only search token must resolve through FTS/search_text.
		const foundBefore = await (await request.get(`${API}/entities?q=zqexp${stamp}token`)).json();
		expect(foundBefore.some((e) => e.id === noteId)).toBe(true);

		// 2. Round-trip: POST our own export straight back (no search_text in it).
		// performImport must recompute search_text for every row.
		const importRes = await request.post(`${API}/export`, { data: payload });
		expect(importRes.status()).toBe(200);
		const importBody = await importRes.json();
		expect(importBody.message).toBe('Import complete');
		expect(typeof importBody.restoredFiles).toBe('number');

		const after = await (await request.get(`${API}/entities/${noteId}`)).json();
		expect(after.title).toBe(`ExportFast ${stamp}`);
		expect(after.content).toContain(`zqexp${stamp}token`);
		expect(JSON.parse(after.tags)).toContain('exportfast');
		expect(after.icon).toBe('📦');

		const foundAfter = await (await request.get(`${API}/entities?q=zqexp${stamp}token`)).json();
		expect(foundAfter.some((e) => e.id === noteId)).toBe(true);

		// 3. Re-export after import is byte-identical, still search_text-free.
		const res2 = await request.get(`${API}/export`);
		expect(res2.status()).toBe(200);
		const text2 = await res2.text();
		expect(text2).toBe(JSON.stringify(payload));
		const payload2 = JSON.parse(text2);
		expect(payload2.entities.length).toBe(payload.entities.length);
		expect(payload2.entities.every((e) => !('search_text' in e))).toBe(true);

		// 4. Concurrent exports all succeed with the same valid payload.
		const [c1, c2, c3] = await Promise.all([
			request.get(`${API}/export`),
			request.get(`${API}/export`),
			request.get(`${API}/export`),
		]);
		for (const c of [c1, c2, c3]) {
			expect(c.status()).toBe(200);
			const parsed = JSON.parse(await c.text());
			expect(parsed.entities.length).toBe(payload.entities.length);
			expect(parsed.entities.every((e) => !('search_text' in e))).toBe(true);
		}

		// 5. Sync is untouched: config shape still reported as before.
		const cfgRes = await request.get(`${API}/sync/config`);
		expect(cfgRes.status()).toBe(200);
		const cfg = await cfgRes.json();
		expect(typeof cfg.configured).toBe('boolean');
		expect(typeof cfg.hasGist).toBe('boolean');
		expect(cfg.gistId === null || typeof cfg.gistId === 'string').toBe(true);
	} finally {
		await request.delete(`${API}/entities/${noteId}/permanent`);
		// Drop the auto-backup snapshot(s) performImport just created.
		for (const f of listBackups()) {
			if (!backupsBefore.has(f) && f.startsWith('workspace-')) {
				try {
					fs.unlinkSync(path.join(backupsDir, f));
				} catch {}
			}
		}
	}
});
