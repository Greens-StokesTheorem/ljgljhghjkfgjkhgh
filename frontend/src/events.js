export const ENTITY_CHANGED = 'entity-changed';

export function onEntityChanged(handler) {
	window.addEventListener(ENTITY_CHANGED, handler);
	return () => window.removeEventListener(ENTITY_CHANGED, handler);
}

// Broadcast that an entity changed. Optional `detail` lets listeners scope their
// reaction: `{ entityId, source, origin, timelineOnly, contentOnly }`.
// - `timelineOnly` marks a daily-plan row change (daily_timeline): no entity row
//   changed, so views that only show entities/notes/calendar can ignore it.
// - `contentOnly` marks an autosave of note body content (no title/fields
//   changed); `updatedAt`, `content` and `cardsChanged` ride along so list
//   views can patch previews/order locally instead of refetching.
// - `source` is the originating tab id (so a detail view can ignore its own
//   saves); `origin` is a TimelinePanel instance id so only the emitting panel
//   skips its own event (it already applied the API response locally); an
//   auto-entry toggle carries the changed entity id since completion DID change.
// Missing/unknown detail and plain events always mean "refresh".
export function dispatchEntityChanged(detail) {
	window.dispatchEvent(
		detail ? new CustomEvent(ENTITY_CHANGED, { detail }) : new CustomEvent(ENTITY_CHANGED),
	);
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
