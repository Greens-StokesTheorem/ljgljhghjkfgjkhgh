export const ENTITY_CHANGED = 'entity-changed';

export function onEntityChanged(handler) {
	window.addEventListener(ENTITY_CHANGED, handler);
	return () => window.removeEventListener(ENTITY_CHANGED, handler);
}

// Broadcast that an entity changed.
//
// A plain event (no detail) means "something changed — refresh everything".
// Create/delete/import/trash/unknown actions keep using it so nothing goes
// stale. Scoped events carry a `detail` object listeners can apply locally:
//
//   Metadata update (single entity, complete patch):
//     { entityId, entityType, patch, entity, source, origin? }
//     - `patch` is the exact set of metadata fields written (title, tags,
//       category_id, favorited, icon, cover, color, due_date, completed, props,
//       parent_id, position, status, updated_at…).
//     - `entity` is the updated row returned by the API (content stripped here
//       so listeners never hold a second copy of a big note body).
//     - `source` / `origin` identify the emitter so its own view can skip its
//       echo while other views and instances still apply the patch.
//
//   Non-metadata scopes:
//     { action: 'links', source, origin?, entityId, targetId } — link table only
//     { action: 'reorder', entityType, ids, patches?, updatedAt? } — order only
//     { action: 'columns', source, origin? } — kanban columns only
//     { timelineOnly: true, ... } — daily_timeline rows only (no entity changed)
//     { contentOnly: true, ... } — note body autosave (metadata unchanged)
export function dispatchEntityChanged(detail) {
	let payload = detail;
	if (detail && typeof detail === 'object' && detail.entity) {
		const ent = detail.entity;
		if (ent && typeof ent === 'object' && ('content' in ent || 'search_text' in ent)) {
			const { content, search_text, ...rest } = ent;
			payload = { ...detail, entity: rest };
		}
	}
	window.dispatchEvent(
		payload
			? new CustomEvent(ENTITY_CHANGED, { detail: payload })
			: new CustomEvent(ENTITY_CHANGED),
	);
}

// Dispatch a scoped metadata update after a successful PUT. Returns true when
// a scoped patch was emitted; falls back to a plain event (returns false) when
// the update could have side effects a patch can't describe — e.g. completing
// a recurring task makes the server create the next occurrence, or the caller
// had no updated row to describe filtered-list membership changes.
export function dispatchEntityUpdate({
	entity,
	entityId,
	patch,
	source,
	entityType,
	origin,
	...rest
} = {}) {
	const id = entityId || entity?.id;
	const cleanPatch = { ...(patch || {}) };
	if (entity?.updated_at && cleanPatch.updated_at === undefined) {
		cleanPatch.updated_at = entity.updated_at;
	}
	if (!id || !entity || Object.keys(cleanPatch).length === 0) {
		dispatchEntityChanged();
		return false;
	}
	if (
		(cleanPatch.completed === 1 || cleanPatch.completed === true) &&
		(entity.recurrence || cleanPatch.recurrence) &&
		(entity.due_date || cleanPatch.due_date)
	) {
		dispatchEntityChanged();
		return false;
	}
	dispatchEntityChanged({
		...rest,
		entityId: id,
		entityType: entityType || entity.type || undefined,
		patch: cleanPatch,
		entity,
		source,
		...(origin ? { origin } : {}),
	});
	return true;
}

// True when the event detail is a complete scoped metadata patch that can be
// merged into local rows without a refetch.
export function isScopedPatchDetail(detail) {
	return (
		!!detail &&
		!detail.timelineOnly &&
		!detail.contentOnly &&
		!detail.action &&
		typeof detail.entityId === 'string' &&
		detail.patch != null &&
		typeof detail.patch === 'object' &&
		!Array.isArray(detail.patch)
	);
}

// Apply a scoped metadata patch to a list of entity rows. Existing rows get
// the changed fields merged; rows that stop matching `accept` (e.g. a due date
// was cleared on a calendar list) are removed. With `upsert`, an event whose
// updated row isn't in the list yet can enter it when it matches `accept`.
// Returns the original array reference when nothing applies.
export function applyEntityPatch(rows, detail, { upsert = false, accept = null } = {}) {
	if (!isScopedPatchDetail(detail) || !Array.isArray(rows)) return rows;
	const { entityId, patch, entity } = detail;
	let idx = -1;
	for (let i = 0; i < rows.length; i++) {
		if (rows[i] && rows[i].id === entityId) {
			idx = i;
			break;
		}
	}
	if (idx === -1) {
		if (!upsert || !entity) return rows;
		const next = { ...entity, ...patch };
		if (accept && !accept(next)) return rows;
		// Newly-entering rows go first: the server list orders by
		// (position, updated_at DESC) and metadata edits bump updated_at.
		return [next, ...rows];
	}
	const next = { ...rows[idx], ...patch };
	if (accept && !accept(next)) return rows.filter((_, i) => i !== idx);
	const out = rows.slice();
	out[idx] = next;
	return out;
}

// Force-save request (used by the `:w` ex-command).
const SAVE_NOW = 'ss:save-now';

export function onSaveNow(handler) {
	window.addEventListener(SAVE_NOW, handler);
	return () => window.removeEventListener(SAVE_NOW, handler);
}

export function dispatchSaveNow() {
	window.dispatchEvent(new CustomEvent(SAVE_NOW));
}

// Calendar week-jump request (sidebar mini month → main calendar;
// detail is { date: 'YYYY-MM-DD' } in local time).
export const CALENDAR_JUMP = 'ss-calendar-jump';

export function onCalendarJump(handler) {
	window.addEventListener(CALENDAR_JUMP, handler);
	return () => window.removeEventListener(CALENDAR_JUMP, handler);
}

export function dispatchCalendarJump(dateISO) {
	window.dispatchEvent(new CustomEvent(CALENDAR_JUMP, { detail: { date: dateISO } }));
}
