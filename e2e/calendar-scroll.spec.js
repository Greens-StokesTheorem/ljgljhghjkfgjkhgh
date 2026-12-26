import { test, expect } from "@playwright/test";

// Steer the sidebar mini month to October 2026 no matter what the current
// month is (a fixed "click Next once" rots as soon as the real date moves on).
async function gotoOctober2026(page) {
	for (let i = 0; i < 14; i++) {
		const title = await page.locator(".mini-cal-title").textContent();
		if (title?.includes("October 2026")) return;
		// Figure direction from the displayed year/month vs target.
		const d = new Date(`${title} 01`);
		const dir =
			isNaN(d) || d < new Date(2026, 9, 1) ? "Next month" : "Previous month";
		await page.locator(`.mini-cal-arrow[aria-label="${dir}"]`).click();
	}
	throw new Error("mini-cal never reached October 2026");
}

// Regression: the continuous calendar must scroll smoothly in both
// directions — pruning/prepending weeks keeps the viewport glued to the same
// days (no lurches), the window never deadlocks at a boundary (no "jumping
// back"), and the opposite sentinel must never re-trigger after a slide.
//
// Measurement: each sample reads the first-cell day number of every rendered
// week row plus which row straddles the scroller's top edge. Consecutive
// samples are aligned by their day-number overlap (window slides are exactly
// ±LOAD_STEP rows), yielding an absolute "top-visible day" chain in days.
test("calendar scrolls continuously without lurches or getting stuck", async ({
	page,
}) => {
	await page.goto("/calendar");
	await page.waitForSelector(".cal-week");
	await page.waitForTimeout(800);

	const sample = () =>
		page.evaluate(() => {
			const scroller = document.querySelector(".cal-stream");
			const sTop = scroller.getBoundingClientRect().top;
			const rows = [...document.querySelectorAll(".cal-week")];
			const days = rows.map((r) =>
				parseInt(r.querySelector(".calendar-day-num")?.textContent, 10),
			);
			let rTop = 0;
			rows.forEach((r, i) => {
				if (r.getBoundingClientRect().bottom > sTop + 40 && rTop === 0)
					rTop = i;
			});
			return { scrollTop: scroller.scrollTop, days, rTop };
		});

	// Align two samples: find the window slide s (in rows) so prev.days[i+s]
	// matches next.days[i] on the overlap. Day numbers are absolute dates here
	// (a week's Sunday), so 8+ matching rows is unambiguous.
	function slideBetween(prev, next) {
		let best = 0;
		let bestHits = -1;
		for (let s = -8; s <= 8; s++) {
			let hits = 0;
			let overlap = 0;
			for (let i = 0; i < next.days.length; i++) {
				const j = i + s;
				if (j < 0 || j >= prev.days.length) continue;
				overlap++;
				if (next.days[i] === prev.days[j]) hits++;
			}
			if (overlap >= 5 && hits > bestHits) {
				bestHits = hits;
				best = s;
			}
		}
		return best;
	}

	async function scrollAndAssert(dir) {
		let prev = await sample();
		let absTop = 0; // absolute day count of the top-visible row
		let stuck = 0;
		for (let i = 0; i < 30; i++) {
			await page.evaluate(
				(delta) =>
					document.querySelector(".cal-stream").scrollBy(0, delta),
				120 * dir,
			);
			await page.waitForTimeout(150);
			const next = await sample();
			const s = slideBetween(prev, next);
			const stepDays = 7 * (s + next.rTop - prev.rTop);
			absTop += stepDays;
			const advance = stepDays * dir;
			// 120px ≈ 1.4 rows: a normal step moves the top row by 0/7/14 days.
			// A compensation lurch is ~28 days; a jump-back is negative.
			expect(
				advance,
				`step ${i} (dir ${dir}): jumped ${advance} days`,
			).toBeGreaterThanOrEqual(0);
			expect(
				advance,
				`step ${i} (dir ${dir}): lurched ${advance} days`,
			).toBeLessThan(21);
			stuck =
				next.scrollTop === prev.scrollTop &&
				s === 0 &&
				next.rTop === prev.rTop
					? stuck + 1
					: 0;
			expect(
				stuck,
				`step ${i} (dir ${dir}): scroller pinned`,
			).toBeLessThan(3);
			prev = next;
		}
		return absTop;
	}

	const downTop = await scrollAndAssert(1);
	// 30 steps × ~10 days: must have advanced at least 4 months of content
	expect(downTop).toBeGreaterThan(120);
	const upTop = await scrollAndAssert(-1);
	expect(downTop - upTop).toBeGreaterThan(120);
});

// Out-of-month days are dimmed and the header follows the focused month
// (Apple-style): scrolling the stream updates the month/year selects to
// whatever month sits at the top edge.
test("calendar dims out-of-month days and header follows scroll", async ({
	page,
}) => {
	await page.goto("/calendar");
	await page.waitForSelector(".cal-week");
	await page.waitForTimeout(800);

	// The stream always spans month boundaries, so dimmed days exist
	await expect(
		page.locator(".calendar-day.other-month").first(),
	).toBeVisible();

	const monthSelect = page.locator(".calendar-select").first();
	const yearSelect = page.locator(".calendar-select").nth(1);
	const title = page.locator(".cal-month-title-text");

	const before = await title.textContent();
	for (let i = 0; i < 10; i++) {
		await page.evaluate(() => {
			document.querySelector(".cal-stream").scrollBy(0, 300);
		});
		await page.waitForTimeout(150);
	}
	const after = await title.textContent();
	expect(after).not.toBe(before);

	const monthIdx = String(new Date(`${after} 1`).getMonth());
	const year = String(new Date(`${after} 1`).getFullYear());
	await expect(monthSelect).toHaveValue(monthIdx);
	await expect(yearSelect).toHaveValue(year);

	// Big top-left month display
	const titleSize = await page
		.locator(".cal-month-title-text")
		.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
	expect(titleSize).toBeGreaterThan(26);

	// Stays pinned to the top of the stream while scrolling
	await page.evaluate(() => {
		document.querySelector(".cal-stream").scrollBy(0, 800);
	});
	await page.waitForTimeout(200);
	const streamBox = await page.locator(".cal-stream").boundingBox();
	const titleBox = await page.locator(".cal-month-title").boundingBox();
	expect(Math.abs(titleBox.y - streamBox.y)).toBeLessThanOrEqual(2);
});

// Fresh load opens on the current week: the header shows the current month
// and today is undimmed (not stuck on a weeks-ago window top).
test("calendar opens focused on the current month", async ({ page }) => {
	await page.goto("/calendar");
	await page.waitForSelector(".cal-week");
	await page.waitForTimeout(800);

	const now = new Date();
	const label = now.toLocaleDateString("en-US", {
		month: "long",
		year: "numeric",
	});
	await expect(page.locator(".cal-month-title-text")).toHaveText(label);
	await expect(page.locator(".calendar-select").first()).toHaveValue(
		String(now.getMonth()),
	);
	const todayCell = page.locator(".calendar-day.today");
	await expect(todayCell).toBeVisible();
	await expect(todayCell).not.toHaveClass(/other-month/);
	// Today sits below the sticky masthead, not under it
	const mastBox = await page.locator(".cal-month-title").boundingBox();
	const todayBox = await todayCell.boundingBox();
	expect(todayBox.y).toBeGreaterThanOrEqual(mastBox.y + mastBox.height - 2);
});

// Sidebar mini month replaces Categories on the calendar page: flipping its
// month and clicking a day jumps the main stream to that week and selects it.
// Everywhere else the sidebar is unchanged.
test("sidebar mini calendar swaps categories and jumps weeks", async ({
	page,
}) => {
	await page.goto("/calendar");
	await page.waitForSelector(".mini-cal");
	await page.waitForTimeout(500);
	await expect(
		page.locator(".sidebar-section-title", { hasText: "Categories" }),
	).toHaveCount(0);

	await page.locator('.mini-cal-arrow[aria-label="Next month"]').click();
	await page.locator('.mini-cal-arrow[aria-label="Next month"]').click();
	const day = page.locator(".mini-cal-day:not(.out)").nth(10);
	const iso = await day.getAttribute("data-date");
	await day.click();
	await expect(day).toHaveClass(/sel/);
	const d = new Date(
		+iso.slice(0, 4),
		+iso.slice(5, 7) - 1,
		+iso.slice(8, 10),
	);
	const label = d.toLocaleDateString("en-US", {
		weekday: "long",
		month: "long",
		day: "numeric",
		year: "numeric",
	});
	await expect(page.locator(".calendar-selected-label")).toHaveText(label);
	const monthLabel = d.toLocaleDateString("en-US", {
		month: "long",
		year: "numeric",
	});
	await expect(page.locator(".cal-month-title-text")).toHaveText(monthLabel);

	await page.locator(".sidebar-link", { hasText: "Notes" }).click();
	await expect(page.locator(".mini-cal")).toHaveCount(0);
	await expect(
		page.locator(".sidebar-section-title", { hasText: "Categories" }),
	).toBeVisible();
});

// Day/Week clock columns: the segmented Day/Week/Month control swaps the
// month stream for a 24h time grid; events land at their due time, the
// masthead follows the visible period, and the mini month still navigates.
// Creates one stamped event, then permanently deletes it.
test("day and week views render a 24h clock grid", async ({
	page,
	request,
}) => {
	const stamp = Date.now();
	const title = `Smoke calgrid ${stamp}`;
	const create = await request.post("http://localhost:3001/api/entities", {
		data: {
			type: "event",
			title,
			due_date: "2026-10-14T13:30",
		},
	});
	expect(create.ok()).toBeTruthy();
	const id = (await create.json()).id;
	const alldayTitle = `Smoke allday ${stamp}`;
	const alldayCreate = await request.post(
		"http://localhost:3001/api/entities",
		{
			data: {
				type: "event",
				title: alldayTitle,
				due_date: "2026-10-14",
			},
		},
	);
	expect(alldayCreate.ok()).toBeTruthy();
	const alldayId = (await alldayCreate.json()).id;

	try {
		await page.goto("/calendar");
		await page.waitForSelector(".cal-stream");
		await page.waitForTimeout(600);

		// Week view: 7 clock columns, today's header circled, event on Wed 13:30
		await page.locator(".cal-view-btn", { hasText: "Week" }).click();
		await page.waitForSelector(".tg-body");
		await expect(page.locator(".tg-col")).toHaveCount(7);
		await expect(
			page.locator(".tg-head-day.today .tg-head-num"),
		).toHaveText(String(new Date().getDate()));

		// Jump the mini month to October and pick the 14th — grid follows
		await gotoOctober2026(page);
		const day = page.locator('.mini-cal-day[data-date="2026-10-14"]');
		await day.click();
		await expect(
			page.locator(".tg-event", { hasText: title }),
		).toBeVisible();
		const box = await page
			.locator(".tg-event", { hasText: title })
			.boundingBox();
		const col = await page
			.locator(".tg-col", { hasText: title })
			.boundingBox();
		// 13:30 in a 24h column ≈ 56% down the column
		expect((box.y + box.height / 2 - col.y) / col.height).toBeGreaterThan(
			0.5,
		);

		// Week view has no oversized masthead — the day header carries dates
		await expect(page.locator(".tg-scroll .cal-month-title")).toHaveCount(
			0,
		);

		// Day view: exactly one column for Oct 14
		await page.locator(".cal-view-btn", { hasText: "Day" }).click();
		await page.waitForTimeout(200);
		await expect(page.locator(".tg-col")).toHaveCount(1);
		await expect(
			page.locator(".tg-event", { hasText: title }),
		).toBeVisible();
		await expect(page.locator(".cal-month-title-text")).toHaveText(
			"Wednesday, October 14",
		);

		// Day view shows exactly one date: the masthead. The footer (which
		// tracks selection, not the visible day) is hidden — stepping a day
		// moves the masthead with the grid, nothing stale left behind.
		await expect(page.locator(".calendar-footer")).toHaveCount(0);
		// ...and so are the column date labels — but the all-day chip keeps
		// its home in the (now labelless) header row.
		await expect(page.locator(".tg-head-dow")).toHaveCount(0);
		await expect(page.locator(".tg-head-num")).toHaveCount(0);
		await expect(
			page.locator(".tg-allday", { hasText: alldayTitle }),
		).toBeVisible();
		await page.keyboard.press("ArrowRight");
		await expect(page.locator(".cal-month-title-text")).toHaveText(
			"Thursday, October 15",
		);
		await expect(page.locator(".calendar-footer")).toHaveCount(0);

		// Back to month: the stream re-mounts focused on October
		await page.locator(".cal-view-btn", { hasText: "Month" }).click();
		await page.waitForSelector(".cal-stream");
		await page.waitForTimeout(500);
		await expect(page.locator(".cal-month-title-text")).toHaveText(
			"October 2026",
		);
		await expect(page.locator(".mini-cal-day.sel")).toHaveAttribute(
			"data-date",
			"2026-10-14",
		);
	} finally {
		for (const deadId of [id, alldayId]) {
			await request.delete(
				`http://localhost:3001/api/entities/${deadId}/permanent`,
			);
		}
	}
});

// Drag-to-create: sketching on a clock column opens the inline name box and
// Enter creates a real event spanning the dragged hours (due_date + end prop).
test("drag-create sketches an event on the clock grid", async ({
	page,
	request,
}) => {
	const stamp = Date.now();
	const title = `Smoke dragcreate ${stamp}`;
	await page.goto("/calendar");
	await page.waitForSelector(".cal-stream");
	await page.waitForTimeout(600);
	await page.locator(".cal-view-btn", { hasText: "Week" }).click();
	await page.waitForSelector(".tg-body");
	await page.waitForTimeout(400);

	// Sketch 09:00 → 10:30 on Tuesday of the current week
	const col = page.locator(".tg-col").nth(2);
	const box = await col.boundingBox();
	const y = (h) => box.y + box.height * (h / 24);
	await page.mouse.move(box.x + box.width / 2, y(9));
	await page.mouse.down();
	await page.mouse.move(box.x + box.width / 2, y(10.5), { steps: 8 });
	await page.mouse.up();
	await page.locator(".tg-create-input").fill(title);
	await page.keyboard.press("Enter");
	await page.waitForTimeout(900);

	// The block renders at its sketched slot with the right span
	const ev = page.locator(".tg-event", { hasText: title });
	await expect(ev).toBeVisible();
	const evBox = await ev.boundingBox();
	const span = evBox.height / box.height;
	expect(span).toBeGreaterThan(1.4 / 24 - 0.01);
	expect(span).toBeLessThan(1.6 / 24 + 0.01);

	// Real entity with start time + end prop, then cleanup
	const all = await (
		await request.get("http://localhost:3001/api/entities")
	).json();
	const ent = all.find((e) => e.title === title);
	expect(ent.due_date.endsWith("T09:00")).toBeTruthy();
	expect(ent.props.end).toBe("10:30");

	// The event rolled a random palette hue at birth — persisted as hsl, and
	// the rendered block derives its --ev-h from the same hue
	const hueMatch = /^hsl\((\d+)/.exec(String(ent.color || ""));
	expect(hueMatch).toBeTruthy();
	const rolled = Number(hueMatch[1]);
	expect([0, 18, 38, 55, 90, 145, 175, 205, 235, 262, 292, 330]).toContain(
		rolled,
	);
	await expect(ev).toHaveAttribute(
		"style",
		new RegExp(`--ev-h:\\s*${rolled}\\b`),
	);
	await request.delete(
		`http://localhost:3001/api/entities/${ent.id}/permanent`,
	);
});

// Event interaction on the clock grid: single click selects the block (no
// navigation), double click opens it as a tab.
test("clock grid events select on click, open on double click", async ({
	page,
	request,
}) => {
	const stamp = Date.now();
	const title = `Smoke seldbl ${stamp}`;
	const create = await request.post("http://localhost:3001/api/entities", {
		data: { type: "event", title, due_date: "2026-10-14T11:00" },
	});
	const id = (await create.json()).id;

	try {
		await page.goto("/calendar");
		await page.waitForSelector(".mini-cal");
		await page.waitForTimeout(500);
		await page.locator(".cal-view-btn", { hasText: "Week" }).click();
		await page.waitForSelector(".tg-body");
		await gotoOctober2026(page);
		await page.locator('.mini-cal-day[data-date="2026-10-14"]').click();
		await page.waitForTimeout(500);
		await expect(page.locator(".tab", { hasText: title })).toHaveCount(0);

		// Single click: selected ring, no navigation
		const ev = page.locator(".tg-event", { hasText: title });
		await ev.click();
		await expect(ev).toHaveClass(/sel/);
		await expect(page.locator(".tab", { hasText: title })).toHaveCount(0);

		// Double click: opens the entity as a tab
		await ev.dblclick();
		await expect(page.locator(".tab", { hasText: title })).toHaveCount(1);
	} finally {
		await request.delete(
			`http://localhost:3001/api/entities/${id}/permanent`,
		);
	}
});

// ⌫ on a selected event arms the delete (red block + hint toast); a second ⌫
// confirms — soft-deletes to Trash; the toast's Undo action restores it.
test("backspace arms delete on selected event, second backspace confirms", async ({
	page,
	request,
}) => {
	const stamp = Date.now();
	const title = `Smoke delbs ${stamp}`;
	const create = await request.post("http://localhost:3001/api/entities", {
		data: { type: "event", title, due_date: "2026-10-14T15:00" },
	});
	const id = (await create.json()).id;

	try {
		await page.goto("/calendar");
		await page.waitForSelector(".mini-cal");
		await page.waitForTimeout(500);
		await page.locator(".cal-view-btn", { hasText: "Week" }).click();
		await page.waitForSelector(".tg-body");
		await gotoOctober2026(page);
		await page.locator('.mini-cal-day[data-date="2026-10-14"]').click();
		await page.waitForTimeout(500);

		// Select, then first ⌫ arms it
		const ev = page.locator(".tg-event", { hasText: title });
		await ev.click();
		await expect(ev).toHaveClass(/sel/);
		await page.keyboard.press("Backspace");
		await expect(ev).toHaveClass(/armed/);
		await expect(page.locator(".toast-message")).toContainText(title);

		// Second ⌫ confirms → gone from the grid, present in Trash
		await page.keyboard.press("Backspace");
		await expect(page.locator(".tg-event", { hasText: title })).toHaveCount(
			0,
		);
		const trashed = await (
			await request.get("http://localhost:3001/api/entities?trashed=1")
		).json();
		expect(trashed.some((e) => e.id === id)).toBe(true);

		// Undo from the toast brings it back
		await page.locator(".toast-action", { hasText: "Undo" }).click();
		await expect(
			page.locator(".tg-event", { hasText: title }),
		).toBeVisible();
	} finally {
		await request.delete(
			`http://localhost:3001/api/entities/${id}/permanent`,
		);
	}
});

// HSL event colors: events render hue-only blocks (--ev-h), a per-event color
// overrides the category, legacy hex category colors still map to a hue, and
// the appearance picker persists the chosen hue.
test("event colors use theme-pinned HSL hues", async ({ page, request }) => {
	const stamp = Date.now();
	const cat = await (
		await request.post("http://localhost:3001/api/categories", {
			data: { name: `Smoke huecat ${stamp}`, color: "#10B981" },
		})
	).json();
	const mk = (title, extra) =>
		request.post("http://localhost:3001/api/entities", {
			data: {
				type: "event",
				title,
				due_date: "2026-10-14T09:00",
				...extra,
			},
		});
	const a = await (
		await mk(`Smoke hueA ${stamp}`, { start_time: "09:00" })
	).json();
	const b = await (
		await mk(`Smoke hueB ${stamp}`, {
			color: "hsl(205 62% 42%)",
			due_date: "2026-10-14T11:00",
		})
	).json();
	const c = await (
		await mk(`Smoke hueC ${stamp}`, {
			category_id: cat.id,
			due_date: "2026-10-14T13:00",
		})
	).json();

	try {
		await page.goto("/calendar");
		await page.waitForSelector(".mini-cal");
		await page.waitForTimeout(500);
		await page.locator(".cal-view-btn", { hasText: "Week" }).click();
		await page.waitForSelector(".tg-body");
		await gotoOctober2026(page);
		await page.locator('.mini-cal-day[data-date="2026-10-14"]').click();
		await page.waitForTimeout(500);

		// A: no color → default coral hue; B: own hsl → hue 205;
		// C: legacy hex category → hue extracted from the hex
		await expect(
			page.locator(".tg-event", { hasText: `Smoke hueA ${stamp}` }),
		).toHaveAttribute("style", /--ev-h:\s*4\b/);
		await expect(
			page.locator(".tg-event", { hasText: `Smoke hueB ${stamp}` }),
		).toHaveAttribute("style", /--ev-h:\s*205\b/);
		await expect(
			page.locator(".tg-event", { hasText: `Smoke hueC ${stamp}` }),
		).toHaveAttribute("style", /--ev-h:\s*160\b/);

		// Pick a new hue from the appearance panel → persisted + re-rendered
		await page
			.locator(".tg-event", { hasText: `Smoke hueA ${stamp}` })
			.dblclick();
		await expect(
			page.locator(".tab", { hasText: `Smoke hueA ${stamp}` }),
		).toHaveCount(1);
		await page.locator(".detail-more-btn").click();
		await page
			.locator(".detail-more-item", { hasText: "Icon / Cover" })
			.click();
		await page.waitForSelector(".detail-appearance");
		await page.locator(".hue-dot").nth(7).click(); // 205°
		await page.waitForTimeout(700); // debounced PUT
		const after = await (
			await request.get(`http://localhost:3001/api/entities/${a.id}`)
		).json();
		expect(String(after.color)).toMatch(/^hsl\(205 /);
	} finally {
		for (const id of [a.id, b.id, c.id]) {
			await request.delete(
				`http://localhost:3001/api/entities/${id}/permanent`,
			);
		}
		await request.delete(`http://localhost:3001/api/categories/${cat.id}`);
	}
});

// Short blocks (<45 min) render time + title on one inline row so the title
// stays visible; taller blocks keep the stacked time-range layout.
test("short event blocks show title inline", async ({ page, request }) => {
	const stamp = Date.now();
	const mk = (title, due, end) =>
		request.post("http://localhost:3001/api/entities", {
			data: { type: "event", title, due_date: due, props: { end } },
		});
	const short = await (
		await mk(`Smoke short ${stamp}`, "2026-10-14T09:00", "09:15")
	).json();
	const tall = await (
		await mk(`Smoke stacked ${stamp}`, "2026-10-14T11:00", "12:00")
	).json();

	try {
		await page.goto("/calendar");
		await page.waitForSelector(".mini-cal");
		await page.waitForTimeout(500);
		await page.locator(".cal-view-btn", { hasText: "Week" }).click();
		await page.waitForSelector(".tg-body");
		await gotoOctober2026(page);
		await page.locator('.mini-cal-day[data-date="2026-10-14"]').click();
		await page.waitForTimeout(500);

		// 15-min block: single inline row carrying both time and title
		const shortEv = page.locator(".tg-event.short", {
			hasText: `Smoke short ${stamp}`,
		});
		await expect(shortEv).toBeVisible();
		await expect(shortEv.locator(".tg-event-inline")).toContainText(
			"09:00",
		);
		await expect(shortEv.locator(".tg-event-inline")).toContainText(
			`Smoke short ${stamp}`,
		);

		// 60-min block: stacked layout, no inline row
		const tallEv = page.locator(".tg-event", {
			hasText: `Smoke stacked ${stamp}`,
		});
		await expect(tallEv).not.toHaveClass(/short/);
		await expect(tallEv.locator(".tg-event-inline")).toHaveCount(0);
		await expect(tallEv).toContainText("11:00 – 12:00");

		// Day view with no all-day events: the header row collapses entirely
		// (no date labels to duplicate the masthead, no chips to house)
		await page.locator(".cal-view-btn", { hasText: "Day" }).click();
		await page.waitForTimeout(300);
		await expect(page.locator(".tg-col")).toHaveCount(1);
		await expect(page.locator(".tg-head")).toHaveCount(0);
		await expect(page.locator(".cal-month-title-text")).toHaveText(
			"Wednesday, October 14",
		);
	} finally {
		for (const id of [short.id, tall.id]) {
			await request.delete(
				`http://localhost:3001/api/entities/${id}/permanent`,
			);
		}
	}
});
