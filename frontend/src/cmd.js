// `:` ex-command engine — Neovim-style command mode for SyncedSpace.
// Pure module (no React): the registry, resolver, and completer live here so
// the palette just renders candidates and executes runs via a context object.
import { rollEventColor } from './color.js';

function todayISO() {
	return new Date().toISOString().slice(0, 10);
}

// run(ctx, rawArgs) — ctx carries everything a command may touch:
//   { navigate, openPage, openEntity, closeTab, activateTab, tabs,
//     activeTabId, stepTab, api, toast, dispatchEntityChanged,
//     dispatchSaveNow, newDashboardTab, toggleHelp, toggleFocus,
//     openExport, entities }
export const COMMANDS = [
	// ---- Navigation ----
	{
		name: 'dashboard',
		aliases: ['d'],
		args: 'none',
		desc: 'Go to the dashboard',
		run: (ctx) => {
			ctx.openPage('dashboard', 'Dashboard');
			ctx.navigate('/');
		},
	},
	{
		name: 'notes',
		aliases: ['n'],
		args: 'none',
		desc: 'Go to Notes',
		run: (ctx) => {
			ctx.openPage('notes', 'Notes');
			ctx.navigate('/notes');
		},
	},
	{
		name: 'board',
		aliases: ['b'],
		args: 'none',
		desc: 'Go to the Tasks board',
		run: (ctx) => {
			ctx.openPage('board', 'Tasks');
			ctx.navigate('/board');
		},
	},
	{
		name: 'calendar',
		aliases: ['c'],
		args: 'none',
		desc: 'Go to Calendar',
		run: (ctx) => {
			ctx.openPage('calendar', 'Calendar');
			ctx.navigate('/calendar');
		},
	},
	{
		name: 'agenda',
		aliases: ['a'],
		args: 'none',
		desc: 'Go to Agenda (due list by day)',
		run: (ctx) => {
			ctx.openPage('agenda', 'Agenda');
			ctx.navigate('/agenda');
		},
	},
	{
		name: 'cards',
		aliases: [],
		args: 'none',
		desc: 'Browse all flashcards (no grading)',
		run: (ctx) => {
			ctx.openPage('review', 'Flashcards');
			ctx.navigate('/review?mode=browse');
		},
	},
	{
		name: 'graph',
		aliases: ['g'],
		args: 'none',
		desc: 'Go to the graph view',
		run: (ctx) => {
			ctx.openPage('graph', 'Graph');
			ctx.navigate('/graph');
		},
	},
	{
		name: 'review',
		aliases: ['r'],
		args: 'none',
		desc: 'Go to Flashcards',
		run: (ctx) => {
			ctx.openPage('review', 'Flashcards');
			ctx.navigate('/review');
		},
	},
	{
		name: 'ask',
		aliases: [],
		args: 'none',
		desc: 'Ask your workspace a question',
		run: (ctx) => {
			ctx.openPage('ask', 'Ask');
			ctx.navigate('/ask');
		},
	},
	{
		name: 'daily',
		aliases: ['j'],
		args: 'date',
		desc: 'Open today’s daily note (or :daily YYYY-MM-DD)',
		run: (ctx, raw) => {
			ctx.openPage('daily', 'Daily');
			const d = raw.trim().split(/\s+/)[0];
			ctx.navigate(d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? `/daily?date=${d}` : '/daily');
		},
	},
	{
		name: 'changelog',
		aliases: [],
		args: 'none',
		desc: 'Open the changelog',
		run: (ctx) => {
			ctx.openPage('changelog', 'Changelog');
			ctx.navigate('/changelog');
		},
	},
	{
		name: 'preview',
		aliases: [],
		args: 'none',
		desc: 'Open the preview gallery',
		run: (ctx) => {
			ctx.openPage('preview', 'Previews');
			ctx.navigate('/preview');
		},
	},
	{
		name: 'tag',
		aliases: [],
		args: 'tag',
		desc: 'Show Notes filtered by a tag (e.g. exam)',
		run: (ctx, raw) => {
			const tag = raw.trim();
			if (!tag) {
				ctx.toast('Usage: :tag <name>', 'error');
				return;
			}
			ctx.openPage('notes', 'Notes');
			ctx.navigate('/notes');
			// Notes may be lazily mounting — hand over via event a tick later.
			setTimeout(
				() => window.dispatchEvent(new CustomEvent('ss-filter-tag', { detail: { tag } })),
				150,
			);
		},
	},
	{
		name: 'view',
		aliases: [],
		args: 'view',
		desc: 'Apply a saved smart view',
		run: async (ctx, raw) => {
			const name = raw.trim();
			if (!name) {
				ctx.toast('Usage: :view <name>', 'error');
				return;
			}
			let list = ctx.views || [];
			if (list.length === 0) {
				try {
					list = await ctx.api.getViews();
				} catch {}
			}
			const v = list.find((x) => x.name.toLowerCase() === name.toLowerCase());
			if (!v) {
				ctx.toast(`E492: No view “${name}”`, 'error');
				return;
			}
			ctx.openPage('notes', 'Notes');
			ctx.navigate('/notes');
			// Notes lazy-mounts — apply via event a tick later.
			setTimeout(
				() =>
					window.dispatchEvent(
						new CustomEvent('ss-apply-view', { detail: { query: v.query || {} } }),
					),
				150,
			);
		},
	},

	// ---- Entities ----
	{
		name: 'open',
		aliases: ['e', 'edit'],
		args: 'entity',
		desc: 'Open a note/task/event by title',
		run: (ctx, raw) => {
			const q = raw.trim();
			if (!q) {
				ctx.toast('Usage: :open <title>', 'error');
				return;
			}
			const hit = matchEntity(q, ctx.entities);
			if (!hit) {
				ctx.toast(`Nothing matches “${q}”`, 'error');
				return;
			}
			ctx.openEntity(hit.id, hit.title, hit.type || 'note', hit.status, true);
		},
	},
	{
		name: 'new',
		aliases: ['create'],
		args: 'kind+text',
		desc: 'Create a note/task/event',
		run: async (ctx, raw) => {
			const parts = raw.trim().split(/\s+/);
			const type = ['note', 'task', 'event'].includes(parts[0]) ? parts[0] : 'note';
			const title = parts[0] === type ? parts.slice(1).join(' ') : parts.join(' ');
			if (!title) {
				ctx.toast('Usage: :new note|task|event <title>', 'error');
				return;
			}
			try {
				// Events roll a random palette hue so a fresh calendar isn't a
				// wall of default coral (notes/tasks don't take colors at birth)
				const color = type === 'event' ? rollEventColor() : undefined;
				const e = await ctx.api.createEntity({
					type,
					title,
					...(color ? { color } : {}),
				});
				ctx.dispatchEntityChanged();
				ctx.openEntity(e.id, e.title, type, null, true);
				ctx.toast(`${type} “${title}” created`, 'success');
			} catch (err) {
				ctx.toast(`Create failed: ${err.message}`, 'error');
			}
		},
	},
	{
		name: 'search',
		aliases: ['s'],
		args: 'search',
		desc: 'Search notes (live content-match suggestions)',
		run: (ctx, raw) => {
			const q = raw.trim();
			ctx.openPage('notes', 'Notes');
			ctx.navigate('/notes');
			// Notes lazy-mounts and the tab-sync strips query strings — hand the
			// query over via event.
			if (q)
				setTimeout(
					() =>
						window.dispatchEvent(new CustomEvent('ss-notes-search', { detail: { q } })),
					150,
				);
		},
	},

	// ---- Tabs ----
	{
		name: 'save',
		aliases: ['w'],
		args: 'none',
		desc: 'Save the active note now',
		run: (ctx) => {
			ctx.dispatchSaveNow();
			ctx.toast('Saving…', 'success');
		},
	},
	{
		name: 'close',
		aliases: ['q', 'tabclose'],
		args: 'none',
		desc: 'Close the active tab',
		run: (ctx) => {
			if (ctx.activeTabId) ctx.closeTab(ctx.activeTabId);
		},
	},
	{
		name: 'tabnext',
		aliases: ['tabn'],
		args: 'none',
		desc: 'Switch to the next tab',
		run: (ctx) => ctx.stepTab(1),
	},
	{
		name: 'tabprev',
		aliases: ['tabp'],
		args: 'none',
		desc: 'Switch to the previous tab',
		run: (ctx) => ctx.stepTab(-1),
	},
	{
		name: 'tabnew',
		aliases: ['t'],
		args: 'none',
		desc: 'Open a new dashboard tab',
		run: (ctx) => ctx.newDashboardTab(),
	},

	// ---- Tools ----
	{
		name: 'focus',
		aliases: [],
		args: 'text',
		desc: 'Start / stop the focus timer',
		run: (ctx) => ctx.toggleFocus(),
	},
	{
		name: 'backup',
		aliases: [],
		args: 'none',
		desc: 'Create a backup now',
		run: async (ctx) => {
			try {
				await ctx.api.createBackup();
				ctx.toast('Backup created', 'success');
			} catch (err) {
				ctx.toast(`Backup failed: ${err.message}`, 'error');
			}
		},
	},
	{
		name: 'export',
		aliases: [],
		args: 'none',
		desc: 'Download a JSON backup',
		run: (ctx) => ctx.openExport(),
	},
	{
		name: 'anki',
		aliases: [],
		args: 'none',
		desc: 'Download flashcards for Anki import',
		run: () => window.open('/api/cards/export', '_blank'),
	},
	{
		name: 'help',
		aliases: ['h'],
		args: 'none',
		desc: 'Open the shortcut reference',
		run: (ctx) => ctx.toggleHelp(true),
	},

	// ---- Modals & tools ----
	{
		name: 'trash',
		aliases: [],
		args: 'none',
		desc: 'Open Trash (restore / purge)',
		run: (ctx) => ctx.openTrash?.(),
	},
	{
		name: 'settings',
		aliases: [],
		args: 'none',
		desc: 'Open Settings',
		run: (ctx) => ctx.openSettings?.(),
	},
	{
		name: 'categories',
		aliases: ['cat'],
		args: 'none',
		desc: 'Manage categories',
		run: (ctx) => ctx.openCategories?.(),
	},
	{
		name: 'backups',
		aliases: [],
		args: 'none',
		desc: 'Open the backups manager',
		run: (ctx) => ctx.openBackups?.(),
	},
	{
		name: 'templates',
		aliases: ['tmpl'],
		args: 'none',
		desc: 'Open the template gallery',
		run: (ctx) => ctx.openTemplates?.(),
	},
	{
		name: 'sync',
		aliases: [],
		args: 'sync',
		desc: 'Open the sync manager (:sync push|pull runs it)',
		run: async (ctx, raw) => {
			const action = raw.trim().toLowerCase();
			if (action === 'push' || action === 'pull') {
				try {
					await (action === 'push' ? ctx.api.syncPush() : ctx.api.syncPull());
					ctx.toast(`Synced (${action})`, 'success');
				} catch (err) {
					ctx.toast(`Sync ${action} failed: ${err.message}`, 'error');
				}
				return;
			}
			ctx.openSync?.(true);
		},
	},
	{
		name: 'vault',
		aliases: [],
		args: 'vault',
		desc: 'Markdown vault (:vault export|import)',
		run: async (ctx, raw) => {
			const action = raw.trim().toLowerCase();
			if (action !== 'export' && action !== 'import') {
				ctx.toast('Usage: :vault export|import', 'error');
				return;
			}
			try {
				await (action === 'export' ? ctx.api.vaultExport() : ctx.api.vaultImport());
				ctx.dispatchEntityChanged();
				ctx.toast(`Vault ${action} complete`, 'success');
			} catch (err) {
				ctx.toast(`Vault ${action} failed: ${err.message}`, 'error');
			}
		},
	},
];

export function findCommand(name) {
	const n = String(name || '').toLowerCase();
	return COMMANDS.find((c) => c.name === n || (c.aliases || []).includes(n));
}

// Plain-text extraction from entity content JSON (for search + previews).
// List rows omit content and carry a cached `excerpt` instead — prefer full
// content when present and fall back to the excerpt for list-derived entities.
export function entityText(entity) {
	const raw = entity?.content;
	if (raw !== undefined && raw !== null && raw !== '') {
		try {
			const doc = typeof raw === 'string' ? JSON.parse(raw) : raw;
			let text = '';
			const walk = (n) => {
				if (!n) return;
				if (n.type === 'text' && n.text) text += `${n.text} `;
				(n.content || []).forEach(walk);
			};
			(doc?.content || []).forEach(walk);
			const trimmed = text.replace(/\s+/g, ' ').trim();
			if (trimmed) return trimmed;
		} catch {
			// fall through to the cached excerpt
		}
	}
	if (typeof entity?.excerpt === 'string') return entity.excerpt;
	return '';
}

// All tag names across entities, with note counts, sorted alphabetically.
export function collectTags(entities) {
	const map = new Map();
	for (const e of entities || []) {
		let tags = [];
		try {
			const t = JSON.parse(e?.tags || '[]');
			if (Array.isArray(t)) tags = t;
		} catch {}
		for (const t of tags) map.set(t, (map.get(t) || 0) + 1);
	}
	return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

// Title hits first (relevance-ranked), then notes whose body contains the
// query. Deduped by id, capped at 8.
export function rankSearch(query, entities) {
	const q = String(query || '')
		.toLowerCase()
		.trim();
	const seen = new Set();
	const out = [];
	for (const e of rankEntities(q, entities)) {
		if (!seen.has(e.id)) {
			seen.add(e.id);
			out.push(e);
		}
	}
	if (q) {
		const titleHits = new Set(out.map((e) => e.id));
		for (const e of entities || []) {
			if (titleHits.has(e.id)) continue;
			if (e.title && entityText(e).toLowerCase().includes(q)) {
				seen.add(e.id);
				out.push(e);
			}
		}
	}
	return out.slice(0, 8);
}

// Case-insensitive entity match by exact id or loosest title containment.
export function matchEntity(query, list) {
	const q = String(query || '')
		.trim()
		.toLowerCase();
	if (!q) return null;
	return (list || []).find(
		(en) => en && (String(en.id) === q || (en.title && en.title.toLowerCase().includes(q))),
	);
}

// Relevance ranking for entity suggestions: prefix wins, then word-boundary
// hits, then plain substring (earlier match ranks higher); ties break on
// recency. Empty query → recency order with folders on top.
export function rankEntities(query, list) {
	const q = String(query || '')
		.trim()
		.toLowerCase();
	const scored = (list || [])
		.filter((e) => e && e.title)
		.map((e) => {
			const t = e.title.toLowerCase();
			if (!q) return { entity: e, score: e.type === 'folder' ? 1000 : 0 };
			let score = -1;
			if (t.startsWith(q)) score = 1000 - Math.min(t.length, 500);
			else if (t.includes(` ${q}`) || t.includes(`-${q}`) || t.includes(`_${q}`))
				score = 500 - Math.min(t.indexOf(q), 400);
			else if (t.includes(q)) score = 100 - t.indexOf(q);
			return { entity: e, score };
		})
		.filter((x) => x.score >= 0);
	scored.sort(
		(a, b) =>
			b.score - a.score ||
			(b.entity.updated_at || '').localeCompare(a.entity.updated_at || ''),
	);
	return scored.map((x) => x.entity);
}

// Resolve a full line typed after the `:`. Returns { cmd, args, name } or
// { cmd: null } for an unknown command.
export function resolveLine(line) {
	const parts = String(line || '')
		.trim()
		.split(/\s+/);
	const cmd = findCommand(parts[0]);
	if (!cmd) return { cmd: null, name: parts[0] || '', args: '' };
	return { cmd, name: cmd.name, args: parts.slice(1).join(' ') };
}

// Completion candidates for the palette list. Each candidate carries enough
// for the palette to act on it:
//   { type: 'cmd', ...command }   names matching the current word
//   { type: 'entity', id, title } fuzzy note/task/event matches
//   { type: 'kind', kind }        note|task|event for :new
//   { type: 'date', value }       today / today's ISO date for :daily
//   { type: 'view', name, query } saved smart views for :view
//   { type: 'choice', value }     fixed options (sync push|pull, vault export|import)
export function complete(text, data) {
	const entities = data?.entities;
	const views = data?.views;
	const line = String(text || '').trim();
	if (!line) return COMMANDS.map((c) => ({ type: 'cmd', ...c }));
	const parts = line.split(/\s+/);
	const cmd = findCommand(parts[0]);
	if (!cmd) {
		const word = parts[0].toLowerCase();
		return COMMANDS.filter(
			(c) => c.name.startsWith(word) || (c.aliases || []).some((a) => a.startsWith(word)),
		).map((c) => ({ type: 'cmd', ...c }));
	}
	if (parts.length === 1) return [{ type: 'cmd', ...cmd }];
	const arg = parts.slice(1).join(' ').toLowerCase();
	const choice = (list) =>
		list
			.filter((k) => k.startsWith(arg) || arg.startsWith(k))
			.map((k) => ({ type: 'choice', value: k }));
	if (cmd.args === 'entity') {
		return rankEntities(arg, entities)
			.slice(0, 8)
			.map((e) => ({ type: 'entity', id: e.id, title: e.title, entity: e }));
	}
	if (cmd.args === 'kind+text') {
		return ['note', 'task', 'event']
			.filter((k) => k.startsWith(arg) || arg.startsWith(k))
			.map((k) => ({ type: 'kind', kind: k }));
	}
	if (cmd.args === 'date') {
		return ['today', todayISO()]
			.filter((d) => d.startsWith(arg))
			.map((d) => ({ type: 'date', value: d }));
	}
	if (cmd.args === 'view') {
		return (views || [])
			.filter((v) => v.name && v.name.toLowerCase().includes(arg))
			.slice(0, 8)
			.map((v) => ({ type: 'view', name: v.name, query: v.query }));
	}
	if (cmd.args === 'tag') {
		return collectTags(entities)
			.filter(([name]) => name.toLowerCase().includes(arg))
			.slice(0, 8)
			.map(([name, count]) => ({ type: 'tag', name, count }));
	}
	if (cmd.args === 'search') {
		return rankSearch(arg, entities).map((e) => ({
			type: 'searchhit',
			id: e.id,
			title: e.title,
			entity: e,
		}));
	}
	if (cmd.args === 'sync') return choice(['push', 'pull']);
	if (cmd.args === 'vault') return choice(['export', 'import']);
	// tag-arg tasks named 'tag' are handled above; free-form for the rest.
	return [];
}
