import { useState, useEffect, useCallback, useRef } from 'react';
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

	async function moveTask(e, taskId, newStatus) {
		e.stopPropagation();
		await handleReorder(taskId, newStatus, null);
	}

	async function handleReorder(draggedTaskId, targetStatus, targetTaskId) {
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
						patches: [{ entityId: draggedTaskId, patch: { status: targetStatus } }],
					});
				} else {
					dispatchEntityChanged();
				}
			} catch {
				fetchAll();
			}
		}
	}

	async function handleDropTask(taskId, newStatus) {
		return handleReorder(taskId, newStatus, null);
	}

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

	function childrenOf(parentId) {
		return tasks
			.filter((t) => t.parent_id === parentId)
			.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
	}

	function toggleExpanded(id) {
		setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
	}

	function setSubDraft(id, value) {
		setSubDrafts((prev) => ({ ...prev, [id]: value }));
	}

	function applyLocalTaskPatch(id, patch, updated) {
		setTasks((prev) =>
			prev.map((t) =>
				t.id === id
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
	}

	// Shared by the card checkbox and subtask checkbox: optimistic local
	// completion + a scoped metadata event so other views patch their copy
	// instead of refetching the whole workspace.
	async function setTaskCompleted(task, completed) {
		applyLocalTaskPatch(task.id, { completed }, null);
		try {
			const updated = await api.updateEntity(task.id, { completed });
			clearDraft(task.id);
			applyLocalTaskPatch(task.id, { completed }, updated);
			dispatchEntityUpdate({
				entity: updated,
				entityId: task.id,
				patch: { completed },
				entityType: 'task',
				source: 'kanban',
				origin: originRef.current,
			});
		} catch {
			setDraftPatch(task.id, { completed });
			applyLocalTaskPatch(task.id, { completed }, null);
			toast('Offline — change kept locally and will sync', 'warning');
		}
	}

	async function toggleSubtask(child, completed) {
		await setTaskCompleted(child, completed);
	}

	async function createSubtask(parent) {
		const title = (subDrafts[parent.id] || '').trim();
		if (!title) return;
		await api.createEntity({
			type: 'task',
			title,
			status: parent.status,
			parent_id: parent.id,
		});
		setSubDrafts((prev) => ({ ...prev, [parent.id]: '' }));
		dispatchEntityChanged();
	}

	async function deleteSubtask(child) {
		const ok = await confirm(`Delete "${child.title}"?`, {
			title: 'Delete subtask',
			confirmLabel: 'Delete',
		});
		if (!ok) return;
		try {
			await api.deleteEntity(child.id);
			toast('Subtask deleted', 'success');
		} catch (err) {
			toast(`Delete failed: ${err.message}`, 'error');
		}
		dispatchEntityChanged();
	}

	if (loading) return <div className="loading">Loading board...</div>;
	if (error) return <div className="error-message">{error}</div>;

	const topLevelTasks = tasks.filter(
		(t) => !t.parent_id || !tasks.some((p) => p.id === t.parent_id),
	);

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
						const colTasks = topLevelTasks
							.filter(
								(t) =>
									(t.status || columns[0]?.name) === col.name &&
									(showDone || !t.completed),
							)
							.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
						const isOver = dragOverCol === col.name;
						const colAll = topLevelTasks.filter(
							(t) => (t.status || columns[0]?.name) === col.name,
						);
						const railPct = colAll.length
							? Math.round(
									(colAll.filter((t) => t.completed).length / colAll.length) *
										100,
								)
							: 0;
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
									const id = e.dataTransfer.getData('text/plain') || draggedId;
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
									{colTasks.map((task) => {
										const idx = columns.findIndex(
											(c) => c.name === (task.status || columns[0]?.name),
										);
										const isDragging = draggedId === task.id;
										const isDropTarget =
											dragOverTaskId === task.id && draggedId !== task.id;
										const children = childrenOf(task.id);
										const doneCount = children.filter(
											(c) => c.completed,
										).length;
										const isOpen = !!expanded[task.id];
										return (
											<div
												key={task.id}
												className={`kanban-card${isDragging ? ' dragging' : ''}${isDropTarget ? ' drop-before' : ''}${task.completed ? ' done' : ''}`}
												data-id={task.id}
												draggable
												onDragStart={(e) => {
													setDraggedId(task.id);
													e.dataTransfer.setData('text/plain', task.id);
													e.dataTransfer.effectAllowed = 'move';
												}}
												onDragOver={(e) => {
													// targeting is computed by the column handler from
													// the cursor position — cards just allow the drop
													e.preventDefault();
												}}
												onDragEnd={() => {
													setDraggedId(null);
													setDragOverCol(null);
													setDragOverTaskId(null);
												}}
												onClick={(e) => {
													// don't open if this was a drag
													if (draggedId) return;
													openEntity(
														task.id,
														task.title,
														task.type || 'task',
														task.status,
														e.shiftKey,
													);
												}}
											>
												<div
													className="kanban-card-actions"
													onClick={(e) => e.stopPropagation()}
												>
													{children.length > 0 ? (
														<button
															className="kanban-card-btn"
															onClick={(e) => {
																e.stopPropagation();
																toggleExpanded(task.id);
															}}
															title={
																isOpen
																	? 'Hide subtasks'
																	: 'Show subtasks'
															}
														>
															{isOpen ? (
																<ChevronUp size={13} />
															) : (
																<ChevronDown size={13} />
															)}
														</button>
													) : (
														<button
															className="kanban-card-btn"
															onClick={(e) => {
																e.stopPropagation();
																setExpanded((prev) => ({
																	...prev,
																	[task.id]: true,
																}));
															}}
															title="Add subtask"
														>
															<Plus size={13} />
														</button>
													)}
													{idx > 0 && (
														<button
															className="kanban-card-btn"
															onClick={(e) =>
																moveTask(
																	e,
																	task.id,
																	columns[idx - 1].name,
																)
															}
															title="Move left"
														>
															<ArrowLeft size={13} />
														</button>
													)}
													{idx < columns.length - 1 && (
														<button
															className="kanban-card-btn"
															onClick={(e) =>
																moveTask(
																	e,
																	task.id,
																	columns[idx + 1].name,
																)
															}
															title="Move right"
														>
															<ArrowRight size={13} />
														</button>
													)}
													<button
														className="kanban-card-btn kanban-card-delete"
														onClick={async (e) => {
															e.stopPropagation();
															const ok = await confirm(
																`Delete "${task.title}"?`,
																{
																	title: 'Delete task',
																	confirmLabel: 'Delete',
																},
															);
															if (!ok) return;
															try {
																await api.deleteEntity(task.id);
																toast('Task deleted', 'success');
															} catch (err) {
																toast(
																	`Delete failed: ${err.message}`,
																	'error',
																);
															}
															dispatchEntityChanged();
														}}
														title="Delete"
													>
														<X size={13} />
													</button>
												</div>
												<div className="kanban-card-title-row">
													<label
														className="kanban-checkbox"
														onClick={(e) => e.stopPropagation()}
													>
														<input
															type="checkbox"
															checked={!!task.completed}
															onChange={(e) => {
																e.stopPropagation();
																setTaskCompleted(
																	task,
																	e.target.checked ? 1 : 0,
																);
															}}
														/>
														<span className="kanban-checkbox-visual" />
													</label>
													<div
														className={`kanban-card-title${task.completed ? ' done' : ''}`}
													>
														{task.title}
													</div>
												</div>
												<div className="kanban-card-meta">
													{task.due_date && (
														<span
															className={`kanban-due${dueClass(task.due_date, task.completed)}`}
														>
															{formatDate(task.due_date)}
														</span>
													)}
													{task.category_id &&
														(() => {
															const catKan = categories.find(
																(c) => c.id === task.category_id,
															);
															return catKan ? (
																<span
																	className="cal-event-dot"
																	title={catKan.name}
																	style={{
																		background: entityDotColor(
																			task,
																			catKan,
																		),
																	}}
																/>
															) : null;
														})()}
													{parseTags(task.tags).map((tag) => (
														<span
															key={tag}
															className="note-tag note-tag-hash kanban-card-tag"
														>
															#{tag}
														</span>
													))}
													{children.length > 0 && (
														<span
															className={`kanban-sub-progress${doneCount === children.length ? ' all' : ''}`}
															onClick={(e) => {
																e.stopPropagation();
																toggleExpanded(task.id);
															}}
															title={`${doneCount} of ${children.length} subtasks done`}
														>
															{doneCount}/{children.length}
														</span>
													)}
												</div>
												{isOpen && (
													<div
														className="kanban-subtasks"
														onClick={(e) => e.stopPropagation()}
													>
														{children.map((c) => (
															<div
																key={c.id}
																className="kanban-subtask-row"
															>
																<label className="kanban-checkbox">
																	<input
																		type="checkbox"
																		checked={!!c.completed}
																		onChange={(e) =>
																			toggleSubtask(
																				c,
																				e.target.checked
																					? 1
																					: 0,
																			)
																		}
																	/>
																	<span className="kanban-checkbox-visual" />
																</label>
																<span
																	className={`kanban-subtask-title${c.completed ? ' done' : ''}`}
																	onClick={(e) =>
																		openEntity(
																			c.id,
																			c.title,
																			c.type || 'task',
																			c.status,
																			e.shiftKey,
																		)
																	}
																>
																	{c.title}
																</span>
																<button
																	className="kanban-card-btn kanban-card-delete"
																	title="Delete subtask"
																	onClick={() => deleteSubtask(c)}
																>
																	<X
																		size={12}
																		strokeWidth={1.75}
																	/>
																</button>
															</div>
														))}
														<input
															className="kanban-subtask-add-input"
															placeholder="+ Add subtask"
															value={subDrafts[task.id] || ''}
															autoFocus={children.length === 0}
															onChange={(e) =>
																setSubDraft(task.id, e.target.value)
															}
															onKeyDown={(e) => {
																if (e.key === 'Enter')
																	createSubtask(task);
																if (e.key === 'Escape')
																	setSubDraft(task.id, '');
															}}
														/>
													</div>
												)}
											</div>
										);
									})}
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
