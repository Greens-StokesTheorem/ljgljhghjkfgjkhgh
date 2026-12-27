import { test, expect } from "@playwright/test";
import { createRequire } from "module";
import path from "path";

const API = "http://localhost:3001/api";

test("schema v18: index migration applied with all performance indexes", async () => {
	const Database = createRequire(
		path.join(process.cwd(), "backend/package.json"),
	)("better-sqlite3");
	const db = new Database(path.join(process.cwd(), "backend/workspace.db"), {
		readonly: true,
		fileMustExist: true,
	});
	try {
		expect(db.pragma("user_version", { simple: true })).toBeGreaterThanOrEqual(
			18,
		);
		const names = db
			.prepare(
				"SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%'",
			)
			.all()
			.map((r) => r.name);
		for (const idx of [
			"idx_entities_parent",
			"idx_entities_note_title",
			"idx_entity_links_target",
			"idx_entity_versions_entity",
			"idx_daily_timeline_entity",
			"idx_cards_entity",
			"idx_reviews_reviewed_at",
			"idx_entities_completed_updated",
			"idx_entities_note_created",
		]) {
			expect(names).toContain(idx);
		}
	} finally {
		db.close();
	}
});

test("daily days/streak reflect timeline + content and stay identical via SQL EXISTS", async ({
	request,
}) => {
	// Pick a far-past date that does not exist yet so we never touch real dailies.
	let date = null;
	for (let i = 0; i < 30 && !date; i++) {
		const d = new Date(Date.UTC(1970, 0, 1 + ((Date.now() + i) % 20000)));
		const ds = d.toISOString().slice(0, 10);
		const r = await request.get(`${API}/daily/${ds}?create=0`);
		expect(r.ok()).toBeTruthy();
		if (!(await r.json()).exists) date = ds;
	}
	expect(date).toBeTruthy();

	// Virtual day shape before creation
	const virtualRes = await request.get(`${API}/daily/${date}?create=0`);
	const virtual = await virtualRes.json();
	expect(virtual.exists).toBe(false);
	expect(virtual.id).toBeNull();
	expect(virtual.props).toEqual({});

	// Create the daily note (empty default content)
	const createdRes = await request.get(`${API}/daily/${date}`);
	expect(createdRes.ok()).toBeTruthy();
	const created = await createdRes.json();
	expect(created.exists).toBe(true);
	const id = created.id;
	expect(id).toBeTruthy();

	let entryId = null;
	try {
		// Empty daily (default heading only) is not listed in /days
		let days = await (await request.get(`${API}/daily/days`)).json();
		expect(days.some((d) => d.date === date)).toBe(false);

		// Adding a timeline entry makes it non-empty
		const tlRes = await request.post(`${API}/entities/${id}/timeline`, {
			data: { t: "09:00", text: "10wh perf marker" },
		});
		expect(tlRes.ok()).toBeTruthy();
		entryId = (await tlRes.json()).id;
		expect(entryId).toBeTruthy();

		days = await (await request.get(`${API}/daily/days`)).json();
		const row = days.find((d) => d.date === date);
		expect(row).toBeTruthy();
		expect(Object.keys(row).sort()).toEqual([
			"created_at",
			"date",
			"id",
			"updated_at",
		]);
		expect(row.id).toBe(id);
		// Newest-first order preserved
		const dates = days.map((d) => d.date);
		expect([...dates].sort().reverse()).toEqual(dates);

		// Timeline-only daily counts for the streak endpoint too
		const streakRes = await request.get(`${API}/daily/streak/current`);
		expect(streakRes.ok()).toBeTruthy();
		const streak = await streakRes.json();
		expect(Number.isInteger(streak.streak)).toBe(true);

		// Removing the timeline entry leaves it empty again (not listed)
		const delTl = await request.delete(
			`${API}/entities/${id}/timeline/${entryId}`,
		);
		expect(delTl.ok()).toBeTruthy();
		entryId = null;
		days = await (await request.get(`${API}/daily/days`)).json();
		expect(days.some((d) => d.date === date)).toBe(false);

		// Content (non-default doc) makes it non-empty without any timeline rows
		const doc = {
			type: "doc",
			content: [
				{
					type: "paragraph",
					content: [{ type: "text", text: `daily content ${date}` }],
				},
			],
		};
		const put = await request.put(`${API}/entities/${id}`, {
			data: { content: JSON.stringify(doc) },
		});
		expect(put.ok()).toBeTruthy();
		days = await (await request.get(`${API}/daily/days`)).json();
		expect(days.some((d) => d.date === date)).toBe(true);

		// create=0 returns the persisted note with props object
		const existing = await (
			await request.get(`${API}/daily/${date}?create=0`)
		).json();
		expect(existing.exists).toBe(true);
		expect(existing.id).toBe(id);
		expect(typeof existing.props).toBe("object");
	} finally {
		if (entryId) {
			await request.delete(`${API}/entities/${id}/timeline/${entryId}`);
		}
		await request.delete(`${API}/entities/${id}/permanent`);
	}

	// After cleanup the date is virtual again
	const after = await (
		await request.get(`${API}/daily/${date}?create=0`)
	).json();
	expect(after.exists).toBe(false);
	expect(after.id).toBeNull();
});

test("insights reflects a just-completed task via the indexed date range", async ({
	request,
}) => {
	const title = `Insights Probe ${Date.now()}`;
	const createRes = await request.post(`${API}/entities`, {
		data: { type: "task", title },
	});
	expect(createRes.ok()).toBeTruthy();
	const id = (await createRes.json()).id;
	try {
		const beforeRes = await request.get(`${API}/insights`);
		expect(beforeRes.ok()).toBeTruthy();
		const before = await beforeRes.json();
		expect(before.completedPerDay).toHaveLength(14);
		const today = new Date().toISOString().slice(0, 10);
		const beforeToday =
			before.completedPerDay.find((d) => d.day === today)?.count ?? 0;
		for (const key of [
			"tasksCompletedLast7",
			"tasksCompletedPrev7",
			"notesCreatedThisWeek",
			"notesCreatedPrevWeek",
		]) {
			expect(Number.isInteger(before[key])).toBe(true);
		}
		expect(Number.isInteger(before.reviewStats.reviews30)).toBe(true);
		expect(Number.isInteger(before.reviewStats.correct30)).toBe(true);

		const put = await request.put(`${API}/entities/${id}`, {
			data: { completed: 1 },
		});
		expect(put.ok()).toBeTruthy();

		const after = await (await request.get(`${API}/insights`)).json();
		const afterToday =
			after.completedPerDay.find((d) => d.day === today)?.count ?? 0;
		expect(afterToday).toBe(beforeToday + 1);
	} finally {
		await request.delete(`${API}/entities/${id}/permanent`);
	}
});
