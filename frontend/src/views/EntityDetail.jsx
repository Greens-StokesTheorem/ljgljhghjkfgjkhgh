import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate } from 'react-router-dom';
import {
	ArrowLeft,
	X,
	History,
	ChevronRight,
	Plus,
	FileText,
	Star,
	Smile,
	MoreHorizontal,
	Copy,
	BookmarkPlus,
	CalendarClock,
	Sparkles,
} from 'lucide-react';
import { api } from '../api.js';
import { catColor, HUES, toHsl, hueOf } from '../color.js';
import {
	onEntityChanged,
	dispatchEntityChanged,
	dispatchEntityUpdate,
	classifyEntityChange,
	onSaveNow,
	onDraftFlushed,
} from '../events.js';
import TipTapEditor from '../components/TipTapEditor.jsx';
import TagEditor from '../components/TagEditor.jsx';
import PropertyEditor from '../components/PropertyEditor.jsx';
import AiFlashcards from '../components/AiFlashcards.jsx';
import { useTabs } from '../contexts/TabContext.jsx';
import { useConfirm } from '../confirm.jsx';
import { useToast } from '../toast.jsx';
import { getDraft, setDraft, setDraftPatch, clearDraft } from '../drafts.js';
import { parseTags, normalizeTags } from '../tags.js';

// Max link-picker rows rendered at once; the rest stay reachable via the search input.
const LINK_PICKER_CAP = 50;

let detailOriginSeq = 0;

const LINK_ROW_FIELDS = ['title', 'icon', 'type', 'status'];

// Whether another entity's change can alter what this detail view renders:
// the entity itself, or one of the titles shown in its links / backlinks /
// breadcrumb ancestors. (The detail view doesn't render children.)
function isLinkedToEntity(entity, otherId) {
	if (!entity || !otherId) return false;
	const has = (list) => Array.isArray(list) && list.some((x) => x && x.id === otherId);
	return has(entity.links) || has(entity.backlinks) || has(entity.ancestors);
}

// Patch title/icon/type/status of a linked/backlinked/ancestor row so live
// renames propagate without re-fetching this entity.
function patchLinkedRefs(entity, detail) {
	if (!entity) return entity;
	const { entityId, patch } = detail;
	const keys = LINK_ROW_FIELDS.filter((k) => k in patch);
	if (keys.length === 0) return entity;
	let changed = false;
	const patchList = (list) => {
		if (!Array.isArray(list)) return list;
		let listChanged = false;
		const out = list.map((item) => {
			if (!item || item.id !== entityId) return item;
			let next = item;
			for (const k of keys) {
				if (next[k] !== patch[k]) {
					if (next === item) next = { ...item };
					next[k] = patch[k];
					listChanged = true;
				}
			}
			return next;
		});
		if (!listChanged) return list;
		changed = true;
		return out;
	};
	const links = patchList(entity.links);
	const backlinks = patchList(entity.backlinks);
	const ancestors = patchList(entity.ancestors);
	if (!changed) return entity;
	return { ...entity, links, backlinks, ancestors };
}

// Expand a cloze passage into one card per {{cN::answer}} marker:
// front hides the target blank (others revealed), back reveals everything.
function expandCloze(text) {
	const ids = new Set();
	const re = /\{\{(c\d+)::([\s\S]*?)\}\}/g;
	let m;
	while ((m = re.exec(text))) ids.add(m[1]);
	if (ids.size === 0) return [];
	const revealed = text.replace(/\{\{c\d+::([\s\S]*?)\}\}/g, '$1').trim();
	return [...ids].map((id) => {
		const hide = new RegExp(`\\{\\{${id}::([\\s\\S]*?)\\}\\}`, 'g');
		const front = text
			.replace(hide, '[...]')
			.replace(/\{\{c\d+::([\s\S]*?)\}\}/g, '$1')
			.trim();
		return { front, back: revealed };
	});
}

export function extractCards(content) {
	try {
		const doc = typeof content === 'string' ? JSON.parse(content) : content;
		const cards = [];
		function walk(node) {
			if (!node) return;
			if (node.type === 'flashcard') {
				const front = (node.attrs?.front || '').trim();
				const back = (node.attrs?.back || '').trim();
				if (front && back) cards.push({ front, back });
			} else if (node.type === 'clozeCard') {
				cards.push(...expandCloze(node.attrs?.text || ''));
			}
			if (Array.isArray(node.content)) node.content.forEach(walk);
		}
		if (Array.isArray(doc?.content)) doc.content.forEach(walk);
		return cards;
	} catch {
		return [];
	}
}

function splitDatetime(v) {
	if (!v) return { date: '', hour: '', minute: '' };
	const date = v.slice(0, 10);
	const time = v.includes('T') ? v.slice(11, 16) : '';
	const [hour = '', minute = ''] = time.split(':');
	return { date, hour, minute };
}

export default function EntityDetail({ entityId: propId, tabId, isActive }) {
	const { id: paramId } = useParams();
	const id = propId || paramId;
	const navigate = useNavigate();
	const { updateTab, openEntity, closeTab, tabs } = useTabs();
	const confirm = useConfirm();
	const toast = useToast();
	const [entity, setEntity] = useState(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState(null);
	const [linkOpen, setLinkOpen] = useState(false);
	const [candidates, setCandidates] = useState([]);
	const [linkSearch, setLinkSearch] = useState('');
	const [categories, setCategories] = useState([]);
	const [catMenuOpen, setCatMenuOpen] = useState(false);
	const [historyOpen, setHistoryOpen] = useState(false);
	const [versions, setVersions] = useState([]);
	const [appearanceOpen, setAppearanceOpen] = useState(false);
	const [editingTitle, setEditingTitle] = useState(false);
	const [titleDraft, setTitleDraft] = useState('');
	const [moreOpen, setMoreOpen] = useState(false);
	const [flashcardsOpen, setFlashcardsOpen] = useState(false);
	const [dueOpen, setDueOpen] = useState(false);
	const [duePos, setDuePos] = useState(null);
	// Time typed before a date exists (the API needs a date, so park it locally
	// until one is picked).
	const [pendingTime, setPendingTime] = useState(null);
	const [morePos, setMorePos] = useState(null);
	const [propertiesOpen, setPropertiesOpen] = useState(false);
	const [editorSaveState, setEditorSaveState] = useState('idle');
	const [propsPos, setPropsPos] = useState(null);
	const titleRef = useRef(null);
	const linkRef = useRef(null);
	const editorRef = useRef(null);
	const catRef = useRef(null);
	const moreRef = useRef(null);
	const dueRef = useRef(null);
	const appearanceRef = useRef(null);
	const propsRef = useRef(null);
	// Latest known updated_at, kept fresh after every save (used for conflict checks).
	const expectedUpdatedAtRef = useRef(null);
	// Always-current entity id, so in-flight fetches can detect navigation.
	const idRef = useRef(id);
	useEffect(() => {
		idRef.current = id;
	}, [id]);
	// Last card set (front/back list) synced for this entity; cards sync only
	// when the note's flashcard/cloze blocks actually changed.
	const syncedCardsRef = useRef(null);
	const syncedCardsEntityRef = useRef(null);
	useEffect(() => {
		syncedCardsRef.current = null;
		syncedCardsEntityRef.current = null;
	}, [id]);

	// Per-instance origin tags our own broadcasts so this detail view skips
	// its own echo (local state was already updated) while other views apply
	// the scoped patch.
	const originRef = useRef(null);
	if (originRef.current === null) originRef.current = `entity-detail-${++detailOriginSeq}`;
	const entityRef = useRef(entity);
	entityRef.current = entity;
	const staleOnActivateRef = useRef(false);
	// Bumped whenever this view changes or applies a patch, so an in-flight
	// GET /:id that started before the change can't overwrite it.
	const entityEpochRef = useRef(0);

	// Scoped broadcast: attach origin + source tab so this detail view can
	// ignore its own saves while other listeners apply/refresh.
	function notifyChanged(extra = {}) {
		dispatchEntityChanged({
			origin: originRef.current,
			...(tabId ? { source: tabId } : {}),
			...extra,
		});
	}

	async function syncCardsIfChanged(entityId, content) {
		const cards = extractCards(content);
		const sig = JSON.stringify(cards);
		if (syncedCardsEntityRef.current === entityId && syncedCardsRef.current === sig)
			return false;
		try {
			await api.syncCards(entityId, cards);
			syncedCardsEntityRef.current = entityId;
			syncedCardsRef.current = sig;
			return true;
		} catch {
			return false;
		}
	}

	// A draft flushed on reconnect was already written with our ifUpdatedAt —
	// adopt its new revision so the editor's retry can't 409 against our own draft.
	useEffect(
		() =>
			onDraftFlushed((e) => {
				const detail = e.detail;
				if (!detail || detail.entityId !== idRef.current) return;
				if (detail.updated_at) expectedUpdatedAtRef.current = detail.updated_at;
			}),
		[],
	);

	useEffect(() => {
		if (!isActive) return;
		requestAnimationFrame(() => {
			const ed = editorRef.current;
			if (ed) ed.focus();
		});
	}, [isActive]);

	async function refreshEntity() {
		const fetchId = id;
		const epoch = entityEpochRef.current;
		try {
			const data = await api.getEntity(fetchId);
			// Navigated to a different entity while this fetch was in flight
			// (e.g. delete → jump to parent) — applying it would clobber the view.
			if (idRef.current !== fetchId) return;
			// An event/save landed while this GET was in flight — refetch so a
			// stale response can never overwrite a newer local patch.
			if (entityEpochRef.current !== epoch) {
				refreshEntity();
				return;
			}
			// Ignore responses that raced behind a newer local save (e.g. rapid
			// typing in the due popover) — applying them would revert the inputs.
			if (
				expectedUpdatedAtRef.current &&
				data.updated_at &&
				data.updated_at < expectedUpdatedAtRef.current
			)
				return;
			// Offline-first: if a local draft exists and is newer than the server copy, surface it
			const draft = getDraft(id);
			if (draft) {
				if (draft.content) data.content = draft.content;
				if (draft.patches) Object.assign(data, draft.patches);
			}
			expectedUpdatedAtRef.current = data.updated_at || null;
			setEntity(data);
			setError(null);
			if (tabId && updateTab) {
				updateTab(tabId, { title: data.title, entityType: data.type, status: data.status });
			}
		} catch (err) {
			// Offline: keep showing the last-known state if we already have one
			if (!entity) setError(err.message);
		}
	}

	async function loadEntity() {
		setLoading(true);
		// New entity — drop the previous one's timestamp so the stale-response
		// guard in refreshEntity doesn't skip loading an "older" entity.
		expectedUpdatedAtRef.current = null;
		await refreshEntity();
		api.getCategories()
			.then(setCategories)
			.catch(() => {});
		setLoading(false);
	}

	useEffect(() => {
		staleOnActivateRef.current = false;
		loadEntity();
	}, [id]);
	// Scoped metadata events update local state (or ignore unrelated entities)
	// instead of GET /:id. Own broadcasts are skipped entirely; other-entity
	// saves only matter when that entity is shown here (our links, backlinks
	// or breadcrumb ancestors). Plain events (create/delete/import/trash/link
	// changes) still refresh; hidden tabs defer to activation.
	useEffect(() => {
		function handleChanged(ev) {
			const detail = ev?.detail ?? null;
			const kind = classifyEntityChange(detail);
			// Own broadcasts (valid scoped details) already applied locally.
			if (
				kind !== 'plain' &&
				(detail.origin === originRef.current ||
					(tabId && detail.source === tabId))
			)
				return;
			if (kind === 'timelineOnly' || kind === 'reorder' || kind === 'columns') return;
			const current = entityRef.current;
			let relevant = true;
			if (kind === 'links') {
				relevant = !!(
					current &&
					(detail.entityId === current.id || detail.targetId === current.id)
				);
			} else if (kind === 'contentOnly') {
				relevant = detail.entityId === id;
			} else if (kind === 'patch') {
				if (!current || detail.entityId === current.id) relevant = true;
				else if (isLinkedToEntity(current, detail.entityId)) relevant = true;
				else
					relevant =
						'parent_id' in detail.patch &&
						(current.ancestors || []).some((a) => a.id === detail.entityId);
			}
			// kind === 'plain' (plain event OR unknown/missing-field detail):
			// relevant, so it is handled below with a full refresh.
			if (!relevant) return;
			entityEpochRef.current += 1;
			if (!isActive) {
				staleOnActivateRef.current = true;
				return;
			}
			if (kind === 'plain' || kind === 'links' || kind === 'contentOnly') {
				refreshEntity();
				return;
			}
			if (kind === 'patch') {
				if (detail.entityId === id) {
					if (detail.patch.updated_at) {
						const prevTs = expectedUpdatedAtRef.current;
						if (!prevTs || detail.patch.updated_at > prevTs) {
							expectedUpdatedAtRef.current = detail.patch.updated_at;
						}
					}
					if ('parent_id' in detail.patch) {
						setEntity((prev) =>
							prev && prev.id === id ? { ...prev, ...detail.patch } : prev,
						);
						refreshEntity();
						return;
					}
					setEntity((prev) =>
						prev && prev.id === id ? { ...prev, ...detail.patch } : prev,
					);
					if ('title' in detail.patch && tabId && updateTab) {
						updateTab(tabId, { title: detail.patch.title });
					}
					return;
				}
				if (
					'parent_id' in detail.patch &&
					(current?.ancestors || []).some((a) => a.id === detail.entityId)
				) {
					refreshEntity();
					return;
				}
				setEntity((prev) => patchLinkedRefs(prev, detail));
				return;
			}
			refreshEntity();
		}
		return onEntityChanged(handleChanged);
	}, [id, tabId, isActive]);
	useEffect(() => {
		if (!isActive || !staleOnActivateRef.current) return;
		staleOnActivateRef.current = false;
		refreshEntity();
	}, [isActive]);

	// If the due date changed externally (reload, other device), drop any locally
	// parked pending time so it can't resurrect onto the new date.
	useEffect(() => {
		setPendingTime(null);
	}, [entity?.due_date]);

	useEffect(() => {
		if (!linkOpen) {
			setLinkSearch('');
			return;
		}
		// Lightweight options list — the picker only needs id/title/type/icon.
		api.getPickerEntities()
			.then(setCandidates)
			.catch(() => {});
	}, [linkOpen]);

	useEffect(() => {
		if (!historyOpen || !entity) return;
		api.getVersions(entity.id)
			.then(setVersions)
			.catch(() => setVersions([]));
	}, [historyOpen, entity]);

	useEffect(() => {
		function handleClick(e) {
			// portals render outside the refs, so check portal nodes too
			const inDuePortal = e.target.closest('.detail-due-popover');
			const inMorePortal = e.target.closest('.detail-more-menu');
			const inPropsPortal = e.target.closest('.detail-props-popover');
			if (linkRef.current && !linkRef.current.contains(e.target)) setLinkOpen(false);
			if (catRef.current && !catRef.current.contains(e.target)) setCatMenuOpen(false);
			if (moreRef.current && !moreRef.current.contains(e.target) && !inMorePortal)
				setMoreOpen(false);
			if (dueRef.current && !dueRef.current.contains(e.target) && !inDuePortal)
				setDueOpen(false);
			if (propsRef.current && !propsRef.current.contains(e.target) && !inPropsPortal)
				setPropertiesOpen(false);
			if (appearanceRef.current && !appearanceRef.current.contains(e.target)) {
				if (!moreRef.current || !moreRef.current.contains(e.target))
					setAppearanceOpen(false);
			}
		}
		if (linkOpen || catMenuOpen || moreOpen || dueOpen || appearanceOpen || propertiesOpen) {
			document.addEventListener('mousedown', handleClick);
			return () => document.removeEventListener('mousedown', handleClick);
		}
	}, [linkOpen, catMenuOpen, moreOpen, dueOpen, appearanceOpen, propertiesOpen]);

	useEffect(() => {
		if (!dueOpen || !dueRef.current) return;
		const btn = dueRef.current.querySelector('.detail-due-trigger');
		if (!btn) return;
		const r = btn.getBoundingClientRect();
		setDuePos({ left: r.left, top: r.bottom + 6 });
	}, [dueOpen]);

	useEffect(() => {
		if (!moreOpen || !moreRef.current) return;
		const btn = moreRef.current.querySelector('.detail-more-btn');
		if (!btn) return;
		const r = btn.getBoundingClientRect();
		setMorePos({ left: r.right - 180, top: r.bottom + 6 });
	}, [moreOpen]);

	useEffect(() => {
		if (!propertiesOpen || !moreRef.current) return;
		const btn = moreRef.current.querySelector('.detail-more-btn');
		if (!btn) return;
		const r = btn.getBoundingClientRect();
		setPropsPos({ left: r.right - 320, top: r.bottom + 6 });
	}, [propertiesOpen]);

	useEffect(() => {
		if (editingTitle && titleRef.current) titleRef.current.focus();
	}, [editingTitle]);

	// `:w` command → flush the editor's pending content immediately
	useEffect(() => onSaveNow(() => editorRef.current?.saveNow?.()), []);

	async function handleSave(content) {
		if (!entity) return;
		const baseUpdatedAt = expectedUpdatedAtRef.current || undefined;
		try {
			const updated = await api.updateEntity(entity.id, {
				content,
				ifUpdatedAt: baseUpdatedAt,
			});
			if (updated?.updated_at) {
				expectedUpdatedAtRef.current = updated.updated_at;
				setEntity((prev) =>
					prev && prev.id === entity.id
						? { ...prev, updated_at: updated.updated_at }
						: prev,
				);
			}
			clearDraft(entity.id);
			// Wait for the card sync first so listeners (Review, etc.) that refresh
			// when this event fires see the new card set. The event carries the
			// saved summary so list views can patch previews/updated_at/tab order
			// locally without refetching whole lists.
			const cardsChanged = await syncCardsIfChanged(entity.id, content);
			notifyChanged({
				entityId: entity.id,
				contentOnly: true,
				updatedAt: updated?.updated_at || null,
				content,
				cardsChanged,
			});
		} catch (err) {
			// Another tab changed this note since we loaded it — ask before overwriting.
			if (err.status === 409) {
				const current = err.data?.current;
				// Our own reconnect flush (or a timed-out request that actually landed)
				// already saved exactly this content — adopt its revision, no prompt.
				if (current && current.content === content) {
					if (current.updated_at) expectedUpdatedAtRef.current = current.updated_at;
					clearDraft(entity.id);
					dispatchEntityChanged();
					try {
						await api.syncCards(entity.id, extractCards(content));
					} catch {}
					return;
				}
				// The expected revision moved while this request was in flight (a
				// draft flush finished first) — retry instead of prompting ourselves.
				if (
					baseUpdatedAt &&
					expectedUpdatedAtRef.current &&
					expectedUpdatedAtRef.current !== baseUpdatedAt
				) {
					throw err;
				}
				const ok = await confirm(
					'This note was changed elsewhere while you were editing. Overwrite those changes?',
					{ title: 'Save conflict', confirmLabel: 'Overwrite' },
				);
				if (ok) {
					const updated = await api.updateEntity(entity.id, { content });
					if (updated?.updated_at) {
						expectedUpdatedAtRef.current = updated.updated_at;
						setEntity((prev) =>
							prev && prev.id === entity.id
								? { ...prev, updated_at: updated.updated_at }
								: prev,
						);
					}
					clearDraft(entity.id);
					const cardsChanged = await syncCardsIfChanged(entity.id, content);
					notifyChanged({
						entityId: entity.id,
						contentOnly: true,
						updatedAt: updated?.updated_at || null,
						content,
						cardsChanged,
					});
				} else {
					toast('Discarded your unsaved edits — reloading the latest version', 'warning');
					window.location.reload();
				}
				return;
			}
			// Offline-first: persist the draft locally so a browser close doesn't lose it
			setDraft(entity.id, content, baseUpdatedAt);
			// Reject so TipTapEditor's retry loop keeps the draft safe
			throw err;
		}
	}

	// Field-level update (title, completion, category, due date, recurrence, tags).
	// Applied optimistically to local state FIRST so controlled inputs (due date /
	// time) keep up with typing instead of snapping back while the server round-trip
	// completes. On failure, the change is kept locally as a draft patch and replayed.
	async function updateEntitySafe(id, patch) {
		entityEpochRef.current += 1;
		setEntity((prev) => (prev && prev.id === id ? { ...prev, ...patch } : prev));
		const baseUpdatedAt = expectedUpdatedAtRef.current || undefined;
		if (tabId && updateTab && patch.title !== undefined) {
			updateTab(tabId, { title: patch.title });
		}
		try {
			const updated = await api.updateEntity(id, patch);
			if (updated?.updated_at) {
				expectedUpdatedAtRef.current = updated.updated_at;
			}
			if (updated) {
				// Re-merge canonical server fields (minus the heavy body) so an
				// in-flight GET /:id can never leave the optimistic patch reverted.
				const { content, search_text, ...serverFields } = updated;
				setEntity((prev) =>
					prev && prev.id === id
						? { ...prev, ...serverFields, ...patch }
						: prev,
				);
			}
			clearDraft(id);
			// PUT returns compact {id, updated_at}; merge the known row + patch so
			// scoped listeners can upsert (e.g. Calendar when a due date is set)
			// and recurrence fallbacks see recurrence/due_date.
			const base = entityRef.current || {};
			const eventEntity = { ...base, ...(updated || {}), ...patch, id };
			dispatchEntityUpdate({
				entity: eventEntity,
				entityId: id,
				patch,
				entityType: eventEntity.type || 'note',
				source: tabId || originRef.current,
				origin: originRef.current,
			});
		} catch (err) {
			setDraftPatch(id, patch, baseUpdatedAt);
			// Keep the optimistic value on top of any fetch that raced the failure;
			// refreshEntity also overlays draft patches on top of server data.
			setEntity((prev) => (prev && prev.id === id ? { ...prev, ...patch } : prev));
			toast('Offline — change kept locally and will sync', 'warning');
		}
	}

	// Hue slider: optimistic locally, but debounce the PUT (a drag fires it
	// dozens of times — don't hammer the backend / refresh listeners)
	const colorTimerRef = useRef(null);
	useEffect(
		() => () => {
			if (colorTimerRef.current) clearTimeout(colorTimerRef.current);
		},
		[],
	);
	function saveColor(hue) {
		setEntity((prev) =>
			prev && prev.id === entity.id ? { ...prev, color: toHsl(hue) } : prev,
		);
		if (colorTimerRef.current) clearTimeout(colorTimerRef.current);
		colorTimerRef.current = setTimeout(() => {
			updateEntitySafe(entity.id, { color: toHsl(hue) });
		}, 350);
	}

	async function saveTitle() {
		if (!entity || !titleDraft.trim()) {
			setEditingTitle(false);
			return;
		}
		await updateEntitySafe(entity.id, { title: titleDraft.trim() });
		setEditingTitle(false);
	}

	async function createLink(targetId) {
		try {
			await api.createLink(entity.id, targetId);
			entityEpochRef.current += 1;
			const target = candidates.find((c) => c.id === targetId);
			setEntity((prev) => {
				if (!prev || prev.id !== entity.id) return prev;
				if ((prev.links || []).some((l) => l.id === targetId)) return prev;
				const row = target
					? {
							id: target.id,
							title: target.title,
							type: target.type || 'note',
							status: target.status || null,
							icon: target.icon || null,
						}
					: { id: targetId, title: 'Untitled', type: 'note', status: null };
				return { ...prev, links: [...(prev.links || []), row] };
			});
			setLinkOpen(false);
			dispatchEntityChanged({
				action: 'links',
				entityId: entity.id,
				targetId,
				source: tabId || originRef.current,
				origin: originRef.current,
			});
		} catch {}
	}

	async function deleteLink(targetId) {
		try {
			await api.deleteLink(entity.id, targetId);
			entityEpochRef.current += 1;
			setEntity((prev) => {
				if (!prev || prev.id !== entity.id) return prev;
				return {
					...prev,
					links: (prev.links || []).filter((l) => l.id !== targetId),
					backlinks: (prev.backlinks || []).filter((l) => l.id !== targetId),
				};
			});
			dispatchEntityChanged({
				action: 'links',
				entityId: entity.id,
				targetId,
				source: tabId || originRef.current,
				origin: originRef.current,
			});
		} catch {}
	}

	async function saveTags(tags) {
		await updateEntitySafe(entity.id, { tags: normalizeTags(tags) });
	}

	async function restoreVersion(versionId) {
		try {
			await api.restoreVersion(entity.id, versionId);
			setHistoryOpen(false);
			notifyChanged();
			refreshEntity();
		} catch {}
	}

	async function deleteEntity() {
		const ok = await confirm(`Delete "${entity.title}"?`, {
			title: 'Delete entity',
			confirmLabel: 'Delete',
		});
		if (!ok) return;
		try {
			await api.deleteEntity(entity.id);
			toast(`Deleted "${entity.title}"`, 'success', {
				label: 'Undo',
				onClick: () => {
					api.restoreEntity(entity.id)
						.then(() => notifyChanged())
						.catch(() => {});
				},
			});
			notifyChanged();
			// If this is a sub-page, land on its parent instead of going back/blank
			const parent = entity.ancestors?.[entity.ancestors.length - 1];
			if (entity.parent_id && parent) {
				openEntity(entity.parent_id, parent.title, 'note', null, false);
				return;
			}
			const tab = tabs.find((t) => t.id === tabId);
			if (tab && tab.type === 'entity') {
				closeTab(tabId);
			} else {
				navigate(-1);
			}
		} catch {}
	}

	async function createSubpage() {
		if (!entity) return;
		try {
			const child = await api.createEntity({
				type: 'note',
				title: 'Untitled',
				parent_id: entity.id,
			});
			notifyChanged();
			openEntity(child.id, child.title, 'note', null, false);
		} catch (err) {
			toast(`Failed to create subpage: ${err.message}`, 'error');
		}
	}

	async function duplicateEntity() {
		if (!entity) return;
		try {
			const copy = await api.duplicateEntity(entity.id);
			notifyChanged();
			openEntity(copy.id, copy.title, copy.type, copy.status, false);
			toast('Page duplicated', 'success');
		} catch (err) {
			toast(`Duplicate failed: ${err.message}`, 'error');
		}
	}

	async function saveAsTemplate() {
		if (!entity) return;
		try {
			await api.createTemplate({
				name: entity.title,
				icon: entity.icon || null,
				content: entity.content,
				props: entity.props || {},
				category_id: entity.category_id || null,
			});
			toast('Saved as template', 'success');
		} catch (err) {
			toast(`Save failed: ${err.message}`, 'error');
		}
	}

	const [planning2357, setPlanning2357] = useState(false);

	// 2357 study plan: deterministic session dates from the entity's Exam
	// prop become review tasks (due-dated, tagged, backlinked). Past sessions
	// are skipped; Undo permanently removes what was just created.
	async function plan2357() {
		if (!entity || planning2357) return;
		setPlanning2357(true);
		try {
			const plan = await api.planStudy2357(entity.id);
			const upcoming = (plan.sessions || []).filter((s) => !s.past);
			if (upcoming.length === 0) {
				toast('All 2357 sessions for this exam are already past', 'info');
				return;
			}
			const created = [];
			for (const s of upcoming) {
				const task = await api.createEntity({
					type: 'task',
					title: `Review: ${entity.title} (2357 #${s.n}/5)`,
					due_date: s.date,
					tags: ['2357'],
				});
				created.push(task.id);
				try {
					await api.createLink(entity.id, task.id);
				} catch {}
			}
			dispatchEntityChanged();
			toast(
				`Planned ${created.length} review session${created.length === 1 ? '' : 's'} for ${plan.exam_date}`,
				'success',
				{
					label: 'Undo',
					onClick: async () => {
						for (const id of created) {
							try {
								await api.permanentDelete(id);
							} catch {}
						}
						dispatchEntityChanged();
					},
				},
			);
		} catch (err) {
			toast(`2357 planning failed: ${err.message}`, 'error');
		} finally {
			setPlanning2357(false);
		}
	}

	if (loading) return <div className="loading">Loading...</div>;
	if (error) return <div className="error-message">{error}</div>;
	if (!entity) return <div className="error-message">Not found</div>;

	const linkedIds = new Set(
		[...(entity.links || []), ...(entity.backlinks || [])].map((l) => l.id),
	);
	const available = candidates.filter((e) => e.id !== entity.id && !linkedIds.has(e.id));
	const linkQuery = linkSearch.trim().toLowerCase();
	const filtered = linkQuery
		? available.filter((e) => e.title.toLowerCase().includes(linkQuery))
		: available;
	const visibleLinks = filtered.slice(0, LINK_PICKER_CAP);

	const dueLabel = (() => {
		if (!entity?.due_date) return 'Due';
		try {
			const d = new Date(entity.due_date);
			if (Number.isNaN(d.getTime())) return entity.due_date.slice(0, 10);
			const datePart = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
			const hasTime = entity.due_date.includes('T');
			if (hasTime) {
				const hm = entity.due_date.slice(11, 16);
				return `${datePart} ${hm}`;
			}
			return datePart;
		} catch {
			return 'Due';
		}
	})();

	return (
		<div className="entity-detail">
			<div className="entity-detail-topbar">
				<button className="detail-back" onClick={() => navigate(-1)}>
					<ArrowLeft size={13} />
					Back
				</button>
				<span className="entity-badge">{entity.type}</span>
				<span className="entity-date">
					{new Date(entity.updated_at).toLocaleDateString('en-US', {
						month: 'short',
						day: 'numeric',
						year: 'numeric',
					})}
				</span>
				<span className="detail-topbar-spacer" />
				{editorSaveState !== 'idle' && (
					<span className={`editor-save-state ${editorSaveState}`}>
						{editorSaveState === 'saving'
							? 'Saving…'
							: editorSaveState === 'error'
								? 'Unsaved'
								: 'Saved'}
					</span>
				)}
				<div className="link-dropdown" ref={linkRef}>
					<button className="detail-action" onClick={() => setLinkOpen(!linkOpen)}>
						Links{entity.links.length > 0 && ` (${entity.links.length})`}
					</button>
					{linkOpen && (
						<div className="link-dropdown-menu">
							<input
								className="link-dropdown-search"
								placeholder="Search..."
								value={linkSearch}
								onChange={(e) => setLinkSearch(e.target.value)}
								autoFocus
							/>
							{filtered.length > LINK_PICKER_CAP && (
								<div className="link-dropdown-count">
									{linkQuery
										? `Showing first ${LINK_PICKER_CAP} of ${filtered.length} matches`
										: `Showing first ${LINK_PICKER_CAP} of ${filtered.length} — type to filter`}
								</div>
							)}
							<div className="link-dropdown-list">
								{visibleLinks.length === 0 ? (
									<div className="link-dropdown-empty">
										{linkQuery ? 'No matches' : 'No entities found'}
									</div>
								) : (
									visibleLinks.map((e) => (
										<div
											key={e.id}
											className="link-dropdown-item"
											onClick={() => createLink(e.id)}
										>
											<span className={`entity-type-badge ${e.type}`}>
												{e.type}
											</span>
											{e.title}
										</div>
									))
								)}
							</div>
						</div>
					)}
				</div>
				<div className="detail-more-wrap" ref={moreRef}>
					<button
						className="detail-action detail-more-btn"
						onClick={() => setMoreOpen(!moreOpen)}
						title="More"
					>
						<MoreHorizontal size={14} /> More
					</button>
					{moreOpen &&
						morePos &&
						createPortal(
							<div
								className="detail-more-menu"
								style={{ left: morePos.left, top: morePos.top }}
							>
								<button
									className="detail-more-item"
									onClick={() => {
										setHistoryOpen(!historyOpen);
										if (historyOpen) setVersions([]);
										setMoreOpen(false);
									}}
								>
									<History size={13} /> History
								</button>
								<button
									className="detail-more-item"
									onClick={() => {
										setAppearanceOpen(!appearanceOpen);
										setMoreOpen(false);
									}}
								>
									<Smile size={13} /> Icon / Cover
								</button>
								<button
									className="detail-more-item"
									onClick={() => {
										setMoreOpen(false);
										setPropertiesOpen(true);
									}}
								>
									<Plus size={13} /> Properties
									{Object.keys(entity.props || {}).length > 0 &&
										` (${Object.keys(entity.props).length})`}
								</button>
								{entity.type === 'note' && (
									<button
										className="detail-more-item"
										onClick={() => {
											createSubpage();
											setMoreOpen(false);
										}}
									>
										<Plus size={13} /> New subpage
									</button>
								)}
								{entity.type === 'note' && (
									<button
										className="detail-more-item"
										onClick={() => {
											setFlashcardsOpen(true);
											setMoreOpen(false);
										}}
									>
										<Sparkles size={13} /> Generate flashcards
									</button>
								)}
								{(entity.props?.Exam || entity.props?.exam) && (
									<button
										className="detail-more-item"
										disabled={planning2357}
										onClick={() => {
											setMoreOpen(false);
											plan2357();
										}}
									>
										<CalendarClock size={13} />{' '}
										{planning2357 ? 'Planning…' : 'Plan 2357'}
									</button>
								)}
								<button
									className="detail-more-item"
									onClick={() => {
										duplicateEntity();
										setMoreOpen(false);
									}}
								>
									<Copy size={13} /> Duplicate
								</button>
								<button
									className="detail-more-item"
									onClick={() => {
										saveAsTemplate();
										setMoreOpen(false);
									}}
								>
									<BookmarkPlus size={13} /> Save as template
								</button>
							</div>,
							document.body,
						)}
					{propertiesOpen &&
						propsPos &&
						createPortal(
							<div
								ref={propsRef}
								className="detail-props-popover"
								style={{ left: propsPos.left, top: propsPos.top }}
							>
								<div className="detail-props-popover-title">Properties</div>
								<PropertyEditor
									key={entity.id}
									props={entity.props || {}}
									onChange={(props) => updateEntitySafe(entity.id, { props })}
								/>
							</div>,
							document.body,
						)}
				</div>
				<button
					className="detail-action detail-star"
					onClick={() =>
						updateEntitySafe(entity.id, { favorited: entity.favorited ? 0 : 1 })
					}
					title={entity.favorited ? 'Remove from favorites' : 'Add to favorites'}
				>
					<Star size={13} className={entity.favorited ? 'star-on' : ''} />
				</button>
				<button className="detail-action detail-delete" onClick={deleteEntity}>
					Delete
				</button>
			</div>

			{entity.type === 'note' && (
				<div className="entity-breadcrumb">
					<span className="crumb" onClick={() => navigate('/notes')}>
						Workspace
					</span>
					{(entity.ancestors || []).map((a) => (
						<span key={a.id} className="crumb">
							<ChevronRight size={12} className="crumb-sep" />
							<span
								className="crumb-link"
								onClick={(e) =>
									openEntity(
										a.id,
										a.title,
										a.type || 'note',
										a.status,
										e.shiftKey,
									)
								}
							>
								{a.title}
							</span>
						</span>
					))}
					<span className="crumb crumb-current">
						<ChevronRight size={12} className="crumb-sep" />
						{entity.title}
					</span>
				</div>
			)}

			{historyOpen && (
				<div className="history-panel">
					<div className="history-panel-title">Version history</div>
					{versions.length === 0 ? (
						<div className="history-empty">No previous versions yet.</div>
					) : (
						versions.map((v) => (
							<div key={v.id} className="history-row">
								<span className="history-date">
									{new Date(v.created_at).toLocaleString('en-US', {
										month: 'short',
										day: 'numeric',
										hour: 'numeric',
										minute: '2-digit',
									})}
								</span>
								<span className="history-title">{v.title || ''}</span>
								<button
									className="history-restore"
									onClick={() => restoreVersion(v.id)}
								>
									Restore
								</button>
							</div>
						))
					)}
				</div>
			)}

			{appearanceOpen && (
				<div className="detail-appearance" ref={appearanceRef}>
					<div className="detail-appearance-title">Icon & cover</div>
					<label className="detail-appearance-label">Icon (emoji)</label>
					<input
						className="detail-appearance-input"
						value={entity.icon || ''}
						placeholder="e.g. 📝"
						onChange={(e) =>
							updateEntitySafe(entity.id, { icon: e.target.value || null })
						}
					/>
					<label className="detail-appearance-label">Cover image URL</label>
					<input
						className="detail-appearance-input"
						value={entity.cover || ''}
						placeholder="https://… or /uploads/…"
						onChange={(e) =>
							updateEntitySafe(entity.id, { cover: e.target.value || null })
						}
					/>
					{entity.due_date && (
						<>
							<label className="detail-appearance-label">
								Event color{' '}
								<span className="detail-appearance-sub">
									(overrides the category color on calendars)
								</span>
							</label>
							{(() => {
								const cat = categories.find((c) => c.id === entity.category_id);
								const cur = hueOf(entity.color);
								return (
									<>
										<div className="detail-appearance-hues">
											{HUES.map((h) => (
												<button
													key={h}
													className={`hue-dot${cur === h ? ' active' : ''}`}
													style={{
														background: `hsl(${h} var(--ev-s) var(--ev-l))`,
													}}
													onClick={() =>
														updateEntitySafe(entity.id, {
															color: toHsl(h),
														})
													}
													title={`Hue ${h}°`}
												/>
											))}
										</div>
										<input
											className="detail-appearance-hue-slider"
											type="range"
											min="0"
											max="359"
											value={cur ?? 4}
											onChange={(e) => saveColor(Number(e.target.value))}
										/>
										<button
											className="detail-appearance-clear"
											disabled={cur === null}
											onClick={() =>
												updateEntitySafe(entity.id, { color: null })
											}
										>
											Use category color
										</button>
									</>
								);
							})()}
						</>
					)}
					<button
						className="detail-appearance-clear"
						onClick={() => {
							updateEntitySafe(entity.id, { icon: null });
							updateEntitySafe(entity.id, { cover: null });
						}}
					>
						Clear icon & cover
					</button>
				</div>
			)}

			{entity.cover && (
				<div className="entity-cover" style={{ backgroundImage: `url(${entity.cover})` }}>
					<button
						className="entity-cover-remove"
						title="Remove cover"
						onClick={() => updateEntitySafe(entity.id, { cover: null })}
					>
						<X size={14} />
					</button>
				</div>
			)}

			<div className="entity-detail-centered">
				<div className="entity-detail-options">
					<label className="detail-checkbox">
						<input
							type="checkbox"
							checked={!!entity.completed}
							onChange={(e) =>
								updateEntitySafe(entity.id, {
									completed: e.target.checked ? 1 : 0,
								})
							}
						/>
						<span className="detail-checkbox-visual" />
					</label>
					{entity.icon && <span className="entity-detail-icon">{entity.icon}</span>}
					{editingTitle ? (
						<input
							ref={titleRef}
							className="detail-title-input"
							value={titleDraft}
							onChange={(e) => setTitleDraft(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === 'Enter') saveTitle();
								if (e.key === 'Escape') setEditingTitle(false);
							}}
							onBlur={saveTitle}
						/>
					) : (
						<div
							className={`entity-detail-title${entity.completed ? ' done' : ''}`}
							onClick={() => {
								setEditingTitle(true);
								setTitleDraft(entity.title);
							}}
						>
							{entity.title}
						</div>
					)}
					<div className="detail-opt-sep" />
					<div className="detail-category" ref={catRef}>
						<button
							className="detail-category-trigger"
							onClick={() => setCatMenuOpen(!catMenuOpen)}
						>
							{entity.category_id ? (
								<>
									<span
										className="detail-category-dot"
										style={{
											background: catColor(
												categories.find((c) => c.id === entity.category_id),
											),
										}}
									/>
									{categories.find((c) => c.id === entity.category_id)?.name ||
										'Category'}
								</>
							) : (
								'No category'
							)}
							<span className="detail-category-arrow">▾</span>
						</button>
						{catMenuOpen && (
							<div className="detail-category-menu">
								<button
									className="detail-category-option none"
									onClick={() => {
										updateEntitySafe(entity.id, { category_id: null });
										setCatMenuOpen(false);
									}}
								>
									None
								</button>
								{categories.map((cat) => (
									<button
										key={cat.id}
										className="detail-category-option"
										onClick={() => {
											updateEntitySafe(entity.id, { category_id: cat.id });
											setCatMenuOpen(false);
										}}
									>
										<span
											className="detail-category-dot"
											style={{ background: catColor(cat) }}
										/>
										{cat.name}
									</button>
								))}
							</div>
						)}
					</div>
					<TagEditor
						tags={parseTags(entity.tags)}
						onChange={(tags) => {
							if (!tags.length && !parseTags(entity.tags).length) return;
							saveTags(tags);
						}}
					/>
					<div className="detail-due-wrap" ref={dueRef}>
						<button
							className={`detail-due-trigger${entity.due_date ? ' has-value' : ''}`}
							onClick={() => setDueOpen(!dueOpen)}
							title="Due date"
						>
							<CalendarClock size={12} />
							{dueLabel}
							<span className="detail-due-arrow">▾</span>
						</button>
						{dueOpen &&
							duePos &&
							createPortal(
								<div
									className="detail-due-popover"
									style={{ left: duePos.left, top: duePos.top }}
								>
									<div className="detail-due-popover-title">Due date</div>
									<div className="detail-due-popover-row">
										<input
											className="detail-input detail-date"
											type="date"
											value={splitDatetime(entity.due_date).date}
											onChange={(e) => {
												const d = e.target.value;
												if (!d) {
													updateEntitySafe(entity.id, { due_date: null });
													return;
												}
												const time =
													pendingTime ||
													(entity.due_date?.includes('T')
														? entity.due_date.slice(11, 16)
														: '');
												setPendingTime(null);
												updateEntitySafe(entity.id, {
													due_date: time ? `${d}T${time}` : d,
												});
											}}
										/>
									</div>
									<div className="detail-due-popover-row">
										<input
											className="detail-input detail-time"
											type="time"
											value={
												pendingTime ??
												(entity.due_date?.includes('T')
													? entity.due_date.slice(11, 16)
													: '')
											}
											onChange={(e) => {
												const val = e.target.value; // "HH:MM" or ""
												const date = splitDatetime(entity.due_date).date;
												if (!date) {
													// No date yet — keep the typed time visible locally
													setPendingTime(val || null);
													return;
												}
												updateEntitySafe(entity.id, {
													due_date: val ? `${date}T${val}` : date,
												});
											}}
										/>
									</div>
									<div className="detail-due-popover-row">
										<select
											className="detail-input detail-recurrence-select"
											value={entity.recurrence || ''}
											onChange={(e) =>
												updateEntitySafe(entity.id, {
													recurrence: e.target.value || null,
												})
											}
											title="Repeat after completion"
										>
											<option value="">No repeat</option>
											<option value="daily">Daily</option>
											<option value="weekdays">Every weekday</option>
											<option value="weekly">Weekly</option>
											<option value="biweekly">Every 2 weeks</option>
											<option value="monthly">Monthly</option>
											<option value="yearly">Yearly</option>
										</select>
									</div>
									<button
										className="detail-due-clear"
										onClick={() => {
											setPendingTime(null);
											updateEntitySafe(entity.id, {
												due_date: null,
												recurrence: null,
											});
											setDueOpen(false);
										}}
									>
										Clear
									</button>
								</div>,
								document.body,
							)}
					</div>
					{entity.status && (
						<span className={`status-badge ${entity.status}`}>
							{entity.status.replace('_', ' ')}
						</span>
					)}
					{entity.links.length > 0 && (
						<div className="detail-link-tags">
							{entity.links.map((link) => (
								<span key={link.id} className="link-tag">
									<span
										className="link-tag-content"
										onClick={(e) => {
											openEntity(
												link.id,
												link.title,
												link.type || 'note',
												link.status,
												e.shiftKey,
											);
										}}
									>
										<span className={`entity-type-badge ${link.type}`}>
											{link.type}
										</span>
										{link.title}
									</span>
									<button
										className="link-tag-remove"
										title="Remove link"
										aria-label="Remove link"
										onClick={() => deleteLink(link.id)}
									>
										<X size={12} strokeWidth={1.75} />
									</button>
								</span>
							))}
						</div>
					)}
					{entity.backlinks && entity.backlinks.length > 0 && (
						<div className="detail-backlinks">
							<span className="detail-backlinks-label">Linked from</span>
							{entity.backlinks.map((link) => (
								<span
									key={link.id}
									className="link-tag backlink"
									onClick={(e) => {
										openEntity(
											link.id,
											link.title,
											link.type || 'note',
											link.status,
											e.shiftKey,
										);
									}}
								>
									<span className={`entity-type-badge ${link.type}`}>
										{link.type}
									</span>
									{link.title}
								</span>
							))}
						</div>
					)}
				</div>

				<div className="entity-detail-body">
					<TipTapEditor
						ref={editorRef}
						key={entity.id}
						content={entity.content}
						onSave={handleSave}
						onSaveState={setEditorSaveState}
						onEntityNavigate={openEntity}
						entityId={entity.id}
					/>
				</div>
			</div>
			{flashcardsOpen && (
				<AiFlashcards
					entityId={entity.id}
					entityTitle={entity.title}
					onClose={() => setFlashcardsOpen(false)}
					onAppend={async (cards) =>
						(await editorRef.current?.insertFlashcards?.(cards)) ?? 0
					}
				/>
			)}
		</div>
	);
}
