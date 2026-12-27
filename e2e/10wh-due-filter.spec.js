import { test, expect } from "@playwright/test";

const API = "http://localhost:3001/api";
const stamp = Date.now();

function localISO(d) {
	const pad = (n) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function docWith(text) {
	return JSON.stringify({
		type: "doc",
		content: [{ type: "paragraph", content: [{ type: "text", text }] }],
	});
}

async function createEntity(request, data) {
	const res = await request.post(`${API}/entities`, { data });
	expect(res.ok()).toBeTruthy();
	return res.json();
}

async function listEntities(request, query = "") {
	const res = await request.get(`${API}/entities${query ? "?" + query : ""}`);
	expect(res.ok()).toBeTruthy();
	return res.json();
}

const sortedIds = (list) => list.map((e) => e.id).sort();

test("GET /api/entities?due=1 filters due entities in list and FTS branches", async ({
	request,
}) => {
	const tag = `whdue${stamp}`;
	const sharedTerm = `zzdueshared${stamp}`;
	const today = localISO(new Date());
	const created = [];
	const cleanup = async () => {
		for (const e of created) {
			await request.delete(`${API}/entities/${e.id}/permanent`);
		}
	};

	try {
		const dueTask = await createEntity(request, {
			type: "task",
			title: `10WH Due Task ${stamp}`,
			due_date: today,
			tags: [tag],
		});
		created.push(dueTask);
		const dueEvent = await createEntity(request, {
			type: "event",
			title: `10WH Due Event ${stamp}`,
			due_date: `${today}T14:00`,
			tags: [tag],
		});
		created.push(dueEvent);
		const dueNote = await createEntity(request, {
			type: "note",
			title: `10WH Due Note ${stamp}`,
			due_date: today,
			tags: [tag],
			content: docWith(`${sharedTerm} due body`),
		});
		created.push(dueNote);
		const undatedNote = await createEntity(request, {
			type: "note",
			title: `10WH Undated Note ${stamp}`,
			tags: [tag],
			content: docWith(`${sharedTerm} undated body`),
		});
		created.push(undatedNote);
		// Daily-titled notes are hidden from default listings unless includeDaily=1.
		const dailyDue = await createEntity(request, {
			type: "note",
			title: "2099-12-31",
			due_date: "2099-12-31",
			tags: [tag],
		});
		created.push(dailyDue);

		const all = await listEntities(request);
		const allDaily = await listEntities(request, "includeDaily=1");
		const fullDue = all.filter((e) => e.due_date);
		const fullDueDaily = allDaily.filter((e) => e.due_date);
		const createdIds = new Set(created.map((e) => e.id));
		// Keep only our rows when asserting membership so pre-existing data can't
		// make a failure ambiguous; set equality below still covers everything.
		const ours = (list) => list.filter((e) => createdIds.has(e.id));

		// due=1 equals the client-side filter over the default listing.
		const due = await listEntities(request, "due=1");
		expect(due.every((e) => e.due_date)).toBeTruthy();
		expect(due.every((e) => !e.deleted_at)).toBeTruthy();
		expect(sortedIds(due)).toEqual(sortedIds(fullDue));
		expect(due.map((e) => e.id)).toEqual(
			all.filter((e) => e.due_date).map((e) => e.id),
		); // ordering preserved
		expect(sortedIds(ours(due))).toEqual(
			sortedIds([
				{ id: dueTask.id },
				{ id: dueEvent.id },
				{ id: dueNote.id },
			]),
		);
		expect(due.some((e) => e.id === undatedNote.id)).toBeFalsy();
		expect(due.some((e) => e.id === dailyDue.id)).toBeFalsy();

		// Default listing now uses the summary projection (no content blob) with
		// parsed props; include=content still returns the full entity row.
		const noteRow = due.find((e) => e.id === dueNote.id);
		for (const key of [
			"id",
			"type",
			"title",
			"due_date",
			"tags",
			"props",
			"created_at",
			"updated_at",
		]) {
			expect(noteRow).toHaveProperty(key);
		}
		expect(noteRow).not.toHaveProperty("content");
		expect(typeof noteRow.props).toBe("object");
		const fullNoteRow = (await listEntities(request, "due=1&include=content")).find(
			(e) => e.id === dueNote.id,
		);
		expect(fullNoteRow).toHaveProperty("content");
		expect(fullNoteRow.content).toContain(sharedTerm);
		expect(typeof fullNoteRow.props).toBe("object");

		// due=true is an alias for due=1.
		const dueTrue = await listEntities(request, "due=true");
		expect(sortedIds(dueTrue)).toEqual(sortedIds(due));

		// Combined with type filters.
		const dueTasks = await listEntities(request, "due=1&type=task");
		expect(dueTasks.every((e) => e.due_date && e.type === "task")).toBeTruthy();
		expect(sortedIds(dueTasks)).toEqual(
			sortedIds(all.filter((e) => e.due_date && e.type === "task")),
		);
		expect(dueTasks.some((e) => e.id === dueTask.id)).toBeTruthy();
		expect(dueTasks.some((e) => e.id === dueEvent.id)).toBeFalsy();
		expect(dueTasks.some((e) => e.id === undatedNote.id)).toBeFalsy();

		const dueEvents = await listEntities(request, "due=1&type=event");
		expect(sortedIds(dueEvents)).toEqual(
			sortedIds(all.filter((e) => e.due_date && e.type === "event")),
		);
		expect(dueEvents.some((e) => e.id === dueEvent.id)).toBeTruthy();

		// includeDaily semantics: daily-titled rows stay hidden by default and
		// appear only when includeDaily=1 is passed alongside due=1.
		const dueNotes = await listEntities(request, "due=1&type=note");
		expect(sortedIds(dueNotes)).toEqual(
			sortedIds(all.filter((e) => e.due_date && e.type === "note")),
		);
		expect(dueNotes.some((e) => e.id === dailyDue.id)).toBeFalsy();
		const dueNotesDaily = await listEntities(
			request,
			"due=1&type=note&includeDaily=1",
		);
		expect(sortedIds(dueNotesDaily)).toEqual(
			sortedIds(allDaily.filter((e) => e.due_date && e.type === "note")),
		);
		expect(dueNotesDaily.some((e) => e.id === dailyDue.id)).toBeTruthy();
		const dueDaily = await listEntities(request, "due=1&includeDaily=1");
		expect(sortedIds(dueDaily)).toEqual(sortedIds(fullDueDaily));
		expect(dueDaily.some((e) => e.id === dailyDue.id)).toBeTruthy();

		// Combined with tag=. Only our three due tagged rows should come back.
		const dueTag = await listEntities(
			request,
			`due=1&tag=${encodeURIComponent(tag)}`,
		);
		expect(dueTag.every((e) => e.due_date)).toBeTruthy();
		expect(sortedIds(dueTag)).toEqual(
			sortedIds([
				{ id: dueTask.id },
				{ id: dueEvent.id },
				{ id: dueNote.id },
			]),
		);
		expect(dueTag.some((e) => e.id === undatedNote.id)).toBeFalsy();
		const fullTag = await listEntities(
			request,
			`tag=${encodeURIComponent(tag)}`,
		);
		expect(sortedIds(dueTag)).toEqual(
			sortedIds(fullTag.filter((e) => e.due_date)),
		);

		// Combined with q operators (listing branch) and free text (FTS branch).
		const opTask = await listEntities(
			request,
			`due=1&q=${encodeURIComponent("type:task " + tag)}`,
		);
		expect(opTask.every((e) => e.due_date && e.type === "task")).toBeTruthy();
		expect(sortedIds(ours(opTask))).toEqual(sortedIds([{ id: dueTask.id }]));
		const opTag = await listEntities(
			request,
			`due=1&q=${encodeURIComponent("tag:" + tag)}`,
		);
		expect(sortedIds(ours(opTag))).toEqual(
			sortedIds([
				{ id: dueTask.id },
				{ id: dueEvent.id },
				{ id: dueNote.id },
			]),
		);

		const ftsAll = await listEntities(
			request,
			`q=${encodeURIComponent(sharedTerm)}`,
		);
		expect(sortedIds(ours(ftsAll))).toEqual(
			sortedIds([{ id: dueNote.id }, { id: undatedNote.id }]),
		);
		const ftsDue = await listEntities(
			request,
			`due=1&q=${encodeURIComponent(sharedTerm)}`,
		);
		expect(ftsDue.every((e) => e.due_date)).toBeTruthy();
		expect(sortedIds(ftsDue)).toEqual(
			sortedIds(ftsAll.filter((e) => e.due_date)),
		);
		expect(sortedIds(ours(ftsDue))).toEqual(sortedIds([{ id: dueNote.id }]));
		const ftsDueWithType = await listEntities(
			request,
			`due=1&q=${encodeURIComponent("type:note " + sharedTerm)}`,
		);
		expect(sortedIds(ours(ftsDueWithType))).toEqual(
			sortedIds([{ id: dueNote.id }]),
		);

		// Other due values are ignored (opt-in filter only).
		for (const value of ["0", "false", "yes", "garbage"]) {
			const ignored = await listEntities(
				request,
				`due=${encodeURIComponent(value)}`,
			);
			expect(sortedIds(ignored)).toEqual(sortedIds(all));
		}
	} finally {
		await cleanup();
	}
});

test("due views fetch ?due=1 and render due-dated items", async ({
	page,
	request,
}) => {
	const title = `10WH Due UI ${stamp}`;
	const today = localISO(new Date());
	const dueTask = await createEntity(request, {
		type: "task",
		title,
		due_date: `${today}T10:00`,
	});
	const undated = await createEntity(request, {
		type: "note",
		title: `10WH Undated UI ${stamp}`,
	});
	const listRequests = [];
	page.on("request", (req) => {
		try {
			const u = new URL(req.url());
			if (u.pathname === "/api/entities") {
				listRequests.push({
					due: u.searchParams.get("due"),
					url: req.url(),
				});
			}
		} catch {}
	});
	const reset = () => listRequests.splice(0, listRequests.length);
	// Tabs persist in localStorage; clear it so each direct URL load is a cold
	// visit to that route rather than restoring the previously active tab.
	const coldGo = async (path) => {
		if (page.url().startsWith("http")) {
			await page.evaluate(() => localStorage.clear());
		}
		reset();
		await page.goto(path);
	};

	try {
		// Agenda
		await coldGo("/agenda");
		await expect(
			page.locator(".agenda-item-title", { hasText: title }),
		).toBeVisible();
		await expect(
			page.locator(".agenda-item-title", { hasText: undated.title }),
		).toHaveCount(0);
		expect(listRequests.some((r) => r.due === "1")).toBeTruthy();

		// Calendar (month stream + sidebar mini calendar)
		await coldGo("/calendar");
		await expect(
			page.locator(".calendar-day-event", { hasText: title }),
		).toBeVisible();
		await expect(
			page.locator(".calendar-day-event", { hasText: undated.title }),
		).toHaveCount(0);
		expect(
			listRequests.filter((r) => r.due === "1").length,
		).toBeGreaterThanOrEqual(1);

		// Daily planner pulls entities due on the viewed day
		await coldGo("/daily");
		await expect(
			page.locator(".timeline-entry.auto", { hasText: title }),
		).toBeVisible();
		await expect(
			page.locator(".timeline-entry.auto", { hasText: undated.title }),
		).toHaveCount(0);
		expect(listRequests.some((r) => r.due === "1")).toBeTruthy();
	} finally {
		await request.delete(`${API}/entities/${dueTask.id}/permanent`);
		await request.delete(`${API}/entities/${undated.id}/permanent`);
	}
});
