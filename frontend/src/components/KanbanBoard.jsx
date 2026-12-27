import { useState, useEffect, useCallback, useRef, useMemo, memo } from 'react';
import { Plus, X, ArrowLeft, ArrowRight, ChevronUp, ChevronDown } from 'lucide-react';
import { api } from '../api.js';
import { entityDotColor } from '../color.js';
import {
	dispatchEntityChanged,
	dispatchEntityUpdate,
	applyEntityPatch,
} from '../events.js';
import useEntityChange from '../hooks/useEntityChange.js';
import { useTabs } from '../contexts/TabContext.jsx';
import { useConfirm } from '../confirm.jsx';
import { useToast } from '../toast.jsx';
import { setDraftPatch, clearDraft } from '../drafts.js';
import { parseTags } from '../tags.js';

// Rail colors rotate per column — drawn from the app's accent tokens.
const RAILS = ['var(--accent)', 'var(--accent-3)', 'var(--accent-2)'];

let kanbanOriginSeq = 0;

// Cards rendered per column before the "Show more" chunk footer appears.
// Keeps huge boards (thousands of tasks) from mounting every card at once.
const CHUNK = 50;
// Columns larger than this confirm before "Show all" renders every card (and
// inline add in such a column offers a toast action instead of force-rendering).
const SHOW_ALL_CONFIRM = 250;

const EMPTY_LIST = [];
const NO_CHILDREN = [];

function byPosition(a, b) {
	return (a.position ?? 0) - (b.position ?? 0);
}

function formatDate(dateStr) {
	if (!dateStr) return '';
	const datePart = dateStr.slice(0, 10);
	const timePart = dateStr.includes('T') ? dateStr.slice(11, 16) : '';
	const [y, m, d] = datePart.split('-').map(Number);
	const base = new Date(y, (m || 1) - 1, d || 1);
	const date = base.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
	if (timePart) {
		const [hh, mm] = timePart.split(':');
		const time = new Date(
			y,
			(m || 1) - 1,
			d || 1,
			parseInt(hh) || 0,
			parseInt(mm) || 0,
		).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
		return `${date} ${time}`;
	}
	return date;
}

// Classify a due date for the urgency chip on kanban cards.
function dueClass(dateStr, completed) {
	if (!dateStr || completed) return '';
	const d = new Date(dateStr);
	const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
	const days = Math.round((day(d) - day(new Date())) / 86400000);
	if (days < 0) return ' overdue';
	if (days <= 2) return ' soon';
	return '';
}

// One task card. Memoized so checkbox/subtask/drag state changes only re-render
// the affected card. Expand + draft state live in KanbanBoard (keyed by task
// id) so a card that unmounts (Show done hidden, column changes) keeps them.
const TaskCard = memo(function TaskCard({
	task,
	subtasks,
	category,
	prevStatus,
	nextStatus,
	isDragging,
	isDropTarget,
	isOpen,
	subDraft,
	onOpen,
	onToggleDone,
	onMove,
	onDelete,
	onDragStart,
	onDragEnd,
	onToggleSubtask,
	onCreateSubtask,
	onDeleteSubtask,
	onToggleExpand,
	onOpenSubtasks,
	onSetSubDraft,
}) {
	const open = isOpen;
	const draft = subDraft;
	const hasSubtasks = subtasks.length > 0;
	const doneCount = subtasks.reduce((n, c) => n + (c.completed ? 1 : 0), 0);

	async function submitSubtask() {
		const title = draft.trim();
		if (!title) return;
		try {
			await onCreateSubtask(task, title);
		} catch {
			// keep the draft so the user can retry
		}
	}

	return (
		<div
			className={`kanban-card${isDragging ? ' dragging' : ''}${isDropTarget ? ' drop-before' : ''}${task.completed ? ' done' : ''}`}
			data-id={task.id}
			draggable
			onDragStart={(e) => onDragStart(task, e)}
			onDragOver={(e) => {
				// targeting is computed by the column handler from
				// the cursor position — cards just allow the drop
				e.preventDefault();
			}}
			onDragEnd={onDragEnd}
			onClick={(e) => onOpen(task, e)}
		>
			<div className="kanban-card-actions" onClick={(e) => e.stopPropagation()}>
				{hasSubtasks ? (
					<button
						type="button"
						className="kanban-card-btn"
						onClick={(e) => {
							e.stopPropagation();
							onToggleExpand(task.id);
						}}
						title={open ? 'Hide subtasks' : 'Show subtasks'}
						aria-label={open ? 'Hide subtasks' : 'Show subtasks'}
						aria-expanded={open}
					>
						{open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
					</button>
				) : (
					<button
						type="button"
						className="kanban-card-btn"
						onClick={(e) => {
							e.stopPropagation();
							onOpenSubtasks(task.id);
						}}
						title="Add subtask"
						aria-label="Add subtask"
					>
						<Plus size={13} />
					</button>
				)}
				{prevStatus && (
					<button
						type="button"
						className="kanban-card-btn"
						onClick={(e) => {
							e.stopPropagation();
							onMove(task.id, prevStatus);
						}}
						title="Move left"
						aria-label="Move left"
					>
						<ArrowLeft size={13} />
					</button>
				)}
				{nextStatus && (
					<button
						type="button"
						className="kanban-card-btn"
						onClick={(e) => {
							e.stopPropagation();
							onMove(task.id, nextStatus);
						}}
						title="Move right"
						aria-label="Move right"
					>
						<ArrowRight size={13} />
					</button>
				)}
				<button
					type="button"
					className="kanban-card-btn kanban-card-delete"
					onClick={(e) => {
						e.stopPropagation();
						onDelete(task);
					}}
					title="Delete"
					aria-label="Delete task"
				>
					<X size={13} />
				</button>
			</div>
			<div className="kanban-card-title-row">
				<label className="kanban-checkbox" onClick={(e) => e.stopPropagation()}>
					<input
						type="checkbox"
						checked={!!task.completed}
						onChange={(e) => {
							e.stopPropagation();
							onToggleDone(task, e.target.checked ? 1 : 0);
						}}
					/>
					<span className="kanban-checkbox-visual" />
				</label>
				<div className={`kanban-card-title${task.completed ? ' done' : ''}`}>
					{task.title}
				</div>
			</div>
			<div className="kanban-card-meta">
				{task.due_date && (
					<span className={`kanban-due${dueClass(task.due_date, task.completed)}`}>
						{formatDate(task.due_date)}
					</span>
				)}
				{category && (
					<span
						className="cal-event-dot"
						title={category.name}
						style={{
							background: entityDotColor(task, category),
						}}
					/>
				)}
				{parseTags(task.tags).map((tag) => (
					<span key={tag} className="note-tag note-tag-hash kanban-card-tag">
						#{tag}
					</span>
				))}
				{hasSubtasks && (
					<span
						className={`kanban-sub-progress${doneCount === subtasks.length ? ' all' : ''}`}
						role="button"
						tabIndex={0}
						aria-expanded={open}
						aria-label={`${doneCount} of ${subtasks.length} subtasks done`}
						onClick={(e) => {
							e.stopPropagation();
							onToggleExpand(task.id);
						}}
						onKeyDown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								e.stopPropagation();
								onToggleExpand(task.id);
							}
						}}
						title={`${doneCount} of ${subtasks.length} subtasks done`}
					>
						{doneCount}/{subtasks.length}
					</span>
				)}
			</div>
			{open && (
				<div className="kanban-subtasks" onClick={(e) => e.stopPropagation()}>
					{subtasks.map((c) => (
						<div key={c.id} className="kanban-subtask-row">
							<label className="kanban-checkbox">
								<input
									type="checkbox"
									checked={!!c.completed}
									onChange={(e) => onToggleSubtask(c, e.target.checked ? 1 : 0)}
								/>
								<span className="kanban-checkbox-visual" />
							</label>
							<span
								className={`kanban-subtask-title${c.completed ? ' done' : ''}`}
								onClick={(e) => onOpen(c, e)}
							>
								{c.title}
							</span>
							<button
								type="button"
								className="kanban-card-btn kanban-card-delete"
								title="Delete subtask"
								aria-label={`Delete subtask ${c.title}`}
								onClick={() => onDeleteSubtask(c)}
							>
								<X size={12} strokeWidth={1.75} />
							</button>
						</div>
					))}
					<input
						className="kanban-subtask-add-input"
						placeholder="+ Add subtask"
						value={draft}
						autoFocus={!hasSubtasks}
						aria-label="Add subtask"
						onChange={(e) => onSetSubDraft(task.id, e.target.value)}
						onKeyDown={(e) => {
							if (e.key === 'Enter') submitSubtask();
							if (e.key === 'Escape') onSetSubDraft(task.id, '');
						}}
					/>
				</div>
			)}
		</div>
	);
});

// Windowed card list for one column: renders the first CHUNK cards plus a
// footer with "Showing N of M" / Show more (next chunk) / Show all. Columns
// with <= CHUNK visible tasks render with no footer at all. Limit + showAll
// live in KanbanBoard keyed by column id so they survive remounts/renames.
const KanbanCardList = memo(function KanbanCardList({
	tasks,
	columnId,
	columnName,
	limit,
	showAll,
	expanded,
	subDrafts,
	childrenByParent,
	categoryById,
	draggedId,
	dragOverTaskId,
	prevStatus,
	nextStatus,
	onOpen,
	onToggleDone,
	onMove,
	onDelete,
	onDragStart,
	onDragEnd,
	onToggleSubtask,
	onCreateSubtask,
	onDeleteSubtask,
	onToggleExpand,
	onOpenSubtasks,
	onSetSubDraft,
	onShowMore,
	onShowAll,
}) {
	const total = tasks.length;
	const shown = showAll || limit >= total ? total : limit;
	const nextCount = Math.min(CHUNK, total - shown);

	return (
		<>
			{tasks.slice(0, shown).map((task) => (
				<TaskCard
					key={task.id}
					task={task}
					subtasks={childrenByParent.get(task.id) || NO_CHILDREN}
					category={task.category_id ? categoryById.get(task.category_id) || null : null}
					prevStatus={prevStatus}
					nextStatus={nextStatus}
					isDragging={draggedId === task.id}
					isDropTarget={dragOverTaskId === task.id && draggedId !== task.id}
					isOpen={!!expanded[task.id]}
					subDraft={subDrafts[task.id] || ''}
					onOpen={onOpen}
					onToggleDone={onToggleDone}
					onMove={onMove}
					onDelete={onDelete}
					onDragStart={onDragStart}
					onDragEnd={onDragEnd}
					onToggleSubtask={onToggleSubtask}
					onCreateSubtask={onCreateSubtask}
					onDeleteSubtask={onDeleteSubtask}
					onToggleExpand={onToggleExpand}
					onOpenSubtasks={onOpenSubtasks}
					onSetSubDraft={onSetSubDraft}
				/>
			))}
			{total > shown && (
				<div
					className="kanban-more"
					role="group"
					aria-label={`More cards in ${columnName}`}
				>
					<span className="kanban-more-count" aria-live="polite">
						Showing {shown} of {total}
					</span>
					<div className="kanban-more-actions">
						<button
							type="button"
							className="kanban-show-more"
							aria-label={`Show ${nextCount} more cards in ${columnName}`}
							onClick={() => onShowMore(columnId)}
						>
							Show {nextCount} more
						</button>
						<button
							type="button"
							className="kanban-show-all"
							aria-label={`Show all ${total} cards in ${columnName}`}
							onClick={() => onShowAll(columnId, columnName, total)}
						>
							Show all
						</button>
					</div>
				</div>
			)}
		</>
	);
});

export default function KanbanBoard() {
	const [tasks, setTasks] = useState([]);
	const [columns, setColumns] = useState([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState(null);
	const [addingCol, setAddingCol] = useState(false);
	const [newColName, setNewColName] = useState('');
	const [addingTask, setAddingTask] = useState(null);
	const [newTaskTitle, setNewTaskTitle] = useState('');
	const [newTaskDate, setNewTaskDate] = useState('');
	const [newTaskHour, setNewTaskHour] = useState('');
	const [newTaskMinute, setNewTaskMinute] = useState('');
	const [editingCol, setEditingCol] = useState(null);
	const [editColName, setEditColName] = useState('');
	const [categories, setCategories] = useState([]);
	const [showDone, setShowDone] = useState(false);
	const [draggedId, setDraggedId] = useState(null);
	const [dragOverCol, setDragOverCol] = useState(null);
	const [dragOverTaskId, setDragOverTaskId] = useState(null);
	// Per-column chunk window keyed by column id (persists across re-renders,
	// renames and remounts; intentionally not persisted across reloads so huge
	// boards always start chunked).
	const [columnView, setColumnView] = useState({});
	// Subtask expand + draft state live here, keyed by task id, so a card that
	// unmounts (Show done hides it, column switch) keeps its expanded subtasks.
	const [expanded, setExpanded] = useState({});
	const [subDrafts, setSubDrafts] = useState({});
	const { openEntity } = useTabs();
	const confirm = useConfirm();
	const toast = useToast();
	const addInputRef = useRef(null);
	const editInputRef = useRef(null);
	const originRef = useRef(null);
	if (originRef.current === null) originRef.current = `kanban-${++kanbanOriginSeq}`;
	const changeVersionRef = useRef(0);

	// Refs give the memoized cards stable callbacks that still read the
	// latest board state without changing identity on every render.
	const tasksRef = useRef(tasks);
	tasksRef.current = tasks;
	const columnsRef = useRef(columns);
	columnsRef.current = columns;
	const draggedIdRef = useRef(null);
	const visibleCountsRef = useRef(new Map());
	const openEntityRef = useRef(openEntity);
	openEntityRef.current = openEntity;
	const confirmRef = useRef(confirm);
	confirmRef.current = confirm;
	const toastRef = useRef(toast);
	toastRef.current = toast;

	const fetchAll = useCallback(async () => {
		const version = changeVersionRef.current;
		try {
			const [cols, ts, cats] = await Promise.all([
				api.getColumns(),
				api.getEntities({ type: 'task' }),
				api.getCategories(),
			]);
			if (changeVersionRef.current !== version) {
				fetchAll();
				return;
			}
			setColumns(cols);
			setTasks(ts);
			setCategories(cats);
			setError(null);
		} catch (err) {
			if (changeVersionRef.current !== version) return;
			setError(err.message);
		} finally {
			if (changeVersionRef.current === version) setLoading(false);
		}
	}, []);

	useEffect(() => {
		fetchAll();
	}, [fetchAll]);
	// Scoped metadata events patch the one task row locally (completion moves
	// it in/out of the done filter, subtask completion updates the parent pill,
	// title/tags/due/parent edits re-render in place). Reorder and column events
	// refresh only this board (deferred while hidden); unrelated scoped events
	// are ignored; plain/unknown events refresh fully via the hook.
	useEntityChange(
		(detail, kind) => {
			if (kind === 'columns') return false;
			if (detail.origin && detail.origin === originRef.current) return true;
			if (kind === 'reorder') return false;
			if (kind === 'patch') {
				setTasks((prev) =>
					applyEntityPatch(prev, detail, {
						upsert: true,
						accept: (e) => e.type === 'task',
					}),
				);
			}
			// timelineOnly / contentOnly / links never change task cards.
			return true;
		},
		fetchAll,
		changeVersionRef,
	);

	useEffect(() => {
		if (addingCol && addInputRef.current) addInputRef.current.focus();
	}, [addingCol]);
	useEffect(() => {
		if (editingCol && editInputRef.current) editInputRef.current.focus();
	}, [editingCol]);

	const handleReorder = useCallback(
		async (draggedTaskId, targetStatus, targetTaskId) => {
			// Always compute ordering from the FULL task list (not the rendered
			// chunk), so reordering visible cards keeps hidden cards in place.
			const tasks = tasksRef.current;
			const columns = columnsRef.current;
			const dragged = tasks.find((t) => t.id === draggedTaskId);
			if (!dragged) return;
			const sourceStatus = dragged.status || columns[0]?.name;
			if (sourceStatus === targetStatus && draggedTaskId === targetTaskId) return;

			const getOrderedIds = (status) =>
				tasks
					.filter((t) => (t.status || columns[0]?.name) === status)
					.sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
					.map((t) => t.id);

			if (sourceStatus === targetStatus) {
				const ids = getOrderedIds(sourceStatus);
				const fromIdx = ids.indexOf(draggedTaskId);
				let toIdx = targetTaskId ? ids.indexOf(targetTaskId) : ids.length;
				if (fromIdx === -1 || toIdx === -1) return;
				if (fromIdx < toIdx) toIdx -= 1;
				// no-op if same position
				if (fromIdx === toIdx) return;
				ids.splice(fromIdx, 1);
				ids.splice(toIdx, 0, draggedTaskId);
				// optimistic: update positions locally
				setTasks((prev) =>
					prev.map((t) => {
						const idx = ids.indexOf(t.id);
						if (idx !== -1) return { ...t, position: idx };
						return t;
					}),
				);
				try {
					const res = await api.reorderEntities(targetStatus, ids);
					if (res?.updated_at && Array.isArray(res.updates)) {
						dispatchEntityChanged({
							action: 'reorder',
							source: 'kanban',
							origin: originRef.current,
							entityType: 'task',
							ids,
							updatedAt: res.updated_at,
							updates: res.updates,
						});
					} else {
						// Older backend without updated_at: fall back to a plain refresh
						// so timestamp-sorted views can't go stale.
						dispatchEntityChanged();
					}
				} catch {
					fetchAll();
				}
			} else {
				const sourceIds = getOrderedIds(sourceStatus).filter((id) => id !== draggedTaskId);
				const targetIds = getOrderedIds(targetStatus);
				let toIdx = targetTaskId ? targetIds.indexOf(targetTaskId) : targetIds.length;
				if (toIdx === -1) toIdx = targetIds.length;
				targetIds.splice(toIdx, 0, draggedTaskId);
				// optimistic
				setTasks((prev) =>
					prev.map((t) => {
						if (t.id === draggedTaskId)
							return { ...t, status: targetStatus, position: toIdx };
						const sIdx = sourceIds.indexOf(t.id);
						if (sIdx !== -1) return { ...t, position: sIdx };
						const tIdx = targetIds.indexOf(t.id);
						if (tIdx !== -1 && t.id !== draggedTaskId) return { ...t, position: tIdx };
						return t;
					}),
				);
				try {
					const [resSource, resTarget] = await Promise.all([
						api.reorderEntities(sourceStatus, sourceIds),
						api.reorderEntities(targetStatus, targetIds),
					]);
					const updatedAt = resTarget?.updated_at || resSource?.updated_at || null;
					if (
						updatedAt &&
						Array.isArray(resSource?.updates) &&
						Array.isArray(resTarget?.updates)
					) {
						dispatchEntityChanged({
							action: 'reorder',
							source: 'kanban',
							origin: originRef.current,
							entityType: 'task',
							ids: [...sourceIds, ...targetIds],
							updatedAt,
							updates: [...resSource.updates, ...resTarget.updates],
							patches: [
								{ entityId: draggedTaskId, patch: { status: targetStatus } },
							],
						});
					} else {
						dispatchEntityChanged();
					}
				} catch {
					fetchAll();
				}
			}
		},
		[fetchAll],
	);

	const handleMove = useCallback(
		(taskId, status) => {
			handleReorder(taskId, status, null);
		},
		[handleReorder],
	);

	const handleOpen = useCallback((entity, e) => {
		if (draggedIdRef.current) return;
		openEntityRef.current(
			entity.id,
			entity.title,
			entity.type || 'task',
			entity.status,
			e.shiftKey,
		);
	}, []);

	const handleCardDragStart = useCallback((task, e) => {
		draggedIdRef.current = task.id;
		setDraggedId(task.id);
		e.dataTransfer.setData('text/plain', task.id);
		e.dataTransfer.effectAllowed = 'move';
	}, []);

	const handleCardDragEnd = useCallback(() => {
		draggedIdRef.current = null;
		setDraggedId(null);
		setDragOverCol(null);
		setDragOverTaskId(null);
	}, []);

	// Shared completion path for the card checkbox and subtask checkbox:
	// optimistic local completion + a scoped metadata event so other views
	// patch their copy instead of refetching the whole workspace.
	const handleToggleDone = useCallback(async (task, completed) => {
		const patch = { completed };
		setTasks((prev) =>
			prev.map((t) => (t.id === task.id ? { ...t, ...patch } : t)),
		);
		try {
			const updated = await api.updateEntity(task.id, patch);
			clearDraft(task.id);
			setTasks((prev) =>
				prev.map((t) =>
					t.id === task.id
						? {
								...t,
								...patch,
								...(updated?.updated_at
									? { updated_at: updated.updated_at }
									: {}),
							}
						: t,
				),
			);
			dispatchEntityUpdate({
				// PUT returns compact {id, updated_at}; keep recurrence/due_date/type
				// from the local row so recurrence fallback + upserts work.
				entity: { ...task, ...(updated || {}), ...patch },
				entityId: task.id,
				patch,
				entityType: task.type || 'task',
				source: 'kanban',
				origin: originRef.current,
			});
		} catch {
			setDraftPatch(task.id, patch);
			toastRef.current('Offline — change kept locally and will sync', 'warning');
		}
	}, []);

	const handleDeleteTask = useCallback(async (task) => {
		const ok = await confirmRef.current(`Delete "${task.title}"?`, {
			title: 'Delete task',
			confirmLabel: 'Delete',
		});
		if (!ok) return;
		try {
			await api.deleteEntity(task.id);
			toastRef.current('Task deleted', 'success');
		} catch (err) {
			toastRef.current(`Delete failed: ${err.message}`, 'error');
		}
		dispatchEntityChanged();
	}, []);

	const handleToggleSubtask = useCallback(async (child, completed) => {
		const patch = { completed };
		setTasks((prev) =>
			prev.map((t) => (t.id === child.id ? { ...t, ...patch } : t)),
		);
		try {
			const updated = await api.updateEntity(child.id, patch);
			clearDraft(child.id);
			setTasks((prev) =>
				prev.map((t) =>
					t.id === child.id
						? {
								...t,
								...patch,
								...(updated?.updated_at
									? { updated_at: updated.updated_at }
									: {}),
							}
						: t,
				),
			);
			dispatchEntityUpdate({
				entity: { ...child, ...(updated || {}), ...patch },
				entityId: child.id,
				patch,
				entityType: child.type || 'task',
				source: 'kanban',
				origin: originRef.current,
			});
		} catch {
			setDraftPatch(child.id, patch);
			toastRef.current('Offline — change kept locally and will sync', 'warning');
		}
	}, []);

	const handleCreateSubtask = useCallback(async (parent, title) => {
		const trimmed = String(title || '').trim();
		if (!trimmed) return false;
		await api.createEntity({
			type: 'task',
			title: trimmed,
			status: parent.status,
			parent_id: parent.id,
		});
		setSubDrafts((prev) => (prev[parent.id] ? { ...prev, [parent.id]: '' } : prev));
		dispatchEntityChanged();
		return true;
	}, []);

	const handleDeleteSubtask = useCallback(async (child) => {
		const ok = await confirmRef.current(`Delete "${child.title}"?`, {
			title: 'Delete subtask',
			confirmLabel: 'Delete',
		});
		if (!ok) return;
		try {
			await api.deleteEntity(child.id);
			toastRef.current('Subtask deleted', 'success');
		} catch (err) {
			toastRef.current(`Delete failed: ${err.message}`, 'error');
		}
		dispatchEntityChanged();
	}, []);

	const handleToggleExpand = useCallback((taskId) => {
		setExpanded((prev) => ({ ...prev, [taskId]: !prev[taskId] }));
	}, []);

	const handleOpenSubtasks = useCallback((taskId) => {
		setExpanded((prev) => (prev[taskId] ? prev : { ...prev, [taskId]: true }));
	}, []);

	const handleSetSubDraft = useCallback((taskId, value) => {
		setSubDrafts((prev) => (prev[taskId] === value ? prev : { ...prev, [taskId]: value }));
	}, []);

	const handleShowMore = useCallback((colId) => {
		setColumnView((prev) => {
			const cur = prev[colId] || { limit: CHUNK, showAll: false };
			if (cur.showAll) return prev;
			return { ...prev, [colId]: { ...cur, limit: cur.limit + CHUNK } };
		});
	}, []);

	const applyShowAll = useCallback((colId) => {
		setColumnView((prev) => {
			const cur = prev[colId] || { limit: CHUNK, showAll: false };
			if (cur.showAll) return prev;
			return { ...prev, [colId]: { ...cur, showAll: true } };
		});
	}, []);

	const handleShowAll = useCallback(
		(colId, colName, total) => {
			if (total > SHOW_ALL_CONFIRM) {
				confirmRef
					.current(
						`Show all ${total} cards in "${colName}"? Rendering every card in a very large column can be slow.`,
						{ title: 'Show all cards', confirmLabel: 'Show all', danger: false },
					)
					.then((ok) => {
						if (ok) applyShowAll(colId);
					});
			} else {
				applyShowAll(colId);
			}
		},
		[applyShowAll],
	);

	async function createTask(status) {
		if (!newTaskTitle.trim()) return;
		const h = String(Math.max(0, Math.min(23, parseInt(newTaskHour) || 0))).padStart(2, '0');
		const m = String(Math.max(0, Math.min(59, parseInt(newTaskMinute) || 0))).padStart(2, '0');
		const time = h !== '00' || m !== '00' || newTaskHour || newTaskMinute ? `${h}:${m}` : '';
		const due_date = newTaskDate ? (time ? `${newTaskDate}T${time}` : newTaskDate) : null;
		const col = columnsRef.current.find((c) => c.name === status);
		const visibleBefore = visibleCountsRef.current.get(status) || 0;
		const visibleAfter = visibleBefore + 1;
		await api.createEntity({ type: 'task', title: newTaskTitle.trim(), status, due_date });
		setAddingTask(null);
		setNewTaskTitle('');
		setNewTaskDate('');
		setNewTaskHour('');
		setNewTaskMinute('');
		if (col && visibleAfter > CHUNK && visibleAfter <= SHOW_ALL_CONFIRM) {
			// Small/medium chunked column: reveal all (cheap) so the appended card shows.
			applyShowAll(col.id);
		} else if (col && visibleAfter > SHOW_ALL_CONFIRM) {
			// Huge column: don't mount thousands of cards on add. Tell the user
			// where the task went and offer an explicit (confirmed) reveal.
			toastRef.current(`Task added at the end of "${status}"`, 'success', {
				label: 'Show it',
				onClick: () => handleShowAll(col.id, status, visibleAfter),
			});
		}
		dispatchEntityChanged();
	}

	async function addColumn() {
		if (!newColName.trim()) return;
		await api.createColumn({ name: newColName.trim() });
		setAddingCol(false);
		setNewColName('');
		dispatchEntityChanged({
			action: 'columns',
			source: 'kanban',
			origin: originRef.current,
		});
	}

	async function renameColumn(col) {
		if (!editColName.trim()) return;
		await api.updateColumn(col.id, { name: editColName.trim() });
		setEditingCol(null);
		setEditColName('');
		dispatchEntityChanged({
			action: 'columns',
			source: 'kanban',
			origin: originRef.current,
		});
	}

	async function deleteColumn(col) {
		const count = tasks.filter((t) => (t.status || columns[0]?.name) === col.name).length;
		const msg =
			count > 0
				? `Delete "${col.name}"? ${count} task(s) will be moved to no column.`
				: `Delete "${col.name}"?`;
		const ok = await confirm(msg, { title: 'Delete column', confirmLabel: 'Delete' });
		if (!ok) return;
		await api.deleteColumn(col.id);
		toast(`Deleted "${col.name}"`, 'success');
		dispatchEntityChanged({
			action: 'columns',
			source: 'kanban',
			origin: originRef.current,
		});
	}

	const categoryById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

	// Group + sort the board once per data change: top-level tasks per column
	// (full list for counts/progress, visible list with the done filter) and a
	// subtask map keyed by parent id so cards never re-scan the whole task list.
	const { allByStatus, visibleByStatus, childrenByParent } = useMemo(() => {
		const ids = new Set();
		for (const t of tasks) ids.add(t.id);
		const topLevel = [];
		const childMap = new Map();
		for (const t of tasks) {
			if (t.parent_id && ids.has(t.parent_id)) {
				let list = childMap.get(t.parent_id);
				if (!list) {
					list = [];
					childMap.set(t.parent_id, list);
				}
				list.push(t);
			} else {
				topLevel.push(t);
			}
		}
		for (const list of childMap.values()) list.sort(byPosition);
		const defaultStatus = columns[0]?.name;
		const all = new Map();
		for (const t of topLevel) {
			const status = t.status || defaultStatus;
			let list = all.get(status);
			if (!list) {
				list = [];
				all.set(status, list);
			}
			list.push(t);
		}
		const visible = new Map();
		for (const [status, list] of all) {
			list.sort(byPosition);
			visible.set(status, showDone ? list : list.filter((t) => !t.completed));
		}
		return { allByStatus: all, visibleByStatus: visible, childrenByParent: childMap };
	}, [tasks, columns, showDone]);

	const visibleCounts = useMemo(() => {
		const counts = new Map();
		for (const [status, list] of visibleByStatus) counts.set(status, list.length);
		return counts;
	}, [visibleByStatus]);
	visibleCountsRef.current = visibleCounts;

	if (loading) return <div className="loading">Loading board...</div>;
	if (error) return <div className="error-message">{error}</div>;

	return (
		<div>
			<div className="page-header">
				<h1 className="page-title">Tasks</h1>
				<label className="show-done-toggle">
					<input
						type="checkbox"
						checked={showDone}
						onChange={() => setShowDone(!showDone)}
					/>
					<span className="show-done-visual" />
					Show done
				</label>
			</div>
			{columns.length === 0 && !addingCol ? (
				<div className="empty-state">
					<div className="empty-state-icon">B</div>
					<div className="empty-state-text">No columns yet.</div>
					<button className="empty-state-btn" onClick={() => setAddingCol(true)}>
						Create first column
					</button>
				</div>
			) : (
				<div className="kanban-board">
					{columns.map((col, colIdx) => {
						const colTasks = visibleByStatus.get(col.name) || EMPTY_LIST;
						const isOver = dragOverCol === col.name;
						const colAll = allByStatus.get(col.name) || EMPTY_LIST;
						const railPct = colAll.length
							? Math.round(
									(colAll.filter((t) => t.completed).length / colAll.length) *
										100,
								)
							: 0;
						const prevStatus = colIdx > 0 ? columns[colIdx - 1].name : null;
						const nextStatus =
							colIdx < columns.length - 1 ? columns[colIdx + 1].name : null;
						return (
							<div
								key={col.id}
								className={`kanban-column${isOver ? ' drag-over' : ''}`}
								style={{ '--rail': RAILS[colIdx % RAILS.length] }}
								onDragOver={(e) => {
									e.preventDefault();
									if (dragOverCol !== col.name) setDragOverCol(col.name);
									e.dataTransfer.dropEffect = 'move';
									// Position-based targeting: the drop goes before the
									// first card whose midpoint is below the cursor. Gaps
									// between cards resolve to the nearest boundary, and
									// only a cursor below every card shows the end line.
									let targetId = null;
									for (const el of e.currentTarget.querySelectorAll(
										'.kanban-card',
									)) {
										if (
											e.clientY <
											el.getBoundingClientRect().top + el.offsetHeight / 2
										) {
											targetId = el.dataset.id;
											break;
										}
									}
									if (dragOverTaskId !== targetId) setDragOverTaskId(targetId);
								}}
								onDragLeave={(e) => {
									// only clear when leaving the column itself (not a child)
									if (!e.currentTarget.contains(e.relatedTarget)) {
										setDragOverCol(null);
									}
								}}
								onDrop={(e) => {
									e.preventDefault();
									setDragOverCol(null);
									const id =
										e.dataTransfer.getData('text/plain') ||
										draggedIdRef.current;
									if (id) {
										// same position-based targeting as dragover, so the
										// task always lands exactly where the line showed
										let targetId = null;
										for (const el of e.currentTarget.querySelectorAll(
											'.kanban-card',
										)) {
											if (
												e.clientY <
												el.getBoundingClientRect().top + el.offsetHeight / 2
											) {
												targetId = el.dataset.id;
												break;
											}
										}
										handleReorder(id, col.name, targetId);
									}
									setDragOverTaskId(null);
									draggedIdRef.current = null;
									setDraggedId(null);
								}}
							>
								<div className="kanban-column-header">
									{editingCol === col.id ? (
										<input
											ref={editInputRef}
											className="col-edit-input"
											value={editColName}
											onChange={(e) => setEditColName(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === 'Enter') renameColumn(col);
												if (e.key === 'Escape') {
													setEditingCol(null);
													setEditColName('');
												}
											}}
											onBlur={() => {
												setEditingCol(null);
												setEditColName('');
											}}
										/>
									) : (
										<span
											className="col-name"
											role="button"
											tabIndex={0}
											aria-label={`Rename column ${col.name}`}
											onClick={() => {
												setEditingCol(col.id);
												setEditColName(col.name);
											}}
											onKeyDown={(e) => {
												if (e.key === 'Enter' || e.key === 'F2') {
													e.preventDefault();
													setEditingCol(col.id);
													setEditColName(col.name);
												}
											}}
										>
											{col.name}
										</span>
									)}
									<span className="kanban-column-count">{colTasks.length}</span>
									<div
										style={{
											marginLeft: 'auto',
											display: 'flex',
											gap: '0.125rem',
										}}
									>
										<button
											type="button"
											className="kanban-add-btn"
											aria-label={`Add task to ${col.name}`}
											onClick={() => {
												setAddingTask(col.name);
												setNewTaskTitle('');
												setNewTaskDate('');
												setNewTaskHour('');
												setNewTaskMinute('');
											}}
											title="Add task"
										>
											<Plus size={14} />
										</button>
										<button
											type="button"
											className="kanban-col-delete"
											onClick={() => deleteColumn(col)}
											title="Delete column"
											aria-label={`Delete column ${col.name}`}
										>
											<X size={14} />
										</button>
									</div>
								</div>
								<div className="kanban-col-rail">
									<span style={{ width: `${railPct}%` }} />
								</div>
								{addingTask === col.name && (
									<div className="task-add-form">
										<input
											className="task-add-input"
											placeholder="Task title..."
											value={newTaskTitle}
											onChange={(e) => setNewTaskTitle(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === 'Enter') createTask(col.name);
												if (e.key === 'Escape') {
													setAddingTask(null);
													setNewTaskTitle('');
												}
											}}
											autoFocus
										/>
										<div className="task-add-date-group">
											<input
												className="task-add-input task-add-date"
												type="date"
												value={newTaskDate}
												onChange={(e) => setNewTaskDate(e.target.value)}
											/>
											<input
												className="task-add-input task-add-num"
												type="number"
												min="0"
												max="23"
												placeholder="HH"
												value={newTaskHour}
												onChange={(e) => setNewTaskHour(e.target.value)}
											/>
											<span className="date-field-sep">:</span>
											<input
												className="task-add-input task-add-num"
												type="number"
												min="0"
												max="59"
												placeholder="MM"
												value={newTaskMinute}
												onChange={(e) => setNewTaskMinute(e.target.value)}
											/>
										</div>
										<div className="task-add-actions">
											<button
												className="task-add-submit"
												onClick={() => createTask(col.name)}
											>
												Add
											</button>
											<button
												className="task-add-cancel"
												onClick={() => {
													setAddingTask(null);
													setNewTaskTitle('');
													setNewTaskDate('');
													setNewTaskHour('');
													setNewTaskMinute('');
												}}
											>
												Cancel
											</button>
										</div>
									</div>
								)}
								<div className="kanban-cards">
									<KanbanCardList
										tasks={colTasks}
										columnId={col.id}
										columnName={col.name}
										limit={columnView[col.id]?.limit ?? CHUNK}
										showAll={!!columnView[col.id]?.showAll}
										expanded={expanded}
										subDrafts={subDrafts}
										childrenByParent={childrenByParent}
										categoryById={categoryById}
										draggedId={draggedId}
										dragOverTaskId={dragOverTaskId}
										prevStatus={prevStatus}
										nextStatus={nextStatus}
										onOpen={handleOpen}
										onToggleDone={handleToggleDone}
										onMove={handleMove}
										onDelete={handleDeleteTask}
										onDragStart={handleCardDragStart}
										onDragEnd={handleCardDragEnd}
										onToggleSubtask={handleToggleSubtask}
										onCreateSubtask={handleCreateSubtask}
										onDeleteSubtask={handleDeleteSubtask}
										onToggleExpand={handleToggleExpand}
										onOpenSubtasks={handleOpenSubtasks}
										onSetSubDraft={handleSetSubDraft}
										onShowMore={handleShowMore}
										onShowAll={handleShowAll}
									/>
									{colTasks.length === 0 && (
										<div className="kanban-empty-drop">Drop a task here</div>
									)}
									{isOver && dragOverTaskId == null && (
										<div className="kanban-end-line" />
									)}
									<button
										className="kanban-card-add"
										onClick={() => {
											setAddingTask(col.name);
											setNewTaskTitle('');
											setNewTaskDate('');
											setNewTaskHour('');
											setNewTaskMinute('');
										}}
									>
										<Plus size={13} /> New task
									</button>
								</div>
							</div>
						);
					})}
					{addingCol && (
						<div className="kanban-column kanban-column-new">
							<div className="col-add-form">
								<input
									ref={addInputRef}
									className="col-add-input"
									placeholder="Column name..."
									value={newColName}
									onChange={(e) => setNewColName(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === 'Enter') addColumn();
										if (e.key === 'Escape') {
											setAddingCol(false);
											setNewColName('');
										}
									}}
								/>
								<div className="col-add-actions">
									<button className="task-add-submit" onClick={addColumn}>
										Add
									</button>
									<button
										className="task-add-cancel"
										onClick={() => {
											setAddingCol(false);
											setNewColName('');
										}}
									>
										Cancel
									</button>
								</div>
							</div>
						</div>
					)}
					{!addingCol && (
						<div className="kanban-column kanban-column-new">
							<button className="col-add-trigger" onClick={() => setAddingCol(true)}>
								+ Add column
							</button>
						</div>
					)}
				</div>
			)}
		</div>
	);
}
