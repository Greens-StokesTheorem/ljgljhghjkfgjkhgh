# 10WH metadata-events benchmark

`metadata-events.mjs` drives Chromium (Playwright + CDP network accounting,
`encodedDataLength`) against a running sandbox env and measures single metadata
actions with one active view and with 5 mounted tabs (Notes, Calendar, Tasks,
Dashboard, EntityDetail):

- `notesFavorite` — favorite toggle in Notes
- `titleEdit`, `tagAdd`, `dueDate` (EntityDetail due-date popover) — EntityDetail metadata
- `openLinkPicker`, `linkCreate`, `linkDelete` — link picker/create/delete
- `boardToggle`, `subtaskToggle` — Kanban card + subtask completion (parent pill)
- `multiTabFavorite`, `multiTabDueDate`, `multiTabBoardToggle`, `multiTabActivateCalendar` — same edits with 5 mounted tabs

Fixtures (`ZZMETA10WH …`) are created via the API and permanently deleted in a
`finally` block. Only run against sandbox env copies of the datasets.

```sh
node bench-10wh/metadata-events.mjs --base http://localhost:3986 \
  --label base-large --trials 3 --out bench-10wh/results/base-large.json
```

Results in `bench-10wh/results/`:
- `base-large.json` / `fix-large.json` — large.db, 3 trials, CPU 1x, all flows
- `base-huge-a.json` / `fix-huge-a.json` — huge.db, 3 trials, notes+detail
- `base-huge-b.json` / `fix-huge-b.json` — huge.db, 3 trials, board+multitab
- `base-huge-c.json` — huge.db, 2 trials, multitab baseline (fix side is in fix-huge-b)

Note: `fix-large.json`, `fix-huge-a.json` and `fix-huge-b.json` were recorded in
the initial commit while the lightweight picker endpoint was named
`GET /api/entities/options`; the hardening commit consolidated it with the
picker PR as `GET /api/entities/picker` (same columns + 160-char excerpt), so
those recorded request URLs are otherwise equivalent.
