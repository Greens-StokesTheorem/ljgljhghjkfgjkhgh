import { test, expect } from "@playwright/test";

// Regression coverage for the reminders poll: GET /api/reminders returns only
// the five fields the hook reads and only live, uncompleted entities that can
// fire (remind_at set, or due_date before tomorrow); the hook polls that
// endpoint instead of downloading the whole workspace every 60 s.

const API = "http://localhost:3001";
const stamp = Date.now();
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) =>
	`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayOffset = (base, days) =>
	new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
const localDateTime = (d) =>
	`${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

async function createEntity(request, data) {
	const res = await request.post(`${API}/api/entities`, { data });
	expect(res.ok()).toBeTruthy();
	return (await res.json()).id;
}

async function cleanup(request, ids) {
	for (const id of ids) {
		await request.delete(`${API}/api/entities/${id}/permanent`);
	}
}

test("/api/reminders returns only uncompleted due/remind entities with the five hook fields", async ({
	request,
}) => {
	const now = new Date();
	const today = ymd(now);
	const ids = [];
	try {
		const dueToday = await createEntity(request, {
			type: "task",
			title: `10WH Due ${stamp}`,
			due_date: today,
		});
		ids.push(dueToday);
		const overdue = await createEntity(request, {
			type: "task",
			title: `10WH Overdue ${stamp}`,
			due_date: ymd(dayOffset(now, -3)),
		});
		ids.push(overdue);
		const remind = await createEntity(request, {
			type: "task",
			title: `10WH Remind ${stamp}`,
			remind_at: localDateTime(new Date(now.getTime() - 60 * 1000)),
		});
		ids.push(remind);
		const future = await createEntity(request, {
			type: "task",
			title: `10WH Future ${stamp}`,
			due_date: ymd(dayOffset(now, 5)),
		});
		ids.push(future);
		const completed = await createEntity(request, {
			type: "task",
			title: `10WH Completed ${stamp}`,
			due_date: today,
			completed: true,
		});
		ids.push(completed);
		const plain = await createEntity(request, {
			type: "note",
			title: `10WH Plain ${stamp}`,
		});
		ids.push(plain);
		const deleted = await createEntity(request, {
			type: "task",
			title: `10WH Deleted ${stamp}`,
			due_date: today,
		});
		ids.push(deleted);
		const del = await request.delete(`${API}/api/entities/${deleted}`);
		expect(del.ok()).toBeTruthy();

		const res = await request.get(`${API}/api/reminders`);
		expect(res.ok()).toBeTruthy();
		const list = await res.json();
		expect(Array.isArray(list)).toBeTruthy();

		// Every row is exactly the five lightweight fields, none completed.
		for (const row of list) {
			expect(Object.keys(row).sort()).toEqual([
				"completed",
				"due_date",
				"id",
				"remind_at",
				"title",
			]);
			expect(row.completed).toBe(0);
		}

		const byId = new Map(list.map((r) => [r.id, r]));
		expect(byId.get(dueToday)).toMatchObject({
			title: `10WH Due ${stamp}`,
			due_date: today,
			remind_at: null,
			completed: 0,
		});
		expect(byId.get(overdue)).toMatchObject({
			title: `10WH Overdue ${stamp}`,
		});
		expect(byId.get(remind)).toMatchObject({
			title: `10WH Remind ${stamp}`,
			remind_at: expect.stringContaining(today),
			completed: 0,
		});

		expect(byId.has(future)).toBe(false);
		expect(byId.has(completed)).toBe(false);
		expect(byId.has(plain)).toBe(false);
		expect(byId.has(deleted)).toBe(false);
	} finally {
		await cleanup(request, ids);
	}
});

test("reminder poll uses /api/reminders and fires once for due/remind items only", async ({
	page,
	request,
	context,
}) => {
	test.setTimeout(60000);
	const before = await (await request.get(`${API}/api/settings`)).json();
	const prevReminders = before.reminders_enabled;
	const now = new Date();
	const today = ymd(now);
	const ids = [];
	try {
		const put = await request.put(`${API}/api/settings`, {
			data: { reminders_enabled: "true" },
		});
		expect(put.ok()).toBeTruthy();

		const dueTitle = `10WH Poll Due ${stamp}`;
		const remindTitle = `10WH Poll Remind ${stamp}`;
		const completedTitle = `10WH Poll Completed ${stamp}`;
		const futureTitle = `10WH Poll Future ${stamp}`;
		const deletedTitle = `10WH Poll Deleted ${stamp}`;
		ids.push(
			await createEntity(request, {
				type: "task",
				title: dueTitle,
				due_date: today,
			}),
		);
		ids.push(
			await createEntity(request, {
				type: "task",
				title: remindTitle,
				remind_at: localDateTime(
					new Date(now.getTime() - 2 * 60 * 1000),
				),
			}),
		);
		ids.push(
			await createEntity(request, {
				type: "task",
				title: completedTitle,
				due_date: today,
				completed: true,
			}),
		);
		ids.push(
			await createEntity(request, {
				type: "task",
				title: futureTitle,
				due_date: ymd(dayOffset(now, 5)),
			}),
		);
		const deletedId = await createEntity(request, {
			type: "task",
			title: deletedTitle,
			due_date: today,
		});
		ids.push(deletedId);
		await request.delete(`${API}/api/entities/${deletedId}`);

		// Stub Notification so headless Chromium records what the hook fires.
		await context.addInitScript(() => {
			window.__notifications = [];
			class FakeNotification {
				static get permission() {
					return "granted";
				}
				constructor(title, opts) {
					window.__notifications.push({ title, opts });
				}
			}
			try {
				Object.defineProperty(window, "Notification", {
					value: FakeNotification,
					configurable: true,
				});
			} catch {}
			try {
				Object.defineProperty(navigator, "serviceWorker", {
					value: { getRegistration: async () => null },
					configurable: true,
				});
			} catch {}
		});

		const reqs = [];
		page.on("request", (r) => {
			const url = r.url();
			if (url.includes("/api/"))
				reqs.push(url.replace(/^https?:\/\/[^/]+/, ""));
		});
		await page.clock.install();
		await page.goto("/");
		await expect(page.locator(".sidebar")).toBeVisible();

		const bodies = () =>
			page.evaluate(() => window.__notifications.map((n) => n.opts.body));
		await expect
			.poll(bodies, { timeout: 15000 })
			.toEqual(
				expect.arrayContaining([
					`Due today: ${dueTitle}`,
					`Reminder: ${remindTitle}`,
				]),
			);
		expect(reqs).toContain("/api/reminders");
		// Nothing fires for completed, future, or trashed entities.
		const firstBodies = await bodies();
		for (const title of [completedTitle, futureTitle, deletedTitle]) {
			expect(firstBodies.some((b) => b.includes(title))).toBe(false);
		}
		// Let the dashboard's own initial /api/entities fetches (lazy chunks)
		// finish so the tick window only sees timers.
		await page.waitForLoadState("networkidle");

		// Next 60 s tick: a newly created due-today task fires once; already
		// notified items stay quiet; the tick fetches /api/reminders only.
		const addedTitle = `10WH Poll Added ${stamp}`;
		ids.push(
			await createEntity(request, {
				type: "task",
				title: addedTitle,
				due_date: today,
			}),
		);
		const firstCount = firstBodies.length;
		reqs.length = 0;
		await page.clock.fastForward(61000);
		await expect
			.poll(bodies, { timeout: 15000 })
			.toContain(`Due today: ${addedTitle}`);
		await page.waitForTimeout(300);
		const afterBodies = await bodies();
		expect(afterBodies.length).toBe(firstCount + 1);
		expect(afterBodies.filter((b) => b.includes(dueTitle)).length).toBe(1);
		expect(reqs).toContain("/api/reminders");
		expect(reqs.some((u) => u.startsWith("/api/entities"))).toBe(false);
	} finally {
		await cleanup(request, ids);
		await request.put(`${API}/api/settings`, {
			data: {
				reminders_enabled:
					prevReminders === undefined ? "false" : prevReminders,
			},
		});
	}
});
