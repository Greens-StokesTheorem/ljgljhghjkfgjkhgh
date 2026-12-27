import { api } from './api.js';
import { ENTITY_CHANGED } from './events.js';

// Shared request caches for entity-backed editor blocks (databaseView and
// embeddedPage). Every block on a page subscribes to one shared request
// instead of fetching on its own on mount and on every entity-changed event.
// Entries are dropped when their last subscriber unmounts and invalidated on
// entity-changed, so a cache can't outlive the blocks looking at it or go
// stale after a mutation.

// ---- databaseView: first 30 notes + total matching note count ----

const dbNotes = {
	entities: [],
	total: null,
	loaded: false,
	error: null,
	inflight: null,
	token: 0,
	subscribers: new Set(),
};

function dbNotesSnapshot() {
	return {
		entities: dbNotes.entities,
		total: dbNotes.total,
		loaded: dbNotes.loaded,
		error: dbNotes.error,
	};
}

function notifyDbNotes() {
	const snapshot = dbNotesSnapshot();
	for (const cb of dbNotes.subscribers) cb(snapshot);
}

function fetchDbNotes() {
	const token = ++dbNotes.token;
	dbNotes.error = null;
	const p = api
		.getEntitiesPage({ type: 'note', limit: 30, count: 1 })
		.then(({ entities, total }) => {
			if (token !== dbNotes.token) return;
			dbNotes.entities = entities;
			dbNotes.total = total;
			dbNotes.loaded = true;
			dbNotes.inflight = null;
			notifyDbNotes();
		})
		.catch((err) => {
			if (token !== dbNotes.token) return;
			dbNotes.error = err;
			dbNotes.inflight = null;
		});
	dbNotes.inflight = p;
	return p;
}

function onDbNotesEntityChanged(e) {
	if (e?.detail?.timelineOnly) return;
	if (dbNotes.subscribers.size === 0) return;
	fetchDbNotes();
}

export function subscribeDatabaseNotes(cb) {
	dbNotes.subscribers.add(cb);
	if (dbNotes.subscribers.size === 1) {
		window.addEventListener(ENTITY_CHANGED, onDbNotesEntityChanged);
	}
	cb(dbNotesSnapshot());
	if (!dbNotes.loaded && !dbNotes.inflight) fetchDbNotes();
	return () => {
		if (!dbNotes.subscribers.delete(cb)) return;
		if (dbNotes.subscribers.size === 0) {
			window.removeEventListener(ENTITY_CHANGED, onDbNotesEntityChanged);
			dbNotes.entities = [];
			dbNotes.total = null;
			dbNotes.loaded = false;
			dbNotes.error = null;
			dbNotes.inflight = null;
			dbNotes.token++;
		}
	};
}

// ---- embeddedPage: lightweight entity summaries, one per unique id ----

const summaries = new Map();

function summarySnapshot(entry) {
	return {
		entity: entry.entity,
		loaded: entry.loaded,
		deleted: !!entry.error,
	};
}

function notifySummary(entry) {
	const snapshot = summarySnapshot(entry);
	for (const cb of entry.subscribers) cb(snapshot);
}

function fetchSummary(id, entry) {
	const token = ++entry.token;
	entry.error = null;
	const p = api
		.getEntitySummary(id)
		.then((entity) => {
			if (token !== entry.token) return;
			entry.entity = entity;
			entry.loaded = true;
			entry.error = null;
			entry.inflight = null;
			notifySummary(entry);
		})
		.catch((err) => {
			if (token !== entry.token) return;
			entry.error = err;
			entry.loaded = true;
			entry.inflight = null;
			notifySummary(entry);
		});
	entry.inflight = p;
	return p;
}

function onSummariesEntityChanged(e) {
	if (e?.detail?.timelineOnly) return;
	for (const [id, entry] of summaries) {
		if (entry.subscribers.size > 0) fetchSummary(id, entry);
	}
}

export function subscribeEntitySummary(id, cb) {
	if (!id) {
		cb({ entity: null, loaded: true, deleted: true });
		return () => {};
	}
	let entry = summaries.get(id);
	if (!entry) {
		entry = {
			entity: null,
			loaded: false,
			error: null,
			inflight: null,
			token: 0,
			subscribers: new Set(),
		};
		summaries.set(id, entry);
		if (summaries.size === 1) {
			window.addEventListener(ENTITY_CHANGED, onSummariesEntityChanged);
		}
	}
	entry.subscribers.add(cb);
	cb(summarySnapshot(entry));
	if (!entry.loaded && !entry.inflight) fetchSummary(id, entry);
	return () => {
		if (!entry.subscribers.delete(cb)) return;
		if (entry.subscribers.size === 0) {
			entry.token++;
			summaries.delete(id);
			if (summaries.size === 0) {
				window.removeEventListener(ENTITY_CHANGED, onSummariesEntityChanged);
			}
		}
	};
}
