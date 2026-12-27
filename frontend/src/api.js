const API_BASE = '/api';
const URL_BASE = import.meta.env?.VITE_API_BASE || '';

// Every request is bounded so a hung backend can never stall the UI or leave a
// save stuck on "Saving…" forever. Normal calls (including entity saves) get
// 20s — ample for a 300 KB note even on a slow link. Heavy full-DB reads,
// maintenance jobs and uploads get 120s; AI calls get 100s (the backend model
// client itself is bounded at 90s).
export const DEFAULT_TIMEOUT_MS = 20000;
const HEAVY_READ_TIMEOUT_MS = 120000;
const LONG_TIMEOUT_MS = 120000;
const AI_TIMEOUT_MS = 100000;

async function request(path, options = {}) {
	const { timeoutMs = DEFAULT_TIMEOUT_MS, ...fetchOptions } = options;
	const controller = new AbortController();
	let timedOut = false;
	const timer =
		timeoutMs > 0
			? setTimeout(() => {
					timedOut = true;
					controller.abort();
				}, timeoutMs)
			: null;
	const timeoutError = () => {
		const e = new Error('Request timed out');
		e.code = 'ETIMEDOUT';
		return e;
	};
	try {
		let res;
		try {
			res = await fetch(`${URL_BASE}${API_BASE}${path}`, {
				headers: { 'Content-Type': 'application/json' },
				...fetchOptions,
				signal: controller.signal,
			});
		} catch (err) {
			if (timedOut || err?.name === 'AbortError') throw timeoutError();
			throw new Error('Cannot reach the backend');
		}
		if (!res.ok) {
			let err;
			try {
				err = await res.json();
			} catch {
				if (timedOut) throw timeoutError();
				err = { error: res.statusText };
			}
			const e = new Error(err.error || 'Request failed');
			e.status = res.status;
			e.data = err;
			throw e;
		}
		try {
			return await res.json();
		} catch (err) {
			if (timedOut || err?.name === 'AbortError') throw timeoutError();
			throw err;
		}
	} finally {
		if (timer) clearTimeout(timer);
	}
}

// Raw Response helper (headers needed e.g. X-Total-Count), same timeout rules.
async function send(path, options = {}) {
	const { timeoutMs = DEFAULT_TIMEOUT_MS, ...fetchOptions } = options;
	const controller = new AbortController();
	let timedOut = false;
	const timer =
		timeoutMs > 0
			? setTimeout(() => {
					timedOut = true;
					controller.abort();
				}, timeoutMs)
			: null;
	try {
		let res;
		try {
			res = await fetch(`${URL_BASE}${API_BASE}${path}`, {
				headers: { 'Content-Type': 'application/json' },
				...fetchOptions,
				signal: controller.signal,
			});
		} catch (err) {
			if (timedOut || err?.name === 'AbortError') {
				const e = new Error('Request timed out');
				e.code = 'ETIMEDOUT';
				throw e;
			}
			throw new Error('Cannot reach the backend');
		}
		if (!res.ok) {
			const err = await res.json().catch(() => ({ error: res.statusText }));
			const e = new Error(err.error || 'Request failed');
			e.status = res.status;
			e.data = err;
			throw e;
		}
		return res;
	} finally {
		if (timer) clearTimeout(timer);
	}
}

const inflightEntityUpdates = new Map();

export const api = {
	getEntities: (params = {}) => {
		const qs = new URLSearchParams(params).toString();
		return request(`/entities${qs ? '?' + qs : ''}`, { timeoutMs: HEAVY_READ_TIMEOUT_MS });
	},
	getPickerEntities: () => request('/entities/picker'),
	// List + total matching count (X-Total-Count header set when count=1).
	getEntitiesPage: async (params = {}) => {
		const qs = new URLSearchParams(params).toString();
		const res = await send(`/entities${qs ? '?' + qs : ''}`, {
			timeoutMs: HEAVY_READ_TIMEOUT_MS,
		});
		const entities = await res.json();
		const header = res.headers.get('X-Total-Count');
		const total =
			header !== null && header !== '' && Number.isFinite(Number(header))
				? Number(header)
				: null;
		return { entities, total };
	},
	getEntity: (id) => request(`/entities/${id}`, { timeoutMs: HEAVY_READ_TIMEOUT_MS }),
	getEntitySummary: (id) => request(`/entities/${id}?summary=1`),
	getChildren: (id) => request(`/entities/${id}/children`),
	createEntity: (data) => request('/entities', { method: 'POST', body: JSON.stringify(data) }),
	updateEntity: (id, data) => {
		// Coalesce identical concurrent saves for the same entity: a reconnect
		// can race the health-poll draft flush against the editor's own retry
		// with the exact same payload, and sending it once prevents the second
		// PUT from 409ing against our own write.
		const body = JSON.stringify(data);
		const key = `${id}:${body}`;
		const inflight = inflightEntityUpdates.get(key);
		if (inflight) return inflight;
		const p = request(`/entities/${id}`, { method: 'PUT', body }).finally(() => {
			if (inflightEntityUpdates.get(key) === p) inflightEntityUpdates.delete(key);
		});
		inflightEntityUpdates.set(key, p);
		return p;
	},
	deleteEntity: (id) => request(`/entities/${id}`, { method: 'DELETE' }),
	permanentDelete: (id) => request(`/entities/${id}/permanent`, { method: 'DELETE' }),
	restoreEntity: (id) => request(`/entities/${id}/restore`, { method: 'POST' }),
	getVersions: (id) =>
		request(`/entities/${id}/versions`, { timeoutMs: HEAVY_READ_TIMEOUT_MS }),
	restoreVersion: (id, versionId) =>
		request(`/entities/${id}/restore-version`, {
			method: 'POST',
			body: JSON.stringify({ versionId }),
		}),
	exportData: () => request('/export', { timeoutMs: LONG_TIMEOUT_MS }),
	importData: (data) =>
		request('/export', {
			method: 'POST',
			body: JSON.stringify(data),
			timeoutMs: LONG_TIMEOUT_MS,
		}),
	createLink: (sourceId, targetId) =>
		request('/entities/links', {
			method: 'POST',
			body: JSON.stringify({ sourceId, targetId }),
		}),
	deleteLink: (sourceId, targetId) =>
		request('/entities/links', {
			method: 'DELETE',
			body: JSON.stringify({ sourceId, targetId }),
		}),
	getCategories: () => request('/categories'),
	createCategory: (data) =>
		request('/categories', { method: 'POST', body: JSON.stringify(data) }),
	updateCategory: (id, data) =>
		request(`/categories/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
	deleteCategory: (id) => request(`/categories/${id}`, { method: 'DELETE' }),
	getColumns: () => request('/columns'),
	createColumn: (data) => request('/columns', { method: 'POST', body: JSON.stringify(data) }),
	updateColumn: (id, data) =>
		request(`/columns/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
	deleteColumn: (id) => request(`/columns/${id}`, { method: 'DELETE' }),
	reorderEntities: (status, orderedIds) =>
		request('/entities/reorder', {
			method: 'POST',
			body: JSON.stringify({ status, orderedIds }),
		}),
	getBackups: () => request('/backups'),
	createBackup: () => request('/backups', { method: 'POST', timeoutMs: LONG_TIMEOUT_MS }),
	restoreBackup: (file) =>
		request('/backups/restore', {
			method: 'POST',
			body: JSON.stringify({ file }),
			timeoutMs: LONG_TIMEOUT_MS,
		}),
	uploadImage: (data) =>
		request('/uploads', {
			method: 'POST',
			body: JSON.stringify(data),
			timeoutMs: LONG_TIMEOUT_MS,
		}),
	checkUploads: () => request('/uploads/check', { timeoutMs: HEAVY_READ_TIMEOUT_MS }),
	getSyncConfig: () => request('/sync/config'),
	saveSyncConfig: (data) =>
		request('/sync/config', { method: 'POST', body: JSON.stringify(data) }),
	syncPush: () => request('/sync/push', { method: 'POST', timeoutMs: LONG_TIMEOUT_MS }),
	syncPull: () => request('/sync/pull', { method: 'POST', timeoutMs: LONG_TIMEOUT_MS }),
	getTags: () => request('/tags'),
	getReminders: () => request('/reminders'),
	getSettings: () => request('/settings'),
	updateSettings: (data) => request('/settings', { method: 'PUT', body: JSON.stringify(data) }),
	getTemplates: () => request('/templates'),
	createTemplate: (data) => request('/templates', { method: 'POST', body: JSON.stringify(data) }),
	deleteTemplate: (id) => request(`/templates/${id}`, { method: 'DELETE' }),
	duplicateEntity: (id) =>
		request(`/entities/${id}/duplicate`, {
			method: 'POST',
			timeoutMs: LONG_TIMEOUT_MS,
		}),
	vaultConfig: () => request('/vault/config'),
	saveVaultConfig: (path) =>
		request('/vault/config', { method: 'POST', body: JSON.stringify({ path }) }),
	vaultExport: () => request('/vault/export', { method: 'POST', timeoutMs: LONG_TIMEOUT_MS }),
	vaultImport: () => request('/vault/import', { method: 'POST', timeoutMs: LONG_TIMEOUT_MS }),
	getDaily: (date, opts = {}) => {
		const qs = opts.create === false ? '?create=0' : '';
		return request(`/daily/${date}${qs}`);
	},
	createDaily: (date) => request(`/daily/${date}`, { method: 'POST' }),
	getDailyStreak: () => request('/daily/streak/current'),
	getDailyDays: () => request('/daily/days'),
	getTimeline: (id) => request(`/entities/${id}/timeline`),
	addTimelineEntry: (id, entry) =>
		request(`/entities/${id}/timeline`, {
			method: 'POST',
			body: JSON.stringify(entry),
		}),
	updateTimelineEntry: (id, entryId, patch) =>
		request(`/entities/${id}/timeline/${entryId}`, {
			method: 'PUT',
			body: JSON.stringify(patch),
		}),
	deleteTimelineEntry: (id, entryId) =>
		request(`/entities/${id}/timeline/${entryId}`, { method: 'DELETE' }),
	getGraph: (params = {}) => {
		const qs = new URLSearchParams(params).toString();
		return request(`/graph${qs ? '?' + qs : ''}`, { timeoutMs: HEAVY_READ_TIMEOUT_MS });
	},
	getDueCards: (params = {}) => {
		const qs = new URLSearchParams(params).toString();
		return request(`/cards/due${qs ? '?' + qs : ''}`);
	},
	getCardStats: () => request('/cards/stats'),
	reviewCard: (id, grade) =>
		request(`/cards/${id}/review`, { method: 'POST', body: JSON.stringify({ grade }) }),
	syncCards: (entity_id, cards) =>
		request('/cards/sync', { method: 'POST', body: JSON.stringify({ entity_id, cards }) }),
	getCardsForEntity: (entity_id) => request(`/cards/entity/${entity_id}`),
	getViews: () => request('/views'),
	createView: (data) => request('/views', { method: 'POST', body: JSON.stringify(data) }),
	updateView: (id, data) =>
		request(`/views/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
	deleteView: (id) => request(`/views/${id}`, { method: 'DELETE' }),
	startFocus: (entity_id) =>
		request('/focus/start', {
			method: 'POST',
			body: JSON.stringify(entity_id ? { entity_id } : {}),
		}),
	stopFocus: (id, seconds) =>
		request(`/focus/${id}/stop`, {
			method: 'POST',
			body: JSON.stringify(seconds != null ? { seconds } : {}),
		}),
	getFocusStats: () => request('/focus/stats'),
	getInsights: () => request('/insights', { timeoutMs: HEAVY_READ_TIMEOUT_MS }),
	// AI (OpenAI-compatible; config stored server-side, key never returned)
	getAiConfig: () => request('/ai/config'),
	saveAiConfig: (data) => request('/ai/config', { method: 'POST', body: JSON.stringify(data) }),
	getAiStatus: () => request('/ai/status'),
	generateFlashcards: (entity_id, count) =>
		request('/ai/flashcards', {
			method: 'POST',
			body: JSON.stringify({ entity_id, count }),
			timeoutMs: AI_TIMEOUT_MS,
		}),
	askWorkspace: (question) =>
		request('/ai/ask', {
			method: 'POST',
			body: JSON.stringify({ question }),
			timeoutMs: AI_TIMEOUT_MS,
		}),
	getDailyPrep: (date) =>
		request('/ai/prep', {
			method: 'POST',
			body: JSON.stringify({ date }),
			timeoutMs: AI_TIMEOUT_MS,
		}),
	planStudy2357: (entity_id) =>
		request('/ai/study-plan', { method: 'POST', body: JSON.stringify({ entity_id }) }),
};
