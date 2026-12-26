const DRAFTS_KEY = 'syncedspace_drafts';

// Drafts are { entityId: { content?, patches?, updatedAt } } for changes that
// haven't been confirmed saved to the backend yet:
//   - content: full editor content not yet confirmed
//   - patches: field updates (title, completed, category_id, due_date,
//     recurrence, tags, status, ...) not yet confirmed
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

export function setDraft(entityId, content) {
	const drafts = loadAll();
	const existing = drafts[entityId] || {};
	drafts[entityId] = { ...existing, content, updatedAt: Date.now() };
	saveAll(drafts);
}

export function setDraftPatch(entityId, patch) {
	const drafts = loadAll();
	const existing = drafts[entityId] || {};
	drafts[entityId] = {
		...existing,
		patches: { ...(existing.patches || {}), ...patch },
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

// Attempt to push every pending draft to the backend. Clears each one on success.
// Returns count flushed (or throws nothing — silent on failure).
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
		try {
			await api.updateEntity(entityId, payload);
			clearDraft(entityId);
			flushed++;
		} catch {
			// leave it pending; will retry next online check
		}
	}
	return flushed;
}
