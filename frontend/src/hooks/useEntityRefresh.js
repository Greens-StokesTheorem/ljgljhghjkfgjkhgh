import { useEffect, useRef } from 'react';
import { onEntityChanged } from '../events.js';
import { useTabActive } from '../contexts/TabContext.jsx';

// Scoped entity-changed subscription. Plain / metadata events (title, tags, due
// dates, deletes, link changes…) refresh immediately as before. Content-only
// autosave events are handled according to what the view actually shows:
//
//  - default: a hidden tab just marks itself stale and refetches ONCE when it
//    becomes active again (typing pauses no longer refetch every mounted tab);
//    if the view is active it refreshes right away.
//  - `ignoreContentOnly: true`: content edits can't change anything this view
//    displays (sidebar tree, due-date calendars, kanban task cards…), so skip.
//  - `deferContent: true`: mark stale on content edits even while active and
//    refresh on the next inactive → active transition (in-editor blocks like
//    DatabaseView that stay mounted while the note autosaves).
export function useEntityRefresh(
	refresh,
	{ ignoreContentOnly = false, deferContent = false } = {},
) {
	const active = useTabActive();
	const activeRef = useRef(active);
	activeRef.current = active;
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const staleRef = useRef(false);
	const wasActiveRef = useRef(active);

	useEffect(
		() =>
			onEntityChanged((e) => {
				if (e?.detail?.contentOnly) {
					if (ignoreContentOnly) return;
					if (!deferContent && activeRef.current) {
						staleRef.current = false;
						refreshRef.current();
					} else {
						staleRef.current = true;
					}
					return;
				}
				staleRef.current = false;
				refreshRef.current();
			}),
		[ignoreContentOnly, deferContent],
	);

	useEffect(() => {
		const was = wasActiveRef.current;
		wasActiveRef.current = active;
		if (active && !was && staleRef.current) {
			staleRef.current = false;
			refreshRef.current();
		}
	}, [active]);
}

export default useEntityRefresh;
