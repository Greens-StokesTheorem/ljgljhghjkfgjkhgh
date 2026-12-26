import { test, expect } from "@playwright/test";

// 10WH startup-perf regressions: QuickNote must not pull in TipTap until opened,
// toggling raw view without edits must not PUT, and the trimmed lowlight set
// must still highlight every language the picker exposes.
const API = "http://localhost:3001/api";
const stamp = Date.now();

async function createNote(request, title, content) {
	const res = await request.post(`${API}/entities`, {
		data: {
			type: "note",
			title,
			...(content ? { content: JSON.stringify(content) } : {}),
		},
	});
	expect(res.ok()).toBeTruthy();
	return (await res.json()).id;
}

async function cleanupNote(request, id) {
	await request.delete(`${API}/entities/${id}/permanent`);
}

test("QuickNote loads its editor only on first open and saves via Alt+Enter", async ({
	page,
	request,
}) => {
	const marker = `QuickNote Probe ${stamp}`;
	const editorRequests = [];
	page.on("request", (req) => {
		const u = req.url();
		if (/QuickNotePanel|\/assets\/editor-|@tiptap_react/.test(u)) editorRequests.push(u);
	});
	const cleanupByTitle = async () => {
		const res = await request.get(`${API}/entities?q=${encodeURIComponent(marker)}`);
		if (!res.ok()) return;
		for (const e of await res.json()) {
			if (e.title === marker) await cleanupNote(request, e.id);
		}
	};

	try {
		// Fresh E2E DBs would otherwise show the first-run onboarding overlay.
		await request.put(`${API}/settings`, { data: { onboarding_done: "true" } });
		await page.goto("/");
		await expect(page.locator(".quick-note-toggle")).toBeVisible();
		// Wait past the old 1.2s auto-mount window — no editor chunk/module yet.
		await page.waitForTimeout(2500);
		expect(editorRequests).toEqual([]);
		await expect(page.locator(".quick-note-panel")).toHaveCount(0);

		await page.locator(".quick-note-toggle").click();
		await expect(page.locator(".quick-note-panel .ProseMirror")).toBeVisible({
			timeout: 15000,
		});
		expect(editorRequests.length).toBeGreaterThan(0);

		await page.locator(".quick-note-panel .ProseMirror").click();
		await page.keyboard.type(marker);
		await page.keyboard.press("Alt+Enter");
		await expect(
			page.locator(".toast-message", { hasText: "Note saved" }),
		).toBeVisible();
		await expect(page.locator(".quick-note-panel")).toHaveCount(0);

		const res = await request.get(`${API}/entities?q=${encodeURIComponent(marker)}`);
		const list = await res.json();
		const hit = list.find((e) => e.title === marker);
		expect(hit).toBeTruthy();
		const full = await (await request.get(`${API}/entities/${hit.id}`)).json();
		expect(full.content).toContain(marker);

		// Reopening mounts the cached editor, empty and ready.
		await page.locator(".quick-note-toggle").click();
		await expect(page.locator(".quick-note-panel .ProseMirror")).toBeVisible();
		await expect(page.locator(".quick-note-panel .ProseMirror")).toHaveText("");
	} finally {
		await cleanupByTitle();
	}
});

test("Alt+P raw toggle with no edits does not PUT; raw edits still save", async ({
	page,
	request,
}) => {
	const title = `Raw Toggle Probe ${stamp}`;
	const id = await createNote(request, title);
	const puts = [];
	page.on("request", (req) => {
		if (req.method() === "PUT" && req.url().includes(`/api/entities/${id}`)) puts.push(req.url());
	});
	try {
		await page.goto(`/entity/${id}`);
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible({ timeout: 15000 });
		await editor.click();
		await page.keyboard.type("hello raw");
		await expect(page.locator(".editor-save-state")).toContainText("Saved", {
			timeout: 8000,
		});
		await page.waitForTimeout(300);
		puts.length = 0;

		// Enter raw view, no edits -> no save.
		await page.keyboard.press("Alt+KeyP");
		await expect(page.locator("textarea.editor-markdown")).toBeVisible();
		await page.waitForTimeout(2300);
		expect(puts.length).toBe(0);

		// Leave raw view unchanged -> still no save.
		await page.keyboard.press("Alt+KeyP");
		await expect(page.locator("textarea.editor-markdown")).toHaveCount(0);
		await page.waitForTimeout(2300);
		expect(puts.length).toBe(0);

		// Edit in raw view, then leave -> the change is persisted.
		const editMarker = `raw-edit-${stamp}`;
		await page.keyboard.press("Alt+KeyP");
		const ta = page.locator("textarea.editor-markdown");
		await expect(ta).toBeVisible();
		await ta.fill(`hello raw\n\n${editMarker}`);
		await page.waitForTimeout(600);
		await page.keyboard.press("Alt+KeyP");
		await expect(ta).toHaveCount(0);
		await expect
			.poll(
				async () => {
					const r = await request.get(`${API}/entities/${id}`);
					return (await r.json()).content || "";
				},
				{ timeout: 8000 },
			)
			.toContain(editMarker);
		expect(puts.length).toBeGreaterThan(0);
	} finally {
		await cleanupNote(request, id);
	}
});

test("trimmed lowlight grammars still highlight every exposed language", async ({
	page,
	request,
}) => {
	const samples = {
		javascript: "const answer = 42;",
		typescript: "const answer: number = 42;",
		python: "def answer():\n    return 42",
		css: ".answer { color: red; }",
		html: '<div class="answer">hi</div>',
		xml: '<answer attr="1">hi</answer>',
		json: '{"answer": 42}',
		bash: 'echo "answer"',
		sql: "SELECT answer FROM notes;",
		markdown: "# Answer\n\n**bold**",
	};
	const content = {
		type: "doc",
		content: Object.entries(samples).map(([language, text]) => ({
			type: "codeBlock",
			attrs: { language },
			content: [{ type: "text", text }],
		})),
	};
	const id = await createNote(request, `Code Langs Probe ${stamp}`, content);
	try {
		await page.goto(`/entity/${id}`);
		await expect(page.locator(".ProseMirror pre code").first()).toBeVisible({
			timeout: 15000,
		});
		for (const language of Object.keys(samples)) {
			const spans = page.locator(
				`.ProseMirror pre code.language-${language} [class*="hljs-"]`,
			);
			expect(await spans.count(), `${language} should highlight`).toBeGreaterThan(0);
		}
	} finally {
		await cleanupNote(request, id);
	}
});
