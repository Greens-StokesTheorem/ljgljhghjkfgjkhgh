import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { api } from '../api.js';
import { entityDotColor, catColor } from '../color.js';
import {
	dispatchEntityChanged,
	dispatchEntityUpdate,
	applyEntityPatch,
} from '../events.js';
import useEntityChange from '../hooks/useEntityChange.js';
import Skeleton from '../components/Skeleton.jsx';
import { useTabs } from '../contexts/TabContext.jsx';
import {
	Search,
	Plus,
	X,
	LayoutGrid,
	List,
	ArrowUp,
	ArrowDown,
	Star,
	Images,
	Bookmark,
	BookmarkPlus,
	ChevronDown,
	Check,
	Folder,
	FolderPlus,
	ChevronRight,
	MoreHorizontal,
	SlidersHorizontal,
	Trash2,
	FileText,
} from 'lucide-react';
import { parseTags } from '../tags.js';
import { setDraftPatch, clearDraft } from '../drafts.js';
import { useToast } from '../toast.jsx';
import { useConfirm } from '../confirm.jsx';

const EntityDetail = lazy(() => import('./EntityDetail.jsx'));
const TemplatesManager = lazy(() => import('../components/TemplatesManager.jsx'));

let notesOriginSeq = 0;

function extractPreview(content) {
	if (!content) return '';
	try {
		const doc = typeof content === 'string' ? JSON.parse(content) : content;
		if (doc?.content) {
			const texts = [];
			function walk(node) {
				if (node.text) texts.push(node.text);
				if (node.content) node.content.forEach(walk);
			}
			doc.content.forEach(walk);
			return texts.join(' ').slice(0, 200);
		}
	} catch {}
	if (typeof content === 'string') {
		return content.replace(/<[^>]+>/g, '').slice(0, 200);
	}
	return '';
}

function extractFirstImage(content) {
	if (!content) return '';
	try {
		const doc = typeof content === 'string' ? JSON.parse(content) : content;
		let src = '';
		function walk(node) {
			if (src || !node) return;
			if (node.type === 'image' && node.attrs?.src) {
				src = node.attrs.src;
				return;
			}
			if (node.content) node.content.forEach(walk);
		}
		doc.content?.forEach(walk);
		return src;
	} catch {
		return '';
	}
}

function formatDate(dateStr) {
	if (!dateStr) return '';
	const d = new Date(dateStr);
	const now = new Date();
	const diff = now - d;
	const mins = Math.floor(diff / 60000);
	if (mins < 1) return 'just now';
	if (mins < 60) return `${mins}m ago`;
	const hours = Math.floor(mins / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.floor(hours / 24);
	if (days < 7) return `${days}d ago`;
	return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function loadViewConfig() {
	try {
		return JSON.parse(localStorage.getItem('ss-notes-view') || '{}');
	} catch {
		return {};
	}
}

export default function Notes() {
	const [notes, setNotes] = useState([]);
	const [folders, setFolders] = useState([]);
	const [categories, setCategories] = useState([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState(null);
	const [search, setSearch] = useState('');
	const [filterCat, setFilterCat] = useState('');
	const [filterTag, setFilterTag] = useState('');
	const [viewMode, setViewMode] = useState(() => {
		const m = loadViewConfig().mode;
		return m === 'table' ? 'grid' : m || 'grid';
	});
	const [sortKey, setSortKey] = useState(() => loadViewConfig().sortKey || 'updated');
	const [sortDir, setSortDir] = useState(() => loadViewConfig().sortDir || 'desc');
	const [propFilters, setPropFilters] = useState(() => loadViewConfig().propFilters || {});
	const [filtersOpen, setFiltersOpen] = useState(false);
	const [templatesOpen, setTemplatesOpen] = useState(false);
	const [editingEntityId, setEditingEntityId] = useState(null);
	const [views, setViews] = useState([]);
	const [viewsOpen, setViewsOpen] = useState(false);
	const [savingView, setSavingView] = useState(false);
	const [newViewName, setNewViewName] = useState('');
	const [currentFolderId, setCurrentFolderId] = useState(() => {
		try {
			const v = localStorage.getItem('ss-notes-folder');
			return v ? JSON.parse(v) : null;
		} catch {
			return null;
		}
	});
	const [newFolderName, setNewFolderName] = useState('');
	const [creatingFolder, setCreatingFolder] = useState(false);
	const [dragOverFolder, setDragOverFolder] = useState(null);
	const [folderMenu, setFolderMenu] = useState(null);
	const [draggedId, setDraggedId] = useState(null);
	// Custom drag preview: the browser's default drag ghost can't be restyled
	// live, so we hide it and render our own pill that follows the cursor and
	// highlights while a folder drop target is under the pointer.
	const ghostAnchorRef = useRef(null);
	const [ghostPos, setGhostPos] = useState(null); // { x, y } cursor position
	const [ghostInfo, setGhostInfo] = useState(null); // { title, kind }
	const navigate = useNavigate();
	const location = useLocation();
	const toast = useToast();
	const confirm = useConfirm();
	const saveTimers = useRef({});
	const originRef = useRef(null);
	if (originRef.current === null) originRef.current = `notes-${++notesOriginSeq}`;
	const {
		openEntity,
		updateTab,
		activeTabId,
		categoryFilter,
		setCategoryFilter: setCtxFilter,
	} = useTabs();

	// Flush/cancel pending prop-save timers on unmount
	useEffect(
		() => () => {
			Object.values(saveTimers.current).forEach(clearTimeout);
		},
		[],
	);

	const beginDrag = (e, id, title, kind) => {
		setDraggedId(id);
		e.currentTarget.classList.add('dragging');
		e.dataTransfer.setData('text/plain', id);
		e.dataTransfer.effectAllowed = 'move';
		setGhostPos({ x: e.clientX, y: e.clientY });
		setGhostInfo({ title, kind });
		// Hide the browser's default drag ghost behind our own preview
		if (ghostAnchorRef.current) {
			try {
				e.dataTransfer.setDragImage(ghostAnchorRef.current, 0, 0);
			} catch {
				/* older engines — keep the native ghost */
			}
		}
	};

	const endDrag = (e) => {
		e.currentTarget.classList.remove('dragging');
		setDraggedId(null);
		setGhostPos(null);
		setGhostInfo(null);
		setDragOverFolder(null);
	};

	// Track the cursor while any Notes drag is in flight
	useEffect(() => {
		if (!draggedId) return;
		const onMove = (e) => setGhostPos({ x: e.clientX, y: e.clientY });
		window.addEventListener('dragover', onMove);
		return () => window.removeEventListener('dragover', onMove);
	}, [draggedId]);

	function updateNoteSafe(id, patch) {
		// Optimistic: reflect the metadata change on the card immediately.
		setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, ...patch } : n)));
		return api
			.updateEntity(id, patch)
			.then((updated) => {
				clearDraft(id);
				dispatchEntityUpdate({
					entity: updated,
					entityId: id,
					patch,
					entityType: updated?.type || 'note',
					source: 'notes',
					origin: originRef.current,
				});
			})
			.catch(() => {
				setDraftPatch(id, patch);
				toast('Offline — change kept locally and will sync', 'warning');
			});
	}

	// Optimistically apply a props change, debouncing the backend write per note
	function updateNoteProps(note, props) {
		setNotes((prev) => prev.map((n) => (n.id === note.id ? { ...n, props } : n)));
		clearTimeout(saveTimers.current[note.id]);
		saveTimers.current[note.id] = setTimeout(() => {
			updateNoteSafe(note.id, { props });
		}, 350);
	}

	// Toggle favorite without leaving the grid/list
	function toggleFavorite(note, e) {
		if (e) e.stopPropagation();
		updateNoteSafe(note.id, { favorited: note.favorited ? 0 : 1 });
	}

	async function handleDeleteNote(note, e) {
		if (e) e.stopPropagation();
		const ok = await confirm(`Delete "${note.title || 'Untitled'}"?`, {
			title: 'Delete note',
			confirmLabel: 'Delete',
		});
		if (!ok) return;
		try {
			await api.deleteEntity(note.id);
			dispatchEntityChanged();
			toast('Note moved to trash', 'success');
		} catch (err) {
			toast(err.message, 'error');
		}
	}

	useEffect(() => {
		setFilterCat(categoryFilter ?? '');
	}, [categoryFilter]);

	const fetchViews = useCallback(() => {
		api.getViews()
			.then(setViews)
			.catch(() => {});
	}, []);

	useEffect(() => {
		fetchViews();
	}, [fetchViews]);

	useEffect(() => {
		if (!viewsOpen) return undefined;
		function onDocClick(e) {
			if (e.target instanceof Element && e.target.closest('.notes-views')) return;
			setViewsOpen(false);
			setSavingView(false);
			setNewViewName('');
		}
		document.addEventListener('mousedown', onDocClick);
		return () => document.removeEventListener('mousedown', onDocClick);
	}, [viewsOpen]);

	useEffect(() => {
		if (!folderMenu) return undefined;
		function onDocClick(e) {
			if (e.target instanceof Element && e.target.closest('.notes-folder-card')) return;
			setFolderMenu(null);
		}
		document.addEventListener('mousedown', onDocClick);
		return () => document.removeEventListener('mousedown', onDocClick);
	}, [folderMenu]);

	useEffect(() => {
		// If the user has never picked a Notes view locally, honor the global
		// default from Settings. Local choice always wins once set.
		const saved = loadViewConfig();
		if (!saved.mode) {
			api.getSettings()
				.then((s) => {
					const def = s?.default_notes_view;
					if (def && ['grid', 'list', 'gallery'].includes(def)) {
						setViewMode(def);
					} else if (def === 'table') {
						setViewMode('grid');
					}
				})
				.catch(() => {});
		}
	}, []);

	useEffect(() => {
		localStorage.setItem(
			'ss-notes-view',
			JSON.stringify({ mode: viewMode, sortKey, sortDir, propFilters }),
		);
	}, [viewMode, sortKey, sortDir, propFilters]);

	useEffect(() => {
		localStorage.setItem('ss-notes-folder', JSON.stringify(currentFolderId));
	}, [currentFolderId]);

	useEffect(() => {
		function onFolderOpen(e) {
			const id = e.detail ?? null;
			setCurrentFolderId(id);
		}
		window.addEventListener('ss-folder-open', onFolderOpen);
		return () => window.removeEventListener('ss-folder-open', onFolderOpen);
	}, []);

	// `:view <name>` command — apply a saved view from the command palette
	const applyViewRef = useRef(applyView);
	applyViewRef.current = applyView;
	useEffect(() => {
		function onApplyView(e) {
			const query = e.detail?.query;
			if (query) applyViewRef.current({ id: 'cmd', name: '', query });
		}
		function onFilterTag(e) {
			const tag = e.detail?.tag;
			if (typeof tag === 'string') setFilterTag(tag);
		}
		function onNotesSearch(e) {
			const q = e.detail?.q;
			if (typeof q === 'string') setSearch(q);
		}
		window.addEventListener('ss-apply-view', onApplyView);
		window.addEventListener('ss-filter-tag', onFilterTag);
		window.addEventListener('ss-notes-search', onNotesSearch);
		return () => {
			window.removeEventListener('ss-apply-view', onApplyView);
			window.removeEventListener('ss-filter-tag', onFilterTag);
			window.removeEventListener('ss-notes-search', onNotesSearch);
		};
	}, []);

	useEffect(() => {
		const sp = new URLSearchParams(location.search);
		const fid = sp.get('folder');
		if (fid && fid !== currentFolderId) setCurrentFolderId(fid);
		if (!fid && location.search.includes('folder=')) setCurrentFolderId(null);
	}, [location.search]);

	// Record the last-opened folder so the Sidebar's "Folders" section can
	// surface recently-used ones at the top.
	useEffect(() => {
		if (!currentFolderId) return;
		try {
			const rec = JSON.parse(localStorage.getItem('ss-recent-folders') || '[]');
			const next = [currentFolderId, ...rec.filter((r) => r !== currentFolderId)].slice(0, 8);
			localStorage.setItem('ss-recent-folders', JSON.stringify(next));
		} catch {}
	}, [currentFolderId]);

	const changeVersionRef = useRef(0);
	const fetchNotes = useCallback(() => {
		const version = changeVersionRef.current;
		const notesReq = api.getEntities({ type: 'note' });
		const foldersReq = api.getEntities({ type: 'folder' }).catch(() => []);
		const catsReq = api.getCategories();
		Promise.all([notesReq, foldersReq, catsReq])
			.then(([allNotes, allFolders, cats]) => {
				if (changeVersionRef.current !== version) {
					fetchNotes();
					return;
				}
				// daily notes (YYYY-MM-DD) live only in the Daily tab — never in Notes
				const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
				const filteredDaily = allNotes.filter((e) => !DATE_RE.test(e.title || ''));
				// validate current folder still exists
				if (currentFolderId) {
					const exists = allFolders.some((f) => f.id === currentFolderId);
					if (!exists) setCurrentFolderId(null);
				}
				if (filterCat) {
					setNotes(filteredDaily.filter((e) => e.category_id === filterCat));
				} else {
					setNotes(filteredDaily);
				}
				setFolders(allFolders);
				setCategories(cats);
			})
			.catch((err) => {
				if (changeVersionRef.current !== version) return;
				setError(err.message);
			})
			.finally(() => {
				if (changeVersionRef.current === version) setLoading(false);
			});
	}, [filterCat, currentFolderId]);

	useEffect(() => {
		fetchNotes();
	}, [fetchNotes]);
	// Scoped metadata events patch the one card/folder row locally instead of
	// refetching every note. Content saves still refresh (cards show previews +
	// updated_at); hidden tabs defer any refresh until activated.
	useEntityChange(
		(detail, kind) => {
			const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
			if (kind === 'contentOnly') return false;
			if (kind === 'patch') {
				if (detail.origin && detail.origin === originRef.current) return true;
				const ent = detail.entity;
				const type = ent?.type || detail.entityType;
				if (type === 'folder') {
					setFolders((prev) =>
						applyEntityPatch(prev, detail, {
							upsert: true,
							accept: (e) => e.type === 'folder',
						}),
					);
				} else if (type === 'note') {
					setNotes((prev) =>
						applyEntityPatch(prev, detail, {
							upsert: true,
							accept: (e) =>
								e.type === 'note' &&
								!DATE_RE.test(e.title || '') &&
								(!filterCat || e.category_id === filterCat),
						}),
					);
				} else {
					setNotes((prev) => applyEntityPatch(prev, detail, { upsert: false }));
					setFolders((prev) => applyEntityPatch(prev, detail, { upsert: false }));
				}
				return true;
			}
			// timelineOnly / links / reorder / columns don't touch note cards/folders.
			return true;
		},
		fetchNotes,
		changeVersionRef,
	);

	async function handleNewNote() {
		try {
			const newNote = await api.createEntity({
				type: 'note',
				title: 'Untitled',
				parent_id: currentFolderId || null,
			});
			setEditingEntityId(newNote.id);
			if (activeTabId) updateTab(activeTabId, { title: 'Untitled' });
			dispatchEntityChanged();
		} catch (err) {
			setError(err.message);
		}
	}

	async function handleNewFolder() {
		const name = newFolderName.trim();
		if (!name) return;
		try {
			await api.createEntity({
				type: 'folder',
				title: name,
				parent_id: currentFolderId || null,
			});
			setNewFolderName('');
			setCreatingFolder(false);
			dispatchEntityChanged();
		} catch (err) {
			toast(err.message, 'error');
		}
	}

	async function moveToFolder(entityId, targetFolderId) {
		const patch = { parent_id: targetFolderId || null };
		try {
			const updated = await api.updateEntity(entityId, patch);
			dispatchEntityUpdate({
				entity: updated,
				entityId,
				patch,
				entityType: updated?.type || 'note',
				source: 'notes',
			});
		} catch (err) {
			toast(err.message, 'error');
		}
	}

	async function handleRenameFolder(folder) {
		const name = window.prompt('Rename folder', folder.title);
		if (name === null) return;
		const t = name.trim();
		if (!t || t === folder.title) return;
		try {
			const updated = await api.updateEntity(folder.id, { title: t });
			dispatchEntityUpdate({
				entity: updated,
				entityId: folder.id,
				patch: { title: t },
				entityType: 'folder',
				source: 'notes',
			});
		} catch (err) {
			toast(err.message, 'error');
		}
	}

	async function handleDeleteFolder(folder) {
		const ok = await confirm(`Delete folder "${folder.title}" and all its contents?`, {
			title: 'Delete folder',
			confirmLabel: 'Delete',
		});
		if (!ok) return;
		try {
			await api.deleteEntity(folder.id);
			// if we were inside this folder, go up
			if (currentFolderId === folder.id) setCurrentFolderId(folder.parent_id || null);
			dispatchEntityChanged();
			toast('Folder moved to trash', 'success');
		} catch (err) {
			toast(err.message, 'error');
		}
	}

	function handleCloseEditor() {
		setEditingEntityId(null);
		fetchNotes();
		if (activeTabId) updateTab(activeTabId, { title: activeCat ? activeCat.name : 'Notes' });
	}

	const catMap = Object.fromEntries(categories.map((c) => [c.id, c]));

	const allTags = [...new Set(notes.flatMap((n) => parseTags(n.tags)))].sort();

	// folder helpers
	const folderMap = new Map(folders.map((f) => [f.id, f]));
	const folderAncestors = (() => {
		if (!currentFolderId) return [];
		const chain = [];
		let curId = currentFolderId;
		const seen = new Set();
		while (curId && !seen.has(curId)) {
			seen.add(curId);
			const cur = folderMap.get(curId);
			if (!cur) break;
			chain.unshift(cur);
			curId = cur.parent_id || null;
		}
		return chain;
	})();
	const foldersInCurrent = folders.filter(
		(f) => (f.parent_id || null) === (currentFolderId || null),
	);
	const notesInCurrent = notes.filter((n) => (n.parent_id || null) === (currentFolderId || null));
	const filteredFolders = foldersInCurrent.filter((f) => {
		if (search && !f.title.toLowerCase().includes(search.toLowerCase())) return false;
		return true;
	});
	const filtered = notesInCurrent.filter((n) => {
		if (search) {
			const q = search.toLowerCase();
			if (
				!n.title.toLowerCase().includes(q) &&
				!extractPreview(n.content).toLowerCase().includes(q) &&
				!parseTags(n.tags).some((t) => t.toLowerCase().includes(q))
			)
				return false;
		}
		if (filterCat && n.category_id !== filterCat) return false;
		if (filterTag && !parseTags(n.tags).includes(filterTag)) return false;
		for (const [key, f] of Object.entries(propFilters)) {
			if (!f) continue;
			const val = propsOf(n)[key];
			if (f.op === 'checked') {
				if (val !== 'true') return false;
			} else if (f.op === 'unchecked') {
				if (val === 'true') return false;
			} else if (f.op === 'contains') {
				const q = String(f.value || '').toLowerCase();
				if (
					q &&
					!String(val ?? '')
						.toLowerCase()
						.includes(q)
				)
					return false;
			}
		}
		return true;
	});

	const activeCat = filterCat ? catMap[filterCat] : null;

	const currentViewQuery = {
		search,
		filterCat,
		filterTag,
		mode: viewMode,
		sortKey,
		sortDir,
		propFilters,
	};

	function isViewActive(v) {
		return JSON.stringify(v.query || {}) === JSON.stringify(currentViewQuery);
	}

	function applyView(v) {
		const q = v.query || {};
		setSearch(q.search || '');
		const cat = q.filterCat || '';
		setFilterCat(cat);
		setCtxFilter(cat || null);
		navigate('/notes');
		setFilterTag(q.filterTag || '');
		const m = q.mode === 'table' ? 'grid' : q.mode;
		setViewMode(['grid', 'list', 'gallery'].includes(m) ? m : 'grid');
		setSortKey(q.sortKey || 'updated');
		setSortDir(q.sortDir === 'asc' ? 'asc' : 'desc');
		setPropFilters(q.propFilters && typeof q.propFilters === 'object' ? q.propFilters : {});
		setViewsOpen(false);
	}

	async function saveCurrentView() {
		const name = newViewName.trim();
		if (!name) return;
		try {
			await api.createView({ name, query: currentViewQuery });
			setNewViewName('');
			setSavingView(false);
			fetchViews();
			toast(`View "${name}" saved`, 'success');
		} catch (err) {
			toast(`Save failed: ${err.message}`, 'error');
		}
	}

	async function deleteView(v) {
		const ok = await confirm(`Delete view "${v.name}"?`, {
			title: 'Delete view',
			confirmLabel: 'Delete',
		});
		if (!ok) return;
		try {
			await api.deleteView(v.id);
			setViews((prev) => prev.filter((x) => x.id !== v.id));
			toast('View deleted', 'success');
		} catch (err) {
			toast(`Delete failed: ${err.message}`, 'error');
		}
	}

	function propsOf(n) {
		return n.props || {};
	}

	function inferColType(notes, key) {
		let nonBool = false;
		let nonDate = false;
		let nonNum = false;
		for (const n of notes) {
			const v = propsOf(n)[key];
			if (v === undefined || v === null || v === '') continue;
			const s = String(v);
			if (s !== 'true' && s !== 'false') nonBool = true;
			if (!/^\d{4}-\d{2}-\d{2}/.test(s)) nonDate = true;
			if (isNaN(Number(s))) nonNum = true;
		}
		if (!nonBool) return 'checkbox';
		if (!nonDate) return 'date';
		if (!nonNum) return 'number';
		return 'text';
	}

	const colKeys = [...new Set(filtered.flatMap((n) => Object.keys(propsOf(n))))].sort();
	const colTypes = Object.fromEntries(colKeys.map((k) => [k, inferColType(filtered, k)]));

	const sorted = [...filtered].sort((a, b) => {
		let av, bv;
		if (sortKey === 'title') {
			av = a.title;
			bv = b.title;
		} else if (sortKey === 'created') {
			av = a.created_at;
			bv = b.created_at;
		} else if (sortKey.startsWith('prop:')) {
			const key = sortKey.slice(5);
			const type = colTypes[key];
			if (type === 'number') {
				av = Number(propsOf(a)[key]) || 0;
				bv = Number(propsOf(b)[key]) || 0;
			} else {
				av = propsOf(a)[key] ?? '';
				bv = propsOf(b)[key] ?? '';
			}
		} else {
			av = a.updated_at;
			bv = b.updated_at;
		}
		const cmp =
			typeof av === 'number' && typeof bv === 'number'
				? av - bv
				: String(av ?? '').localeCompare(String(bv ?? ''));
		return sortDir === 'asc' ? cmp : -cmp;
	});

	function updatePropFilter(key, next) {
		setPropFilters((prev) => {
			const copy = { ...prev };
			if (!next) delete copy[key];
			else copy[key] = next;
			return copy;
		});
	}

	if (loading)
		return (
			<div className="notes-skeleton-grid">
				{Array.from({ length: 6 }).map((_, i) => (
					<Skeleton key={i} />
				))}
			</div>
		);
	if (error) return <div className="error-message">{error}</div>;

	if (editingEntityId) {
		return (
			<div className="inline-editor-wrapper">
				<button className="inline-editor-close" onClick={handleCloseEditor}>
					<X size={20} />
				</button>
				<Suspense fallback={<div className="loading">Loading...</div>}>
					<EntityDetail entityId={editingEntityId} tabId={activeTabId} isActive={true} />
				</Suspense>
			</div>
		);
	}

	return (
		<div>
			{/* invisible drag anchor: replaces the browser's default drag ghost */}
			<div ref={ghostAnchorRef} className="drag-ghost-anchor" aria-hidden="true" />
			{draggedId && ghostPos && ghostInfo && (
				<div
					className={`drag-ghost-preview${dragOverFolder ? ' drop-ready' : ''}`}
					style={{ left: ghostPos.x + 14, top: ghostPos.y + 14 }}
				>
					{ghostInfo.kind === 'folder' ? <Folder size={16} /> : <FileText size={16} />}
					<span>{ghostInfo.title}</span>
				</div>
			)}
			<div className="page-header page-header-tiered animate-in-fast animate-in-1">
				<div className="page-header-primary">
					<h1 className="page-title">{activeCat ? activeCat.name : 'Notes'}</h1>
					<div className="notes-primary-search">
						<Search size={16} className="search-bar-icon" />
						<input
							type="text"
							placeholder="Search notes..."
							value={search}
							onChange={(e) => setSearch(e.target.value)}
						/>
					</div>
					<div className="notes-primary-actions">
						<button
							className={`notes-filters-toggle${filtersOpen ? ' active' : ''}${Object.keys(propFilters).length || filterCat || filterTag ? ' has-active' : ''}`}
							onClick={() => setFiltersOpen((v) => !v)}
							title="Filters & sorting"
						>
							<SlidersHorizontal size={14} />
							Filters
							{Object.keys(propFilters).length || filterCat || filterTag ? (
								<span className="filters-active-dot" />
							) : null}
						</button>
						<button className="new-note-btn" onClick={handleNewNote} title="New Note">
							<Plus size={16} />
							New
						</button>
						<span className="notes-count">
							{filteredFolders.length ? `${filteredFolders.length} folders · ` : ''}
							{filtered.length} notes
						</span>
					</div>
				</div>
				{filtersOpen && (
					<div className="notes-filters-panel animate-in-fast">
						<div className="notes-filters-row">
							<div className="notes-views">
								<button
									className={`notes-views-btn${views.some(isViewActive) ? ' active' : ''}`}
									onClick={() => setViewsOpen((v) => !v)}
									title="Saved smart views"
								>
									<Bookmark size={13} />
									Views
									<ChevronDown size={11} />
								</button>
								{viewsOpen && (
									<div className="notes-views-menu">
										{savingView ? (
											<div className="notes-views-save-row">
												<input
													className="notes-views-name-input"
													placeholder="View name..."
													value={newViewName}
													autoFocus
													onChange={(e) => setNewViewName(e.target.value)}
													onKeyDown={(e) => {
														if (e.key === 'Enter') saveCurrentView();
														if (e.key === 'Escape') {
															setSavingView(false);
															setNewViewName('');
														}
													}}
												/>
												<button
													className="notes-views-save-btn"
													onClick={saveCurrentView}
												>
													Save
												</button>
											</div>
										) : (
											<button
												className="notes-views-save-trigger"
												onClick={() => setSavingView(true)}
											>
												<BookmarkPlus size={12} />
												Save current
											</button>
										)}
										{views.length === 0 ? (
											<div className="notes-views-empty">
												No saved views yet.
											</div>
										) : (
											views.map((v) => (
												<div
													key={v.id}
													className={`notes-views-item${isViewActive(v) ? ' active' : ''}`}
													onClick={() => applyView(v)}
												>
													<span className="notes-views-item-name">
														{v.name}
													</span>
													{isViewActive(v) && <Check size={12} />}
													<button
														className="notes-views-delete"
														title="Delete view"
														onClick={(e) => {
															e.stopPropagation();
															deleteView(v);
														}}
													>
														<X size={11} />
													</button>
												</div>
											))
										)}
									</div>
								)}
							</div>

							{colKeys.length > 0 && (
								<div className="filter-row filter-row-props animate-in-fast animate-in-3">
									{colKeys.map((key) => {
										const type = colTypes[key];
										const f = propFilters[key] || {};
										if (type === 'checkbox') {
											return (
												<select
													key={key}
													className="prop-filter-select"
													value={f.op || ''}
													onChange={(e) => {
														const v = e.target.value;
														updatePropFilter(
															key,
															v === 'checked' || v === 'unchecked'
																? { op: v }
																: undefined,
														);
													}}
												>
													<option value="">{key}: any</option>
													<option value="checked">{key}: checked</option>
													<option value="unchecked">
														{key}: unchecked
													</option>
												</select>
											);
										}
										return (
											<input
												key={key}
												className="prop-filter-input"
												placeholder={`${key}: filter…`}
												value={f.value || ''}
												onChange={(e) => {
													const v = e.target.value;
													updatePropFilter(
														key,
														v
															? { op: 'contains', value: v }
															: undefined,
													);
												}}
											/>
										);
									})}
								</div>
							)}
						</div>
					</div>
				)}
			</div>
			<div
				className="page-header-secondary visible-always"
				style={{
					display: 'flex',
					alignItems: 'center',
					gap: '0.6rem',
					flexWrap: 'wrap',
					marginTop: '0.5rem',
				}}
			>
				<div className="view-toggle">
					<button
						className={`view-toggle-btn${viewMode === 'grid' ? ' active' : ''}`}
						onClick={() => setViewMode('grid')}
						title="Grid view"
					>
						<LayoutGrid size={13} /> Grid
					</button>
					<button
						className={`view-toggle-btn${viewMode === 'list' ? ' active' : ''}`}
						onClick={() => setViewMode('list')}
						title="List view"
					>
						<List size={13} /> List
					</button>
					<button
						className={`view-toggle-btn${viewMode === 'gallery' ? ' active' : ''}`}
						onClick={() => setViewMode('gallery')}
						title="Gallery view"
					>
						<Images size={13} /> Gallery
					</button>
				</div>
				<div className="notes-sort">
					<select
						className="notes-sort-select"
						value={sortKey}
						onChange={(e) => setSortKey(e.target.value)}
						title="Sort by"
					>
						<option value="updated">Last updated</option>
						<option value="created">Date created</option>
						<option value="title">Title</option>
						{colKeys.map((k) => (
							<option key={k} value={`prop:${k}`}>
								{k}
							</option>
						))}
					</select>
					<button
						className="notes-sort-dir"
						onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
						title={sortDir === 'asc' ? 'Ascending' : 'Descending'}
					>
						{sortDir === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
					</button>
				</div>
				<button
					className="notes-templates-btn"
					onClick={() => setTemplatesOpen(true)}
					title="Templates"
				>
					Templates
				</button>
			</div>

			{categories.length > 0 && (
				<div className="filter-row animate-in-fast animate-in-3">
					<button
						className={`filter-chip${filterCat === '' ? ' active' : ''}`}
						onClick={() => {
							setFilterCat('');
							setCtxFilter(null);
							navigate('/notes');
						}}
					>
						All
					</button>
					{categories.map((cat) => (
						<button
							key={cat.id}
							className={`filter-chip${filterCat === cat.id ? ' active' : ''}`}
							onClick={() => {
								setFilterCat(cat.id);
								setCtxFilter(cat.id);
								navigate('/notes');
							}}
						>
							{cat.name}
						</button>
					))}
				</div>
			)}

			{allTags.length > 0 && (
				<div className="filter-row filter-row-tags animate-in-fast animate-in-3">
					<button
						className={`filter-chip filter-chip-tag${filterTag === '' ? ' active' : ''}`}
						onClick={() => setFilterTag('')}
					>
						All tags
					</button>
					{allTags.map((tag) => (
						<button
							key={tag}
							className={`filter-chip filter-chip-tag${filterTag === tag ? ' active' : ''}`}
							onClick={() => setFilterTag(filterTag === tag ? '' : tag)}
						>
							#{tag}
						</button>
					))}
				</div>
			)}

			{/* folder navigation */}
			<div className="notes-folder-bar animate-in-fast animate-in-3">
				<div className="notes-folder-breadcrumb">
					<button
						className={`notes-folder-crumb${!currentFolderId ? ' active' : ''}`}
						onClick={() => setCurrentFolderId(null)}
						onDragOver={(e) => {
							e.preventDefault();
						}}
						onDrop={(e) => {
							e.preventDefault();
							const id = e.dataTransfer.getData('text/plain');
							if (id) moveToFolder(id, null);
						}}
					>
						<Folder size={13} />
						All notes
					</button>
					{folderAncestors.map((f) => (
						<span key={f.id} className="notes-folder-crumb-sep">
							<ChevronRight size={12} />
							<button
								className={`notes-folder-crumb${currentFolderId === f.id ? ' active' : ''}`}
								onClick={() => setCurrentFolderId(f.id)}
								onDragOver={(e) => e.preventDefault()}
								onDrop={(e) => {
									e.preventDefault();
									const id = e.dataTransfer.getData('text/plain');
									if (id) moveToFolder(id, f.id);
								}}
							>
								{f.title}
							</button>
						</span>
					))}
				</div>
				<button
					className="notes-folder-new-btn"
					onClick={() => setCreatingFolder((v) => !v)}
					title="New folder"
				>
					<FolderPlus size={14} />
					New folder
				</button>
			</div>
			{creatingFolder && (
				<div className="notes-folder-create-row animate-in-fast">
					<Folder size={14} />
					<input
						className="notes-folder-input"
						placeholder="Folder name…"
						value={newFolderName}
						autoFocus
						onChange={(e) => setNewFolderName(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === 'Enter') handleNewFolder();
							if (e.key === 'Escape') {
								setCreatingFolder(false);
								setNewFolderName('');
							}
						}}
					/>
					<button className="notes-folder-create-btn" onClick={handleNewFolder}>
						Create
					</button>
					<button
						className="notes-folder-cancel-btn"
						onClick={() => {
							setCreatingFolder(false);
							setNewFolderName('');
						}}
					>
						<X size={13} />
					</button>
				</div>
			)}
			{filteredFolders.length > 0 && (
				<div className="notes-folder-grid animate-in-fast animate-in-4">
					{filteredFolders.map((folder) => {
						const count =
							notes.filter((n) => n.parent_id === folder.id).length +
							folders.filter((f) => f.parent_id === folder.id).length;
						return (
							<div
								key={folder.id}
								className={`notes-folder-card${dragOverFolder === folder.id ? ' drag-over' : ''}${draggedId === folder.id ? ' dragging' : ''}`}
								onClick={() => setCurrentFolderId(folder.id)}
								draggable
								onDragStart={(e) => beginDrag(e, folder.id, folder.title, 'folder')}
								onDragEnd={endDrag}
								onDragOver={(e) => {
									e.preventDefault();
									setDragOverFolder(folder.id);
								}}
								onDragLeave={() => setDragOverFolder(null)}
								onDrop={(e) => {
									e.preventDefault();
									setDragOverFolder(null);
									setDraggedId(null);
									const id = e.dataTransfer.getData('text/plain');
									if (id && id !== folder.id) moveToFolder(id, folder.id);
								}}
							>
								<Folder size={18} className="notes-folder-icon" />
								<span className="notes-folder-title">{folder.title}</span>
								<span className="notes-folder-count">{count}</span>
								<button
									className="notes-folder-menu-btn"
									onClick={(e) => {
										e.stopPropagation();
										setFolderMenu(folderMenu === folder.id ? null : folder.id);
									}}
								>
									<MoreHorizontal size={13} />
								</button>
								{folderMenu === folder.id && (
									<div className="notes-folder-menu">
										<button
											onClick={(e) => {
												e.stopPropagation();
												setFolderMenu(null);
												handleRenameFolder(folder);
											}}
										>
											Rename
										</button>
										<button
											className="danger"
											onClick={(e) => {
												e.stopPropagation();
												setFolderMenu(null);
												handleDeleteFolder(folder);
											}}
										>
											Delete
										</button>
									</div>
								)}
							</div>
						);
					})}
				</div>
			)}

			{filtered.length === 0 && filteredFolders.length === 0 ? (
				<div className="empty-state">
					<div className="empty-state-icon">{creatingFolder ? 'F' : 'N'}</div>
					<div className="empty-state-text">
						{search || filterCat
							? 'No notes match your filters.'
							: currentFolderId
								? 'This folder is empty.'
								: 'No notes yet.'}
					</div>
				</div>
			) : viewMode === 'list' ? (
				<div className="notes-list animate-in-fast animate-in-4">
					{sorted.map((note) => {
						const cat = catMap[note.category_id];
						const preview = extractPreview(note.content);
						return (
							<div
								key={note.id}
								className={`note-list-row${draggedId === note.id ? ' dragging' : ''}`}
								draggable
								onDragStart={(e) => beginDrag(e, note.id, note.title, 'note')}
								onDragEnd={endDrag}
								onClick={(e) => {
									openEntity(
										note.id,
										note.title,
										note.type || 'note',
										note.status,
										e.shiftKey,
									);
								}}
							>
								<span className={`entity-type-badge-mini ${note.type || 'note'}`}>
									{note.type || 'note'}
								</span>
								<div className="note-list-main">
									<div className="note-list-title">
										{note.icon && (
											<span className="note-card-icon">{note.icon}</span>
										)}
										{note.title}
									</div>
									{preview && <div className="note-list-preview">{preview}</div>}
									{(parseTags(note.tags).length > 0 || cat) && (
										<div className="note-card-tags">
											{cat && (
												<span className="note-tag">
													<span
														className="cal-event-dot"
														style={{
															background: entityDotColor(ent, cat),
														}}
													/>
													{cat.name}
												</span>
											)}
											{parseTags(note.tags).map((tag) => (
												<span key={tag} className="note-tag note-tag-hash">
													#{tag}
												</span>
											))}
										</div>
									)}
								</div>
								<span className="note-list-date">
									{formatDate(note.updated_at)}
								</span>
								<button
									className="note-delete"
									title="Delete note"
									onClick={(e) => handleDeleteNote(note, e)}
								>
									<Trash2 size={13} />
								</button>
								<button
									className={`note-star${note.favorited ? ' on' : ''}`}
									title={
										note.favorited
											? 'Remove from favorites'
											: 'Add to favorites'
									}
									onClick={(e) => toggleFavorite(note, e)}
								>
									<Star size={14} />
								</button>
							</div>
						);
					})}
				</div>
			) : viewMode === 'gallery' ? (
				<div className="notes-gallery animate-in-fast animate-in-4">
					{sorted.map((note) => {
						const cat = catMap[note.category_id];
						const cover = note.cover || extractFirstImage(note.content);
						return (
							<div
								key={note.id}
								className={`gallery-card${draggedId === note.id ? ' dragging' : ''}`}
								draggable
								onDragStart={(e) => beginDrag(e, note.id, note.title, 'note')}
								onDragEnd={endDrag}
								onClick={(e) => {
									openEntity(
										note.id,
										note.title,
										note.type || 'note',
										note.status,
										e.shiftKey,
									);
								}}
							>
								<button
									className={`note-star gallery-star${note.favorited ? ' on' : ''}`}
									title={
										note.favorited
											? 'Remove from favorites'
											: 'Add to favorites'
									}
									onClick={(e) => toggleFavorite(note, e)}
								>
									<Star size={13} />
								</button>
								<button
									className="note-delete gallery-delete"
									title="Delete note"
									onClick={(e) => handleDeleteNote(note, e)}
								>
									<Trash2 size={12} />
								</button>
								{cover ? (
									<div
										className="gallery-cover"
										style={{ backgroundImage: `url(${cover})` }}
									/>
								) : (
									<div className="gallery-cover gallery-cover-empty">
										{note.icon || 'N'}
									</div>
								)}
								<div className="gallery-body">
									<div className="gallery-title">
										{note.icon && (
											<span className="note-card-icon">{note.icon}</span>
										)}
										{note.title}
									</div>
									{cat && (
										<div className="note-card-tags">
											<span className="note-tag">
												<span
													className="cal-event-dot"
													style={{
														background: entityDotColor(ent, cat),
													}}
												/>
												{cat.name}
											</span>
										</div>
									)}
								</div>
							</div>
						);
					})}
				</div>
			) : (
				<div className="notes-grid animate-in-fast animate-in-4">
					{sorted.map((note) => {
						const cat = catMap[note.category_id];
						const preview = extractPreview(note.content);
						return (
							<div
								key={note.id}
								className={`note-card${draggedId === note.id ? ' dragging' : ''}`}
								draggable
								onDragStart={(e) => beginDrag(e, note.id, note.title, 'note')}
								onDragEnd={endDrag}
								onClick={(e) => {
									openEntity(
										note.id,
										note.title,
										note.type || 'note',
										note.status,
										e.shiftKey,
									);
								}}
							>
								{note.cover && (
									<div
										className="note-card-cover"
										style={{ backgroundImage: `url(${note.cover})` }}
									/>
								)}
								<button
									className={`note-star${note.favorited ? ' on' : ''}`}
									title={
										note.favorited
											? 'Remove from favorites'
											: 'Add to favorites'
									}
									onClick={(e) => toggleFavorite(note, e)}
								>
									<Star size={14} />
								</button>
								<button
									className="note-delete"
									title="Delete note"
									onClick={(e) => handleDeleteNote(note, e)}
								>
									<Trash2 size={13} />
								</button>
								<div className="note-card-date">
									<span
										className={`entity-type-badge-mini ${note.type || 'note'}`}
									>
										{note.type || 'note'}
									</span>
									{formatDate(note.updated_at)}
								</div>
								<div className="note-card-title">
									{note.icon && (
										<span className="note-card-icon">{note.icon}</span>
									)}
									{note.title}
								</div>
								{preview && <div className="note-card-preview">{preview}</div>}
								<div className="note-card-tags">
									{cat && (
										<span className="note-tag">
											<span
												className="cal-event-dot"
												style={{ background: catColor(cat) }}
											/>
											{cat.name}
										</span>
									)}
									{parseTags(note.tags).map((tag) => (
										<span key={tag} className="note-tag note-tag-hash">
											#{tag}
										</span>
									))}
								</div>
							</div>
						);
					})}
				</div>
			)}
			{templatesOpen && (
				<Suspense fallback={null}>
					<TemplatesManager onClose={() => setTemplatesOpen(false)} />
				</Suspense>
			)}
		</div>
	);
}
