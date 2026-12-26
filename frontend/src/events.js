export const ENTITY_CHANGED = 'entity-changed';

export function onEntityChanged(handler) {
	window.addEventListener(ENTITY_CHANGED, handler);
	return () => window.removeEventListener(ENTITY_CHANGED, handler);
}

// Broadcast that an entity changed. Optional `detail` lets listeners scope their
// reaction: `{ entityId, source, timelineOnly }` — `timelineOnly` marks a
// daily-plan row change (daily_timeline): no entity row changed, so views that
// only show entities/notes/calendar can ignore it. `source: 'timeline'` marks
// TimelinePanel's own actions (it already applied the API response locally —
// it must not reload on its own broadcast; an auto-entry toggle also carries
// the changed entity id, since that DOES change the entity's completed flag).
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
