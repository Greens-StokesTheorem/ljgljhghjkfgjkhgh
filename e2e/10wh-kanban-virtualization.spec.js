import { test, expect } from "@playwright/test";

const API = "http://localhost:3001";
const stamp = Date.now();

async function cleanupEntity(request, id) {
	if (!id) return;
	await request.delete(`${API}/api/entities/${id}/permanent`).catch(() => {});
}

async function cleanupColumn(request, id) {
	if (!id) return;
	await request.delete(`${API}/api/columns/${id}`).catch(() => {});
}

async function createColumn(request, name) {
	const res = await request.post(`${API}/api/columns`, { data: { name } });
	expect(res.ok()).toBeTruthy();
	return res.json();
}

async function createTask(request, data) {
	const res = await request.post(`${API}/api/entities`, {
		data: { type: "task", ...data },
	});
	expect(res.ok()).toBeTruthy();
	return res.json();
}

async function findTaskByTitle(request, title) {
	const res = await request.get(
		`${API}/api/entities?type=task&q=${encodeURIComponent(title)}`,
	);
	const list = await res.json();
	return list.find((t) => t.title === title) || null;
}

test("kanban chunks large columns: 50-card window, Show more, Show all, checkbox toggle", async ({
	page,
	request,
}) => {
	test.setTimeout(90000);
	const colName = `KVChunk ${stamp}`;
	let colId = null;
	const taskIds = [];
	try {
		const col = await createColumn(request, colName);
		colId = col.id;
		const created = await Promise.all(
			Array.from({ length: 120 }, (_, i) =>
				createTask(request, {
					title: `KV Task ${stamp} ${i}`,
					status: colName,
				}),
			),
		);
		for (const t of created) taskIds.push(t.id);

		await page.goto("/board");
		const column = page.locator(".kanban-column", { hasText: colName });
		await expect(column).toBeVisible();
		// Header count uses the full column; only the first 50 cards render.
		await expect(column.locator(".kanban-column-count")).toHaveText("120");
		await expect(column.locator(".kanban-card")).toHaveCount(50);
		await expect(column.locator(".kanban-more-count")).toHaveText(
			"Showing 50 of 120",
		);
		await expect(column.locator(".kanban-show-more")).toHaveText("Show 50 more");

		await column.locator(".kanban-show-more").click();
		await expect(column.locator(".kanban-card")).toHaveCount(100);
		await expect(column.locator(".kanban-more-count")).toHaveText(
			"Showing 100 of 120",
		);

		await column.locator(".kanban-show-all").click();
		await expect(column.locator(".kanban-card")).toHaveCount(120);
		await expect(column.locator(".kanban-more")).toHaveCount(0);

		// Toggling a checkbox completes the task and hides it (showDone off)
		const firstCard = column.locator(".kanban-card").first();
		const firstId = await firstCard.getAttribute("data-id");
		await firstCard.locator(".kanban-checkbox-visual").click();
		await expect
			.poll(async () => {
				const r = await request.get(`${API}/api/entities/${firstId}`);
				return (await r.json()).completed;
			})
			.toBe(1);
		await expect(column.locator(".kanban-card")).toHaveCount(119);
		await expect(column.locator(".kanban-column-count")).toHaveText("119");

		// Show done reveals it again
		await page.locator(".show-done-toggle .show-done-visual").click();
		await expect(column.locator(".kanban-card")).toHaveCount(120);
	} finally {
		for (const id of taskIds) await cleanupEntity(request, id);
		await cleanupColumn(request, colId);
	}
});

test("kanban chunked column keeps drag reorder, add task, subtask, and rename working", async ({
	page,
	request,
}) => {
	test.setTimeout(90000);
	const colName = `KVDrag ${stamp}`;
	let colId = null;
	const taskIds = [];
	let addedId = null;
	let subtaskId = null;
	try {
		const col = await createColumn(request, colName);
		colId = col.id;
		const created = await Promise.all(
			Array.from({ length: 60 }, (_, i) =>
				createTask(request, {
					title: `KV Drag ${stamp} ${i}`,
					status: colName,
				}),
			),
		);
		for (const t of created) taskIds.push(t.id);

		const orderedColumnTasks = async () => {
			const res = await request.get(`${API}/api/entities?type=task`);
			const all = await res.json();
			return all
				.filter((t) => t.status === colName && !t.parent_id)
				.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
		};
		const before = await orderedColumnTasks();
		expect(before.length).toBe(60);

		await page.goto("/board");
		const column = page.locator(".kanban-column", { hasText: colName });
		await expect(column.locator(".kanban-card")).toHaveCount(50);
		await expect(column.locator(".kanban-more-count")).toHaveText(
			"Showing 50 of 60",
		);

		// Drag card #1 onto card #3: it should land between #2 and #3, and the
		// hidden tail (#4..#60) must keep its relative order.
		const firstCard = column.locator(`.kanban-card[data-id="${before[0].id}"]`);
		const thirdCard = column.locator(`.kanban-card[data-id="${before[2].id}"]`);
		await expect(firstCard).toBeVisible();
		await firstCard.evaluate((el) => el.scrollIntoView({ block: "center" }));
		await firstCard.dragTo(thirdCard);
		const expectedHead = [before[1].id, before[0].id, before[2].id].join(",");
		await expect
			.poll(async () => {
				const ids = (await orderedColumnTasks()).map((t) => t.id);
				return ids.slice(0, 3).join(",");
			})
			.toBe(expectedHead);
		const afterDrag = (await orderedColumnTasks()).map((t) => t.id);
		expect(afterDrag.slice(3)).toEqual(before.slice(3).map((t) => t.id));

		// Add a task inline from the column footer; it is appended at the end
		// and the column reveals it.
		const addedTitle = `KV Added ${stamp}`;
		await column.locator(".kanban-card-add").click();
		const titleInput = column.locator(
			'.task-add-input[placeholder="Task title..."]',
		);
		await titleInput.fill(addedTitle);
		await titleInput.press("Enter");
		const addedCard = page.locator(".kanban-card", { hasText: addedTitle });
		await expect(addedCard).toBeVisible();
		await expect(column.locator(".kanban-card")).toHaveCount(61);
		const added = await findTaskByTitle(request, addedTitle);
		expect(added).toBeTruthy();
		addedId = added.id;
		expect(added.status).toBe(colName);

		// Subtask add + toggle on the first rendered card
		const firstVisible = column.locator(".kanban-card").first();
		await firstVisible.evaluate((el) => el.scrollIntoView({ block: "center" }));
		await firstVisible.hover();
		// Let the hover-reveal transition finish so the action button is stable.
		await page.waitForTimeout(400);
		await firstVisible.locator('button[title="Add subtask"]').click();
		const subTitle = `KV Sub ${stamp}`;
		const subInput = firstVisible.locator(".kanban-subtask-add-input");
		await subInput.fill(subTitle);
		await subInput.press("Enter");
		const subRow = firstVisible.locator(".kanban-subtask-row", {
			hasText: subTitle,
		});
		await expect(subRow).toBeVisible();
		const sub = await findTaskByTitle(request, subTitle);
		expect(sub).toBeTruthy();
		subtaskId = sub.id;
		await subRow.locator(".kanban-checkbox-visual").click();
		await expect
			.poll(async () => {
				const r = await request.get(`${API}/api/entities/${sub.id}`);
				return (await r.json()).completed;
			})
			.toBe(1);

		// Column rename still works on a chunked column
		const renamed = `${colName} R`;
		await column.locator(".col-name").click();
		const editInput = page.locator(".col-edit-input");
		await editInput.fill(renamed);
		await editInput.press("Enter");
		await expect(
			page.locator(".kanban-column", { hasText: renamed }).locator(".col-name"),
		).toHaveText(renamed);
		await expect(
			page.locator(".kanban-column", { hasText: renamed }).locator(".kanban-card"),
		).toHaveCount(61);
	} finally {
		try {
			for (const id of taskIds) await cleanupEntity(request, id);
			await cleanupEntity(request, addedId);
			await cleanupEntity(request, subtaskId);
			await cleanupColumn(request, colId);
		} catch {}
	}
});

test("small columns (<=50 cards) render with no chunk footer", async ({ page }) => {
	test.setTimeout(60000);
	await page.goto("/board");
	await expect(page.locator(".kanban-column").first()).toBeVisible();
	await expect(page.locator(".kanban-more")).toHaveCount(0);
});
