import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import {
	FileText,
	CheckSquare,
	Calendar,
	HelpCircle,
	Settings,
	Palette,
	Trash2,
	Download,
	Upload,
	DatabaseBackup,
	Star,
	ChevronRight,
	ChevronDown,
	ScrollText,
	RefreshCw,
	CalendarDays,
	Network,
	GraduationCap,
	Expand,
	Folder,
	ListTodo,
	Sparkles,
} from 'lucide-react';
import { api } from '../api.js';
import { catColor } from '../color.js';
import { useTabs } from '../contexts/TabContext.jsx';
import { useToast } from '../toast.jsx';
import {
	dispatchEntityChanged,
	dispatchEntityUpdate,
	applyEntityPatch,
} from '../events.js';
import useEntityChange from '../hooks/useEntityChange.js';
import MiniCalendar from './MiniCalendar.jsx';

const THEMES = [
	{ name: 'light', color: '#fdfbf7' },
	{ name: 'dark', color: '#161f1d' },
];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDaily = (e) => DATE_RE.test(e.title || '');
// Default number of root pages rendered in the sidebar tree. Large accounts can
// have thousands of roots; rendering them all on every load buries the main
// thread. The rest stay one click away behind "Show all N pages".
const ROOT_PAGE_CAP = 80;

// Mirror GET /api/entities ordering: position ASC, updated_at DESC.
function sortEntityOrder(a, b) {
	const pa = typeof a.position === 'number' ? a.position : 0;
	const pb = typeof b.position === 'number' ? b.position : 0;
	if (pa !== pb) return pa - pb;
	return String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
}

export default function Sidebar({
	onToggleHelp,
	onOpenCategoryManager,
	onOpenTrash,
	onOpenBackups,
	onOpenSync,
	onOpenSettings,
	open = false,
	onClose,
}) {
	const [categories, setCategories] = useState([]);
	const [entities, setEntities] = useState([]);
	const [expanded, setExpanded] = useState(() => {
		try {
			return new Set(JSON.parse(localStorage.getItem('ss-tree-expanded') || '[]'));
		} catch {
			return new Set();
		}
	});
	const [showAllPages, setShowAllPages] = useState(() => {
		try {
			return localStorage.getItem('ss-tree-show-all') === '1';
		} catch {
			return false;
		}
	});
	const [showShortcuts, setShowShortcuts] = useState(false);
	const [theme, setTheme] = useState(() => {
		const saved = localStorage.getItem('ss-theme');
		return saved === 'dark' ? 'dark' : 'light';
	});
	const [showAppearance, setShowAppearance] = useState(false);
	const { sidebarNavigate, setCategoryFilter, openEntity, openPage, tabs, activeTabId } =
		useTabs();
	const { pathname } = useLocation();
	const navigate = useNavigate();
	const toast = useToast();
	const panelRef = useRef(null);
	const appearanceRef = useRef(null);
	const importRef = useRef(null);

	useEffect(() => {
		document.body.setAttribute('data-theme', theme);
		localStorage.setItem('ss-theme', theme);
	}, [theme]);

	const changeVersionRef = useRef(0);
	const loadAll = useCallback(() => {
		const version = changeVersionRef.current;
		Promise.all([api.getCategories(), api.getEntities()])
			.then(([cats, ents]) => {
				// An event arrived while this fetch was in flight — retry so a
				// stale list can never overwrite a newer local patch.
				if (changeVersionRef.current !== version) {
					loadAll();
					return;
				}
				setCategories(cats);
				setEntities(ents);
			})
			.catch(() => {});
	}, []);

	useEffect(() => {
		loadAll();
	}, [loadAll]);
	// Scoped metadata events patch the one row locally (tree, favorites,
	// folders and derived category counts all recompute from `entities`);
	// plain/unknown events are classified by the hook and refresh fully.
	useEntityChange(
		(detail, kind) => {
			if (kind === 'patch') {
				setEntities((prev) =>
					applyEntityPatch(prev, detail, {
						upsert: true,
						accept: (e) => !DATE_RE.test(e.title || ''),
					}),
				);
			} else if (kind === 'reorder') {
				// Kanban drags renumber positions + bump updated_at. Keep the
				// server list ordering (position ASC, updated_at DESC) so the
				// Favorites section reflects a reordered favorite immediately.
				setEntities((prev) => {
					const updates = Array.isArray(detail.updates) ? detail.updates : null;
					let touched = false;
					if (updates && updates.length) {
						const byId = new Map(updates.map((u) => [u.id, u]));
						const next = prev.map((e) => {
							const u = byId.get(e.id);
							if (!u) return e;
							touched = true;
							return {
								...e,
								position: u.position,
								status: u.status ?? null,
								updated_at: u.updated_at,
							};
						});
						if (!touched) return prev;
						return next.sort(sortEntityOrder);
					}
					const ids = new Set(Array.isArray(detail.ids) ? detail.ids : []);
					if (!ids.size || !detail.updatedAt) return prev;
					const next = prev.map((e) => {
						if (!ids.has(e.id)) return e;
						touched = true;
						return { ...e, updated_at: detail.updatedAt };
					});
					return touched ? next.sort(sortEntityOrder) : prev;
				});
			}
			// timelineOnly / contentOnly / links / columns don't change the
			// sidebar tree, folders or counts.
			return true;
		},
		loadAll,
		changeVersionRef
	);

	function toggleExpanded(id) {
		setExpanded((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			localStorage.setItem('ss-tree-expanded', JSON.stringify([...next]));
			return next;
		});
	}

	function toggleShowAllPages() {
		setShowAllPages((prev) => {
			const next = !prev;
			try {
				localStorage.setItem('ss-tree-show-all', next ? '1' : '0');
			} catch {}
			return next;
		});
	}

	useEffect(() => {
		if (!showShortcuts && !showAppearance) return;
		function handleClick(e) {
			if (panelRef.current && !panelRef.current.contains(e.target)) setShowShortcuts(false);
			if (appearanceRef.current && !appearanceRef.current.contains(e.target))
				setShowAppearance(false);
		}
		document.addEventListener('mousedown', handleClick);
		return () => document.removeEventListener('mousedown', handleClick);
	}, [showShortcuts, showAppearance]);

	function handleNav(page, label, e) {
		if (sidebarNavigate) {
			sidebarNavigate(page, label);
		}
		if (onClose) onClose();
	}

	function openChangelog() {
		openPage('changelog', 'Changelog');
		navigate('/changelog');
		if (onClose) onClose();
	}

	function handleDailyExpand(e) {
		e.preventDefault();
		e.stopPropagation();
		// Navigate to Daily and ask its calendar popup to open/take over.
		sidebarNavigate?.('daily', 'Daily');
		navigate('/daily');
		// DailyNote listens for this; also set a one-shot flag for mount race.
		try {
			sessionStorage.setItem('ss-daily-cal-open', '1');
		} catch {}
		window.dispatchEvent(new CustomEvent('ss-open-daily-calendar'));
		if (onClose) onClose();
	}

	const counts = useMemo(() => {
		const c = {};
		for (const e of entities) {
			if (e.category_id) c[e.category_id] = (c[e.category_id] || 0) + 1;
		}
		return c;
	}, [entities]);

	// Build the page hierarchy from note-type entities — daily notes are hidden from the tree.
	// Memoized on `entities` so unrelated sidebar renders (theme, popups, route changes)
	// don't rebuild and re-sort thousands of nodes.
	const tree = useMemo(() => {
		const pages = entities.filter((e) => e.type === 'note' && !isDaily(e));
		const favorites = entities.filter((e) => e.favorited && !isDaily(e));
		const pageMap = new Map(pages.map((p) => [p.id, { ...p, children: [] }]));
		const pageRoots = [];
		for (const p of pages) {
			const node = pageMap.get(p.id);
			if (p.parent_id && pageMap.has(p.parent_id)) {
				pageMap.get(p.parent_id).children.push(node);
			} else {
				pageRoots.push(node);
			}
		}
		function sortTree(nodes) {
			nodes.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
			nodes.forEach((n) => sortTree(n.children));
		}
		sortTree(pageRoots);
		// Map each node to its root id so an expanded page beyond the cap can
		// still pin its root row into the visible slice.
		const rootOf = new Map();
		function assignRoots(nodes, rootId) {
			for (const n of nodes) {
				rootOf.set(n.id, rootId);
				if (n.children.length) assignRoots(n.children, rootId);
			}
		}
		for (const r of pageRoots) {
			rootOf.set(r.id, r.id);
			assignRoots(r.children, r.id);
		}
		return { pages, favorites, pageRoots, rootOf };
	}, [entities]);
	const { pages, favorites, pageRoots, rootOf } = tree;

	const activeEntityId = useMemo(() => {
		const tab = tabs.find((t) => t.id === activeTabId);
		return tab && tab.type === 'entity' ? tab.entityId : null;
	}, [tabs, activeTabId]);
	const visibleRoots = useMemo(() => {
		if (showAllPages || pageRoots.length <= ROOT_PAGE_CAP) return pageRoots;
		const pinned = new Set();
		for (const id of expanded) {
			const root = rootOf.get(id);
			if (root) pinned.add(root);
		}
		// Keep the currently selected page's root visible even when it sorts
		// past the cap (newly created pages, deep links, palette/Notes opens).
		const selectedRoot = activeEntityId ? rootOf.get(activeEntityId) : null;
		if (selectedRoot) pinned.add(selectedRoot);
		const head = pageRoots.slice(0, ROOT_PAGE_CAP);
		if (pinned.size === 0) return head;
		const shown = new Set(head.map((n) => n.id));
		const extra = pageRoots.filter(
			(n) => pinned.has(n.id) && !shown.has(n.id),
		);
		if (extra.length === 0) return head;
		return [...head, ...extra].sort((a, b) =>
			(a.title || '').localeCompare(b.title || ''),
		);
	}, [pageRoots, rootOf, showAllPages, expanded, activeEntityId]);

	// Recently-opened folders — the active folder is recorded by Notes on each
	// open (ss-recent-folders), so the sidebar can offer a quick way back in.
	let recentRaw = '[]';
	try {
		recentRaw = localStorage.getItem('ss-recent-folders') || '[]';
	} catch {}
	const folderData = useMemo(() => {
		let recentFolderIds = [];
		try {
			recentFolderIds = JSON.parse(recentRaw) || [];
		} catch {}
		const folders = entities.filter((e) => e.type === 'folder');
		const byId = new Map(folders.map((f) => [f.id, f]));
		const recentFolders = recentFolderIds
			.map((id) => byId.get(id))
			.filter(Boolean)
			.slice(0, 4);
		const remainingFolders = folders
			.filter((f) => !recentFolderIds.includes(f.id))
			.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
		const folderList = [
			...recentFolders,
			...remainingFolders.slice(0, Math.max(0, 6 - recentFolders.length)),
		];
		return { byId, recentFolders, folderList };
	}, [entities, recentRaw]);
	const { byId, recentFolders, folderList } = folderData;

	function openFolder(id) {
		const folder = byId.get(id);
		if (!folder) return;
		try {
			const rec = JSON.parse(localStorage.getItem('ss-recent-folders') || '[]');
			const next = [id, ...rec.filter((r) => r !== id)].slice(0, 8);
			localStorage.setItem('ss-recent-folders', JSON.stringify(next));
		} catch {}
		sidebarNavigate?.('notes', 'Notes');
		navigate(`/notes?folder=${id}`);
		if (onClose) onClose();
	}

	function renderTree(nodes, depth = 0) {
		return nodes.map((node) => {
			const hasChildren = node.children.length > 0;
			const isOpen = expanded.has(node.id);
			return (
				<div key={node.id} className="tree-node">
					<div
						className="tree-row"
						style={{ paddingLeft: `${0.5 + depth * 0.9}rem` }}
						draggable
						onDragStart={(e) => {
							e.dataTransfer.setData('text/plain', node.id);
							e.dataTransfer.effectAllowed = 'move';
						}}
						onDragOver={(e) => {
							if (e.dataTransfer.types.includes('text/plain')) {
								e.preventDefault();
								e.dataTransfer.dropEffect = 'move';
							}
						}}
						onDrop={async (e) => {
							e.preventDefault();
							e.stopPropagation();
							const sourceId = e.dataTransfer.getData('text/plain');
							if (!sourceId || sourceId === node.id) return;
							try {
								const updated = await api.updateEntity(sourceId, {
									parent_id: node.id,
								});
								const base = entities.find((x) => x.id === sourceId) || {};
								dispatchEntityUpdate({
									entity: { ...base, ...(updated || {}), parent_id: node.id, id: sourceId },
									entityId: sourceId,
									patch: { parent_id: node.id },
									entityType: base.type || 'note',
									source: 'sidebar',
								});
							} catch {}
						}}
						onClick={() => {
							openEntity(node.id, node.title, 'note', null, false);
							if (onClose) onClose();
						}}
					>
						<button
							className="tree-toggle"
							onClick={(e) => {
								e.stopPropagation();
								if (hasChildren) toggleExpanded(node.id);
							}}
							style={{ visibility: hasChildren ? 'visible' : 'hidden' }}
						>
							{isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
						</button>
						{node.icon ? (
							<span className="tree-icon tree-icon-emoji">{node.icon}</span>
						) : (
							<FileText size={13} className="tree-icon" />
						)}
						<span className="tree-title">{node.title}</span>
					</div>
					{hasChildren && isOpen && (
						<div className="tree-children">{renderTree(node.children, depth + 1)}</div>
					)}
				</div>
			);
		});
	}

	async function handleExport() {
		try {
			const data = await api.exportData();
			const blob = new Blob([JSON.stringify(data, null, 2)], {
				type: 'application/json',
			});
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = `syncedspace-backup-${new Date().toISOString().slice(0, 10)}.json`;
			a.click();
			URL.revokeObjectURL(url);
		} catch {}
	}

	async function handleImportFile(e) {
		const file = e.target.files && e.target.files[0];
		if (!file) return;
		try {
			const data = JSON.parse(await file.text());
			await api.importData(data);
			dispatchEntityChanged();
			window.location.reload();
		} catch (err) {
			toast(`Import failed: ${err.message}`, 'error');
		}
		e.target.value = '';
	}

	return (
		<aside className={`sidebar${open ? ' open' : ''}`}>
			<div
				className="sidebar-brand sidebar-brand-clickable"
				onClick={(e) => {
					navigate('/');
					handleNav('dashboard', 'Dashboard', e);
				}}
				onKeyDown={(e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						navigate('/');
						handleNav('dashboard', 'Dashboard', e);
					}
				}}
				role="button"
				tabIndex={0}
				title="Go to Dashboard (Alt+D)"
			>
				<div className="sidebar-brand-title">SyncedSpace</div>
				<div className="sidebar-brand-sub">Workspace</div>
			</div>

			{/* navigations */}
			<nav className="sidebar-nav">
				<NavLink
					to="/notes"
					className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
					onClick={(e) => handleNav('notes', 'Notes', e)}
				>
					<span className="sidebar-link-icon is-notes">
						<FileText size={14} />
					</span>
					Notes
				</NavLink>
				<NavLink
					to="/board"
					className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
					onClick={(e) => handleNav('board', 'Tasks', e)}
				>
					<span className="sidebar-link-icon is-tasks">
						<CheckSquare size={14} />
					</span>
					Tasks
				</NavLink>
				<NavLink
					to="/calendar"
					className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
					onClick={(e) => handleNav('calendar', 'Calendar', e)}
				>
					<span className="sidebar-link-icon is-cal">
						<Calendar size={14} />
					</span>
					Calendar
				</NavLink>
				<NavLink
					to="/agenda"
					className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
					onClick={(e) => handleNav('agenda', 'Agenda', e)}
				>
					<span className="sidebar-link-icon is-cal">
						<ListTodo size={14} />
					</span>
					Agenda
				</NavLink>
				<div className="sidebar-daily-row">
					<NavLink
						to="/daily"
						className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
						onClick={(e) => handleNav('daily', 'Daily', e)}
					>
						<span className="sidebar-link-icon">
							<CalendarDays size={14} />
						</span>
						Daily
					</NavLink>
					<button
						className="sidebar-daily-expand"
						onClick={handleDailyExpand}
						title="Open calendar"
						aria-label="Open daily calendar"
					>
						<Expand size={13} />
					</button>
				</div>
				<NavLink
					to="/graph"
					className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
					onClick={(e) => handleNav('graph', 'Graph', e)}
				>
					<span className="sidebar-link-icon">
						<Network size={14} />
					</span>
					Graph
				</NavLink>
				<NavLink
					to="/review"
					className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
					onClick={(e) => handleNav('review', 'Flashcards', e)}
				>
					<span className="sidebar-link-icon">
						<GraduationCap size={14} />
					</span>
					Flashcards
				</NavLink>
				<NavLink
					to="/ask"
					className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
					onClick={(e) => handleNav('ask', 'Ask', e)}
				>
					<span className="sidebar-link-icon">
						<Sparkles size={14} />
					</span>
					Ask
				</NavLink>
			</nav>

			{pages.length > 0 && (
				<div className="sidebar-section">
					<div className="sidebar-section-title">Pages</div>
					<div className="sidebar-tree">{renderTree(visibleRoots)}</div>
					{pageRoots.length > ROOT_PAGE_CAP && (
						<button
							className="tree-show-all"
							onClick={toggleShowAllPages}
							title={
								showAllPages
									? 'Show fewer pages'
									: `Show all ${pageRoots.length} pages`
							}
						>
							{showAllPages
								? 'Show less'
								: `Show all ${pageRoots.length} pages`}
						</button>
					)}
				</div>
			)}

			{folderList.length > 0 && (
				<div className="sidebar-section">
					<div className="sidebar-section-title">Folders</div>
					{folderList.map((f) => (
						<div
							key={f.id}
							className={`category-item${recentFolders.some((r) => r.id === f.id) ? ' recent' : ''}`}
							onClick={() => openFolder(f.id)}
						>
							<Folder size={12} className="folder-icon" />
							<div className="category-item-text">{f.title}</div>
						</div>
					))}
				</div>
			)}

			{favorites.length > 0 && (
				<div className="sidebar-section">
					<div className="sidebar-section-title">Favorites</div>
					{favorites.map((f) => (
						<div
							key={f.id}
							className="category-item"
							onClick={() => {
								openEntity(f.id, f.title, f.type || 'note', f.status, false);
								if (onClose) onClose();
							}}
						>
							<Star size={12} className="fav-star" fill="currentColor" />
							<div className="category-item-text">{f.title}</div>
						</div>
					))}
				</div>
			)}

			{/* categories — swapped for a mini month on the calendar page */}
			{pathname === '/calendar' ? (
				<MiniCalendar entities={entities} />
			) : (
				<div className="sidebar-section">
					<div className="sidebar-section-title">
						Categories
						<button
							className="sidebar-section-edit"
							onClick={onOpenCategoryManager}
							title="Manage categories"
						>
							<Settings size={12} />
						</button>
					</div>
					{categories.map((cat) => (
						<div
							key={cat.id}
							className="category-item"
							onClick={() => {
								setCategoryFilter(cat.id);
								sidebarNavigate('notes', 'Notes');
								if (onClose) onClose();
							}}
						>
							<span className="category-dot" style={{ background: catColor(cat) }} />
							<div className="category-item-text">{cat.name}</div>
							{counts[cat.id] > 0 && (
								<span className="category-item-count">{counts[cat.id]}</span>
							)}
						</div>
					))}
				</div>
			)}

			<div className="sidebar-spacer" />

			<div className="sidebar-actions">
				<div className="sidebar-actions-primary">
					<button
						className="sidebar-action-btn primary"
						onClick={handleExport}
						title="Export data (JSON)"
					>
						<Download size={14} /> Export
					</button>
					<button
						className="sidebar-action-btn primary"
						onClick={() => importRef.current && importRef.current.click()}
						title="Import data (JSON) — replaces current workspace"
					>
						<Upload size={14} /> Import
					</button>
					<button
						className="sidebar-action-btn primary"
						onClick={onOpenTrash}
						title="Trash"
					>
						<Trash2 size={14} /> Trash
					</button>
				</div>
				<input
					ref={importRef}
					type="file"
					accept="application/json,.json"
					style={{ display: 'none' }}
					onChange={handleImportFile}
				/>
				<div className="sidebar-actions-secondary">
					<button className="sidebar-help-btn" onClick={onOpenBackups} title="Backups">
						<DatabaseBackup size={16} />
					</button>
					<button
						className="sidebar-help-btn"
						onClick={onOpenSync}
						title="Sync (GitHub gist)"
					>
						<RefreshCw size={16} />
					</button>
					<button className="sidebar-help-btn" onClick={onOpenSettings} title="Settings">
						<Settings size={16} />
					</button>
					<span className="sidebar-actions-sep" />
					<button
						className="sidebar-help-btn"
						onClick={() => setShowAppearance((v) => !v)}
						title="Appearance"
					>
						<Palette size={16} />
					</button>
					<button
						className="sidebar-help-btn"
						onClick={() => setShowShortcuts((v) => !v)}
						title="Shortcuts"
					>
						<HelpCircle size={16} />
					</button>
					<button className="sidebar-help-btn" onClick={openChangelog} title="Changelog">
						<ScrollText size={16} />
					</button>
				</div>
			</div>

			{showAppearance && (
				<div className="sidebar-appearance" ref={appearanceRef}>
					<div className="sidebar-shortcuts-title">Appearance</div>
					<div
						style={{
							display: 'flex',
							gap: '0.375rem',
							padding: '0.25rem 0',
							flexWrap: 'wrap',
						}}
					>
						<button
							className={`color-picker-dot${theme !== 'dark' ? ' active' : ''}`}
							style={{ background: '#fdfbf7', border: '1px solid var(--border)' }}
							onClick={() => setTheme('light')}
							title="Light"
						/>
						<button
							className={`color-picker-dot${theme === 'dark' ? ' active' : ''}`}
							style={{ background: '#161f1d', border: '1px solid var(--border)' }}
							onClick={() => setTheme('dark')}
							title="Dark"
						/>
						<span
							style={{
								fontSize: '0.68rem',
								color: 'var(--muted-fg)',
								alignSelf: 'center',
								marginLeft: '0.25rem',
							}}
						>
							{theme === 'dark' ? 'Dark' : 'Light'}
						</span>
					</div>
				</div>
			)}

			{showShortcuts && (
				<div className="sidebar-shortcuts" ref={panelRef}>
					<div className="sidebar-shortcuts-title">Shortcuts</div>
					<div className="sidebar-shortcut-row">
						<kbd>Alt+T</kbd> New dashboard tab
					</div>
					<div className="sidebar-shortcut-row">
						<kbd>Alt+W</kbd> Close current tab
					</div>
					<div className="sidebar-shortcut-row">
						<kbd>Alt+1&ndash;9</kbd> Switch to tab
					</div>
					<div className="sidebar-shortcut-row">
						<kbd>Alt+D</kbd> Dashboard
					</div>
					<div className="sidebar-shortcut-row">
						<kbd>Alt+N</kbd> Notes
					</div>
					<div className="sidebar-shortcut-row">
						<kbd>Alt+B</kbd> Tasks
					</div>
					<div className="sidebar-shortcut-row">
						<kbd>Alt+C</kbd> Calendar
						<kbd>Alt+A</kbd> Agenda
					</div>
					<div className="sidebar-shortcut-row">
						<kbd>Alt+Shift+←/→</kbd> Prev / next tab
					</div>
					<div className="sidebar-shortcut-row">
						<kbd>? / Alt+/</kbd> Full reference
					</div>
					<div className="sidebar-shortcut-row">
						<kbd>Alt+K</kbd> Command palette
					</div>
					<button className="sidebar-shortcuts-full" onClick={onToggleHelp}>
						Open full reference &rarr;
					</button>
				</div>
			)}
		</aside>
	);
}
