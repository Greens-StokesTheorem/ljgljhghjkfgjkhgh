import { dispatchDraftFlushed } from './events.js';

const DRAFTS_KEY = 'syncedspace_drafts';

// Drafts are { entityId: { content?, patches?, baseUpdatedAt?, updatedAt } } for
// changes that haven't been confirmed saved to the backend yet:
//   - content: full editor content not yet confirmed
//   - patches: field updates (title, completed, category_id, due_date,
//     recurrence, tags, status, ...) not yet confirmed
//   - baseUpdatedAt: the entity.updated_at the edit was based on, so replaying
//     the draft can send ifUpdatedAt and a real external edit still 409s
// Persisted to localStorage so edits survive a browser close while the backend
// is offline.

function loadAll() {
	try {
		const raw = localStorage.getItem(DRAFTS_KEY);
		if (raw) return JSON.parse(raw);
	} catch {}
	return {};
}

function saveAll(drafts) {
	try {
		localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
	} catch {}
}

export function getDraft(entityId) {
	return loadAll()[entityId] || null;
}

export function setDraft(entityId, content, baseUpdatedAt) {
	const drafts = loadAll();
	const existing = drafts[entityId] || {};
	drafts[entityId] = {
		...existing,
		content,
		baseUpdatedAt: baseUpdatedAt || existing.baseUpdatedAt || undefined,
		updatedAt: Date.now(),
	};
	saveAll(drafts);
}

export function setDraftPatch(entityId, patch, baseUpdatedAt) {
	const drafts = loadAll();
	const existing = drafts[entityId] || {};
	drafts[entityId] = {
		...existing,
		patches: { ...(existing.patches || {}), ...patch },
		baseUpdatedAt: baseUpdatedAt || existing.baseUpdatedAt || undefined,
		updatedAt: Date.now(),
	};
	saveAll(drafts);
}

export function clearDraft(entityId) {
	const drafts = loadAll();
	if (drafts[entityId]) {
		delete drafts[entityId];
		saveAll(drafts);
	}
}

export function getAllDrafts() {
	return loadAll();
}

// Attempt to push every pending draft to the backend. Clears each one on success
// and announces it via ss:draft-flushed so the open editor adopts the new
// revision and drops its own retry. Returns count flushed.
export async function flushDrafts(api) {
	const drafts = loadAll();
	const ids = Object.keys(drafts);
	let flushed = 0;
	for (const entityId of ids) {
		const d = drafts[entityId];
		if (!d) continue;
		const payload = {};
		if (d.content) payload.content = d.content;
		if (d.patches && Object.keys(d.patches).length) {
			Object.assign(payload, d.patches);
		}
		if (Object.keys(payload).length === 0) {
			clearDraft(entityId);
			continue;
		}
		// Replay against the revision the edit was based on so a real external
		// change still returns 409 instead of being silently overwritten.
		if (d.baseUpdatedAt) payload.ifUpdatedAt = d.baseUpdatedAt;
		try {
			const updated = await api.updateEntity(entityId, payload);
			// Keep newer edits that landed while this flush was in flight.
			const latest = getDraft(entityId);
			if (!latest || latest.updatedAt === d.updatedAt) clearDraft(entityId);
			flushed++;
			dispatchDraftFlushed({
				entityId,
				updated_at: updated?.updated_at || null,
				content: d.content ?? null,
			});
		} catch {
			// leave it pending; will retry next online check (a 409 stays put so a
			// real conflict is resolved by the editor prompt, never silently)
		}
	}
	return flushed;
}
