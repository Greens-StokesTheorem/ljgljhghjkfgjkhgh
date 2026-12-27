# SyncedSpace

Local unified workspace with Notes, Task Boards, and Calendars, bidirectional linking.

## Changelog (mandatory)

Every change set must add a dated entry to `CHANGELOG.html` describing what
changed and why (group by category: 🛡️ Reliability / 🧭 Navigation / 🗄️ Data /
🎨 Views / 🧪 Tests), then land with the E2E suite green. Update this only when
you also update the changelog. The changelog is also rendered in-app at the
`/changelog` route (view: `frontend/src/views/Changelog.jsx`, data lives in
`RELEASES` there) — keep the HTML and the React `RELEASES` array in sync.

**Every new feature must also be documented in THIS file** (`AGENTS.md`) as
part of the same change set: a bullet under **Prod features**, plus updates to
the **Structure** tree, relevant **API endpoints**, **keyboard shortcuts**, and
**migration list**. Never ship a feature that AGENTS.md doesn't describe.

## OpenCode Subagent Orchestration & Delegation Rules

- **Default Multi-Agent Workflow:** Do not single-thread complex coding tasks in the primary `build` agent. Use the `task` tool to offload heavy workflows to specialised subagents.
- **Trigger Conditions & @Mentions:**
    - **Codebase Mapping & Search:** Delegate to `@explore` to find file patterns or run deep regex grep tasks without consuming `build` context.
    - **External Research:** Delegate to `@scout` to research external library repositories, documentation, and dependencies.
    - **Refactoring & Execution:** Delegate complex, multi-file code modifications to `@general` to run execution lines in parallel.
- **Conflict Isolation:** When calling multiple subagents, strictly bound their scopes by passing non-overlapping paths to prevent file conflicts.
- **Fan-In Protocol:** Every subagent must conclude its task by providing a high-level markdown summary of modified files and verification results back to the primary agent.

## Dev commands

```sh
# Production: builds the frontend, then runs ONE process (Express on :3001)
# which serves both the API and the built frontend (same origin, PWA-friendly).
npm start

# Dev mode: Vite dev server on :5173 (proxies /api + /uploads -> :3001) + backend on :3001
npm run dev

# Or run separately:
npm run dev    # frontend/  (Vite dev server on :5173, proxies /api + /uploads -> :3001)
npx vite build  # production build

# Backend (Express on :3001)
node server.js  # backend/

# Install all deps (root + backend + frontend)
npm run install:all

# E2E smoke tests (Playwright — starts backend + frontend automatically)
npm run test:e2e

# Format all source files (frontend + backend)
npx prettier --write "src/**/*.{js,jsx,css}" "../backend/**/*.js"
```

## Playwright test setup (important context)

- **Config**: `playwright.config.js`. `workers: 1` (serial) — tests share ONE live backend/DB, so they run in sequence; a backup/restore test clobbers the DB, so never parallelize. `retries: 1`. `baseURL: http://localhost:5173`.
- **Servers auto-start**: `webServer` boots `backend` (:3001, checked via `/api/health`) and `frontend` (:5173) with `reuseExistingServer: true`. You don't start anything by hand.
- **API from tests**: hit `http://localhost:3001/api/...` directly via `request.get/post` (absolute URLs — `baseURL` only applies to `page.goto`).
- **Fixtures/cleanup**: `e2e/smoke.spec.js` defines `stamp = Date.now()` (unique names), `createNote(request, title)` (returns id), `cleanupNote(request, id)` (permanent delete). Every test creates its own rows and cleans them up so the suite is idempotent against the user's real data.
- **Mandatory cleanup (user request)**: Any test note/entity you create — via Playwright, `curl`, or ad-hoc `POST /api/entities` — MUST be permanently deleted (`DELETE /api/entities/:id/permanent` or `cleanupNote`) before you finish. Never leave `Smoke*`, `Test*`, or `stamp`-titled notes behind. This is user data hygiene — zero exceptions. If a test fails before cleanup, re-run the delete manually.
- **Timing**: editor saves are debounced (1.5s capture + 1.5s flush); tests `waitForTimeout(3500)` before asserting backend content. URL-popup flows need `~150ms` settle after submit (focus returns to editor).
- **Failure artifacts**: `test-results/` (per-test `error-context.md` accessibility/DOM snapshot + `trace.zip`), HTML report via `npx playwright show-report`.
- **Debugging a single test**: `npx playwright test -g "test name" --retries=0 --reporter=line`.

## Prod features

- **Offline-friendly fonts** — Google Fonts load non-blocking (`media="print" onload` in `index.html`), so the app renders instantly with `system-ui` fallbacks when there's no internet; the service worker serves the cached shell offline.
- **Auto-backup** — backend snapshots `backend/workspace.db` to `backend/backups/workspace-<ts>.db` on startup + daily, prunes to newest 30. Backups are self-contained: referenced `uploads/` images are embedded into each `.db` snapshot (`upload_files` table) via `VACUUM INTO`, and `restore` re-materializes them. JSON export also embeds uploads (base64), and import restores them. Import auto-backups the current DB before wiping.
- **Nested pages + breadcrumb** — `parent_id` on entities (schema v7). `EntityDetail` keeps the page uncluttered: sub-pages are navigated from the existing Pages tree in the sidebar, and note pages expose New subpage in More. Backend: `GET /entities/:id/children`, cycle guard on reparent, soft-deleting a page trashes its subtree, restoring brings ancestors back.
- **Mentions & backlinks** — typing `@` or `[[` in the editor opens the inline page picker (recent pages / title substring filter); selecting inserts an entity chip and calls `POST /api/entities/links` to create a backlink. `TipTapEditor` receives an `entityId` prop for this. The mention, `/entity` link, and `/page` embed pickers share one popup that fetches `GET /api/entities` **once per open** into a ref cache and filters locally on each debounced query change (closing clears the cache and invalidates in-flight fetches so stale responses can't set state; reopening refetches so new/renamed entities appear) — typing pauses never redownload the workspace.
- **Icons & covers** — `icon` (emoji) + `cover` (image URL) columns (schema v9). Set via the Icon/Cover popup in `EntityDetail`; shown on the entity page, notes cards (grid/list/gallery), and the sidebar tree.
- **HSL event colors (hue-only, theme-pinned)** — Categories and events are colored in HSL where **the hue is the only variable**: saturation/lightness are pinned per theme by the `--ev-s`/`--ev-l` tokens (light: 80%/45% vivid jewel tones, dark: 80%/62% neon lift), so every picked hue stays on-brand in both themes. `color.js` exports the 12-hue palette (`HUES`), `hueOf` (parses hsl() strings + legacy hex, near-grays → muted gray), `catColor`/`entityDotColor`/`entityHue`. Resolution order for a calendar item: entity `color` → category color → coral default (hue 4); notes/sidebar category dots → `catColor`. Category manager swatches and the per-event picker (EntityDetail → More → Icon / Cover, shown for due-dated entities: 12 swatches + debounced hue slider + "Use category color") both pick from the same palette; clocks-grid blocks/all-day chips render from a per-block `--ev-h` var. New events roll a random palette hue at birth (`rollEventColor()` in drag-create and `:new event`), so a fresh calendar isn't a wall of coral; re-pin any time via the picker.
- **Gallery view** — a 4th Notes view (`Images` toggle) using the cover image or the first image in a note.
- **Inline database block** — `/database` slash inserts an atom `databaseView` node rendering a live table of notes (React node view in `components/DatabaseView.jsx`), refreshed on `entity-changed`.
- **Conflict detection** — `PUT /api/entities/:id` accepts `ifUpdatedAt`; a mismatch returns 409. The editor content save sends it and, on conflict, prompts to overwrite or reload (`api.js` errors carry `status`/`data`). Self-conflicts are filtered out: if the 409's `current.content` already equals the content being saved (own reconnect flush or a timed-out request that landed), the save adopts the returned revision instead of prompting; offline drafts also carry `baseUpdatedAt` so `flushDrafts` replays with `ifUpdatedAt` and real external edits still 409 + prompt. Identical concurrent `api.updateEntity` calls coalesce into one PUT, and every request is bounded by an AbortController timeout (20s default; heavy full-DB reads — entities, versions, graph, insights, uploads check — plus duplicate, uploads, backups/export/sync/vault 120s; AI 100s; throws `Request timed out`) so a hung backend can't wedge a save.
- **Integrity check** — `GET /api/uploads/check` lists `/uploads/` references with missing files; the app toasts on startup if any are broken.
- **Sync bridge** — `routes/sync.js`: GitHub Gist push/pull of the full self-contained backup. Config (token + gist id) stored in `backend/sync-config.json` (gitignored). UI: `SyncManager.jsx` via the sidebar sync button. Push awaits the same export worker string as `GET /api/export` and returns 400 JSON when no token is configured.
- **Full-text search + operators** — `entities_fts` (FTS5, `bm25` ranking) backed by `search_text` (plain-text extracted from content JSON via `backend/search-text.js`). `GET /entities?q=` supports `type:`, `tag:`/`#`, `before:`/`after:` operators.
- **Settings + onboarding** — `settings` table via `GET/PUT /api/settings`. `Settings.jsx` (font size, default view, reminders toggle, vault folder) + `Onboarding.jsx` (shown only on a truly empty workspace).
- **Templates** — `templates` table + `GET/POST/DELETE /api/templates`; `POST /api/entities` accepts `template_id` to clone content/props/icon. UI: `TemplatesManager.jsx` (Notes "Templates" button) + "Save as template" in `EntityDetail`.
- **Reminders** — `remind_at` column; `hooks/useReminders.js` fires native notifications (via SW) for due/overdue/remind_at; toggle in Settings; datetime input in `EntityDetail`.
- **Embedded pages** — type `/page` to embed any note as a clickable inline card (`embeddedPage` block with a React node view). The picker can **create a new sub-page** (a real child via `parent_id`) or **embed an existing note** (reference + backlink, not reparented). Click opens the page; the block's × offers "Remove block only" or "Remove & delete note" (with Undo). Live title/icon via `entity-changed`.
- **Daily note split + zen editor** — the Daily page is a bare two-half workspace: left = a **zen writing surface** (`TipTapEditor` with the `zen` prop — no toolbar/date selector/tags/categories/properties/entity chrome, just the editor; autosaves + `:w` via `ss:save-now` still work), right = a **day-planner column** (`TimelinePanel.jsx`) with a continuous gray clock-wall surface, an edge-to-edge ruler separator, consistently centered hour labels, and compact major/minor grid lines where you TYPE into vertical slots — every line is a directly-editable row (time + what-to-do), a small "+" on any row opens a fresh slot right where you are, and an empty slot always trails at the bottom, so you can start typing at whichever vertical space you want; edits save on Enter/blur/debounce, Enter commits the open slot and hops to the next one down; checkable `done` (schema v15) stays struck in place. Rows within 90 min of each other share the width side-by-side (calendar-style lanes, `laidOut` in `TimelinePanel.jsx`) so a later row can never paint over an earlier row's checkbox. Timed rows use the full track width while ordered rows keep the right half; laned rows wrap to two lines with compact chrome. Plan text renders as a read view (wraps to 2 lines, click/Enter swaps in the editor, Enter commits, Escape cancels) with a measured more/less toggle that appears only when the text actually overflows, plus full-text hover tooltips. The ⤺ button flips which half is on the left (persisted `ss-daily-flip`). Entries live in the `daily_timeline` table (`GET/POST/PUT/DELETE /api/entities/:id/timeline[/:entryId]`, `done` column via schema v15), deliberately NOT in `entity_props` — planner writes never bump `updated_at`, so they can't trip the editor's `ifUpdatedAt` conflict detection. Stacks to one column ≤900px. `:daily YYYY-MM-DD` still opens past days even though date nav is hidden. **Calendar pull (Sep 4)**: entities whose due date falls on the day are merged into the timeline as read-only `auto` entries (amber dot, at their due time, not deletable; checking one completes the underlying entity, clicking the title opens it).
- **Timeline actions stay timeline-only (Dec 26)** — `TimelinePanel.jsx` splits `loadTimeline()` (`GET /entities/:id/timeline`, tiny) from `loadDueEntities()` (due-date auto entries; sends `due: 1` as a forward-compatible hint and still filters locally so base servers ignore the unknown param). Plan mutations (toggle `done`, add, inline edit, delete) apply the PUT/POST/DELETE response locally and broadcast `entity-changed` with `{ entityId, source: 'timeline', timelineOnly: true }`; they never fetch `/api/entities` or reload the timeline again. `cleanupIfEmpty` in `DailyNote.jsx` receives the panel's updated row list, so it only deletes an empty daily when the last row is removed (no extra timeline GET). Listeners that render entity rows — Sidebar, Dashboard (`fetchAll`/`fetchInsights`), Notes, CalendarView, AgendaView, MiniCalendar, KanbanBoard, Review, EntityDetail, DatabaseView, EmbeddedPageView — ignore `timelineOnly` events; events with missing or unknown detail and plain events keep their existing full-refresh behavior everywhere. TimelinePanel tags its broadcasts with `source: 'timeline'` plus a per-instance `origin` and ignores only events whose `origin` matches its own ref (so own-event suppression is exact — another TimelinePanel instance or any other component tagging `source: 'timeline'` still refreshes); it reacts to external timeline-only events (e.g. Daily Prep, which dispatches `{ source: 'daily-prep', timelineOnly: true }`) with a timeline-only reload, and does a full refresh on plain/unscoped, unknown-detail or non-timelineOnly events. `DailyNote.fetchDays` (daily-days list + streak) still refreshes on every timelineOnly event so a day that just gained its first plan row gets its calendar marker immediately. Auto (due-dated) entry toggles update `dueEntities` from the PUT response and emit a scoped metadata patch (`dispatchEntityUpdate`) carrying the merged local row so completion propagates to Sidebar/Calendar/Agenda/Workspace locally (TimelinePanel itself does not re-fetch; recurring completions fall back to a plain refresh). Regression: `e2e/10wh-timeline.spec.js`; benchmark in `bench-10wh/daily-timeline.mjs`.
- **Daily notes** — `routes/daily.js`: `GET /api/daily/:date` (or `today`) find-or-creates a `YYYY-MM-DD` note (title = date). Sidebar "Daily", `Alt+J`. The date-based title keeps daily notes sorted day-to-day in Notes even though the zen page hides date nav.
- **Graph view** — `GET /api/graph` returns `{ nodes, edges }` (non-trashed **notes + tasks only**, so calendar events never flood it; `entity_links` pruned to visible nodes, optional `?tag=` filter). Node rows are projected to the five fields `GraphView.jsx` renders — `id, title, type, status, tags` — so `content`, `search_text`, and the per-row `props` subquery never reach the payload (huge: 160 MB → 3.4 MB; regression: `e2e/10wh-perf.spec.js`). `GraphView.jsx` renders a force-directed SVG (simple physics sim, no deps): tag filter, orphan notes flagged, click to inspect, double-click opens note. Sidebar "Graph", `Alt+G`.
- **Flashcards + spaced repetition** — schema v12 adds `cards` (entity_id, front, back, due, interval, ease, reps) + `reviews`. SRS engine (SM-2): `POST /api/cards/sync` replaces an entity's cards preserving SM-2 progress for identical front/back pairs; `POST /api/cards/:id/review {grade 0–3}` schedules next due; `GET /api/cards/due?tag=&all=` and `/api/cards/stats` power the Flashcards section (`Review.jsx`, Sidebar "Flashcards", `Alt+R`): **Review** mode grades the queue one-by-one (flip to reveal, 4 grades, Due/All toggle with `?all=1`), **Browse** mode is a read-only gallery of every card grouped by source note (front+back visible, due chips, search, click-through — no grading). Mode persists per browser (`ss-flash-mode`); `:cards` and `Alt+Y` land directly in Browse via `/review?mode=browse`.
- **Flashcard block** — `/card` slash inserts an atom `flashcard` node (front/back inputs in a React node view). On content save, flashcard nodes are extracted from the doc JSON and synced via `POST /api/cards/sync`; deleting a card from the doc removes it (SM-2 progress kept if re-added identically).
- **Cloze deletions** — `/cloze` slash inserts a `clozeCard` node: one passage with `{{c1::answer}}` markers and a live preview of the generated cards. At sync time it expands into one card per marker — front hides that blank (`[...]`, others revealed), back reveals everything. Node views for `flashcard`/`clozeCard` use `NodeViewWrapper` (required by @tiptap/react — a plain div throws "Please use the NodeViewWrapper component").
- **Anki export** — `GET /api/cards/export` streams all cards as TSV (`front\tback`, tab-newline stripped) with a `.txt` download filename; imports natively into Anki. Button in the Review header.
- **Exam-prioritized review** — `GET /api/cards/due` sorts cards by the nearest upcoming `Exam` custom property on their parent entity first, then due date, so imminent-exam decks surface first.
- **Kanban sub-tasks** — child task entities via `parent_id`: expandable panel on kanban cards with checkbox toggles, "n/m" progress pill (green when all done), inline "+ Add subtask" (child inherits parent's status), per-child open/delete. Column counts and reorder operate on top-level tasks only; recurrence fires only for top-level completions. **Board redesign ("workshop tracks", Sep 4)**: dot-grid board surface, lanes as soft translucent panels with colored header bands (teal/amber/coral rotation via `--rail`) over a colored progress rail that fills with the column's done-ratio, hover-revealed action cluster on cards (always visible on touch), urgency-coded due chips (`kanban-due` overdue/soon), quieter done cards, and a ghost "New task" row at the end of every lane.
- **Chunked Kanban columns + memoized cards (Dec 26)** — `KanbanBoard.jsx` renders each column's first `CHUNK` (50) visible cards with a footer reading "Showing N of M", a **Show more** button (next 50) and a sticky **Show all**; columns with ≤50 visible cards render with no footer, and header counts / done rail / reorder always use the full task list. `TaskCard` and `KanbanCardList` are `React.memo`ized with stable `useCallback` handlers; column grouping/sorting, the done filter and the parent→children subtask map are computed once per `tasks/columns/showDone` change (no per-card `tasks.filter`/`tasks.some`). **Hardening:** per-column window (`limit`/`showAll`) lives in `KanbanBoard` keyed by column id (survives renames/refetches/remounts, not persisted across reloads so huge boards start chunked); subtask expand + draft state also live in `KanbanBoard` keyed by task id so a card unmounted by Show done remounts expanded; columns >250 cards (`SHOW_ALL_CONFIRM`) confirm before **Show all**, and inline add in such a column keeps the chunk + shows a toast "Task added at the end of …" with **Show it** → same confirm (≤250 columns reveal the appended card immediately; ≤50 no footer). Drag/drop computes positions over the full task array, so hidden cards keep their order (dropping past the rendered chunk appends to the column end). A11y/mobile: `aria-label` on Show more/Show all and icon buttons, `aria-live="polite"` on "Showing N of M", focusable `role=button` column name (Enter/F2 rename), `type=button` icon controls, wrapping footer + larger touch targets ≤900px. Regression: `e2e/10wh-kanban-virtualization.spec.js` (7 tests).
- **Saved smart views** — `saved_views` table (schema v13) + `/api/views` CRUD. Notes header "Views" menu saves/applies/deletes named lenses capturing search, category/tag filters, view mode, sort key/dir, and property filters; active view is highlighted when current state matches.
- **Focus timer** — floating pill (`FocusTimer.jsx`, mounted in App) running 25/50/custom-minute pomodoro sessions against `/api/focus` (start/stop logs `focus_sessions`). Pause/resume, overtime count-up in red, today-minutes line, toast + `entity-changed` on stop so Insights refreshes. `Alt+F` toggles it.
- **AI: ask-your-workspace + flashcards (Sep 10)** — one optional **OpenAI-compatible cloud** client (`backend/ai.js`; config in `backend/ai-config.json`, gitignored, key never returned to the browser). Works with OpenAI/OpenRouter/Groq or any `/chat/completions` base URL. `POST /api/ai/flashcards {entity_id,count}` extracts the note text and returns an editable `{cards:[{front,back}]}` batch that `AiFlashcards.jsx` (EntityDetail → More → **Generate flashcards**) previews and appends as real flashcard blocks to the live doc via `TipTapEditor.insertFlashcards()` (flushes pending raw text first, dedupes by front/back, parks the caret in a trailing paragraph so the next keystroke can't replace a card, then saves through the normal content path so doc-sync carries the DB write with SM-2 preserved) — the doc is the single source of truth, so AI cards survive later note edits exactly like hand-made blocks instead of being wiped by the next doc save; empty notes short-circuit to `{cards: []}` with no model call, and `chatJson` retries non-JSON replies (up to 3 attempts, harder JSON-only nudge) before failing. `POST /api/ai/ask {question}` retrieves the top FTS candidates (non-daily, bm25, LIKE fallback), answers only from them with `[n]` citations, and returns `{answer,sources}`; the **Ask** page (`views/Ask.jsx`, `/ask`, Sidebar "Ask", `:ask`) renders a Q/A thread with clickable source chips. **Daily Prep**: `POST /api/ai/prep {date}` makes one read-only pass over yesterday's note, today's dues, open tasks, due flashcards, and upcoming Exam props, returning `{recap, review, schedule, suggestion:{text,t,kind}}` plus counts; `DailyPrep.jsx` on the Daily page renders it behind a "Prep my day" trigger and the suggestion is added to the timeline (via `ensureDaily()` + `POST /entities/:id/timeline`, timed only when a real HH:MM is named) on explicit user action — nothing is ever written automatically. **2357 study method (Sep 14)**: pure `backend/study.js` computes review sessions at gaps of 2/3/5/7 days — `plan2357FromExam` (E−18, E−11, E−6, E−3, E−1) and `plan2357FromLearn` (+2, +5, +10, +17) — plus a `STUDY_2357_PROMPT` teaching block injected into Ask and Daily Prep so the model explains and applies the method using only backend-computed dates (never invented ones). `POST /api/ai/study-plan {entity_id}` returns an entity's five deterministic sessions (with `past` flags) from its `Exam` prop; EntityDetail → More → **Plan 2357** (shown when an Exam prop exists) creates the upcoming ones as due-dated, `2357`-tagged review tasks backlinked to the source note, skipping past sessions, with Undo. Daily Prep names today's session explicitly when the date matches (`review #N of 5`). Provider/model/key live in Settings → AI. Everything degrades cleanly (400 "AI not configured") until a key is added. **OpenCode Go** is supported: the client sends the required stable `x-opencode-session` header + `SyncedSpace/1.0` user agent and uses the `/chat/completions` surface — pick a Go model served there (`glm-5.3-flash`, `deepseek-flash`, `mimo-v2.5`, `longcat-2.0`, `kimi-k2.6`, …); the `muse-spark-*-contributor` ids are served on `/responses` and are not supported. **OpenCode Zen free tier** also works on `/chat/completions` (base URL `https://opencode.ai/zen/v1`): free models vary day to day, so the client now retries a `json_object` rejection without `response_format` and parses JSON out of the prose instead — currently defaulting to `ling-3.0-flash-fin-free` (answers reliably; `mimo-v2.5-free` works when not rate-limited, `nemotron-*-free` stalled at the time of writing). `muse-spark-*-contributor-free` returns a server-side 500, so it can't be used until Zen fixes it. Every upstream call is bounded by a 90s timeout that surfaces as a clear 504 instead of hanging the UI. Transient 429/503 answers get one retry after a 3s pause inside that budget before an error is surfaced.
- **Yearly countdowns, not holiday events (Sep 23)** — `frontend/src/holidays.js` is pure date math for exactly two US dates (July 4, and Thanksgiving as the 4th Thursday of November) and nothing else. `yearlyCountdowns(today?)` returns each one's next occurrence on/after today via `nextAnniversary(today, thisYear, nextYear)`: **on the day itself** the card points at this year's occurrence (hero slot reads `Today` / `is here`, badge `Today`), and **the day after** it already derives next year's from `new Date()` on every render — no writes, no job, nothing to go stale. `Workspace.jsx` appends them to the Countdowns section as synthetic rows (`yearly: true`) with the existing `usa`/`thanks` card artwork, and **pins** them: `shownCountdowns` always includes the two, the remaining slots up to 6 go to the soonest prop countdowns, and the merged list is re-sorted by date so a busy list can't squeeze them out. They are not entities: no click-through, no dismiss ×, no calendar/due/AI-prep presence. Card artwork is compositor-only: `leaf-fall` falls with `transform: translateY()` using container-query `cqh` card height (px fallback) instead of animating `top`, `usa-boom`/`usa-twinkle` animate only `transform`/`opacity`, `will-change` keeps them on their own layers, and `prefers-reduced-motion: reduce` sets `animation: none` and hides the decorations. An idle Dashboard with both cards pinned performs zero layouts. Regression coverage in `e2e/countdowns.spec.js` (fakes the clock with `page.clock` to assert the on-the-day and day-after dates for both holidays, plus the pinning) and `e2e/10wh-css-idle.spec.js` (no layout properties in countdown keyframes, leaves move via transform, reduced motion stops all countdown animations). The Google/ICS calendar-sync feature that used to feed this (`routes/calendar.js`, the iCalendar parser, the sync modal, `/api/calendar/*`, the sidebar sync button, and the `:holidays [year]` command) was **removed** in the same change — 233 generated events (33 federal + 42 observances + 158 ICS imports) were permanently deleted.
- **Insights dashboard section** — `GET /api/insights` powers a new customizable-dashboard section: focus minutes (today vs week), tasks completed last 7d with delta vs previous 7d, review accuracy (grade ≥ 2, 30d), notes created this week vs last. Completed-per-day uses `date(updated_at)` of `completed = 1` rows as approximation (no completion timestamp exists).
- **Indexed hot reads (schema v18, Dec 26)** — nine indexes cover the measured full scans: `entities(parent_id)`, partial `entities(title) WHERE type='note' AND deleted_at IS NULL` (daily find-or-create + date-title ordering), `entity_links(target_id, source_id)` (backlinks, with `ORDER BY el.rowid` pinned so link order stays insertion order), `entity_versions(entity_id, created_at)`, `daily_timeline(entity_id, position, created_at)`, `cards(entity_id)`, covering `reviews(julianday(reviewed_at), grade)` (both 30-day review counts are index-only), partial `entities(julianday(updated_at)) WHERE completed = 1 AND deleted_at IS NULL` and partial `entities(julianday(created_at)) WHERE type='note' AND deleted_at IS NULL` (Insights expression indexes). `CREATE INDEX IF NOT EXISTS` runs on every startup so a DB whose `user_version` was already bumped past 18 by another migration still gets them; `user_version` is only set to 18 when it is lower (never downgraded). `GET /api/daily/days` and `/api/daily/streak/current` compute timeline presence with an SQL `EXISTS` subquery instead of one `daily_timeline` scan per daily note (same JSON, N+1 removed). `GET /api/insights` keeps its exact `julianday()` comparisons — now index-backed because the expression indexes match those expressions, so ISO-8601 `T` and SQLite `datetime()` timestamps normalise identically and results are identical to baseline (no boundary drift). `bench-10wh/` holds the reproducible before/after benchmark + migration verification scripts.
- **Countdowns + customizable dashboard** — Workspace has a new **Countdowns** section: any date-valued custom prop in the future (Exam, Deadline…) shows as a soonest-first list with day badges ("Today"/"Tomorrow"/"in Nd", urgent ≤7d). An **Add** button in the section header opens a picker (`CountdownPicker.jsx`): search any note/task/event, reuse an existing date (due date or date prop) or set a new named date, saved as a custom prop via `PUT /entities/:id` + `entity-changed`; empty state instead of hiding when there are no countdowns. Rows can be **dismissed** from the dashboard outright (hover ×, per-browser `ss-hidden-countdowns`, entity + date prop untouched; re-adding through the picker brings one back). A **Customize** button in the header opens a panel to show/hide every dashboard section (Overview, Glance, Courses, Countdowns, Due, Insights, Activity) and **drag-to-reorder** them (HTML5 DnD, grip handle, drop line in the gap between rows with hairline dividers between rows; hidden sections stay in place faded when you toggle the eye, they no longer jump to the bottom); layout persists to `localStorage` (`ss-dashboard-layout`), unknown/new section ids append automatically.
- **Course Hub** — Workspace dashboard section grouping notes by their `Course` custom property, with per-course counts and previews.
- **Duplicate / save-as-template / embed / TOC** — `POST /entities/:id/duplicate`; `TipTapEditor` gains `embed` (iframe), `toc` (`/embed`, `/toc`), and `embeddedPage` (`/page`) nodes.
- **Markdown vault + export** — `routes/vault.js` (config folder + export/import of `.md` files with frontmatter) and `GET /api/export/markdown/:id`; JSON→markdown in `backend/markdown.js`.
- **Recurrence extension** — `advanceDueDate` now supports `weekdays` and `biweekly`.
- **Polish** — toast supports an Undo action (delete → Undo), loading skeletons (`Skeleton.jsx`), sidebar tree drag-to-reparent. Notes drag-to-folder uses a **custom drag preview** (`.drag-ghost-preview`): the browser's native drag ghost is hidden via `setDragImage` on an invisible anchor, and a floating pill (icon + note/folder title) follows the cursor, turning teal (`drop-ready`) while a folder drop target is under it.
- **Sidebar page tree + favorites** — Sidebar has a collapsible "Pages" tree (from `parent_id`) and a "Favorites" section. `favorited` column (schema v8); star toggle in the `EntityDetail` topbar. Expand state persists to `localStorage` (`ss-tree-expanded`). The tree derivations (pages, favorites, hierarchy + alphabetical sort, folders, category counts, visible-root slice) are memoized on `entities` (plus `expanded`/Show all), so unrelated sidebar renders don't rebuild or re-sort thousands of nodes. Only the first 80 root pages render by default, followed by a `Show all N pages` button (toggles to `Show less`) that reveals the rest; the choice persists in `localStorage` (`ss-tree-show-all`). Favorites still list every starred page, expanded children of rendered nodes still show, a persisted expanded page past the cap pins its root row into the slice, and the currently selected page (active entity tab — newly created, deep-linked, or opened from search/Favorites) also pins its root into the slice when it sorts beyond the cap. `.tree-row` uses `content-visibility: auto` / `contain-intrinsic-size: auto 28px` to skip off-screen layout/paint in the show-all case.
- **Database views + sort/filter** — Notes has Grid / List / Table views, a sort control (updated/created/title/any property, asc/desc), and per-property filters (checkbox tri-state, text contains). View + sort + filters persist to `localStorage` (`ss-notes-view`).
- **Save retry** — `TipTapEditor` keeps unsaved content, toasts once, and retries with exponential backoff (4s → 8s → 16s → 30s cap, reset on success and the browser `online` event, which flushes immediately); an aborted/timed-out request becomes `Unsaved` + a localStorage draft instead of hanging on `Saving…`. Entity top bar shows `Saving… / Saved / Unsaved` immediately to the left of Links.
- **Offline banner** — App polls `/api/health` every 5s online and backs off to 10s → 20s → 40s → 60s while the backend is down (resets on success); polling pauses entirely while `document.hidden` and re-checks immediately on `online` / `visibilitychange` → visible. Shows a red banner when the backend is down.
- **Offline-first drafts** — note content AND metadata fields (title, completion, category, due date, recurrence, tags) persist to localStorage when the backend is down and replay on reconnect (`flushDrafts` on health-recover). Drafts store `baseUpdatedAt` and replay with `ifUpdatedAt`; a successful flush broadcasts `ss:draft-flushed` `{entityId, updated_at, content}`, so EntityDetail adopts the new revision and the editor acknowledges its matching pending content as Saved (no second PUT, no self-conflict dialog).
- **Confirm dialog + toasts** — `confirm.jsx` (promise-based) + `toast.jsx` replace all `window.confirm`/`alert`.
- **Freeform tags** — `tags` JSON-array column (schema v5); tag editor in EntityDetail, tag chips on Notes/Kanban cards, tag filter row in Notes, `?tag=` + search covers tags.
- **Custom properties + table view** — `entity_props` key/value table (schema v6); `PropertyEditor` panel in EntityDetail; Notes has Grid/List/Table views with inline-editable columns, inferred column types (checkbox/date/number/text), add/remove column, sort + per-property filters. Props ride along on export/import and recurring tasks.
- **Rich editor blocks** — callouts (info/tip/warning/danger, Enter exits on empty last paragraph), toggle lists (details), tables, text highlight, and **images** (toolbar picker, paste, or drag-drop → `POST /api/uploads` stores to `backend/uploads`, served at `/uploads`; clicking an image reveals an **Image size** bar — 25/50/75/100% presets persisted as a `width` attr on the image node, so high-res photos stop blowing out the column). Slash menu covers all of them, plus `/link` (web hyperlink via URL popup) and `/image-url` (embed an image by URL). Exact-match items sort to the top of slash results. `manualChunks` keeps the editor bundle deferred.
- **Mobile drawer** — sidebar becomes a slide-in overlay ≤900px behind a hamburger button; kanban switches to horizontal scroll.
- **PWA** — `manifest.webmanifest` + `sw.js` (cache-first for hashed assets, network-first navigations, network-only `/api`); registered only in production.
- **Backups UI** — `BackupManager` modal (Sidebar → Backups): list/backup-now/restore/download via `GET/POST /api/backups`, `POST /api/backups/restore` (restore reads the backup read-only and re-inserts live, no restart), `GET /api/backups/:file` streams the file.
- **Error boundary** — `ErrorBoundary.jsx` wraps the app root and every tab; uncaught errors/rejections surface a toast via the `app-error` event.
- **`:` ex-command line** — Neovim-style command mode sharing the SAME `CommandPalette` element (dual-mode: jump vs `:` commands). Enter via `Alt+;` (or type `:` as the first char in the palette). Engine in `frontend/src/cmd.js` (pure, registry + resolver + completer — commands are `:dashboard :notes :board :calendar :graph :review :cards :ask :daily :preview :changelog :open/:e :new note|task|event :search :tag :view <saved-view> :save/:w :close/:q :tabnext :tabprev :tabnew :focus :backup :backups :sync push|pull :vault export|import :anki :export :trash :settings :categories :templates :help`). Completion: command names, entity titles (`:e`), kinds (`:new`), saved views (`:view`), tags (`:tag` — from `collectTags`, with note counts), content-matching notes (`:search` via `rankSearch`: title hits rank first, then body-containment), choices (`:sync`/`:vault`). Entity suggestions are **relevance-ranked** (`rankEntities` in cmd.js: prefix > word-boundary > substring, ties by recency) and the highlighted match shows in a **live preview pane** (icon, type badge, tags, content excerpt; for tags it lists the notes using them, for search hits the matching note). Tab completes, Up/Down recall history (localStorage `ss-ex-history`), unknown commands toast `E492`. `:view`/`:tag` hand off to Notes via `ss-apply-view`/`ss-filter-tag` events; `:w` dispatches `ss:save-now` → `TipTapEditor.saveNow()` (serializes the live doc — the editor otherwise debounces capture 1.5s). The palette input resets synchronously on open (render-phase state, avoids a typing-vs-`: ` race).
- **Tag navigation in the command palette** — Normal `Alt+K` jump mode searches collected entity tags alongside pages, notes, tasks, and folders. Selecting a tag (including `#tag` searches) opens Notes filtered through the existing `ss-filter-tag` event and shows the tag's note count.
- **Clear code block boundaries** — `TipTapEditor` code blocks use a visible four-sided border, padded code surface, and horizontal overflow handling in both themes and on mobile; inline code remains unchanged.
- **Code block language control** — The language selector is hidden from the global editor toolbar and appears persistently in a header above every code block, alongside block-specific Copy and Download actions.
- **Code block header cleanup** — The header uses a minimal language selector on the left and action buttons on the right, matching the code surface boundary without an extra `Lang:` label.
- **Lightweight picker summaries (Dec 26)** — `GET /api/entities/picker` returns live, non-daily entities as `{id, type, title, status, icon, tags, updated_at, excerpt}` (`excerpt` = first 160 chars of `search_text`, computed server-side; no `content`/`search_text`/`props`). The command palette (jump plus `:e` miss refetch), EntityDetail's Links popover, and TipTapEditor's `@`/`[[`/`/entity`/`/page` picker all call `api.getPickerEntities()`; `cmd.js entityText` and the palette's `entityExcerpt` read the summary `excerpt` (falling back to content parsing for legacy payloads), so palette `:search` matches titles plus the first 160 chars of body text (Notes full-text search is unchanged). Palette tag collection, lowercased title lookup, and folder-first ordering are memoized per fetched list.
- **Cleaner entity toolbar (Sep 2)** — `EntityDetail` top bar collapsed to `Back badge date` + `Links More⋯ Star Delete` (overflow holds History / Icon & Cover / Duplicate / Save as template); options row keeps category + tags pinned while due date/time/recurrence lives behind a `Due ▾` pill popover (notes without a due stay clean) — its date/time inputs save optimistically so they keep up with typing, the HH/MM number boxes are one native time picker, and a time typed before any date parks locally until a date is picked. `TipTapEditor` toolbar is grouped (`Highlight Callout Toggle Table Image | Tasks | Raw Link`) with muted labels.
- **Code splitting** — views (Workspace/Notes/Board/Calendar/Preview/EntityDetail) are `React.lazy`; `QuickNote.jsx` is a tiny always-loaded launcher (button + open state, no TipTap) whose editor panel `QuickNotePanel.jsx` is `React.lazy`-loaded on first open, so the editor chunk is not fetched until an entity/Daily editor or QuickNote actually opens; `manualChunks` split `react`/`editor`/`lucide` (build is chunk-warning-free).
- **Trimmed syntax highlighting + no-op raw toggle (Dec 26)** — `TipTapEditor.jsx` registers only the lowlight grammars `LANGUAGES` exposes (`javascript`, `typescript`, `python`, `css`, `xml` incl. its `html` alias, `json`, `bash`, `sql`, `markdown`) plus `plaintext`, instead of `common`'s 37 languages (editor chunk ~104 KB raw / ~30 KB gzip smaller). Toggling `Alt+P` into raw source and back with no edits no longer schedules a save (`rawOriginalRef` compares the draft on exit); raw edits still save via the normal debounced path. Regression coverage: `e2e/10wh-perf.spec.js`.

- **10WH Win Hunt — 29 performance/reliability PRs integrated (Dec 27, 2026)** — all 29 fork PRs are merged into `10wh/base` with their wins preserved together:
  - **Entity/list projections + write path (#3, #5, #7, #17, #22)** — `GET /api/entities` defaults to summary rows (`excerpt`/`first_image` cached, no `content`/`search_text`; `include=content`/`full=1` or `SYNCEDSPACE_LIST_FULL=1` opt back into full rows; `limit`/`offset`/`count=1` with `X-Total-Count` for inline database blocks); `PUT /api/entities/:id` returns compact `{id, updated_at}` with `?full=1`/`?include=content`/Prefer compatibility opt-ins; detail links/backlinks/children/versions are projected (`versions` metadata + `size`, restorable server-side); `GET /api/entities/picker` serves lightweight picker summaries used by command palette, EntityDetail link picker (capped at 50 rendered rows with a count line), TipTapEditor mention/embed pickers (once-per-open cache) and tag suggestions.
  - **Scoped entity-change bus + hidden-tab refresh (#14, #20, #23)** — `frontend/src/events.js` classifies details (`classifyEntityChange`: `patch`, `links`, `reorder`, `columns`, `timelineOnly`, `contentOnly`, `plain`) and exposes `dispatchEntityUpdate`/`applyEntityPatch`. `hooks/useEntityChange.js` patches mounted entity lists locally, queues events for hidden tabs and replays (or coalesces to one refresh) on activation, with race guards (`changeVersionRef`/epochs). Content-only autosaves carry `{contentOnly, updatedAt, content, cardsChanged}`; Notes/Workspace patch previews/order via `hooks/useContentPatches.js` and `blockCache.js` for shared DatabaseView/EmbeddedPage queries; Review refreshes immediately only when `cardsChanged`; Sidebar/Calendar/Agenda/Kanban/TimelinePanel patch metadata locally without whole-list refetches. Compact PUT responses are merged with local rows before broadcast so upserts and recurrence fallbacks stay complete.
  - **Transport & bundles (#6, #10, #12, #15, #18, #25, #28)** — zero-dependency streaming `backend/compress.js` (br/gzip, 1KB threshold, skip no-transform/images); `QuickNotePanel.jsx` lazy-loaded; Graph view canvas/worker layout for 400+ nodes; compositor-only countdown animations + reduced motion; Sidebar tree memoized + 80-root cap/pin/`content-visibility`; Notes render memoization (`deriveNote` WeakMap cache, debounced search, `reconcileById`) + 300-card chunked window virtualization; Kanban `TaskCard`/`KanbanCardList` memoization + 50-card per-column chunks/Show more/Show all with large-column confirmations and full-list reorder.
  - **Backups, export, vault, integrity (#4, #26, #27, #29)** — startup async backup worker with fallback + coalesced concurrent `POST /api/backups`; uploads integrity scan; vault export speedups; export worker thread with single-flight build, ETag, exact `Content-Length` (`Cache-Control: no-transform`) and `search_text`-free rows.
  - **Editor/offline/UX (#8, #9, #11, #13, #19, #21, #24)** — reminders endpoint polling; shared `/api/tags` cache; route→tab handoff mounts pages once; Notes search/preview render path; offline request timeouts/coalescing/backoff (10s→60s) and `baseUpdatedAt` draft replay with self-conflict filtering; server-side `?due=1` filter; link picker cap 50.
  - **Tests** — regression specs preserved under `e2e/10wh-*.spec.js` (including branch perf specs extracted to `10wh-indexes-daily`, `10wh-entity-projections`, `10wh-backup-startup`, `10wh-list-projection`, `10wh-compression`).

## Structure

```
syncedspace/
├── backend/
│   ├── server.js            # Express entrypoint, CORS, route mount
│   ├── db/database.js       # SQLite schema (user_version pragma migration, v18 indexes)
│   ├── ai.js                # OpenAI-compatible client + ai-config.json load/save
│   ├── study.js             # 2357 study method: pure session-date math + model teaching block
│   ├── backup.js            # Self-contained snapshots (VACUUM INTO + upload blobs), prune
│   ├── backup-worker.js     # Worker-thread async snapshot with sync fallback
│   ├── compress.js          # Zero-dependency streaming br/gzip middleware
│   ├── export-payload.js    # Pure backup payload builder (explicit entity columns, no search_text)
│   ├── export-worker.js     # Worker thread: read-only SQLite → payload → transferred JSON buffer + ETag
│   ├── uploads-store.js     # Upload dir helpers: scan refs, read/write/clear, safe-name check
│   └── routes/
│       ├── entities.js      # CRUD + links + soft-delete + backlinks + versions + recurrence + nesting + picker summaries
│       ├── categories.js    # CRUD
│       ├── columns.js       # Kanban columns CRUD
│       ├── backups.js       # Backup list / backup-now / restore (+ uploads) / download
│       ├── uploads.js       # Base64 image upload → backend/uploads, served at /uploads
│       ├── sync.js          # GitHub Gist push/pull (config in ../sync-config.json)
│       ├── settings.js      # GET/PUT /api/settings (key/value)
│       ├── templates.js     # Template CRUD
│       ├── vault.js         # Markdown folder export/import
│       ├── daily.js         # Daily notes find-or-create + streak
│       ├── graph.js         # Graph nodes/edges for GraphView (?tag= filter; projected to id/title/type/status/tags)
│       ├── cards.js         # Flashcards: sync / due / stats / SM-2 review
│       ├── views.js         # Saved smart views CRUD (JSON query blobs)
│       ├── focus.js         # Focus sessions: start/stop/sessions/stats
│       ├── insights.js      # GET /api/insights productivity aggregates
│       ├── ai.js            # AI config/status + flashcards + ask (OpenAI-compatible)
│       └── export.js        # Backup/restore (worker-built JSON, incl. uploads, no search_text) + /markdown/:id
├── frontend/
│   ├── src/
│   │   ├── main.jsx         # React entrypoint
│   │   ├── App.jsx          # Router, tab layout, keybinds wiring
│   │   ├── color.js         # HSL hue system: palette, hueOf, catColor/entityDotColor
│   │   ├── holidays.js      # Yearly countdown date math (pure: July 4 + Thanksgiving, rolls yearly)
│   │   ├── ErrorBoundary.jsx # Crash boundary for app root + tabs (Reload / Download data)
│   │   ├── index.css        # Full design system, all component styles
│   │   ├── api.js           # Fetch wrappers for all endpoints
│   │   ├── cmd.js           # Ex-command registry + resolver + completer (pure)
│   │   ├── events.js        # Custom event helpers (entity-changed; optional { entityId, source, origin, timelineOnly } detail)
│   │   ├── contexts/TabContext.jsx  # Tab state (useReducer + localStorage)
│   │   ├── hooks/useKeybinds.js     # Global keyboard shortcuts
│   │   ├── hooks/useEntityChange.js # Scoped entity-change subscription (hidden-tab queue)
│   │   ├── hooks/useContentPatches.js # Local content-only summary patches for Notes/Dashboard
│   │   ├── hooks/useEntityRefresh.js # Legacy scoped refresh helper
│   │   ├── blockCache.js            # Shared DatabaseView/EmbeddedPage request caches
│   │   ├── components/
│   │   │   ├── Sidebar.jsx           # Nav + memoized capped Pages tree (Show all) + categories + shortcuts + export/import/trash/backups
│   │   │   ├── TabBar.jsx            # Tab strip with scroll
│   │   │   ├── KeybindHelp.jsx       # Shortcut reference overlay
│   │   │   ├── FocusTimer.jsx        # Floating pomodoro pill (start/stop logs focus_sessions)
│   │   │   ├── KeybindHelp.jsx       # Shortcut reference overlay
│   │   │   ├── TipTapEditor.jsx      # Rich text with slash menu, bounded code blocks/language control, entity chip toolbar, once-per-open mention/link/embed picker cache
│   │   │   ├── PropertyEditor.jsx    # Custom property rows (checkbox/date/number/text) on an entity
│   │   │   ├── KanbanBoard.jsx       # Dynamic columns, inline task mgmt, 50-card chunked columns + memoized cards
│   │   │   ├── CalendarView.jsx      # Month stream + day/week clock grids (view switch, due items)
│   │   │   ├── CalendarTimeGrid.jsx  # Day/week 24h clock columns (now-thread, event blocks)
│   │   │   ├── AgendaView.jsx        # Standalone agenda: due items grouped by day (overdue + 14-day window)
│   │   │   ├── CountdownPicker.jsx   # Add-countdown modal: search entity, pick/set date prop
│   │   │   ├── QuickNote.jsx         # Floating launcher button (light; lazy-loads panel on first open)
│   │   │   ├── QuickNotePanel.jsx    # Lazy QuickNote TipTap editor panel (inbox category, Alt+Enter save)
│   │   │   ├── CommandPalette.jsx    # Ctrl+K fuzzy jump (pages + entities + tags)
│   │   │   ├── BackupManager.jsx     # Backup list / backup-now / restore / download
│   │   │   ├── SyncManager.jsx       # GitHub Gist push/pull UI
│   │   │   ├── DatabaseView.jsx      # Inline database block node view
│   │   │   ├── TocView.jsx           # Table-of-contents node view
│   │   │   ├── EmbeddedPageView.jsx  # /page embedded-note block node view
│   │   │   ├── TagEditor.jsx         # Tag add/remove chips on an entity
│   │   │   ├── CategoryManager.jsx   # Category CRUD modal (Sidebar)
│   │   │   ├── TimelinePanel.jsx     # Daily-page day-planner rail (checkable plan items; timeline-only local updates)
│   │   │   ├── Settings.jsx          # Settings modal (font size, defaults, AI, vault)
│   │   │   ├── AiFlashcards.jsx      # AI-generated flashcards preview → cards/sync
│   │   │   ├── DailyPrep.jsx         # Daily Prep card: AI recap/review/schedule + add-to-timeline
│   │   │   ├── Onboarding.jsx        # First-run welcome (empty workspace only)
│   │   │   ├── TemplatesManager.jsx  # Template gallery + "use"
│   │   │   ├── Skeleton.jsx          # Shimmer loading placeholder
│   │   │   └── Trash.jsx             # Soft-delete browser with restore/purge
│   │   └── views/
│   │       ├── EntityDetail.jsx      # Immersive view/edit + history + backlinks + recurrence
│   │       ├── Workspace.jsx         # Dashboard + due/overdue reminders + feed + Course Hub
│   │       ├── Notes.jsx             # Grid + Table view with search + category/tag filters
│   │       ├── DailyNote.jsx         # Today's note: prev/next nav, streak, tasks due
│   │       ├── GraphView.jsx         # Force-directed link graph (tag filter, orphans)
│   │       ├── Review.jsx            # SRS review queue (flip + grade due cards)
│   │       └── PreviewGallery.jsx    # Static theme previews
│   ├── .prettierrc          # useTabs: true, tabWidth: 4
│   └── package.json
├── bench-10wh/              # Reproducible before/after scripts + results for the due filter
├── e2e/
│   └── 10wh-due-filter.spec.js  # ?due=1 API + Calendar/Agenda/Daily UI regression
├── .editorconfig            # tab indent, 4-width
└── AGENTS.md
```

## Features (v4)

- **Bidirectional linking** — Outgoing links + backlinks ("Linked from") in EntityDetail; click to navigate
- **Command palette** — `Ctrl+K` (or `Cmd+K`) opens fuzzy-search over pages & entities; arrow/Enter to open
- **Soft delete / Trash** — `DELETE` moves to trash (`deleted_at`), `POST /restore` recovers, `DELETE /permanent` purges; Trash modal in Sidebar (capped at 85vh with an internal scroll, like all overlay modals, so dozens of rows stay reachable)
- **Full-text search** — `GET /entities?q=term` searches title + content (SQLite LIKE)
- **Version history** — Automatic snapshots on content/title change; `GET /:id/versions` lists, `POST /:id/restore-version` reverts
- **Recurring tasks/events** — `recurrence` field (daily/weekly/monthly/yearly); completing an occurrence auto-creates next with advanced due_date
- **Server-side due filter** — `GET /api/entities?due=1` (also `due=true`) adds `e.due_date IS NOT NULL` server-side to both the regular listing and the FTS search branch, composable with `type`, `tag`, `q`, `includeDaily`, and `trashed`; any other `due` value is ignored and the response shape/ordering/limit are unchanged. `CalendarView`, `AgendaView`, and `TimelinePanel` (Daily calendar pull) fetch `api.getEntities({ due: 1 })` and keep their client-side date/deleted/daily filters, so due-oriented views stop downloading non-due notes/tasks/events/dailies (Sidebar keeps the full list and passes it to `MiniCalendar` as an `entities` prop, so the sidebar mini month makes no own fetch; onboarding's emptiness probe asks for `limit=1`). Regression: `e2e/10wh-due-filter.spec.js`; before/after benchmarks in `bench-10wh/`.
- **Due/overdue reminders** — Workspace dashboard shows overdue, due today, and upcoming (7d) tasks/events
- **Calendar** — Full-bleed grid-only monthly view (`/calendar`, no card chrome; negative margins pull it to the content edges): month nav (month/year selects, ←/→), due-dated items in day cells, selected-day footer; infinite week-stream window slides ±4 weeks per sentinel crossing (window sized from the scroller height via ResizeObserver, fixed 120px sentinel margins, per-direction sentinel re-arming, prune/prepend compensation from recorded row heights — no lurches, no bounce-back, no deadlocks; regression: `e2e/calendar-scroll.spec.js`); Apple-style focused month (`titleMonth` = month at the top edge): days outside it get `other-month` dimming, and the header month/year selects follow it as you scroll; first load opens on the current week, focus read ~30% down the viewport, month stepping relative to the focused month; desk-diary styling: oversized sticky masthead (landings offset below it), display numerals in-month / small mono out-of-month, weekend wash, flat header; sidebar mini month (`MiniCalendar.jsx`) replaces Categories on `/calendar` for quick week jumps (click a day → `ss-calendar-jump` → stream re-windows + selects; due dots, synced selection). **Day/Week views (Sep 6)**: a Day/Week/Month segmented control swaps the stream for `CalendarTimeGrid.jsx` — Apple-style clock columns (54px mono 24h ruler, hairline hours, coral now-thread), due-dated entities as one-hour blocks with a category-colored rail (lane-packed so overlaps never cover each other; date-only dues are all-day chips in the day header). Grid lands at 07:00 or an hour before the earliest item; the oversized sticky masthead is **day-view only** (week view drops it — the grid's day header already shows the dates; day view also drops the footer date line, since it tracks selection rather than the visible day, and hides the single-column date header (it only renders as a home for all-day chips, collapsing entirely when there are none), leaving the masthead as the single date display); ‹ Today › and ←/→ step by the active mode; mode persists (`ss-cal-view`); mini-month jumps + selection sync work in all modes, and month view re-lands on the selected date's week when returning. **Drag-to-create (Sep 6)**: press-drag on a column sketches a dashed ghost snapped to 15 min (plain click quick-creates a 1h block), release opens an inline name box (↵ save / esc cancel / blur save) that creates an event with `due_date` start + `end` HH:mm prop; blocks render true-height from the `end` prop and lane packing respects real ends; blocks under 45 min show time + title on one inline row (taller blocks keep the stacked time-range layout). **Click-to-select / dblclick-to-open (Sep 6)**: single-clicking a clock-grid block (timed or all-day chip) selects it (ring + tint in its own color, no navigation); double-click opens the entity tab; clicking empty column space drops the selection. **⌫ delete (Sep 6)**: with a block selected, Backspace/Delete arms the delete (block flushes `--danger`, hint toast); a second ⌫ within 5s confirms — soft-delete to Trash with an Undo toast; key-repeat is ignored and inputs never arm. **Agenda** — standalone page (`/agenda`, `Alt+A`, `:agenda`, `AgendaView.jsx`): all due-dated entities grouped by day — Overdue block (red-tinted) when the window starts today, then a rolling 14-day window with ←/→ week stepping and a Today reset; per-day counts, Today pill, "Nothing due" empty states; items open on click.
- **Export/Import** — `GET /api/export` downloads full JSON backup (with embedded uploads; built in the export worker off the main thread, derived `search_text` omitted); `POST /api/export` restores (auto-backups first, then wipes DB + uploads and recomputes `search_text`/FTS)
- **Fast JSON export (Dec 26)** — `GET /api/export` and `POST /api/sync/push` share `buildBackupPayloadString()`/`buildBackupExport()` in `routes/export.js`, which spawn `backend/export-worker.js` (`worker_threads`) with its own read-only better-sqlite3 connection. The worker runs the pure builder `backend/export-payload.js` (a single read transaction over all tables + base64 uploads, explicit `ENTITY_EXPORT_COLUMNS` excluding derived `search_text`), `JSON.stringify`s it, computes the weak ETag Express would have emitted, and transfers the UTF-8 bytes back as a zero-copy ArrayBuffer-backed Buffer. The main thread only sets headers + `res.send(buffer)`. Concurrent exports are single-flight-coalesced onto one worker build; the worker is per-request so its memory is released afterwards. Import paths (`performImport`, `.db` backup restore) already recompute `search_text` via `extractSearchText(content)`, so round-trips are byte-identical and FTS stays intact. Synchronous `buildBackupPayload()` remains exported for internal callers. Measured (23,900-entity fixture): payload 178.9 MB → 114.1 MB (36% smaller), `/api/health` stall during export 862 ms → 6 ms max (median 857 → 4 ms), 3 concurrent exports 2.85 s → 0.83 s. Large 6,350-entity payload drops under the 50 MB JSON limit (65.8 → 43.7 MB) so `POST /api/export` accepts it again; a missing sync token now returns 400 before spawning the worker.
- **Entity chip toolbar button** — `↗` in TipTapEditor toolbar opens entity linker at cursor
- **Migration v4** — Adds `deleted_at`, `recurrence` to entities; creates `entity_versions` table
- **Migration v5** — Adds `tags` (JSON-array string) to entities
- **Migration v6** — Adds `entity_props` (key/value custom properties per entity)
- **Migration v7** — Adds `parent_id` to entities (nested pages)
- **Migration v8** — Adds `favorited` (INTEGER 0/1) to entities (sidebar favorites)
- **Migration v9** — Adds `icon` + `cover` to entities (page icons & covers)
- **Migration v10** — Adds `search_text` + `entities_fts` (FTS5 + triggers), `settings` table, `templates` table (seeded with built-ins)
- **Migration v11** — Adds `remind_at` to entities
- **Migration v12** — Adds `cards` (flashcards: entity_id, front, back, due, interval, ease, reps) + `reviews` tables (FK cascade); carried by export/import and backup-restore
- **Migration v13** — Adds `saved_views` (named query lenses) + `focus_sessions` (pomodoro log); carried by export/import and backup-restore
- **Migration v14** — Adds `daily_timeline` (time-stamped entries per entity, `ON DELETE CASCADE`); isolated from `entity_props`/`updated_at` so timeline writes never 409 the editor; carried by export/import and backup-restore
- **Migration v15** — Adds `done` (INTEGER 0/1) to `daily_timeline` — plan items are checkable; stays struck in place
- **Migration v16** — Adds `position` (REAL) + `kind` (TEXT) to `daily_timeline` with a backfill from `t`; carried by export/import and backup-restore
- **Migration v17** — Adds `color` (TEXT) to entities — per-entity calendar color as a native `hsl(H S L)` string; whitelisted on PUT, carried by duplicate, recurrence clones and export/import
- **Migration v18** — Adds nine performance indexes: `idx_entities_parent` on `entities(parent_id)`, partial `idx_entities_note_title` on `entities(title) WHERE type='note' AND deleted_at IS NULL`, `idx_entity_links_target` on `entity_links(target_id, source_id)`, `idx_entity_versions_entity` on `entity_versions(entity_id, created_at)`, `idx_daily_timeline_entity` on `daily_timeline(entity_id, position, created_at)`, `idx_cards_entity` on `cards(entity_id)`, `idx_reviews_reviewed_at` on `reviews(julianday(reviewed_at), grade)` (covering expression index so both 30-day review counts are index-only), partial `idx_entities_completed_updated` on `entities(julianday(updated_at)) WHERE completed = 1 AND deleted_at IS NULL`, and partial `idx_entities_note_created` on `entities(julianday(created_at)) WHERE type='note' AND deleted_at IS NULL` (exact `julianday()` comparisons stay index-backed). The `CREATE INDEX IF NOT EXISTS` block runs unconditionally on startup (so a DB already at `user_version` > 18 still gets every index) and `user_version` is only bumped to 18 when lower; existing v17 DBs upgrade once in place, fresh DBs create them during init

## New API Endpoints

```
GET    /api/entities?q=term              # Full-text search (title + content + tags); palette derives tag choices from this list
GET    /api/entities/picker              # Lightweight picker summaries: {id,type,title,status,icon,tags,updated_at,excerpt}; live, non-daily, no content/props
GET  /api/entities?tag=foo             # Filter by tag
GET  /api/entities?due=1&type=task     # Due-only listing (due=1|true → e.due_date IS NOT NULL, list + FTS branches; other due values ignored; composable with type/tag/q/includeDaily)
GET    /api/tags                         # Sorted unique live tags across non-trashed entities
GET    /api/reminders                    # Due/overdue entities for native reminder polling
GET    /api/entities?limit=&offset=&count=1   # Paginated summary listing; count=1 adds X-Total-Count
GET    /api/entities?include=content&full=1   # Opt back into full rows (legacy SYNCEDSPACE_LIST_FULL=1)
PUT    /api/entities/:id?full=1|include=content|Prefer: return=representation  # Full entity response (default compact {id, updated_at})
GET  /api/entities?trashed=1           # List trashed entities
PUT   /api/entities/:id                # Accepts `props` (replaces entity_props) + `parent_id` (cycle-guarded) + `color` (hsl string)
DELETE /api/entities/:id               # Soft delete (sets deleted_at, trashes subtree)
POST   /api/entities/:id/restore       # Restore from trash (+ ancestors)
DELETE /api/entities/:id/permanent     # Permanent delete
GET    /api/entities/:id/versions      # List version snapshots
POST   /api/entities/:id/restore-version  { versionId }  # Revert to version
GET    /api/entities/:id/children      # Direct non-trashed children
GET    /api/entities/:id/timeline      # Daily-note timeline entries (ordered by t)
POST   /api/entities/:id/timeline      # { t?, text, done? } → entry (t defaults to now HH:MM)
PUT    /api/entities/:id/timeline/:entryId  # { done? t? text? } toggle/update a plan item
DELETE /api/entities/:id/timeline/:entryId  # Remove an entry
GET    /api/export                     # Full JSON backup (incl. uploads; worker-built, search_text omitted, weak ETag)
POST   /api/export                     # Import JSON (auto-backups, then wipes DB + uploads; recomputes search_text/FTS)
POST   /api/uploads                    # { name, data(base64) } → { url: "/uploads/<file>" }
GET    /api/uploads/check              # { missing: [names] } — integrity check
GET    /api/sync/config                # { configured, hasGist, gistId }
POST   /api/sync/config                # { token, gistId } (saved to backend/sync-config.json)
POST   /api/sync/push                  # Export via worker → create/update a private GitHub Gist (400 if no token)
POST   /api/sync/pull                  # Fetch gist → import (wipes + restores)
GET    /api/settings                  # All settings as an object
PUT    /api/settings                  # Upsert settings keys
GET    /api/templates                 # List templates
POST   /api/templates                 # Create a template
DELETE /api/templates/:id             # Delete a template
POST   /api/entities/:id/duplicate    # Clone an entity (content + props + icon/cover)
GET    /api/export/markdown/:id       # Single entity as Markdown (frontmatter + body)
GET    /api/vault/config              # { path }
POST   /api/vault/config              # { path }
POST   /api/vault/export              # Write all notes to .md files
POST   /api/vault/import              # Read .md files → create/update notes
GET    /api/daily/days               # Non-empty YYYY-MM-DD notes (timeline presence via SQL EXISTS, no N+1)
GET    /api/daily/:date               # Find-or-create the YYYY-MM-DD note ("today" works); ?create=0 returns a virtual stub when missing
GET    /api/daily/streak/current      # { streak } consecutive daily notes
GET    /api/graph?tag=                # { nodes, edges } for GraphView (node fields: id, title, type, status, tags)
POST   /api/cards/sync                # { entity_id, cards[{front,back}] } replace cards (SM-2 preserved)
GET    /api/cards/due?tag=&all=         # Due flashcards (?all=1 browses every card); joins entity title/tags
GET    /api/cards/stats               # { due, total, reviewsToday }
POST   /api/cards/:id/review          # { grade 0–3 } SM-2 schedule
GET    /api/cards/export              # All cards as Anki-importable TSV (.txt download)
GET    /api/views                     # Saved smart views (query parsed to object)
POST   /api/views                     # { name, query } create a saved view
PUT    /api/views/:id                 # { name?, query?, pinned? }
DELETE /api/views/:id
POST   /api/focus/start               # { entity_id? } → open focus session
POST   /api/focus/:id/stop            # { seconds? } override or computed elapsed
GET    /api/focus/sessions?days=30    # Recent sessions
GET    /api/focus/stats               # { todayMinutes, weekMinutes, sessionsToday }
GET    /api/insights                  # Productivity aggregates (focus/tasks/reviews/notes); exact julianday() ranges backed by expression indexes
GET    /api/ai/config                 # { baseUrl, model, configured } — never returns the key
POST   /api/ai/config                 # { baseUrl?, apiKey?, model? } (persisted server-side)
GET    /api/ai/status                 # { configured }
POST   /api/ai/flashcards             # { entity_id, count? } → { cards:[{front,back}] }
POST   /api/ai/ask                    # { question } → { answer, sources:[{id,title,type}] }
POST   /api/ai/prep                   # { date? } → { date, prep:{recap,review,schedule,suggestion}, counts } (read-only; client writes the suggestion to the timeline)
POST   /api/ai/study-plan             # { entity_id } → { title, exam_date, sessions:[{n,date,past}] } from its Exam prop (deterministic, no model call)
```

## New Keyboard Shortcuts

- `Ctrl+K` / `Cmd+K` — Open command palette (jump to pages/entities/folders/tags; `#tag` filters tag results)
- `Alt+;` — Command line (`:notes`, `:q`, `:w`, `:e …`) — type `:` inside the palette to enter it there too
- `Alt+T` — New dashboard tab
- `Alt+W` — Close current tab
- `Alt+1–9` — Switch to tab
- `Alt+D/N/B/C` — Dashboard / Notes / Tasks / Calendar
- `Alt+A` — Agenda
- `Alt+Y` — Flashcards in Browse mode
- `Alt+J/G/R` — Daily note / Graph / Review
- `Alt+F` — Toggle focus timer
- `Alt+Shift+←/→` — Prev/Next tab
- `Alt+[ / ]` — Entity history back/forward
- `?` / `Alt+/` — Full shortcut reference
- `Escape` — Close modals/help
- `Alt+P` — Toggle raw/rich editor view
- `←`/`→` — Calendar prev/next period (day/week/month by active view)

## Quirks & conventions

- **No TypeScript** — plain JSX throughout
- **CSS** — plain CSS with custom properties in `index.css`; Tailwind is now allowed if it helps make the UI better (user-approved) — install/use as needed, but keep existing design tokens
- **No state library** — custom event (`entity-changed`) for cross-component refresh; optional `detail` scopes listeners (`frontend/src/events.js` (`{ entityId, source, origin, timelineOnly }` — timeline plan-row writes are `timelineOnly` and entity-list views ignore them; missing/unknown detail stays a full refresh; see the timeline-only bullet under Prod features)
- **React.StrictMode disabled** — @tiptap/react useEditor conflicts with double-mount
- **Keybinds use `Ctrl`** (not `Cmd`) to avoid browser interception
- **Tab types**: `page` tabs (Dashboard/Notes/Tasks/Calendar) — one slot reused on sidebar nav; `entity` tabs — new on shift+click, reuses active on normal click (like browser tabs)
- **Inactive tabs kept mounted** with `display:none` to preserve editor state
- **Slash menu** uses ref-based open state + capture-phase DOM listener for arrow/Tab/Enter
- **Debounced save** — 1.5s after last keystroke, saves on unmount; request timeout 20s (`DEFAULT_TIMEOUT_MS` in `api.js`; heavy full-DB reads/maintenance/uploads 120s, AI 100s), editor retry backoff 4→8→16→30s, health poll backoff 5→15→30→60s
- **Deferred editor init** — initial `setContent` runs in a zero-delay task past the commit phase, so mounting React node views never trips React's dev-only flushSync warning (regression: `e2e/editor-warnings.spec.js`)
- **Tab state persisted** to localStorage via useReducer
- **Indentation** — tabs, 4-width (Prettier + .editorconfig)
- **Backend SQLite** auto-creates workspace.db with user_version schema check
- **Entity default content** — `{"type":"doc","content":[]}` (valid TipTap empty doc)
- **Chip** — linked entry pill in `TipTapEditor.jsx:357` / `index.css:961` (`.ProseMirror a[href^="/entity/"]` + `↗`), keyword for this context

DISTILLED_AESTHETICS_PROMPT = """
<frontend_aesthetics>
You tend to converge toward generic, "on distribution" outputs. In frontend design, this creates what users call the "AI slop" aesthetic. Avoid this: make creative, distinctive frontends that surprise and delight. Focus on:

Typography: Choose fonts that are beautiful, unique, and interesting. Avoid generic fonts like Arial and Inter; opt instead for distinctive choices that elevate the frontend's aesthetics.

Color & Theme: Commit to a cohesive aesthetic. Use CSS variables for consistency. Dominant colors with sharp accents outperform timid, evenly-distributed palettes. Draw from IDE themes and cultural aesthetics for inspiration.

Motion: Use animations for effects and micro-interactions. Prioritize CSS-only solutions for HTML. Use Motion library for React when available. Focus on high-impact moments: one well-orchestrated page load with staggered reveals (animation-delay) creates more delight than scattered micro-interactions.

Backgrounds: Create atmosphere and depth rather than defaulting to solid colors. Layer CSS gradients, use geometric patterns, or add contextual effects that match the overall aesthetic.

Avoid generic AI-generated aesthetics:

- Overused font families (Inter, Roboto, Arial, system fonts)
- Clichéd color schemes (particularly purple gradients on white backgrounds)
- Predictable layouts and component patterns
- Cookie-cutter design that lacks context-specific character

Interpret creatively and make unexpected choices that feel genuinely designed for the context. Vary between light and dark themes, different fonts, different aesthetics. You still tend to converge on common choices (Space Grotesk, for example) across generations. Avoid this: it is critical that you think outside the box!
</frontend_aesthetics>
"""
