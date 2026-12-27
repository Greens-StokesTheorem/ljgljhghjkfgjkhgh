const RELEASES = [
	{
		title: 'Notes scales to huge accounts with chunked rendering',
		date: 'Dec 26, 2026',
		desc: 'Notes no longer mounts thousands of cards at once: above 300 notes it renders the first 80 cards and appends more as you scroll, keeping huge accounts responsive with bounded DOM.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'On result sets over 300 notes, the grid, list and gallery views (including folder views) mount only the first 80 cards. A sentinel at the end of the list appends the next 80 cards as you scroll near the bottom (IntersectionObserver, 600 px margin), with a "Showing N of M notes" status and a Load 80 more button fallback. The header count still shows the full filtered total; small/medium accounts (≤ 300 notes) render every card exactly as before with no sentinel.',
					'Search, filters, sort direction/key, category/tag changes, view switches and folder navigation reset the rendered window to the first chunk; a search for a note far down the list renders the match immediately (e.g. 1 card for a single match) and clearing search returns to the first 80.',
					'Refetches reconcile by id and reuse the previous object for every unchanged note, folder and category, so the WeakMap preview/tag cache, memoized derived lists and React.memo cards survive entity-changed; a fully unchanged response keeps its array identity and skips the update. Favorite/delete/drag-to-folder/prop editing still work on mounted cards.',
					"A remembered Show all toggle in the toolbar (Show all N notes / Show fewer notes, aria-pressed, persisted in localStorage ss-notes-show-all like the Sidebar's Show all pages) renders every card at once; the sentinel's Load all button does the same and moves keyboard focus to the toolbar toggle. Toggling off returns to the first 80 cards. Both controls only appear above 300 notes, so smaller accounts are unchanged.",
					'The load-more status is role="status" aria-live="polite"; buttons are real type="button" controls with focus-visible outlines and no transition under prefers-reduced-motion.',
					'Measured on huge (13,090 displayed root notes, 15,000 notes total): Notes DOM nodes 237,409 → 1,471 (161× fewer), rendered cards 13,090 → 80, /notes main-content DOM 237,610 → 1,675, list-ready 14.0 s → 6.7 s, search typing JS avg 218 → 6 ms (0 long tasks vs 631 ms), clear-search long tasks 923 → 0 ms, sort toggle 700 → 54 ms, favorite post-response render 573 → 225 ms, List/Gallery switches 3.3 s / 2.1 s wall (2.3 s / 0.9 s long tasks) → ~0.95 s wall (≤ 100 ms long tasks). At 4× CPU: search typing JS avg 2,204 → 14 ms, clear-search long tasks 4,135 → 54 ms, sort 3,369 → 273 ms, list-ready 25.1 s → 17.8 s. Stacked in a scratch env with list-projection + metadata-events (9.3 MB notes payload, 0.001 MB favorite PUT): load list-ready 1.7 s, heap 124 MB, favorite click→star toggle 10 ms (139 ms long task), same 10 ms under throttled slow 3G (150 ms RTT / 200 kbps).',
					'On large (3,355 displayed notes): Notes DOM nodes 60,651 → 1,450 (42× fewer), rendered cards 3,355 → 80, search typing JS avg 30 → 8.7 ms, favorite post-response render ~150 → 50–60 ms, clear-search/sort/list/gallery long tasks all dropped to 0 ms (4× CPU: search 77 → 9.5 ms, clear 838 → 0 ms, sort 456 → 0 ms, list 1,126 → 52 ms, favorite post-response render 736/600 → 59/198 ms).',
				],
			},
			{
				label: '🛡️ Reliability',
				items: [
					'No API, schema or payload-byte changes (network bytes are identical before/after; payload reductions stay in the list-projection/compression PRs). bench-10wh/notes-virtualization.mjs + raw results are committed for reproducibility.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New e2e/10wh-notes-virtualization.spec.js (3 tests): creates 330 notes, asserts the window starts at 80 of 330+, scroll sentinel appends to 160, Load more appends to 240, search finds the oldest far note (1 card) and clearing resets to 80, Show all/Load all render all cards with reload persistence, keyboard activation, focus handoff and reduced-motion; favorite, delete, drag-to-folder, deep link into a >300-note folder, entity-changed refetch and grid/list/gallery switches stay bounded; small accounts render all cards with no sentinel/toggle. Every fixture note and folder is permanently deleted.',
				],
			},
		],
	},
	{
		title: 'Notes stays responsive with thousands of notes',
		date: 'Dec 26, 2026',
		desc: 'The Notes page now keeps typing, sorting and scrolling smooth on a 4,000-note account, and List/Gallery no longer crash on categorized notes.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					"Each note's preview, tags and first image are parsed once per fetched row (WeakMap keyed by the note object) instead of re-parsing content JSON on every search, filter, sort or re-render. Cached excerpt / first_image from list responses are used when present, falling back to content parsing otherwise.",
					'Derived data (all tags, folder map/ancestors/counts, filtered notes, property column keys/types, sorted order) is memoized with useMemo, and grid/list/gallery cards are React.memo components with stable handlers and a memoized card list.',
					'The search box stays instant while the list filter runs on a 150 ms debounce, so each keystroke on a huge account only re-renders the input.',
					'Offscreen note cards, list rows and gallery tiles use CSS content-visibility: auto with intrinsic sizes matched to the real card heights — real DOM stays in place (drag-and-drop, locators, accessibility keep working) while layout and paint are skipped for cards outside the viewport.',
					'Measured on the 4,000-note large dataset: typing 9 characters in search drops from 933 ms avg / 1,482 ms max JS per keystroke (1,143 ms avg paint, 5.0 s long tasks) to 23 ms avg / 54 ms max (47 ms avg paint, 0 long tasks); at 4× CPU from 7.6 s avg / 13.2 s max to 97 ms avg / 141 ms max. Sort-direction toggle long tasks 2,683 → 78 ms (1×) and 8,385 → 627 ms (4×); 2 s grid scroll 4 frames at 647 ms avg → 30 frames at 67 ms avg.',
				],
			},
			{
				label: '🛡️ Reliability',
				items: [
					'Fixed Notes List and Gallery views crashing with ReferenceError: ent is not defined whenever a note had a category — the category dot now uses the note (entityDotColor(note, cat)).',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New e2e/10wh-notes-render.spec.js: categorized note renders previews in grid, list and gallery without hitting the error boundary; search filters by content and title then clearing restores the list; sort toggle keeps cards clickable. Every fixture note and category is permanently deleted.',
				],
			},
		],
	},
	{
		title: 'Backups and restores stop dropping your data',
		date: 'Oct 2, 2026',
		desc: 'Phase 0 of the UX wholeness audit: the places where the app silently lost your work now keep it.',
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'Export/import and backup-restore now preserve remind_at and calendar color. Previously a full round-trip silently stripped reminders everywhere and hues on .db restores — verified with a 71-entity export → import → export cycle that lands 71/71 with fields intact.',
					'Covers are part of backups and the integrity check now (new scanCoverRef helper across the payload builder, the .db snapshot embed, and GET /api/uploads/check). External cover URLs are ignored.',
					'POST /api/entities accepts icon, cover, and remind_at at create time instead of silently dropping them; template values remain the fallback.',
					'Unknown /api/* routes return JSON {error: "Not found"} (404) instead of an HTML page the frontend could not parse.',
					'DELETE /api/views/:id returns 404 for a missing id instead of a false {ok: true}.',
					'Focus timer: double-start resumes the open session (same id, resumed: true) instead of stacking overlapping sessions; double-stop returns the recorded session instead of rewriting its duration.',
				],
			},
		],
	},
	{
		title: 'July 4th and Thanksgiving keep themselves up to date',
		date: 'Sep 23, 2026',
		desc: 'The two yearly countdowns read “Today” on the day and switch to next year the day after — and can no longer be pushed off the list.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'The holiday countdown hero now says Today / is here on the day itself (instead of a bare 0), sized to read as a word rather than a number.',
					'July 4th and Thanksgiving are pinned: they always render, and the remaining rows up to six go to the soonest countdowns. A wall of nearer exams and deadlines can no longer squeeze them out of the section. The merged list stays in date order.',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					"The rollover rule is now explicit and pure: on the day the card points at this year's occurrence, and the very next day it derives next year's from new Date() on every render. Nothing is written, no job runs, and nothing can go stale — frontend/src/holidays.js reduced to a documented nextAnniversary() helper over the two dates.",
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New e2e/countdowns.spec.js: fakes the clock (Playwright page.clock) to assert July 4 2026 and Thanksgiving 2026 read “Today”, that July 5 and November 27 roll to 2027 on their own, and that seven nearer countdowns still leave both holiday cards on screen. Cleans up everything it creates.',
				],
			},
		],
	},
	{
		title: 'Calendar sync and holiday events removed',
		date: 'Sep 23, 2026',
		desc: 'One-way Google/ICS sync is gone, and the workspace holds nothing but your own notes and tasks.',
		sections: [
			{
				label: '🗄️ Data',
				items: [
					'Permanently deleted all 233 generated events: 33 federal holidays, 42 observances, and 158 events imported from Google/ICS (plus their ics_uid props and the empty sync config). Your 8 notes, 3 tasks, and folder were untouched; a pre-delete snapshot is in backend/backups/workspace-2026-09-23T14-56-59-405.db.',
				],
			},
			{
				label: '🧭 Navigation',
				items: [
					'Removed the calendar-sync feature end to end: the sidebar Calendar sync button and modal, the /api/calendar/* endpoints, the ICS parser/emitter, and the :holidays [year] command that bulk-imported a year of federal holidays. The calendar is now purely manual — drag, click, or double-click to make an event.',
				],
			},
			{
				label: '🎨 Views',
				items: [
					"July 4th and Thanksgiving stay visible as yearly countdowns on the dashboard — the same cards with the bunting, fireworks, falling leaves, and turkey, but computed from date math that rolls to next year by itself instead of living in the calendar as an event. They can't be dismissed, and they never appear in Due, Overdue, or AI prep.",
				],
			},
			{
				label: '🛡️ Reliability',
				items: [
					'Fixed a calendar jump bug: clicking a day in the sidebar mini month that was already loaded but scrolled off screen did nothing at all (the stream only re-windowed for weeks outside the loaded range). Any off-screen target now re-windows around the week and lands it under the masthead, while clicking a day already on screen still moves nothing.',
				],
			},
		],
	},
	{
		title: 'Review and Cards are one Flashcards section',
		date: 'Sep 15, 2026',
		desc: 'View or review without switching pages.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'The standalone Cards page folds into the Flashcards section (sidebar "Flashcards", Alt+R) as a Review / Browse toggle: grade the queue or see the read-only gallery grouped by note. Mode persists per browser; :cards and Alt+Y land directly in Browse via /review?mode=browse. The /cards route is gone.',
				],
			},
		],
	},
	{
		title: 'New Cards page: see every flashcard',
		date: 'Sep 14, 2026',
		desc: 'Browse-only gallery — no grading, just your cards.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'New Cards page (/cards, sidebar entry, Alt+Y, :cards): every flashcard grouped by source note with front + back visible, due chips (overdue highlighted), live search across fronts/backs/notes, click-through to the note.',
				],
			},
		],
	},
	{
		title: 'AI flashcards can no longer vanish',
		date: 'Sep 14, 2026',
		desc: 'Generated cards are appended to the note itself — unsavable-loss and silent wipes fixed.',
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'Fixed two card-loss bugs: the modal\'s "+ Add card" button only staged a local row (closing the window discarded it with no trace — now labeled "Blank card" with a hint that rows persist via the Add button below), and both the modal save and later note edits wrote through a replace-based sync that wiped DB-only cards. Saving now appends real flashcard blocks to the live doc (insertFlashcards: flushes pending raw text, dedupes, parks the caret in a trailing paragraph so the next keystroke can\'t replace a card), so AI cards persist exactly like hand-made ones with SM-2 intact. Verified end-to-end: generate → append → re-edit, 2/2 cards survive.',
				],
			},
		],
	},
	{
		title: 'Review tab browses every card',
		date: 'Sep 14, 2026',
		desc: 'A Due/All toggle — no more "caught up" wall hiding not-yet-due cards.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'New Due / All pill toggle in the Review header (GET /api/cards/due?all=1 skips the due-date filter; grading still reschedules normally). Empty states now distinguish "no cards yet" from "nothing due".',
				],
			},
		],
	},
	{
		title: 'New notes open full-bleed, not in a card',
		date: 'Sep 14, 2026',
		desc: 'The Notes “New” flow wrapped the editor in a bordered card for no reason.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'.inline-editor-wrapper — which exists solely for the new-note flow — drops its card chrome (background, border, radius, shadow) so the editor flows directly on the page. Verified borderless via computed style plus screenshot; probe note cleaned up.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'Probe asserted transparent background, zero border, no shadow on the wrapper. Full suite green.',
				],
			},
		],
	},
	{
		title: 'Flashcards stop choking on model prose',
		date: 'Sep 14, 2026',
		desc: '“AI response was not valid JSON” on an empty note.',
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'New chatJson helper (backend/ai.js): up to 3 attempts with a harder “JSON only” nudge on retries — providers without strict JSON mode intermittently answer in prose, and one bad sample no longer fails the whole request. Flashcards and Daily Prep both use it.',
					'Empty notes short-circuit to {cards: []} without spending a model call — there is nothing to study, and the modal already renders that state honestly.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New spec: empty sandbox note returns {cards: []} with no model involved. Verified live against the reported note plus a content-bearing scratch note (real cards back, scratch deleted). Full suite green.',
				],
			},
		],
	},
	{
		title: 'The 2357 study method, built in',
		date: 'Sep 14, 2026',
		desc: 'Spaced repetition at gaps of 2, 3, 5, 7 days — planned for you, explained by the model.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Plan 2357 — any entity with an Exam property gets a More-menu action that creates its upcoming review sessions as due-dated, 2357-tagged tasks (E−18, E−11, E−6, E−3, E−1), backlinked to the source note, skipping past sessions, with Undo. Daily Prep names today’s session explicitly when the date matches (review #N of 5).',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					'POST /api/ai/study-plan {entity_id} returns the five deterministic sessions (with past flags) from the entity’s Exam prop — pure date math in backend/study.js, no model call, so dates can never be hallucinated. The same module teaches the model via a prompt block injected into Ask and Daily Prep.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New spec asserts the exact five dates for a known exam plus validation 400s, with no model calls. Test entity cleaned up; full suite green.',
				],
			},
		],
	},
	{
		title: 'Timeline more-button appears when needed',
		date: 'Sep 12, 2026',
		desc: 'A 95-character item showed no way to expand — it sat under the old 100-char rule.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'The read-view more toggle is now driven by measured overflow (scrollHeight > clientHeight, re-checked after webfont swaps) instead of a character-count guess, so narrow ordered cards offer expansion exactly when their text is actually clamped.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'Browser probe with the reported ~95-char text: more appears, expands, full text shown. Probe row cleaned up; full suite green.',
				],
			},
		],
	},
	{
		title: 'Test suite stops deleting your real plan',
		date: 'Sep 12, 2026',
		desc: "The daily E2E test wiped today's actual timeline on every run.",
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'Timeline rows are permanent data: plain rows with no expiry, carried by export/import and backups; the only in-app destruction is deleting the parent daily note (ON DELETE CASCADE) or the row × button.',
					'The daily spec previously resolved today’s real note and deleted all its rows for “idempotence” — every suite run emptied the user’s actual plan. It now runs against a fixed sandbox date (2099-06-15 via /daily?date=) and unconditionally removes the sandbox note afterwards; today’s rows verified untouched (1 → 1) with zero sandbox residue.',
				],
			},
			{
				label: '🧪 Tests',
				items: ['Daily spec green on the sandbox date. Full suite green.'],
			},
		],
	},
	{
		title: 'Timeline overflow text reads properly',
		date: 'Sep 12, 2026',
		desc: 'Long items in the narrow right half showed a ~91px sliver.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Ordered rows wrap their text onto a full-width second line, like lane-shared rows already do — the restored “Tackle…” item reads ~187px instead of ~91px.',
					'Every timeline text (plan inputs and calendar auto-rows) carries its full text as a hover tooltip, so anything still truncated is one hover away.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'Browser probes confirmed wrap + tooltips on ordered, laned, and single rows. Probe rows cleaned up (ZZ-only filter, user rows untouched); full suite green.',
				],
			},
		],
	},
	{
		title: 'AI rides through transient provider blips',
		date: 'Sep 12, 2026',
		desc: 'Ask worked while Daily Prep 503’d — same model, same minute.',
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'The AI client now retries once after a 3s pause when the provider answers 429 or 503, before surfacing an error. Free-tier endpoints flake per-request, so a single retry inside the existing 90s abort budget turns most transient blips into slow successes instead of failures.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'Verified live: Daily Prep returned a full brief through the new path. Full suite green.',
				],
			},
		],
	},
	{
		title: 'Timeline rows stop hiding their text',
		date: 'Sep 11, 2026',
		desc: 'Piled-up plan items crushed their text field to ~11px wide.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Timed rows now use the full track width — the old blanket half-width dated from before the lane system existed, and the lanes already protect genuine collisions, so single rows lost half their text space for no reason. Ordered rows keep their right-half home.',
					'Lane-shared rows wrap to two lines (time + checkbox on top, text full-width below) with compact chrome — 44px time field, order badge hidden (the coral dot still signals ordered), delete button overlaid — so a 4-wide pileup shows ~89px of text per card instead of 11, with every checkbox still clickable.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'Browser probes with same-time collisions: text width 11px → 89px in a 4-wide pileup, 74px → 278px for single rows. Probe timeline entries cleaned up; full suite green.',
				],
			},
		],
	},
	{
		title: 'Holidays are dates, not dues',
		date: 'Sep 11, 2026',
		desc: 'Labor Day stops showing up as an overdue task.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'holiday/observance-tagged entities no longer count in the dashboard Due section (today / overdue / upcoming) — a past holiday is a day off, not overdue work. The timeline still renders them as markers on their day.',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					'POST /api/ai/prep excludes holidays from its due/overdue/open-task snapshot and instead names them on a separate “Holidays on {date}” context line, with a prompt rule forbidding them as plan items or overdue flags.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					"Verified live: an incomplete holiday-tagged event due Sep 7 no longer appears in prep's overdue set (2 → 1), and the holiday query names it for its date. Test entity permanently deleted; full suite green.",
				],
			},
		],
	},
	{
		title: 'AI stops hanging on flaky free models',
		date: 'Sep 11, 2026',
		desc: 'A stalled provider now fails fast — and strict-JSON rejections heal themselves.',
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'Every model call is bounded by a 90s timeout that surfaces as a clear 504 (“pick a different model in Settings → AI”) instead of hanging Ask / Prep / flashcards forever.',
					'When a provider rejects response_format: json_object, the client retries the same prompt without it and parses JSON out of the prose — flashcards and Daily Prep now work on models like ling-3.0-flash-fin-free that refuse strict mode.',
					'Default model moved to ling-3.0-flash-fin-free on zen/v1: nemotron-*-free stalled for minutes and mimo-v2.5-free hit its free rate limit at the time of writing.',
				],
			},
		],
	},
	{
		title: 'AI runs on the Zen free tier',
		date: 'Sep 10, 2026',
		desc: 'Ask, flashcards, and Daily Prep now work without spending Go usage.',
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					"Default model switched to nemotron-3-ultra-free on https://opencode.ai/zen/v1 — verified for plain answers and JSON mode. muse-spark-1.3-contributor-free returns a server-side 500 on Zen's end, so it can't be used until they fix it; ling-3.0-flash-fin-free answers but rejects JSON mode.",
				],
			},
		],
	},
	{
		title: 'Daily Prep: AI briefs your morning',
		date: 'Sep 10, 2026',
		desc: 'One AI pass ties yesterday, today, reviews, and exams into a morning brief.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'A "Prep my day" trigger on the Daily page (DailyPrep.jsx) renders yesterday\'s recap, a review nudge (due cards × nearest exam), today\'s schedule notes, and one concrete suggested plan item with an "Add to timeline" button — nothing is written until you tap it.',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					"POST /api/ai/prep {date} gathers the snapshot server-side (yesterday's + today's daily text, dues, open tasks, cards-due by deck, upcoming Exam props) and returns strict {recap, review, schedule, suggestion:{text,t,kind}} plus counts. Read-only; invalid dates 400 before any model call, unconfigured backends 400.",
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'Invalid-date prep 400s without touching the model; the Daily page shows the trigger. Full suite green.',
				],
			},
		],
	},
	{
		title: 'AI works with OpenCode Go',
		date: 'Sep 10, 2026',
		desc: "The AI client now speaks OpenCode Go's required session protocol.",
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'The OpenAI-compatible client sends a stable x-opencode-session header and a SyncedSpace/1.0 user agent. OpenCode Go requires the session id for routing/prompt-caching; other providers ignore the extra header, so nothing changes for them.',
					"Model guidance: Go's muse-spark-*-contributor ids are served on /responses, which this client doesn't use — pick a /chat/completions Go model instead (e.g. glm-5.3-flash, deepseek-flash, mimo-v2.5, longcat-2.0, kimi-k2.6).",
				],
			},
		],
	},
	{
		title: 'Ask your workspace + pull in Google Calendar',
		date: 'Sep 10, 2026',
		desc: 'Optional AI over your own notes, and a one-way Google Calendar → app sync.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Ask (/ask, Sidebar "Ask", :ask) — a Q/A page that answers only from your notes and cites its sources as clickable chips; the API key lives on the backend and never reaches the browser.',
					'Generate flashcards — EntityDetail → More → Generate flashcards opens an editable preview of AI-written cards; "Add to review" feeds the existing spaced-repetition queue (SM-2 progress preserved).',
					'Settings → AI — base URL / model / API key for any OpenAI-compatible endpoint (includes a local Ollama server at http://localhost:11434/v1).',
					'Calendar sync modal (Sidebar calendar-sync button) — paste a Google Calendar "Secret address in iCal format" URL, add sources, Sync now / Sync all, and download or import .ics files.',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					'POST /api/ai/flashcards and POST /api/ai/ask (FTS retrieval, non-daily notes, bm25 with a LIKE fallback); config lives in the gitignored backend/ai-config.json.',
					'One-way ICS sync upserts events keyed by an ics_uid custom prop (timed → YYYY-MM-DDTHH:mm plus an end prop; all-day → YYYY-MM-DD), soft-deletes events dropped from the feed, and restores ones that come back. Source URLs live in the gitignored backend/calendar-config.json — the URL is a secret.',
					"The sync is deliberately pull-only: nothing is ever written back to Google. Re-importing is idempotent, and GET /api/calendar/export.ics exports the app's dated entities.",
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'ICS import creates a timed event with its end prop and a second import updates instead of duplicating; the AI config endpoint never returns apiKey and unconfigured generation 400s; the Ask page and the calendar-sync modal render. 73/73 green; all test events permanently deleted.',
				],
			},
		],
	},
	{
		title: 'Backup test no longer assumes an empty workspace',
		date: 'Sep 8, 2026',
		desc: 'Restore rewrites every embedded upload — the test counted them all.',
		sections: [
			{
				label: '🧪 Tests',
				items: [
					'Restore does clearUploads + re-materializes all embedded blobs, so restoredFiles reflects the whole workspace, not just the test file. The backup round-trip case now asserts >= 1 plus the test file existence and content reference. Also purged 12 accumulated BkImg leftovers from earlier failed runs.',
				],
			},
		],
	},
	{
		title: 'Uploaded images load in dev',
		date: 'Sep 8, 2026',
		desc: 'Slash-inserted uploads rendered as broken glyphs on the dev server.',
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'The Vite dev proxy only covered /api — every /uploads/… image 404d on :5173 while working in production, so slash-inserted uploads showed the broken-image glyph in dev. /uploads is now proxied to the backend too (dev/prod parity).',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New case in e2e/image-resize.spec.js: real upload through the editor file input asserts naturalWidth > 0 — insertion alone no longer passes; the bytes must actually serve (uploaded file + entity purged).',
				],
			},
		],
	},
	{
		title: 'Resize images in the editor',
		date: 'Sep 8, 2026',
		desc: 'High-res photos stop blowing out the column.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Clicking an image now reveals an Image size bar (25 / 50 / 75 / 100% presets, same styling as the table controls). The width persists as a width attribute on the image node — it saves with the doc and survives reloads. Existing images are unaffected (default = full width).',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New e2e/image-resize.spec.js: select image → bar appears with 100% active → pick 50% → rendered width narrows → backend content carries width: 50 after the debounced save → still 50% after reload (entity purged).',
				],
			},
		],
	},
	{
		title: 'Graph shows notes and tasks only',
		date: 'Sep 8, 2026',
		desc: 'Calendar holidays and elections no longer flood the link graph.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'GET /api/graph now returns non-trashed notes + tasks only, with entity_links pruned to visible nodes so counts stay true.',
				],
			},
		],
	},
	{
		title: 'Holidays stay on their true dates',
		date: 'Sep 7, 2026',
		desc: 'No more observed-day shifting — July 4th is July 4th.',
		sections: [
			{
				label: '🗄️ Data',
				items: [
					'Fixed-date holidays no longer shift to the federal observed weekday: all six shifted rows moved to their true calendar dates and lost the "(observed)" suffix (including a bad 2028-01-00 row the old math produced for New Year\'s Day 2028). Future :holidays runs use the same rule, so re-running stays clean.',
				],
			},
		],
	},
	{
		title: 'Remove countdowns without deleting them',
		date: 'Sep 7, 2026',
		desc: 'Dismiss a countdown from the dashboard, keep the date.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Each countdown row now has a hover × that removes it from the dashboard outright — the entity and its date property are untouched (persisted per browser in ss-hidden-countdowns). Re-adding the same countdown through the picker brings it back.',
				],
			},
		],
	},
	{
		title: ':holidays adds observances too',
		date: 'Sep 7, 2026',
		desc: 'Federal holidays plus the widely-observed days, all computed locally.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					":holidays [year] now also adds Valentine's, St. Patrick's, Easter + Good Friday (computus), Mother's/Father's Day, Halloween, Black Friday, Election Day (even years), Christmas Eve and New Year's Eve — tagged observance so they filter apart from the federal holiday set. No network involved.",
				],
			},
		],
	},
	{
		title: ':holidays now fetches online',
		date: 'Sep 7, 2026',
		desc: 'Live US public holidays with the local list as offline backup.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					':holidays [year] now fetches from Nager.Date (free, no key, countrywide entries only — state-level observances like Lincoln\'s Birthday stay out) and falls back to the built-in federal math when offline. Dedupe is date-based, so online names ("Washington\'s Birthday", "Thanksgiving Day") never duplicate existing rows.',
				],
			},
		],
	},
	{
		title: 'Add countdowns from the dashboard',
		date: 'Sep 7, 2026',
		desc: 'One click to count down to any note, task, or event.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'New Add button in the Countdowns header: search any note/task/event, reuse one of its existing dates (due date or date-valued property) or set a new named date, and it appears in the countdown list. The section now shows an empty state instead of hiding when there are no countdowns.',
				],
			},
		],
	},
	{
		title: ':holidays imports US federal holidays',
		date: 'Sep 7, 2026',
		desc: "One command fills the calendar with the year's holidays.",
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'New :holidays [year] ex-command (defaults to the current year): creates all 11 US federal holidays as all-day events tagged holiday, skipping ones already present so re-running is safe. Past holidays arrive completed so they never surface as overdue on the dashboard; upcoming ones behave like any real event (due-soon, all-day chips, month cells).',
					'Dates computed in a shared pure module (holidays.js): nth-weekday rules for floating holidays; fixed dates always land on the true calendar date (no observed-day shifting).',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New case drives :holidays 2099 through the palette: 11 date-only events appear, a second run adds nothing, all purged after.',
				],
			},
		],
	},
	{
		title: 'Silenced the editor flushSync warning',
		date: 'Sep 7, 2026',
		desc: 'Dev console stays clean when opening pages with embedded blocks.',
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					"Initial setContent in TipTapEditor now runs deferred past the commit phase — mounting React node views (TOC, database, embeds, flashcards) no longer trips React's dev-only flushSync warning. No behavior change; content still loads on open.",
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New e2e/editor-warnings.spec.js: opens a page containing a TOC node view, fails on any flushSync console warning (verified it fails on the old code, passes on the new).',
				],
			},
		],
	},
	{
		title: 'Day view shows exactly one date',
		date: 'Sep 6, 2026',
		desc: 'Kept the masthead, dropped the footer.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Day view no longer renders the footer date line — it tracked selection, which stays put while ‹ › arrows move the visible day, so the two lines could disagree after navigating. The big masthead always shows what is actually on screen, so it stays as the single date display. Month/week views keep the footer.',
					'Day view also drops the single-column date header (the "MON 7" label duplicated the masthead). The header row now only renders as a home for all-day chips, and collapses entirely when there are none — the grid starts immediately under the masthead.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'Day/week clock-grid case extended: footer + header date labels absent in day view while the all-day chip keeps its home; ArrowRight moves the masthead to the next day with nothing stale left behind. Short-blocks case: header row collapses fully with no all-day events.',
				],
			},
		],
	},
	{
		title: 'Short event blocks show titles inline',
		date: 'Sep 6, 2026',
		desc: 'A 15-minute block can no longer swallow its own title.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Blocks under 45 minutes now render time + title on one inline row (09:00 Title…, title ellipsizes) instead of two stacked lines that clipped the title away. Taller blocks keep the stacked time-range layout.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New case: a 15-min event renders the .tg-event-inline row with both time and title, while a 60-min event keeps the stacked range and no inline row (both entities purged).',
				],
			},
		],
	},
	{
		title: 'Modals stop growing past the viewport',
		date: 'Sep 6, 2026',
		desc: 'Long lists stay reachable.',
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'Shared .overlay-modal is now capped at 85vh (flex column) with the body scrolling internally — a Trash with dozens of rows no longer grows taller than the screen with its lower rows unreachable by mouse or keyboard. Fixes the trash-restore smoke test once real trash accumulated.',
				],
			},
		],
	},
	{
		title: 'Event colors go vivid',
		date: 'Sep 6, 2026',
		desc: 'Same hue-only system, much more color.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Theme pins raised from muted (55%/38% light, 62%/62% dark) to vivid (80%/45% light, 80%/62% dark) — rails, time labels, chips, and swatches all pop while tints stay readable. Because every stored color is hue-only, all existing picks brighten automatically; no data migration.',
				],
			},
		],
	},
	{
		title: 'New events roll a random color',
		date: 'Sep 6, 2026',
		desc: 'No more walls of default coral — every new event is born with its own hue.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'New rollEventColor() in color.js picks a random hue from the same 12-hue palette (theme-pinned S/L, so always on-brand). Calendar drag-create and :new event both roll one at birth — the block renders it immediately via its per-block --ev-h, and it can be re-pinned any time via the Event color picker.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					"Drag-create case extended: the created entity's color parses as hsl(H …) with H in the palette, and the rendered block's --ev-h matches the rolled hue.",
				],
			},
		],
	},
	{
		title: 'HSL event & category colors — hue-only, theme-pinned',
		date: 'Sep 6, 2026',
		desc: 'Custom colors finally look right everywhere: you pick the hue, the theme pins the rest.',
		sections: [
			{
				label: '🗄️ Data',
				items: [
					'Schema v17 adds a color column on entities (native hsl(H S L) strings). Carried by duplicate, recurrence clones, and export/import; whitelisted on PUT /api/entities/:id.',
					'Only the hue is meaningful — saturation/lightness are pinned per theme by --ev-s/--ev-l (deep tones in light, lifted in dark), so any picked hue stays on-brand in both themes. Legacy hex category colors keep working (hue extracted, near-grays → muted gray).',
				],
			},
			{
				label: '🎨 Views',
				items: [
					'New color.js module: hue extraction, the 12-hue pickable palette, and dot/block color resolution (event color → category color → coral default / gray fallback).',
					'Clock-grid event blocks and all-day chips render from a per-block --ev-h hue; month-cell dots, note-card dots, agenda dots, kanban dots, sidebar + detail category dots all resolve through the same helpers.',
					'Entity page: More → Icon / Cover gains an Event color picker (12 hue swatches + a full hue slider with a hue-wheel track built from the same tokens) with a debounced save and "Use category color" reset. Category manager palette re-based on the same 12 hues.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New case: default hue 4 renders coral, a per-event hsl(205 …) wins over its category, a legacy #10B981 category maps to hue 160, and picking hue 205 in the picker persists after the debounce (all entities + category cleaned up).',
				],
			},
		],
	},
	{
		title: 'Week view drops the big masthead',
		date: 'Sep 6, 2026',
		desc: 'The oversized sticky title is now day-view only.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					"Week view no longer renders the big sticky date title — the seven dated columns of the clock grid's own day header already carry the same information, so the grid starts clean under the header.",
					'Day view keeps its full weekday date masthead; month view keeps its big month label.',
				],
			},
		],
	},
	{
		title: '⌫ to delete a selected event',
		date: 'Sep 6, 2026',
		desc: 'Deleting from the clock grid is now keyboard-native — arm, confirm, undo.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'With an event selected (single click), pressing ⌫/Delete arms the delete: the block flushes red in --danger and a hint toast shows "Press ⌫ again to delete "title"".',
					'A second ⌫ within 5s confirms — the event soft-deletes to Trash, the grid refreshes, and the toast carries an Undo action that restores it. Escape, clicking another event/empty space, or letting the 5s window lapse disarms safely.',
					'Held-key repeat is ignored (no accidental instant deletes), and typing in any input (e.g. the drag-create name box) never arms the delete.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New calendar-scroll.spec.js case: select → ⌫ asserts the armed class + hint toast → second ⌫ asserts the block is gone and the entity is in Trash → toast Undo restores it (entity purged either way).',
				],
			},
		],
	},
	{
		title: 'Events: click to select, double-click to open',
		date: 'Sep 6, 2026',
		desc: 'Clock-grid blocks no longer navigate on the first click — selection first, deliberate open second.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					"Single-clicking an event block (timed or all-day chip) selects it — a ring in the event's own color plus a deeper tint — without leaving the calendar. Clicking empty column space or another event moves/drops the selection.",
					'Double-clicking a block opens the entity in a tab, as before.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New calendar-scroll.spec.js case: one click adds the sel ring and opens no tab, double click opens exactly one entity tab (entity cleaned up).',
				],
			},
		],
	},
	{
		title: 'Drag-to-create events on the clock grid',
		date: 'Sep 6, 2026',
		desc: 'Sketch an event straight onto the day/week columns: press, drag the hours, name it, done.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Press-drag on any clock column sketches a dashed teal ghost snapped to 15 minutes (a plain click quick-creates a one-hour block at that slot); the live ghost shows the time range while you drag.',
					'Release opens an inline name box at the sketched slot — ↵ saves, esc cancels, clicking away saves. Saving creates a real event entity: due_date start + an end HH:mm custom prop.',
					'Event blocks now render at true height using the end prop (tall blocks show "09:00 – 10:30"), and lane packing frees lanes at the real end time so overlaps sit side by side correctly.',
					'Touch-safe: pointer capture + pointercancel aborts a sketch when a scroll gesture takes over, and text selection is suppressed while dragging.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New calendar-scroll.spec.js case: a mouse-dragged 09:00–10:30 sketch on Tuesday creates the event, renders the block at the right height, and the API entity carries T09:00 + end: "10:30" (cleaned up).',
				],
			},
		],
	},
	{
		title: 'Calendar day & week time views',
		date: 'Sep 6, 2026',
		desc: 'The calendar gains a Day/Week/Month switch — a clock-column time grid in the same desk-diary language as the month stream.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'New CalendarTimeGrid.jsx: Apple-style clock columns with a 54px mono 24h ruler (00:00 labels matching the daily timeline), hairline hour lines, and due-dated events as one-hour blocks with a category-colored inset rail. Overlapping events lane-pack side by side (same rule as the daily timeline) so nothing covers a neighbor; date-only due dates become all-day chips pinned in the day header.',
					"A coral now-thread with a dot crosses the current hour in today's column (refreshes every minute); the grid lands at 07:00 — or an hour before the earliest scheduled item.",
					'Day/Week/Month segmented control in the header (persists to localStorage ss-cal-view); ‹ Today › and the ←/→ keys step by the active mode (±1 day / ±1 week / ±1 month); the sticky masthead shows planner-spread week ranges ("October 11 – 17") or the full weekday date in day view.',
					"The sidebar mini month jumps weeks in every mode, and clicking a column or day header syncs the mini's selection back; the month stream re-mounts focused on the selected date's week when returning to month view.",
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New calendar-scroll.spec.js case: week view renders 7 columns with today circled, a mini-month jump lands an API-created event at 13:30 in its column (position verified), day view collapses to one column with the weekday masthead, and returning to month re-focuses the picked month (entity cleaned up).',
				],
			},
		],
	},
	{
		title: 'Sidebar mini month for quick week jumps',
		date: 'Sep 6, 2026',
		desc: 'On the calendar page the sidebar Categories give way to a mini month — click any day to jump the week stream there.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'New MiniCalendar.jsx: month grid with prev/next arrows, today circled, dots under days with due items, selected-day ring synced both ways via the ss-calendar-jump event. Swaps in for Categories only on /calendar; every other page keeps the sidebar unchanged.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New calendar-scroll.spec.js case: mini visible and Categories hidden on the calendar page, flipping months and clicking a day selects it in the main stream, sidebar back to normal on Notes.',
				],
			},
		],
	},
	{
		title: 'Calendar diary redesign',
		date: 'Sep 6, 2026',
		desc: 'The calendar gets a desk-diary identity: oversized masthead, strong numerals, resting weekends.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Sticky month masthead scaled up (clamp 1.8–2.4rem, tight tracking) with landings offset below it so rows never rest underneath.',
					'In-month day numbers set in large display type; out-of-month days drop to small muted mono; weekend columns get a warm wash.',
					'Header gradient flattened to a quiet hairline divider.',
				],
			},
		],
	},
	{
		title: 'Joined calendar nav control',
		date: 'Sep 6, 2026',
		desc: 'Previous, Today, and next are now one segmented control.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Moved the previous-month chevron into the right-hand group and joined the three buttons with square inner edges and collapsed borders.',
				],
			},
		],
	},
	{
		title: 'Selected calendar day is a circle again',
		date: 'Sep 6, 2026',
		desc: 'The selection ring was stretching across the whole cell.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'The selected day number now gets the same fixed 1.4rem box as today, so the ring renders as a circle instead of a full-width ellipse.',
				],
			},
		],
	},
	{
		title: 'Calendar header slimmed down',
		date: 'Sep 5, 2026',
		desc: 'The big month display already says where you are, so the redundant type-a-date box is gone.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Removed the header jump input (and its now-unused parsing); month/year selects remain for jumping.',
				],
			},
		],
	},
	{
		title: 'Big month display',
		date: 'Sep 5, 2026',
		desc: 'The floating month label is now a large top-left display title, pinned while you scroll.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'.cal-month-title-text raised to 1.35rem display type; the title is sticky (it previously scrolled away with the grid) and the scroll-window estimate accounts for its height.',
				],
			},
		],
	},
	{
		title: 'Taller calendar days',
		date: 'Sep 5, 2026',
		desc: 'Day cells are roomier and the scroll window sizes itself to match.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Week-stream day min-height raised to 9rem (6rem on narrow screens); the ResizeObserver row estimate updated in step so the virtualized window stays correctly sized.',
				],
			},
		],
	},
	{
		title: 'Calendar fills the content area',
		date: 'Sep 5, 2026',
		desc: 'The calendar is no longer a floating card — the grid now reaches the content edges.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Dropped the card chrome (border, radius, shadow) around the calendar and pulled it to the content edges with negative margins (a :has() padding override could not be used — hidden inactive tabs stay mounted and would strip every other page padding too); the stream still scrolls internally with no page scroll.',
				],
			},
		],
	},
	{
		title: 'Calendar opens on the current month',
		date: 'Sep 5, 2026',
		desc: 'Fresh loads used to start at the top of the week window (weeks back), misfocusing the header and dimming the wrong month.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'First load now opens with the current week near the top, so the header and dimming start on the current month.',
					'The focused month is read ~30% down the viewport (the month dominating the view), not a sliver at the edge; month stepping (buttons/arrow keys) also moves relative to the focused month.',
				],
			},
		],
	},
	{
		title: 'Calendar dims other months, header follows scroll',
		date: 'Sep 5, 2026',
		desc: 'The calendar now reads like Apple Calendar: surrounding months fade out and the header tracks whatever month is in view.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Days outside the focused month (the month at the top edge of the stream) are dimmed, so the current month stands out at a glance.',
					'The header month/year selects and the jump box now follow the focused month as you scroll, instead of staying stuck on the selected day.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New calendar-scroll.spec.js case: dimmed out-of-month days render, and scrolling updates the header selects and jump box to the focused month.',
				],
			},
		],
	},
	{
		title: 'Calendar scroll no longer jumps back',
		date: 'Sep 5, 2026',
		desc: 'The continuous calendar keeps the viewport glued to the same days as weeks load, and close-together plan items no longer cover each other.',
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'Reworked the week-window sliding: a fixed-size slice of weeks now moves ±4 weeks per sentinel crossing, sized from the actual scroller height so a post-slide landing always settles clear of the opposite sentinel (this was the scroll-down-then-bounce-back loop), with per-direction sentinel re-arming so the stream can never deadlock at a boundary.',
					'Scroll compensation now uses the last measured height of each row with the correct direction (pruning top rows shifts content up), fixing a ~4-week forward lurch on every downward slide.',
				],
			},
			{
				label: '🎨 Views',
				items: [
					'Daily timeline rows within 90 minutes of each other now share the width side-by-side (calendar-style lanes) instead of overlapping — a later row used to paint over the earlier checkbox, making it unclickable. Also fixed the empty checkbox rendering a stray "0".',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New e2e/calendar-scroll.spec.js regression: scrolls the calendar continuously down and back up, asserting no lurches, no backward jumps, and no pinned scroller.',
					'Updated the stale "calendar renders month grid" smoke selector (.calendar-grid no longer exists) to the week-stream DOM (.cal-stream / .cal-week).',
				],
			},
		],
	},
	{
		title: 'Stop runaway calendar scrolling',
		date: 'Sep 5, 2026',
		desc: 'The continuous calendar now advances only when you actually reach a new scroll boundary.',
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'Locked each week sentinel after it triggers until it leaves the observer margin, preventing the calendar from continuously advancing while the sentinel remains visible.',
				],
			},
		],
	},
	{
		title: 'Agenda is its own page',
		date: 'Sep 5, 2026',
		desc: 'Calendar and Agenda split so each can be overhauled independently.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'New Agenda page (/agenda, sidebar entry, Alt+A, :agenda): everything with a due date grouped by day — an Overdue block first (red-tinted), then a rolling 14-day window with ←/→ week stepping and a Today reset.',
					'Calendar is now grid-only: the selected-day agenda panel was removed from it.',
				],
			},
		],
	},
	{
		title: 'Calendar items appear on the daily timeline',
		date: 'Sep 4, 2026',
		desc: "Anything due on a date now shows up on that day's plan automatically.",
		sections: [
			{
				label: '🗓️ Calendar & Daily',
				items: [
					"Every task or event whose due date falls on a day appears automatically on that Daily note's timeline at its due time (all-day items sit at 00:00) — no manual copying.",
					"These calendar-pulled entries are read-only: no delete button (they're anchored to the calendar item), the time and title can't be edited, the dot is amber to mark them as calendar-sourced, and clicking the title opens the item.",
					'Checking one marks the underlying task done, and it disappears from the plan when its due date moves.',
					'Calendar entries are derived in memory rather than written into daily timelines, so merely viewing a Daily note never creates or edits a plan row; switching dates refreshes the derived items, including on dates whose Daily note does not exist yet.',
				],
			},
		],
	},
	{
		title: 'Align Show done toggle',
		date: 'Sep 4, 2026',
		desc: 'The Tasks toggle and label now share the same vertical centerline.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Removed a stray CSS brace that prevented the Show done flex alignment rules from applying.',
				],
			},
		],
	},
	{
		title: 'Fix Show done toggle',
		date: 'Sep 4, 2026',
		desc: 'The Tasks page toggle now displays as a proper switch instead of collapsing into the label.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Made the toggle track an inline-block with fixed sizing so its knob and “Show done” label stay properly separated.',
				],
			},
		],
	},
	{
		title: 'Kanban board redesign — workshop tracks',
		date: 'Sep 4, 2026',
		desc: "The task board gets a workbench feel: open lanes on a dot-grid surface, mono column headers, and rails that show how full each lane's work is.",
		sections: [
			{
				label: '🎨 Views',
				items: [
					'The board sits on a faint dot-grid "workbench" surface (light and dark); columns are soft translucent panels with a hairline border, so each lane\'s start and end is easy to see while the dots still show through.',
					"Each column header is a colored band (teal, amber, or coral rotation) above a rail that fills with the column's completion ratio, so you can see how much of a lane is finished at a glance.",
					'Cards are quieter job tickets: urgency-coded due chips (red = overdue, amber = due within 2 days), completed cards dim with a struck title, and actions (subtask, move, delete) live in a hover-revealed cluster so the card stays clean — always visible on touch screens.',
					'Every lane ends with a ghost "+ New task" row, and empty lanes say "Drop a task here". Drag, reorder, rename, sub-tasks, and keyboard behavior are unchanged; the drag landing indicator is a floating line in the gap between cards rather than a highlight on a card\'s edge.',
				],
			},
		],
	},
	{
		title: 'Drag preview highlights over folders',
		date: 'Sep 4, 2026',
		desc: 'Dragging a note now shows a preview that tells you exactly what a release will do.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					"When you drag a note (or folder) on the Notes page, the ghost that follows the cursor is now a custom pill showing the item's icon and title — the browser's default translucent snapshot is gone.",
					'When the cursor gets close enough to a folder, the pill and the folder both highlight in teal, so you know releasing will move the note into that folder. Away from any folder the pill stays neutral.',
				],
			},
		],
	},
	{
		title: 'Customize keeps hidden sections in place',
		date: 'Sep 4, 2026',
		desc: 'Toggling the eye in Customize no longer moves a section to the bottom — it stays where it was, just faded.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'The Customize panel now keeps hidden sections in their original order instead of collecting them at the bottom. The hint updated to “Hidden sections stay in place.”',
				],
			},
		],
	},
	{
		title: 'Simplify dashboard header',
		date: 'Sep 4, 2026',
		desc: 'Removed redundant header label — the page header already says it.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Removed the DASHBOARD pill at the top of the dashboard — it duplicated the Your Workspace header. Activity section restored and stays available in Customize.',
				],
			},
		],
	},
	{
		title: 'Plan hour labels align consistently',
		date: 'Sep 4, 2026',
		desc: 'The first and last planner labels now follow the same centered alignment as every other hour.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Removed the special 00:00 and 24:00 transforms so all time labels use the same vertical positioning.',
				],
			},
		],
	},
	{
		title: 'Plan ruler separator reaches the edges',
		date: 'Sep 4, 2026',
		desc: 'The vertical separator beside the time labels now reaches the full top and bottom edges of the rounded planner.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Moved the ruler separator onto a pseudo-element that extends through the planner’s 12px vertical padding without shifting time labels.',
				],
			},
		],
	},
	{
		title: 'Dashboard section spacing',
		date: 'Sep 4, 2026',
		desc: 'Sections no longer stick together after reordering.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Countdowns and Course Hub now carry the same 2rem bottom margin as the other dashboard sections, so a reordered dashboard no longer has the countdown list pressed against the section below it. The Activity empty state got the same spacing.',
				],
			},
		],
	},
	{
		title: 'Drag to reorder dashboard sections',
		date: 'Sep 4, 2026',
		desc: "The Customize panel's up/down arrow buttons are gone — grab any section and drop it where you want it.",
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Dashboard Customize panel rows are now drag-to-reorder: a grip handle appears on hover, and the drop point shows as a line in the gap between rows (not an edge highlight on the row) — with hairline dividers between rows so the list reads clearly while dragging. The order saves to localStorage exactly like before.',
					"Hidden sections aren't draggable and always sort to the bottom of the panel; the arrow buttons were removed.",
				],
			},
		],
	},
	{
		title: 'Shorter plan increment lines',
		date: 'Sep 4, 2026',
		desc: 'Both the main hour guides and smaller half-hour guides use the compact line treatment again.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Restored the compact 42% width for major hour lines and 24% width for minor planner lines.',
				],
			},
		],
	},
	{
		title: 'Dashboard rays removed',
		date: 'Sep 4, 2026',
		desc: "The experimental light-ray backdrop didn't fit the app — the dashboard is back to its clean, quiet self.",
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Removed the React Bits SideRays WebGL backdrop and its layering CSS from the Dashboard; the plain theme background is back.',
				],
			},
		],
	},
	{
		title: 'Plan grid lines span the schedule',
		date: 'Sep 4, 2026',
		desc: 'The planner’s horizontal time guides now continue all the way to the right edge.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Major and minor clock lines now fill the entire schedule track instead of stopping partway across.',
				],
			},
		],
	},
	{
		title: 'Plan surface reaches the edges',
		date: 'Sep 4, 2026',
		desc: 'The daily planner now uses one continuous gray surface instead of stopping at the clock ruler.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Extended the planner background across the full rounded clock wall so the ruler and schedule area read as one intentional surface.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'Updated the Trash smoke-test selector to match the sidebar action control.',
				],
			},
		],
	},
	{
		title: 'Autosave status joins the entity toolbar',
		date: 'Sep 2, 2026',
		desc: 'The automatic save indicator is now visible beside the entity actions instead of taking up space beneath the editor.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Saved, Saving, and Unsaved status now appear immediately to the left of Links in the entity top bar; the duplicate editor-footer indicator is removed.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'Editor toolbar coverage now targets the entity toolbar after the save-status relocation.',
				],
			},
		],
	},
	{
		title: 'Sub-pages move to navigation',
		date: 'Sep 2, 2026',
		desc: 'The entity page is cleaner without an inline sub-pages row competing with the title or editor.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'Sub-pages are now accessed through the existing Pages tree in the sidebar, while note pages keep a New subpage action in the More menu.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'Nested-page coverage now verifies the sidebar tree and More-menu creation flow.',
				],
			},
		],
	},
	{
		title: 'Sub-pages sit with the page header',
		date: 'Sep 2, 2026',
		desc: 'Sub-pages now appear between the entity header and editor, where they provide context without becoming a detached footer.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'The compact sub-pages row is visually ordered below the title/options and above the editor, with a subtle bottom divider.',
				],
			},
		],
	},
	{
		title: 'Remove empty space below sub-pages',
		date: 'Sep 2, 2026',
		desc: 'Entity pages now end naturally after the compact sub-pages strip instead of filling the remaining viewport with blank space.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Removed the extra top gap and allowed the centered entity content to size to its actual content, eliminating the empty area below the sub-pages row.',
				],
			},
		],
	},
	{
		title: 'More space before sub-pages',
		date: 'Sep 2, 2026',
		desc: 'The sub-pages strip now sits substantially farther below the entity content.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Increased the separation above the compact sub-pages strip to five rem so it stays out of the writing area.',
				],
			},
		],
	},
	{
		title: 'Sub-pages move below the content',
		date: 'Sep 2, 2026',
		desc: 'The compact sub-pages strip now has breathing room below the entity editor instead of sitting against the writing surface.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Added a clear gap above the sub-pages strip and kept it from shrinking, so it stays visually separated at the bottom of the entity page.',
				],
			},
		],
	},
	{
		title: 'Compact sub-pages strip',
		date: 'Sep 2, 2026',
		desc: 'The sub-pages section on note pages shrank from a stacked panel into a single line of chips, leaving more room for writing.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Sub-pages now render as small wrapping pills (icon + title) on one row next to the section label and a compact "+ New" button, instead of a full-width vertical list with a separate header row.',
					'Child pages with an emoji icon show it on the chip; the empty state is a subtle inline "None yet".',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'The "deleting a sub-page redirects to its parent" test now permanently purges its trashed child after the parent cleanup — soft-deleted children otherwise survived cleanup and accumulated in the trash between runs.',
				],
			},
		],
	},
	{
		title: 'Due date fields accept typing again',
		date: 'Sep 2, 2026',
		desc: "The Due popover's date and time inputs snapped back with every keystroke — they now keep up with typing.",
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'Field-level saves are applied optimistically to local state before the server round-trip, so controlled inputs (due date/time, and any other field edit) no longer revert while the PUT is in flight.',
					'Stale re-fetches that race behind a newer local save are ignored instead of overwriting fresher input.',
				],
			},
			{
				label: '🎨 Views',
				items: [
					"The Due popover's two HH/MM number boxes became one native time picker that supports typing and arrow keys.",
					"You can type a time before a date exists — it's kept locally and attaches the moment a date is picked.",
				],
			},
		],
	},
	{
		title: 'Cleaner entity toolbar',
		date: 'Sep 2, 2026',
		desc: 'The entity page top bar and options row are quieter — tags stay pinned, due hides until needed.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'Top bar now shows only Back, type, date, Links, More ⋯, Star, Delete. History, Icon/Cover, Duplicate and Save as template live in More.',
				],
			},
			{
				label: '🎨 Views',
				items: [
					'Due date + time + recurrence collapsed into a single Due pill. Tags and category stay pinned; due controls open in a popover only when you need them.',
					'Editor toolbar grouped and quieted: Highlight/Callout/Toggle/Table/Image | Tasks | Raw/Link with subtler labels so the text has room.',
				],
			},
		],
	},
	{
		title: 'Daily page: notes + timeline',
		date: 'Sep 1, 2026',
		desc: 'The daily note is now a two-halves workspace — your notes on one side, a time-stamped timeline on the other.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'The Daily page splits into two columns: a zen writing surface on the left (bare editor — no toolbar, date selector, tags, categories, properties, or entity chrome; just today\'s words with a faint date stamp) and a day-planner rail on the right — checkable "things to do" items with optional time slots; done items stay struck through in place. A swap button flips which half is on the left (persisted).',
					'Stacks to a single column on narrow screens. :daily YYYY-MM-DD still opens past days even though the date nav is gone.',
					'The planner is a column you type straight into: every line is a directly-editable slot (time + what-to-do), a + on any row opens a fresh slot right there, and an empty slot always trails at the bottom — no menu, just vertical spaces; edits save on Enter/blur/debounce, done items stay struck in place.',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					'New daily_timeline table (schema v14) + GET/POST/DELETE /api/entities/:id/timeline[/:entryId]. Kept deliberately out of entity_props so timeline writes never bump updated_at and never trip the note editor autosave conflict detection.',
					'Timeline entries ride along in JSON export/import and backup-restore.',
				],
			},
		],
	},
	{
		title: 'Cleaner code block headers',
		date: 'Sep 1, 2026',
		desc: 'Code block headers now stay focused on the language and actions.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Removed the extra Lang label and reduced selector chrome so the header reads like the reference: language at left, Copy and Download at right.',
				],
			},
		],
	},
	{
		title: 'Code block headers',
		date: 'Sep 1, 2026',
		desc: 'Code blocks now have a clear header with language, copy, and download controls.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Each code block header shows its language selector on the left and Copy and Download actions on the right, matching the block boundary.',
				],
			},
		],
	},
	{
		title: 'Persistent code block language headers',
		date: 'Sep 1, 2026',
		desc: 'Every code block now keeps its own language selector visible above it.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Removed the language selector from the global editor toolbar. Every code block now has its own persistent language selector directly above it.',
				],
			},
		],
	},
	{
		title: 'Clear code block boundaries',
		date: 'Sep 1, 2026',
		desc: 'Code blocks now read as contained editor blocks instead of blending into the page.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Code blocks have a visible four-sided border, padded code surface, and horizontal scrolling for long lines, with the same treatment in dark mode and on mobile.',
				],
			},
		],
	},
	{
		title: 'Tag navigation in the command palette',
		date: 'Sep 1, 2026',
		desc: 'Jump from Alt+K directly to any tag without first opening Notes.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'Alt+K now searches tags alongside pages and entities. Select a Tag result (or search with #tag) to open Notes filtered to that tag; the result also shows its note count.',
				],
			},
		],
	},
	{
		title: 'Vim-style `:` command line',
		date: 'Aug 31, 2026',
		desc: 'Drive the whole workspace like Neovim — one `:` and a command that is always a keystroke away.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'Alt+; opens the command palette straight into : mode (typing : inside the palette works too). Commands: :dashboard :notes :board :calendar :graph :review :daily :preview :changelog :open/:e :search :tag :view :tabnew :tabnext :tabprev.',
					'Tab/Shift+Tab complete command names or arguments (entity titles for :e, tags for :tag, content-matching notes for :search, kinds for :new, saved views for :view, choices for :sync/:vault); ArrowUp/Down recall command history. Entity matches are relevance-ranked (prefix first) and the highlighted one shows a live preview — icon, type, tags, and a content excerpt — as you type; tag candidates preview their notes, search candidates preview the matching note.',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					'Create on the fly: :new note|task|event <title> creates and opens. :w force-saves the active note (bypasses the debounce).',
					'Housekeeping from the keyboard: :backup :backups :export :anki :sync push|pull :vault export|import :trash :settings :categories :templates :help.',
				],
			},
		],
	},
	{
		title: 'Focused Notes, clearer navigation & structured slash',
		date: 'Aug 31, 2026',
		desc: 'Impeccable critique fixes: reduce header overload, make the slash menu scannable, and give the sidebar a clear hierarchy — with Table view retired to keep the Notes surface tight.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Notes header is now two-tier: primary row (title + search + New + note count + Filters toggle) with secondary controls (view toggle Grid/List/Gallery, sort, Templates) always visible; property filters collapse behind the Filters panel (with active-dot).',
					'Removed Table view from Notes (grid/list/gallery remain) — the view duplicated filtering controls and pushed cards below the fold.',
					'Slash menu groups 28 items into Text / List / Blocks / Media / Study with section headers (only when not filtering).',
					'Replaced gradient-word gradient text with solid accent (craft-floor ban on gradient text).',
				],
			},
			{
				label: '🧭 Navigation',
				items: [
					'Sidebar footer is now two-tier: labeled primary actions (Export / Import / Trash) with accent Export, plus a secondary icon row (Backups / Sync / Settings — separator — Appearance / Shortcuts / Changelog).',
					'Dashboard section labels dropped numbered prefixes ("01. Dashboard" → "Dashboard").',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'Removed the Table-view E2E and updated the Notes list-view test to open the Filters panel before using property filters. Full suite green (43 tests).',
					'Fixed soft-delete/restore test selector to match new sidebar primary button class.',
				],
			},
		],
	},
	{
		title: 'Sub-tasks, saved views, focus timer & insights',
		date: 'Aug 26, 2026',
		desc: 'Closes the productivity loop: break work down, keep your favorite lenses one click away, and see where your time actually goes.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Kanban sub-tasks: expand any card to add child tasks (parent_id) with checkboxes, a live "n/m" progress pill (green when all done), inline add, and per-child open/delete. Column counts stay top-level only.',
					'Saved smart views in Notes: save the current search + filters + view mode + sort as a named lens from a new Views menu; apply or delete them anytime, with an active-state checkmark when the current state matches.',
					'Focus timer: floating pill with 25/50/custom-minute pomodoro sessions, pause/resume, red overtime count-up, and a "today" minutes line. Toggle with Alt+F.',
					'Insights dashboard section (respects Customize): focus minutes today vs week, tasks done last 7d with ▲/▼ delta vs the previous week, 30-day review accuracy, and notes created this week vs last.',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					'GET/POST /api/views, PUT/DELETE /api/views/:id: named saved-view CRUD (query stored as JSON).',
					'POST /api/focus/start, POST /api/focus/:id/stop, GET /api/focus/sessions, GET /api/focus/stats: pomodoro session log.',
					'GET /api/insights: completed-per-day (14d), task deltas (7d vs prev 7d), notes-per-week, review accuracy (grade ≥ 2 in 30d).',
					'Schema v13 adds saved_views + focus_sessions; JSON export/import and backup-restore now carry both.',
				],
			},
		],
	},
	{
		title: 'Cloze cards, Anki export & a dashboard you control',
		date: 'Aug 21, 2026',
		desc: 'Active-recall upgrades plus a Workspace page that shows only what you want.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'/cloze inserts a Cloze block: one passage with {{c1::answer}} markers and a live preview. Each marker becomes its own card at sync time (front hides that blank, back reveals everything).',
					'New Countdowns dashboard section: any future date-valued property (Exam, Deadline…) appears soonest-first with "in Nd" badges — urgent (≤7 days) in red.',
					'Customize your dashboard: show/hide any section (Overview, Glance, Courses, Countdowns, Due, Activity) and reorder them. Layout persists locally; new sections appear by default.',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					'GET /api/cards/export: download all cards as TSV that Anki imports natively (button in the Review header).',
					'GET /api/cards/due now prioritizes cards whose note has an upcoming Exam property — cram smarter.',
				],
			},
			{
				label: '🛡️ Reliability',
				items: [
					'Fixed the flashcard block failing to render ("Please use the NodeViewWrapper component") — node views now use the required wrapper.',
				],
			},
		],
	},
	{
		title: 'Study OS — Daily, Graph, Flashcards & Course Hub',
		date: 'Aug 20, 2026',
		desc: "Local-first study superpowers Notion can't be: daily habit, connected thinking, and active recall.",
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'Daily notes (GET /api/daily/:date + /daily/streak/current): auto-find-or-create a YYYY-MM-DD note. View has prev/next, "Go to today", streak badge, and tasks due that day. Sidebar adds Daily (Alt+J).',
					'Graph view (GET /api/graph): force-directed SVG of notes + links. Filter by tag, orphans flagged, double-click opens note. Sidebar adds Graph (Alt+G).',
					'Review (Alt+R): spaced-repetition queue of due flashcards, stats (due/total/today), flip to reveal + 4 grades.',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					'Schema v12: new cards (id, entity_id, front, back, due, interval, ease, reps) and reviews tables (FK cascade). Export/import and backup-restore now carry them.',
					'SRS engine (POST /api/cards/sync per entity, POST /api/cards/:id/review {grade 0-3} SM-2). GET /api/cards/due and /api/cards/stats power the Review view.',
				],
			},
			{
				label: '🎨 Views',
				items: [
					'Flashcard block (/card): TipTap atom flashcard node with front/back inputs. Content save extracts flashcard nodes and syncs via /api/cards/sync.',
					'Course Hub on the Dashboard: groups notes by props.Course, shows per-course counts and previews.',
					'Keyboard: Alt+J/G/R for Daily/Graph/Review.',
				],
			},
		],
	},
	{
		title: 'Embedded pages (/page)',
		date: 'Aug 18, 2026',
		desc: 'Notion-style page blocks, inline in the document.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Type /page to embed a note as a clickable inline card. The picker can create a new sub-page (real child via parent_id) or embed an existing note (reference + backlink, not reparented).',
					'Clicking the card opens the page; the block × offers "Remove block only" or "Remove & delete note" (to Trash with Undo). Live title/icon via entity-changed.',
				],
			},
		],
	},
	{
		title: 'Search, templates, settings, reminders, vault & more',
		date: 'Aug 17, 2026',
		desc: 'The big de-prototype + Notion-parity batch.',
		sections: [
			{
				label: '🛡️ Reliability / search',
				items: [
					'Full-text search (FTS5, ranked by bm25) with operators: type:, tag:/#, before:/after:.',
					'Settings (GET/PUT /api/settings) + onboarding (shown only on an empty workspace).',
				],
			},
			{
				label: '🎨 Views / content',
				items: [
					'Templates: 5 built-in templates, "New from template", and "Save as template" from any page.',
					'Duplicate page, embed (/embed iframe), table of contents (/toc).',
					'Recurrence now supports every weekday and every 2 weeks.',
					'Reminders: native notifications for due/overdue tasks + a "remind me at" time.',
					'Undo on delete, loading skeletons, and drag-to-reparent in the sidebar tree.',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					'Markdown vault: sync notes to a local folder of .md files (with frontmatter), and per-note Markdown export.',
				],
			},
		],
	},
	{
		title: 'Icons, gallery, inline database, conflicts, integrity, sync',
		date: 'Aug 16, 2026',
		desc: 'The Notion-parity + reliability + anywhere-access pack.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Page icons & covers (schema v9): emoji icon + cover image per page, set via the Icon/Cover popup; shown on the page, notes cards, and sidebar tree.',
					'Gallery view: a 4th Notes view using each note cover (or first image).',
					'Inline database block: /database inserts a live table of notes into any page (React node view, refreshed on changes).',
				],
			},
			{
				label: '🛡️ Reliability',
				items: [
					'Conflict detection: saves carry the updated_at you loaded; if another tab changed the note, the save returns 409 and you choose overwrite or reload instead of silently clobbering.',
					'Integrity check: on startup the app flags /uploads/ references whose files are missing (GET /api/uploads/check).',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					'Sync bridge: push/pull your whole workspace (DB + uploads, self-contained) to a private GitHub Gist from the sidebar — restore it anywhere.',
				],
			},
		],
	},
	{
		title: 'Mentions & backlinks',
		date: 'Aug 15, 2026',
		desc: 'Link pages from the editor, Notion-style.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Type @ or [[ in the editor to open an inline page picker (recent pages when empty, fuzzy filter as you type). Selecting one inserts an entity chip and creates a backlink — the mentioned page now shows this note under "Linked from".',
					'Escaping or clicking away keeps the typed text as plain text; selecting replaces it with the chip. Enter/arrow keys work inline (capture-phase) without inserting a paragraph.',
				],
			},
		],
	},
	{
		title: 'App loads when internet is out',
		date: 'Aug 15, 2026',
		desc: 'Google Fonts no longer blocks first render.',
		sections: [
			{
				label: '🛡️ Reliability',
				items: [
					'The Google Fonts stylesheet in index.html was render-blocking — with no internet the browser stalled waiting for it and the page looked stuck. It now loads non-blocking (media="print" onload), so the app renders immediately with system-font fallbacks and upgrades fonts when online.',
					'Verified by a new test that blocks Google Fonts and confirms the app still loads.',
				],
			},
		],
	},
	{
		title: "Can't type inside links anymore",
		date: 'Aug 15, 2026',
		desc: 'Clicking a link opens the menu; typing goes around it, never into it.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'On mousedown, the cursor is prevented from landing inside link text (checked by position, so clicking just right of a link still places the cursor there for normal typing).',
					'Closing the link popup parks the cursor just after the link with cleared marks, so typing continues in the same paragraph, unlinked.',
					'Removed the "skip inside link" cursor plugin, which was fighting those placements and pushing the cursor to a new line.',
				],
			},
		],
	},
	{
		title: 'Slash popups position next to the cursor',
		date: 'Aug 15, 2026',
		desc: 'The /link, /image-url, and Link-entity popups no longer appear at the top-left.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'The URL and entity-link popups were positioned from slashPos state, which could lag (Enter landed before React committed the slash-open render) and fall back to 0,0. They now compute coordinates synchronously from the editor selection at insert time.',
				],
			},
		],
	},
	{
		title: 'Typing beside links works again',
		date: 'Aug 15, 2026',
		desc: 'Fix cursor placement next to links.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'The cursor now places normally on mousedown, so clicking just right of a link (its padded area) puts your cursor after it and you can type — text no longer gets absorbed into the link.',
					'The link menu only opens when the click point is actually inside the link text (detected via ProseMirror posAtCoords, not the placed cursor, which the skip-inside-link plugin moves to the boundary).',
				],
			},
		],
	},
	{
		title: 'Link editing + popup fixes',
		date: 'Aug 15, 2026',
		desc: 'Fix console errors and make link edit/remove robust.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Editing or removing a link now retargets it by href in the document, so it no longer constructs a selection at a raw DOM position (which threw "TextSelection endpoint not pointing into inline content").',
					'Guarded popup/slash-menu coordinates against NaN, removing the "NaN is an invalid value for top" warning.',
					'Added the mobile-web-app-capable meta tag (deprecation warning fix).',
				],
			},
		],
	},
	{
		title: 'Shift+click opens a link',
		date: 'Aug 15, 2026',
		desc: 'Open links faster.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Shift+click a web link to open it in a new tab directly, skipping the popup. (The popup hint now mentions this.)',
				],
			},
		],
	},
	{
		title: 'Deleting a sub-page lands on its parent',
		date: 'Aug 15, 2026',
		desc: 'Better navigation after deleting a nested page.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'Deleting a page that has a parent now redirects to the parent page instead of the dashboard/last tab.',
				],
			},
		],
	},
	{
		title: 'Click a link to open / edit / remove it',
		date: 'Aug 15, 2026',
		desc: 'No more links that only edit when clicked.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Clicking a web link now shows a small popup with the URL plus Open ↗ (opens in a new tab), Remove (unlinks the text), and an editable field to change the link.',
					'Clicking a link no longer drops your cursor/selection inside the link — the menu just opens; edit/remove act on the link via its stored position.',
					'Entity links still navigate to the page on click as before.',
				],
			},
		],
	},
	{
		title: 'Clearer editor toolbar + table editing',
		date: 'Aug 15, 2026',
		desc: 'Make editor actions obvious and give tables real controls.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'Replaced the cryptic unicode glyphs in the editor toolbar with recognizable icons plus visible text labels and tooltips (Highlight, Callout, Toggle, Table, Image, Tasks, Link).',
					'Tables are now column-resizable (drag a column edge) and show a control bar when editing: + / − Row, + / − Column, Delete table.',
				],
			},
		],
	},
	{
		title: 'Properties start collapsed',
		date: 'Aug 15, 2026',
		desc: 'Less clutter when opening a note.',
		sections: [
			{
				label: '🎨 Views',
				items: [
					'The Properties panel in a note now defaults to collapsed, and resets to collapsed when switching between notes. The header (with "Add") still expands it.',
				],
			},
		],
	},
	{
		title: 'Favorite notes from the grid / list',
		date: 'Aug 15, 2026',
		desc: 'Star a note without opening it.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'Added a star button directly on each note card (Grid and List views) to favorite/unfavorite in place — no need to open the note. Clicking the card (not the star) still opens the note.',
					'Works with the existing offline-draft path and the sidebar Favorites section.',
				],
			},
		],
	},
	{
		title: 'Sidebar page tree & favorites',
		date: 'Aug 15, 2026',
		desc: 'Navigation & organization to make the hierarchy feel native.',
		sections: [
			{
				label: '🧭 Navigation',
				items: [
					'Sidebar now shows a collapsible Pages tree built from parent_id — expand/collapse children, click to open a page. Expand state persists across reloads.',
					'New Favorites section in the sidebar lists starred pages for one-click access.',
				],
			},
			{
				label: '🗄️ Data',
				items: [
					'Schema v8: added favorited column to entities (migration, export/import, and backup-restore all carry it).',
					'Star toggle in the EntityDetail topbar favorites/unfavorites a page.',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'New E2E test: tree expansion, favorites section, and the star toggle round-trip. Full suite green.',
				],
			},
		],
	},
	{
		title: 'Reliability + views + nested pages',
		date: 'Aug 15, 2026',
		desc: 'Kill the data-loss risks, then add the Notion-style structure and views.',
		sections: [
			{
				label: '🛡️ Reliability — uploads survive backup/export/restore',
				items: [
					'New backend/uploads-store.js: shared helpers for scanning/reading/writing/clearing uploads.',
					'Backups are now self-contained: VACUUM INTO produces a consistent snapshot (fixes a real WAL-mode bug), and referenced images are embedded into each .db as an upload_files table.',
					'restore re-materializes images to disk; JSON export embeds them (base64) and import writes them back.',
					'Fixed a same-second snapshot collision (VACUUM INTO refuses to overwrite).',
					'Safe import: POST /api/export now auto-backups the current DB before wiping it, and validates the payload.',
				],
			},
			{
				label: '🧭 Navigation — nested pages',
				items: [
					'Schema v7: added parent_id to entities.',
					'Backend: GET /entities/:id/children, cycle-guard on reparent, soft-deleting a page trashes its whole subtree, restoring brings ancestors back.',
					'EntityDetail gained a clickable breadcrumb (Workspace / … / Title) and a Sub-pages panel with New subpage.',
				],
			},
			{
				label: '🎨 Views — database views, sort & filter',
				items: [
					'Notes now has Grid / List / Table views.',
					'Sort control: last-updated, date-created, title, or any custom property, ascending/descending.',
					'Per-property filters: checkbox tri-state (any/checked/unchecked) and text-contains.',
					'View + sort + filters persist to localStorage (ss-notes-view).',
				],
			},
			{
				label: '🧪 Tests',
				items: [
					'Set workers: 1 in Playwright (serial — tests share one live DB).',
					'Stabilized the flaky tab-switch test (URL-sync race).',
					'New E2E tests: nested-pages breadcrumb, list-view sort/filter persistence, and backup/restore preserving images.',
				],
			},
		],
	},
];

export default function Changelog() {
	return (
		<div className="changelog-page">
			<div className="page-header animate-in-fast animate-in-1">
				<h1 className="page-title">Changelog</h1>
			</div>
			<p className="changelog-sub animate-in-fast animate-in-2">
				What's changed in SyncedSpace.
			</p>

			{RELEASES.map((r) => (
				<section key={r.title} className="changelog-release animate-in animate-in-3">
					<div className="changelog-head">
						<h2 className="changelog-title">{r.title}</h2>
						<span className="changelog-date">{r.date}</span>
					</div>
					<p className="changelog-desc">{r.desc}</p>
					{r.sections.map((s) => (
						<div key={s.label} className="changelog-section">
							<h3 className="changelog-section-label">{s.label}</h3>
							<ul className="changelog-list">
								{s.items.map((it, i) => (
									<li key={i}>{it}</li>
								))}
							</ul>
						</div>
					))}
				</section>
			))}
		</div>
	);
}
