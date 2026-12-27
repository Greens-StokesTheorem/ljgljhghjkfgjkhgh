const API_BASE = '/api';
const URL_BASE = import.meta.env?.VITE_API_BASE || '';

async function send(path, options = {}) {
	let res;
	try {
		res = await fetch(`${URL_BASE}${API_BASE}${path}`, {
			headers: { 'Content-Type': 'application/json' },
			...options,
		});
	} catch {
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
}

async function request(path, options = {}) {
	return (await send(path, options)).json();
}

export const api = {
	getEntities: (params = {}) => {
		const qs = new URLSearchParams(params).toString();
		return request(`/entities${qs ? '?' + qs : ''}`);
	},
	getPickerEntities: () => request('/entities/picker'),
	// List + total matching count (X-Total-Count header set when count=1).
	getEntitiesPage: async (params = {}) => {
		const qs = new URLSearchParams(params).toString();
		const res = await send(`/entities${qs ? '?' + qs : ''}`);
		const entities = await res.json();
		const header = res.headers.get('X-Total-Count');
		const total =
			header !== null && header !== '' && Number.isFinite(Number(header))
				? Number(header)
				: null;
		return { entities, total };
	},
	getEntity: (id) => request(`/entities/${id}`),
	getEntitySummary: (id) => request(`/entities/${id}?summary=1`),
	getTags: () => request('/tags'),
	getChildren: (id) => request(`/entities/${id}/children`),
	createEntity: (data) => request('/entities', { method: 'POST', body: JSON.stringify(data) }),
	updateEntity: (id, data) =>
		request(`/entities/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
	deleteEntity: (id) => request(`/entities/${id}`, { method: 'DELETE' }),
	permanentDelete: (id) => request(`/entities/${id}/permanent`, { method: 'DELETE' }),
	restoreEntity: (id) => request(`/entities/${id}/restore`, { method: 'POST' }),
	getVersions: (id) => request(`/entities/${id}/versions`),
	restoreVersion: (id, versionId) =>
		request(`/entities/${id}/restore-version`, {
			method: 'POST',
			body: JSON.stringify({ versionId }),
		}),
	exportData: () => request('/export'),
	importData: (data) => request('/export', { method: 'POST', body: JSON.stringify(data) }),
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
	createBackup: () => request('/backups', { method: 'POST' }),
	restoreBackup: (file) =>
		request('/backups/restore', {
			method: 'POST',
			body: JSON.stringify({ file }),
		}),
	uploadImage: (data) => request('/uploads', { method: 'POST', body: JSON.stringify(data) }),
	checkUploads: () => request('/uploads/check'),
	getSyncConfig: () => request('/sync/config'),
	saveSyncConfig: (data) =>
		request('/sync/config', { method: 'POST', body: JSON.stringify(data) }),
	syncPush: () => request('/sync/push', { method: 'POST' }),
	syncPull: () => request('/sync/pull', { method: 'POST' }),
	getReminders: () => request('/reminders'),
	getSettings: () => request('/settings'),
	updateSettings: (data) => request('/settings', { method: 'PUT', body: JSON.stringify(data) }),
	getTemplates: () => request('/templates'),
	createTemplate: (data) => request('/templates', { method: 'POST', body: JSON.stringify(data) }),
	deleteTemplate: (id) => request(`/templates/${id}`, { method: 'DELETE' }),
	duplicateEntity: (id) => request(`/entities/${id}/duplicate`, { method: 'POST' }),
	vaultConfig: () => request('/vault/config'),
	saveVaultConfig: (path) =>
		request('/vault/config', { method: 'POST', body: JSON.stringify({ path }) }),
	vaultExport: () => request('/vault/export', { method: 'POST' }),
	vaultImport: () => request('/vault/import', { method: 'POST' }),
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
		return request(`/graph${qs ? '?' + qs : ''}`);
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
	getInsights: () => request('/insights'),
	// AI (OpenAI-compatible; config stored server-side, key never returned)
	getAiConfig: () => request('/ai/config'),
	saveAiConfig: (data) => request('/ai/config', { method: 'POST', body: JSON.stringify(data) }),
	getAiStatus: () => request('/ai/status'),
	generateFlashcards: (entity_id, count) =>
		request('/ai/flashcards', {
			method: 'POST',
			body: JSON.stringify({ entity_id, count }),
		}),
	askWorkspace: (question) =>
		request('/ai/ask', { method: 'POST', body: JSON.stringify({ question }) }),
	getDailyPrep: (date) => request('/ai/prep', { method: 'POST', body: JSON.stringify({ date }) }),
	planStudy2357: (entity_id) =>
		request('/ai/study-plan', { method: 'POST', body: JSON.stringify({ entity_id }) }),
};
