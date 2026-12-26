import { useEffect, useRef } from 'react';
import { onEntityChanged } from '../events.js';
import { useTabActive } from '../contexts/TabContext.jsx';

// Unified entity-changed subscription for views that keep entity collections.
//
// - `apply(detail, event)` runs for every event. It should apply a scoped
//   metadata patch / ignore an irrelevant scoped event locally and return true
//   when the event was fully handled without fetching. Returning false asks for
//   a full refresh via `refresh(detail)`.
// - A plain event (detail is null/undefined) always asks for a refresh, so
//   create/delete/import/trash and unknown payloads keep the old semantics.
//
// Hidden tabs never refetch (or re-render) on entity-changed: handled events
// are queued and replayed through `apply` when the tab becomes active again;
// if any event needed a refresh while hidden, one refresh runs on activation
// instead (which supersedes the queued patches).
export function useEntityChange(apply, refresh) {
	const active = useTabActive();
	const activeRef = useRef(active);
	activeRef.current = active;
	const applyRef = useRef(apply);
	applyRef.current = apply;
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const pendingRef = useRef([]);
	const needRefreshRef = useRef(false);
	const wasActiveRef = useRef(active);

	useEffect(
		() =>
			onEntityChanged((event) => {
				const detail = event?.detail || null;
				if (activeRef.current) {
					if (detail) {
						let handled = false;
						try {
							handled = !!applyRef.current(detail, event);
						} catch {}
						if (handled) return;
					}
					refreshRef.current(detail);
					return;
				}
				if (!detail) {
					needRefreshRef.current = true;
					pendingRef.current = [];
					return;
				}
				if (needRefreshRef.current) return;
				pendingRef.current.push(detail);
				if (pendingRef.current.length > 200) {
					needRefreshRef.current = true;
					pendingRef.current = [];
				}
			}),
		[],
	);

	useEffect(() => {
		const was = wasActiveRef.current;
		wasActiveRef.current = active;
		if (!active || was) return;
		if (!needRefreshRef.current && pendingRef.current.length === 0) return;
		if (needRefreshRef.current) {
			needRefreshRef.current = false;
			pendingRef.current = [];
			refreshRef.current(null);
			return;
		}
		const queued = pendingRef.current;
		pendingRef.current = [];
		for (const detail of queued) {
			let handled = false;
			try {
				handled = !!applyRef.current(detail, null);
			} catch {}
			if (!handled) {
				refreshRef.current(detail);
				return;
			}
		}
	}, [active]);
}

export default useEntityChange;
