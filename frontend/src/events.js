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
//       so listeners never hold a second copy of a big note body) and its id
//       must match `entityId`; listeners treat missing/malformed fields as a
//       plain event and refresh fully.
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
	if (detail !== undefined && detail !== null && !isPlainObject(detail)) {
		payload = undefined;
	}
	if (payload && payload.entity) {
		const ent = payload.entity;
		if (ent && typeof ent === 'object' && ('content' in ent || 'search_text' in ent)) {
			const { content, search_text, ...rest } = ent;
			payload = { ...payload, entity: rest };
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

// Every field a scoped metadata patch may carry. Anything else (notably
// `content` / `search_text`, or an unknown future field) makes the event
// non-scoped so listeners fall back to a full refresh instead of silently
// dropping the change.
export const METADATA_PATCH_KEYS = new Set([
	'title',
	'status',
	'position',
	'completed',
	'due_date',
	'category_id',
	'recurrence',
	'tags',
	'parent_id',
	'favorited',
	'icon',
	'cover',
	'remind_at',
	'color',
	'props',
	'updated_at',
]);

function isNonEmptyString(v) {
	return typeof v === 'string' && v.length > 0;
}

function isPlainObject(v) {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isValidPatchObject(patch) {
	if (!isPlainObject(patch)) return false;
	const keys = Object.keys(patch);
	if (keys.length === 0) return false;
	for (const key of keys) {
		if (!METADATA_PATCH_KEYS.has(key)) return false;
	}
	return true;
}

// True when the event detail is a complete scoped metadata patch that can be
// merged into local rows without a refetch. Strict on purpose: every required
// field must be present and well-formed (entityId, non-empty patch limited to
// metadata keys, and the updated `entity` row matching the id). Malformed or
// partial events return false and listeners refresh everything.
export function isScopedPatchDetail(detail) {
	if (!isPlainObject(detail)) return false;
	if (detail.timelineOnly || detail.contentOnly) return false;
	if (detail.action !== undefined && detail.action !== null) return false;
	if (!isNonEmptyString(detail.entityId)) return false;
	if (!isValidPatchObject(detail.patch)) return false;
	const ent = detail.entity;
	if (!isPlainObject(ent) || ent.id !== detail.entityId) return false;
	return true;
}

// Classify an entity-changed event detail so every listener reacts the same way
// and unknown/missing-field details can never be silently skipped:
//   'patch'        complete scoped metadata update (apply locally)
//   'links'        link table changed for entityId <-> targetId
//   'reorder'      Kanban order/status change with ids + updatedAt
//   'columns'      Kanban columns changed
//   'timelineOnly' daily_timeline rows only (no entity row changed)
//   'contentOnly'  note body autosave (metadata unchanged)
//   'plain'        anything else -> listeners MUST refresh
export function classifyEntityChange(detail) {
	if (!isPlainObject(detail)) return 'plain';
	const hasId = isNonEmptyString(detail.entityId);
	const rawTimeline = detail.timelineOnly;
	const rawContent = detail.contentOnly;
	if (rawTimeline || rawContent) {
		// Only the literal boolean flags are recognized; conflicting scope
		// flags or a metadata patch alongside a narrow scope refresh fully.
		if (rawTimeline && rawTimeline !== true) return 'plain';
		if (rawContent && rawContent !== true) return 'plain';
		if (rawTimeline === true && rawContent === true) return 'plain';
		if (detail.action !== undefined && detail.action !== null) return 'plain';
		if (detail.patch !== undefined) return 'plain';
		if (!hasId) return 'plain';
		return rawTimeline === true ? 'timelineOnly' : 'contentOnly';
	}
	if (detail.action !== undefined && detail.action !== null) {
		if (detail.patch !== undefined) return 'plain';
		if (detail.action === 'links') {
			if (!hasId || !isNonEmptyString(detail.targetId)) return 'plain';
			return detail.targetId === detail.entityId ? 'plain' : 'links';
		}
		if (detail.action === 'reorder') {
			if (!Array.isArray(detail.ids) || detail.ids.length === 0) return 'plain';
			if (!detail.ids.every(isNonEmptyString)) return 'plain';
			if (!isNonEmptyString(detail.updatedAt)) return 'plain';
			if (detail.patches !== undefined) {
				if (!Array.isArray(detail.patches)) return 'plain';
				for (const p of detail.patches) {
					if (!isPlainObject(p)) return 'plain';
					if (!isNonEmptyString(p.entityId)) return 'plain';
					if (!isValidPatchObject(p.patch)) return 'plain';
				}
			}
			if (detail.updates !== undefined) {
				if (!Array.isArray(detail.updates)) return 'plain';
				const idSet = new Set(detail.ids);
				for (const u of detail.updates) {
					if (!isPlainObject(u)) return 'plain';
					if (!isNonEmptyString(u.id) || !idSet.has(u.id)) return 'plain';
					if (
						typeof u.position !== 'number' ||
						!Number.isFinite(u.position)
					)
						return 'plain';
					if (!isNonEmptyString(u.updated_at)) return 'plain';
					if (
						u.status !== undefined &&
						u.status !== null &&
						typeof u.status !== 'string'
					)
						return 'plain';
				}
			}
			return 'reorder';
		}
		if (detail.action === 'columns') {
			return isNonEmptyString(detail.source) ? 'columns' : 'plain';
		}
		return 'plain';
	}
	if (isScopedPatchDetail(detail)) return 'patch';
	return 'plain';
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

// Reconnect flush wrote an offline draft to the backend (drafts.js → listeners).
// detail: { entityId, updated_at, content } (content is null for patch drafts).
export const DRAFT_FLUSHED = 'ss:draft-flushed';

export function onDraftFlushed(handler) {
	window.addEventListener(DRAFT_FLUSHED, handler);
	return () => window.removeEventListener(DRAFT_FLUSHED, handler);
}

export function dispatchDraftFlushed(detail) {
	window.dispatchEvent(new CustomEvent(DRAFT_FLUSHED, { detail }));
}
