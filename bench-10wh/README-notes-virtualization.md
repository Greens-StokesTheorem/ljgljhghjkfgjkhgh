# 10WH notes-virtualization benchmark

Reproducible before/after benchmark for incremental (chunked + sentinel) Notes
rendering. Baseline = `10wh/notes-render` (`b0e89ea`); after = this branch
(`10wh/notes-virtualization`, stacked on notes-render).

## Setup

```sh
WH=/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh
WT=$WH/worktrees/notes-virtualization
# baseline env (checkout b0e89ea in a scratch copy, or build before applying the fix):
$WH/tools/new-env-from-tree.sh notevirt-before-large <baseline-tree> large
$WH/tools/new-env-from-tree.sh notevirt-before-huge  <baseline-tree> huge
# after env (current worktree, `cd frontend && npx vite build` first):
$WH/tools/new-env-from-tree.sh notevirt-after-large "$WT" large
$WH/tools/new-env-from-tree.sh notevirt-after-huge  "$WT" huge

cd $WH/envs/notevirt-<label>/backend && PORT=3987 node server.js   # one at a time
```

Datasets: `large` = 4,000 notes (365 daily + 280 inside folders → **3,355**
displayed root cards); `huge` = 15,000 notes (730 daily + 1,180 inside folders
→ **13,090** displayed root cards; 23,900 entities total).

## Run

```sh
node bench-10wh/notes-virtualization.mjs --port 3987 --label before-large --cpu 1 \
     --out bench-10wh/results/notes-virtualization.jsonl
node bench-10wh/notes-virtualization.mjs --port 3987 --label after-huge --cpu 4 \
     --out bench-10wh/results/notes-virtualization.jsonl
# optional bad condition: throttle network after load (150 ms RTT, 200/100 kbps)
node bench-10wh/notes-virtualization.mjs --port 3987 --label combo-huge-slow --cpu 1 \
     --slow-after-load --out bench-10wh/results/notes-virtualization.jsonl
```

The page is a real production build served by Express. The script records:
`/notes` load (time to first card = `listReadyMs`, wall, DOM nodes total /
`.main-content` / notes container, rendered cards vs `.notes-count` total, JS
heap after forced GC, network bytes, long tasks), search typing 9 chars
(`lattice s`) per-keystroke JS/paint + long tasks, search clear, sort toggle,
scroll sentinel (`cardsBefore/After`, `loadMs`), favorite star toggle
(`uiMs`, click→class toggle, post-response render = star toggle minus
`Response.json()` completion, long tasks, API bytes), and List / Gallery /
Grid switches. Only write: favorite toggle, toggled back to its initial state.

## Results (medians / single run, raw in `results/notes-virtualization.jsonl`)

| Condition | Metric | Before (#13) | After | Factor |
|---|---|---|---|---|
| large 1× load | rendered cards / notes DOM | 3,355 / 60,651 | 80 / 1,450 | 42× / 42× |
| large 1× load | total DOM / main DOM / heap | 99,812 / 60,852 / 140.2 MB | 40,614 / 1,654 / 137.5 MB | 2.5× / 37× |
| large 1× search 9 chars | JS avg / max | 29.6 / 45.5 ms | 8.7 / 35 ms | 3.4× |
| large 1× clear / sort | long tasks total | 161 / 67 ms | 0 / 0 ms | ∞ |
| large 1× favorite | post-response render | 146–161 ms | 47–60 ms | ~3× |
| large 1× list / gallery | long tasks total | 257 / 148 ms | 0 / 0 ms | ∞ |
| large 4× search 9 chars | JS avg | 77.2 ms | 9.5 ms | 8.1× |
| large 4× clear / sort / list | long tasks total | 838 / 456 / 1,126 ms | 0 / 0 / 52 ms | 16–∞ |
| large 4× favorite | post-response render | 736 / 600 ms | 59 / 198 ms | 3–12× |
| huge 1× load | list-ready / total DOM / notes DOM | 14.04 s / 391,159 / 237,409 | 6.70 s / 155,224 / 1,471 | 2.1× / 2.5× / 161× |
| huge 1× load | rendered cards / main DOM / heap | 13,090 / 237,610 / 432.7 MB | 80 / 1,675 / 411.4 MB | 164× / 142× |
| huge 1× search 9 chars | JS avg / max / long tasks | 218.2 / 307 ms / 631 ms | 6.0 / 35.5 ms / 0 ms | 36× |
| huge 1× clear | long tasks total | 923 ms | 0 ms | ∞ |
| huge 1× sort | long tasks total | 700 ms | 54 ms | 13× |
| huge 1× favorite | ui / post-response render | 5.68 s / 573 ms | 4.85 s / 225 ms | 1.2× / 2.5× |
| huge 1× scroll | cards after scroll | 13,090 (all) | 160 (80→160 in 104 ms) | 80× fewer |
| huge 1× list / gallery | wall / long tasks | 3.31 s / 2.25 s, 2.06 s / 1.03 s | 0.96 s / 0 ms, 0.94 s / 52 ms | 3.5× / 2.2× |
| huge 4× load | list-ready | 25.06 s | 17.81 s | 1.4× |
| huge 4× search 9 chars | JS avg / max | 2,204 / 3,868 ms | 14.2 / 48.2 ms | 155× |
| huge 4× clear / sort | long tasks total | 4,135 / 3,369 ms | 54 / 273 ms | 77× / 12× |
| huge 4× scroll | append | n/a (all rendered) | +80 cards in 440 ms | — |
| huge 4× list / gallery | wall / long tasks | not captured | 1.53 s / 278 ms, 1.49 s / 375 ms | — |

Heap: `performance.memory.usedJSHeapSize` after two `window.gc()` calls at load
(Chromium `--enable-precise-memory-info --js-flags=--expose-gc`). On huge, the
JS heap is dominated by the 15,000 parsed note objects/content still returned by
the unprojected list endpoint, so the heap drop is modest (~21 MB); the DOM
drop is 161× inside Notes (remaining total DOM is the Sidebar Pages tree =
13,090 `.tree-row`s, addressed by the separate `sidebar-tree` PR).

Network bytes are unchanged by this PR: large 151.1 MiB (158.4 MB decimal),
huge 451.7 MiB (473.7 MB decimal); favorite API bytes are identical before and
after (large 103.9 MB, huge 311.4 MB in this notes-render-only stack, because
Notes + Sidebar still refetch full lists — handled by `list-projection` and
`metadata-events`).

## Stacked scratch check (list-projection + metadata-events + this branch)

To measure the render-bound favorite case described in the task context, a
scratch tree was built with `10wh/list-projection` (backend + frontend minus
Notes.jsx) and `10wh/metadata-events` (frontend/backend minus Notes.jsx) applied
on top of this worktree; the four Notes.jsx metadata hunks were merged
manually. That scratch tree is not committed. Results (`combo-huge`,
`combo-huge-slow` in the JSONL):

- `/notes` load: list-ready 1.73 s, wall 2.65 s, total 24.0 MiB (notes payload
  9.29 MB, all-entities list 14.58 MB), heap 124.1 MB, DOM 155,224 / main 1,675
  (80 cards).
- Favorite toggle: one `PUT` = 2,203 bytes (0.001 MB), **click→star toggle
  10.7 ms**, 1 long task 139 ms (Sidebar tree patch), quiet settle 1.28 s
  (includes the 700 ms quiet window), no list refetch.
- Same under `--slow-after-load` (150 ms RTT, 200 kbps down / 100 kbps up):
  click→star 10 ms, `uiMs` 87–94 ms, long task 160–177 ms; search typing JS avg
  11.4 ms, 0 long tasks; sort 0 long tasks; sentinel +80 cards in 106 ms.

Post-response render on the notes-render-only stack (huge 1×) is 573 → 225 ms;
the residual ~225 ms is the 150 MB list JSON parse/response handling plus
derived-list recompute on the refetch, not card mounting.

## Hardening follow-up (risk reduction)

- Remembered **Show all** toggle (`Show all N notes` / `Show fewer notes`,
  `aria-pressed`, localStorage `ss-notes-show-all` like the Sidebar's
  `ss-tree-show-all`) renders every card at once; the sentinel's **Load all**
  button does the same and moves focus to the toolbar toggle. Toggling off
  returns to the first 80. Both controls only render above 300 notes, so
  small/medium accounts are byte-for-byte unchanged.
- The sentinel observer re-checks the sentinel's viewport position once after
  attaching (covers a scroll that happened before mount and environments
  without IntersectionObserver; the Load more / Load all buttons remain).
- Load-more status is `role="status" aria-live="polite"`; buttons are
  `type="button"` with focus-visible outlines and no transition under
  `prefers-reduced-motion: reduce`.
- `e2e/10wh-notes-virtualization.spec.js` now has 3 tests covering chunking,
  search reset, Show all/Load all, reload persistence, keyboard activation,
  focus handoff, reduced motion, favorite, delete, drag-to-folder, deep link
  into a >300-note folder, entity-changed refetch, grid/list/gallery switches
  and the ≤300 unchanged path. 6 passed with the existing notes-render spec
  (10.2 s); 4 related smoke tests passed (4.9 s).
- Residual risk is **Low–Medium**: behavior is unchanged for ≤300 notes and
  the full-render escape hatch is visible, remembered and tested, but >300-note
  accounts still default to a chunked list until scroll/Show all/Load all.

## Known pre-existing E2E failures (not from this change)

`calendar-scroll: day and week views render a 24h clock grid` (date-based),
`smoke: command palette opens with Alt+K`, `Alt+Shift+Arrow switches between
tabs`, `typing ':' lists the full command set`, `:e shows a live preview`
(load palette flakes). Full isolated run: 77 passed, 5 failed (2.1 m).
