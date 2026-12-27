import { useState, useEffect, useCallback, useRef, useMemo, memo } from 'react';
import { Plus, X, ArrowLeft, ArrowRight, ChevronUp, ChevronDown } from 'lucide-react';
import { api } from '../api.js';
import { entityDotColor } from '../color.js';
import { onEntityChanged, dispatchEntityChanged } from '../events.js';
import { useTabs } from '../contexts/TabContext.jsx';
import { useConfirm } from '../confirm.jsx';
import { useToast } from '../toast.jsx';
import { setDraftPatch, clearDraft } from '../drafts.js';
import { parseTags } from '../tags.js';

// Rail colors rotate per column — drawn from the app's accent tokens.
const RAILS = ['var(--accent)', 'var(--accent-3)', 'var(--accent-2)'];

// Cards rendered per column before the "Show more" chunk footer appears.
// Keeps huge boards (thousands of tasks) from mounting every card at once.
const CHUNK = 50;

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
// the affected card; subtask expand + draft state stay local to the card.
const TaskCard = memo(function TaskCard({
	task,
	subtasks,
	category,
	prevStatus,
	nextStatus,
	isDragging,
	isDropTarget,
	onOpen,
	onToggleDone,
	onMove,
	onDelete,
	onDragStart,
	onDragEnd,
	onToggleSubtask,
	onCreateSubtask,
	onDeleteSubtask,
}) {
	const [open, setOpen] = useState(false);
	const [draft, setDraft] = useState('');
	const hasSubtasks = subtasks.length > 0;
	const doneCount = subtasks.reduce((n, c) => n + (c.completed ? 1 : 0), 0);

	async function submitSubtask() {
		const title = draft.trim();
		if (!title) return;
		let ok = false;
		try {
			ok = await onCreateSubtask(task, title);
		} catch {
			ok = false;
		}
		if (ok) setDraft('');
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
						className="kanban-card-btn"
						onClick={(e) => {
							e.stopPropagation();
							setOpen((v) => !v);
						}}
						title={open ? 'Hide subtasks' : 'Show subtasks'}
					>
						{open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
					</button>
				) : (
					<button
						className="kanban-card-btn"
						onClick={(e) => {
							e.stopPropagation();
							setOpen(true);
						}}
						title="Add subtask"
					>
						<Plus size={13} />
					</button>
				)}
				{prevStatus && (
					<button
						className="kanban-card-btn"
						onClick={(e) => {
							e.stopPropagation();
							onMove(task.id, prevStatus);
						}}
						title="Move left"
					>
						<ArrowLeft size={13} />
					</button>
				)}
				{nextStatus && (
					<button
						className="kanban-card-btn"
						onClick={(e) => {
							e.stopPropagation();
							onMove(task.id, nextStatus);
						}}
						title="Move right"
					>
						<ArrowRight size={13} />
					</button>
				)}
				<button
					className="kanban-card-btn kanban-card-delete"
					onClick={(e) => {
						e.stopPropagation();
						onDelete(task);
					}}
					title="Delete"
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
						onClick={(e) => {
							e.stopPropagation();
							setOpen((v) => !v);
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
								className="kanban-card-btn kanban-card-delete"
								title="Delete subtask"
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
						onChange={(e) => setDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === 'Enter') submitSubtask();
							if (e.key === 'Escape') setDraft('');
						}}
					/>
				</div>
			)}
		</div>
	);
});

// Windowed card list for one column: renders the first CHUNK cards plus a
// footer with "Showing N of M" / Show more (next chunk) / Show all. Columns
// with <= CHUNK visible tasks render with no footer at all.
const KanbanCardList = memo(function KanbanCardList({
	tasks,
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
	revealKey,
}) {
	const [limit, setLimit] = useState(CHUNK);
	// Sticky "Show all": new cards appended later (inline add) stay visible.
	const [showAll, setShowAll] = useState(false);
	useEffect(() => {
		if (revealKey) setShowAll(true);
	}, [revealKey]);
	const total = tasks.length;
	const shown = showAll || limit >= total ? total : limit;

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
					onOpen={onOpen}
					onToggleDone={onToggleDone}
					onMove={onMove}
					onDelete={onDelete}
					onDragStart={onDragStart}
					onDragEnd={onDragEnd}
					onToggleSubtask={onToggleSubtask}
					onCreateSubtask={onCreateSubtask}
					onDeleteSubtask={onDeleteSubtask}
				/>
			))}
			{total > shown && (
				<div className="kanban-more">
					<span className="kanban-more-count">
						Showing {shown} of {total}
					</span>
					<div className="kanban-more-actions">
						<button
							type="button"
							className="kanban-show-more"
							onClick={() => setLimit((v) => v + CHUNK)}
						>
							Show {Math.min(CHUNK, total - shown)} more
						</button>
						<button
							type="button"
							className="kanban-show-all"
							onClick={() => setShowAll(true)}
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
	// Bumped after an inline add so that column reveals its (end-appended) card.
	const [revealCol, setRevealCol] = useState({ name: null, n: 0 });
	const { openEntity } = useTabs();
	const confirm = useConfirm();
	const toast = useToast();
	const addInputRef = useRef(null);
	const editInputRef = useRef(null);

	// Refs give the memoized cards stable callbacks that still read the
	// latest board state without changing identity on every render.
	const tasksRef = useRef(tasks);
	tasksRef.current = tasks;
	const columnsRef = useRef(columns);
	columnsRef.current = columns;
	const draggedIdRef = useRef(null);
	const openEntityRef = useRef(openEntity);
	openEntityRef.current = openEntity;
	const confirmRef = useRef(confirm);
	confirmRef.current = confirm;
	const toastRef = useRef(toast);
	toastRef.current = toast;

	const fetchAll = useCallback(async () => {
		try {
			const [cols, ts, cats] = await Promise.all([
				api.getColumns(),
				api.getEntities({ type: 'task' }),
				api.getCategories(),
			]);
			setColumns(cols);
			setTasks(ts);
			setCategories(cats);
			setError(null);
		} catch (err) {
			setError(err.message);
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		fetchAll();
	}, [fetchAll]);
	useEffect(() => onEntityChanged(fetchAll), [fetchAll]);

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
					await api.reorderEntities(targetStatus, ids);
					dispatchEntityChanged();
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
					await Promise.all([
						api.reorderEntities(sourceStatus, sourceIds),
						api.reorderEntities(targetStatus, targetIds),
					]);
					dispatchEntityChanged();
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

	const handleToggleDone = useCallback(async (task, completed) => {
		try {
			await api.updateEntity(task.id, { completed });
			clearDraft(task.id);
			dispatchEntityChanged();
		} catch {
			setDraftPatch(task.id, { completed });
			setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, completed } : t)));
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
		try {
			await api.updateEntity(child.id, { completed });
			clearDraft(child.id);
			dispatchEntityChanged();
		} catch {
			setDraftPatch(child.id, { completed });
			setTasks((prev) => prev.map((t) => (t.id === child.id ? { ...t, completed } : t)));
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

	async function createTask(status) {
		if (!newTaskTitle.trim()) return;
		const h = String(Math.max(0, Math.min(23, parseInt(newTaskHour) || 0))).padStart(2, '0');
		const m = String(Math.max(0, Math.min(59, parseInt(newTaskMinute) || 0))).padStart(2, '0');
		const time = h !== '00' || m !== '00' || newTaskHour || newTaskMinute ? `${h}:${m}` : '';
		const due_date = newTaskDate ? (time ? `${newTaskDate}T${time}` : newTaskDate) : null;
		await api.createEntity({ type: 'task', title: newTaskTitle.trim(), status, due_date });
		setAddingTask(null);
		setNewTaskTitle('');
		setNewTaskDate('');
		setNewTaskHour('');
		setNewTaskMinute('');
		setRevealCol((prev) => ({ name: status, n: prev.n + 1 }));
		dispatchEntityChanged();
	}

	async function addColumn() {
		if (!newColName.trim()) return;
		await api.createColumn({ name: newColName.trim() });
		setAddingCol(false);
		setNewColName('');
		dispatchEntityChanged();
	}

	async function renameColumn(col) {
		if (!editColName.trim()) return;
		await api.updateColumn(col.id, { name: editColName.trim() });
		setEditingCol(null);
		setEditColName('');
		dispatchEntityChanged();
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
		dispatchEntityChanged();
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
											onClick={() => {
												setEditingCol(col.id);
												setEditColName(col.name);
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
											className="kanban-add-btn"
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
											className="kanban-col-delete"
											onClick={() => deleteColumn(col)}
											title="Delete column"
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
										revealKey={revealCol.name === col.name ? revealCol.n : 0}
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
