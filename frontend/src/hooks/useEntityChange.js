import { useEffect, useRef } from 'react';
import { classifyEntityChange, onEntityChanged } from '../events.js';
import { useTabActive } from '../contexts/TabContext.jsx';

const MAX_PENDING = 200;

// Unified entity-changed subscription for views that keep entity collections.
//
// - `apply(detail, kind, event)` runs for every recognized scoped event. It
//   applies/ignores the event locally and returns true when fully handled;
//   returning false asks for a refresh via `refresh(detail, kind)`.
// - `classifyEntityChange(detail)` is the single source of truth: plain events
//   and unknown/missing-field details classify as `'plain'` and ALWAYS trigger
//   a full refresh, so a malformed event can never be silently dropped.
// - Hidden tabs never refetch or re-render on entity-changed: scoped events are
//   queued in order and replayed through `apply` when the tab becomes active.
//   If any queued event needs a refresh (or the queue overflows), one refresh
//   runs on activation — fresh server state supersedes the queue.
// - Events arriving while a queued replay is pending are appended to the queue
//   so patches can never be applied out of order.
// - `versionRef` increments on every event. Fetch functions can capture it
//   before awaiting and discard/retry a response that raced an event, so an
//   in-flight list fetch can't overwrite a newer local patch.
export function useEntityChange(apply, refresh, externalVersionRef = null) {
	const active = useTabActive();
	const activeRef = useRef(active);
	activeRef.current = active;
	const applyRef = useRef(apply);
	applyRef.current = apply;
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const pendingRef = useRef([]);
	const needRefreshRef = useRef(false);
	const flushingRef = useRef(false);
	const wasActiveRef = useRef(active);
	const internalVersionRef = useRef(0);
	const versionRef = externalVersionRef || internalVersionRef;

	const flushPending = () => {
		if (flushingRef.current) return;
		flushingRef.current = true;
		try {
			while (needRefreshRef.current || pendingRef.current.length > 0) {
				if (needRefreshRef.current) {
					needRefreshRef.current = false;
					pendingRef.current = [];
					refreshRef.current(null, 'plain');
					return;
				}
				const queued = pendingRef.current;
				pendingRef.current = [];
				let doRefresh = false;
				let refreshDetail = null;
				let refreshKind = 'plain';
				for (const detail of queued) {
					const kind = classifyEntityChange(detail);
					if (kind === 'plain') {
						doRefresh = true;
						refreshDetail = detail;
						refreshKind = kind;
						break;
					}
					let handled = false;
					try {
						handled = !!applyRef.current(detail, kind, null);
					} catch {
						handled = false;
					}
					if (!handled) {
						doRefresh = true;
						refreshDetail = detail;
						refreshKind = kind;
						break;
					}
				}
				if (doRefresh) {
					// Fresh server state supersedes this and any later queued events.
					needRefreshRef.current = false;
					pendingRef.current = [];
					refreshRef.current(refreshDetail, refreshKind);
					return;
				}
			}
		} finally {
			flushingRef.current = false;
		}
	};

	const queueDetail = (detail) => {
		if (needRefreshRef.current) return;
		const kind = classifyEntityChange(detail);
		if (kind === 'plain') {
			needRefreshRef.current = true;
			pendingRef.current = [];
			return;
		}
		pendingRef.current.push(detail);
		if (pendingRef.current.length > MAX_PENDING) {
			needRefreshRef.current = true;
			pendingRef.current = [];
		}
	};

	useEffect(
		() =>
			onEntityChanged((event) => {
				versionRef.current += 1;
				const detail = event?.detail ?? null;
				if (!detail) {
					if (activeRef.current) {
						pendingRef.current = [];
						needRefreshRef.current = false;
						refreshRef.current(null, 'plain');
					} else {
						needRefreshRef.current = true;
						pendingRef.current = [];
					}
					return;
				}
				if (activeRef.current) {
					// If this tab just became active (or a replay is in flight) and
					// still has queued events, append behind them and drain in order.
					if (
						flushingRef.current ||
						pendingRef.current.length > 0 ||
						needRefreshRef.current
					) {
						queueDetail(detail);
						if (!flushingRef.current) flushPending();
						return;
					}
					const kind = classifyEntityChange(detail);
					if (kind === 'plain') {
						refreshRef.current(detail, kind);
						return;
					}
					let handled = false;
					try {
						handled = !!applyRef.current(detail, kind, event);
					} catch {
						handled = false;
					}
					if (!handled) refreshRef.current(detail, kind);
					return;
				}
				queueDetail(detail);
			}),
		[],
	);

	useEffect(() => {
		const was = wasActiveRef.current;
		wasActiveRef.current = active;
		if (!active || was) return;
		if (!needRefreshRef.current && pendingRef.current.length === 0) return;
		flushPending();
	}, [active]);

	return versionRef;
}

export default useEntityChange;
