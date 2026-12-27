import { useCallback, useMemo, useRef, useState } from 'react';
import { useTabActive } from '../contexts/TabContext.jsx';

// Merge buffered content-only save summaries into an entity list. A patch only
// wins when it is newer than the row that was fetched, so a response that
// resolves after a save can't roll the list back to older content.
export function applyContentPatches(list, patches, withContent = true) {
	if (!list || !patches || patches.size === 0) return list;
	let changed = false;
	const next = list.map((e) => {
		const p = patches.get(e.id);
		if (!p) return e;
		if (p.updatedAt && e.updated_at && p.updatedAt <= e.updated_at) return e;
		changed = true;
		return {
			...e,
			...(withContent && p.content !== undefined
				? // Server list rows carry cached excerpt/first_image; clear them so
					// Notes derives the fresh preview from the patched content.
					{ content: p.content, excerpt: undefined, first_image: undefined }
				: {}),
			...(p.updatedAt ? { updated_at: p.updatedAt } : {}),
		};
	});
	return changed ? next : list;
}

// Buffer content-only save summaries (`{ entityId, updatedAt, content }`) for
// views that show previews or updated_at order (Notes, Dashboard recent list,
// inline database blocks). This keeps their visible row/preview current from
// the save itself, with no whole-list refetch:
//  - while the tab is hidden, the patch map updates synchronously with no
//    render or preview parsing; the activation render merges the latest patches
//    before paint;
//  - while the tab is active, a tick re-renders with the merged list immediately;
//  - fetches already in flight pass through `mergeFetched` so a slow response
//    can't overwrite the newer local summary.
export function useContentPatches(list, { withContent = true } = {}) {
	const active = useTabActive();
	const activeRef = useRef(active);
	activeRef.current = active;
	const patchesRef = useRef(new Map());
	const [tick, setTick] = useState(0);

	const onContentOnly = useCallback(
		(detail) => {
			if (!detail?.entityId) return true;
			patchesRef.current.set(detail.entityId, {
				updatedAt: detail.updatedAt || null,
				...(withContent ? { content: detail.content } : {}),
			});
			if (activeRef.current) setTick((t) => (t + 1) % 1000000);
			return true;
		},
		[withContent],
	);

	const merged = useMemo(
		() => applyContentPatches(list, patchesRef.current, withContent),
		// `active` re-evaluates the merge on the activation render so hidden saves
		// are visible in the same paint (no stale frame, no refetch).
		[list, active, tick, withContent],
	);

	const mergeFetched = useCallback(
		(fetched) => applyContentPatches(fetched, patchesRef.current, withContent),
		[withContent],
	);

	return { merged, onContentOnly, mergeFetched };
}

export default useContentPatches;
