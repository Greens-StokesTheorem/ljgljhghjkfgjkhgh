import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { Check, Calendar, X } from 'lucide-react';
import { api } from '../api.js';
import {
	dispatchEntityChanged,
	dispatchEntityUpdate,
	applyEntityPatch,
} from '../events.js';
import useEntityChange from '../hooks/useEntityChange.js';
import { useTabs } from '../contexts/TabContext.jsx';

const PX_PER_HOUR = 28;
const PX_PER_MIN = PX_PER_HOUR / 60;
const START_HOUR = 0;
const END_HOUR = 24;

let timelineOriginSeq = 0;

function nowTime() {
	return new Date().toTimeString().slice(0, 5);
}

function toMinutes(t) {
	const [h, m] = String(t || '00:00')
		.split(':')
		.map(Number);
	return (h || 0) * 60 + (m || 0);
}

function toHHMM(mins) {
	const m = Math.max(0, Math.min(24 * 60 - 1, Math.round(mins)));
	const h = Math.floor(m / 60);
	const mm = m % 60;
	return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

// The calendar buckets items by their LOCAL calendar date — the timeline must
// use the exact same logic or timed items land on the wrong day.
function localDateKey(due) {
	if (!due) return '';
	if (due.includes('T')) {
		const d = new Date(due);
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	}
	return due.slice(0, 10);
}
function localTime(due) {
	if (!due || !due.includes('T')) return '00:00';
	const d = new Date(due);
	return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function entryPos(e) {
	// Must mirror the row's rendered Y (see yForEntry): timed rows render at
	// their t, ordered rows at their position. (Timed rows also carry a
	// position from the click that created them, but rendering ignores it, so
	// grouping by it would disagree with what's on screen.)
	if ((e.kind || 'timed') === 'ordered' && Number.isFinite(e.position)) return e.position;
	return toMinutes(e.t);
}

// Entries closer than LANE_GAP minutes would overlap as full-width rows and
// the later row would paint over the earlier row's checkbox, making it
// unclickable — so colliding entries share the width side-by-side
// (calendar-style lanes) instead of stacking.
const LANE_GAP = 90; // minutes

// Read-view plan text: wraps up to 2 lines; the more/less toggle appears
// only when the text actually overflows its clamp (measured, not guessed —
// a character-count heuristic breaks across lane widths and font swaps).
function TimelineTextView({ text, expanded, onToggleExpand, onEdit }) {
	const ref = useRef(null);
	const [overflow, setOverflow] = useState(false);

	useLayoutEffect(() => {
		let cancelled = false;
		function measure() {
			const el = ref.current;
			if (el && !cancelled) {
				setOverflow(el.scrollHeight > el.clientHeight + 1);
			}
		}
		measure();
		// Webfont swaps change metrics after first paint — re-check once.
		let fontsPromise = null;
		try {
			fontsPromise = document.fonts?.ready;
		} catch {}
		if (fontsPromise && typeof fontsPromise.then === 'function') {
			fontsPromise.then(measure).catch(() => {});
		}
		return () => {
			cancelled = true;
		};
	}, [text, expanded]);

	return (
		<>
			<div
				ref={ref}
				className={`timeline-text timeline-text-view${expanded ? ' expanded' : ''}`}
				title={text || undefined}
				tabIndex={0}
				onClick={onEdit}
				onKeyDown={(ev) => {
					if (ev.key === 'Enter') onEdit();
				}}
			>
				{text}
			</div>
			{(overflow || expanded) && !!text && (
				<button
					className="timeline-text-more"
					title={expanded ? 'Show less' : 'Show full text'}
					onClick={(ev) => {
						ev.stopPropagation();
						onToggleExpand();
					}}
				>
					{expanded ? 'less' : 'more'}
				</button>
			)}
		</>
	);
}

// Right side of the zen Daily page: a vertical clock wall 00:00 → 24:00.
// Minor ticks every 30 minutes, major labels every hour. Click anywhere on
// the track to drop a new plan entry at that time.
export default function TimelinePanel({ entityId, date, ensureDaily, onTimelineChange }) {
	const [entries, setEntries] = useState([]);
	const [dueEntities, setDueEntities] = useState([]);
	const [draft, setDraft] = useState(null);
	const [editingId, setEditingId] = useState(null);
	const [expandedId, setExpandedId] = useState(null);
	const { openEntity } = useTabs();
	const trackRef = useRef(null);
	const draftInputRef = useRef(null);
	const hoverLineRef = useRef(null);
	const hoverRafRef = useRef(null);
	const hoverLatestRef = useRef(null);
	const hoverDelayRef = useRef(null);
	const originRef = useRef(null);
	if (originRef.current === null) originRef.current = `timeline-${++timelineOriginSeq}`;
	const HOVER_DELAY = 80;

	// Tag this panel's own broadcasts so only this instance skips its own
	// event after applying the API response locally. `source` describes what
	// kind of change it was; `origin` identifies which panel emitted it, so
	// another TimelinePanel instance (or any other component) tagging
	// source: 'timeline' still refreshes us.
	function emitTimelineChange(targetId, timelineOnly) {
		dispatchEntityChanged({
			entityId: targetId,
			source: 'timeline',
			origin: originRef.current,
			...(timelineOnly ? { timelineOnly: true } : {}),
		});
	}

	// Timeline rows (tiny) and due-date auto entries (workspace list) load
	// independently: plan-row mutations only ever touch the timeline, so they
	// must never drag a full `/api/entities` payload along with them.
	const changeVersionRef = useRef(0);
	const loadTimeline = useCallback(() => {
		if (!entityId) {
			setEntries([]);
			return;
		}
		const version = changeVersionRef.current;
		api.getTimeline(entityId)
			.then((rows) => {
				if (changeVersionRef.current !== version) {
					loadTimeline();
					return;
				}
				setEntries(rows);
			})
			.catch(() => {
				if (changeVersionRef.current === version) setEntries([]);
			});
	}, [entityId]);

	const matchesDate = useCallback(
		(e) => {
			const due = e.due_date || '';
			// Match the raw stored date OR the local calendar date — timezones can
			// shift timed items across midnight between the two, and the item must
			// show on the day you're viewing.
			return (due.slice(0, 10) === date || localDateKey(due) === date) && e.id !== entityId;
		},
		[date, entityId],
	);

	const loadDueEntities = useCallback(() => {
		if (!date) {
			setDueEntities([]);
			return;
		}
		const version = changeVersionRef.current;
		// `due: 1` is a hint for backends that support the dedicated due filter;
		// older servers ignore the unknown param and return everything, which
		// the local filter below still narrows to this date.
		api.getEntities({ due: 1 })
			.then((all) => {
				if (changeVersionRef.current !== version) {
					loadDueEntities();
					return;
				}
				setDueEntities((Array.isArray(all) ? all : []).filter(matchesDate));
			})
			.catch(() => {
				if (changeVersionRef.current === version) setDueEntities([]);
			});
	}, [date, matchesDate]);

	const load = () => {
		loadTimeline();
		loadDueEntities();
	};

	useEffect(() => {
		loadTimeline();
		loadDueEntities();
	}, [loadTimeline, loadDueEntities]);
	// Scoped metadata events patch the auto due rows locally (completion, title,
	// due date moves, color, end prop…); content saves and timeline-only writes
	// never refetch the workspace list. Plain events (create/delete/import…)
	// still reload both collections; hidden Daily tabs defer the refresh.
	useEntityChange(
		(detail, kind) => {
			if (detail.origin && detail.origin === originRef.current) return true;
			if (kind === 'timelineOnly') {
				loadTimeline();
				return true;
			}
			if (kind === 'patch') {
				setDueEntities((prev) =>
					applyEntityPatch(prev, detail, {
						upsert: true,
						accept: matchesDate,
					}),
				);
				return true;
			}
			// contentOnly / links / reorder / columns can't move a due auto row.
			return true;
		},
		load,
		changeVersionRef
	);
	useEffect(() => {
		if (draft) draftInputRef.current?.focus();
	}, [draft]);

	useEffect(
		() => () => {
			if (hoverDelayRef.current) clearTimeout(hoverDelayRef.current);
			if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
		},
		[],
	);

	function yForTime(entryOrT) {
		const t = typeof entryOrT === 'string' ? entryOrT : entryOrT.t;
		const pos =
			typeof entryOrT === 'object' &&
			entryOrT.position !== undefined &&
			entryOrT.position !== null
				? Number(entryOrT.position)
				: null;
		const mins = Number.isFinite(pos) ? pos : toMinutes(t);
		return `${(mins / (24 * 60)) * 100}%`;
	}
	function yForEntry(e) {
		if (e.kind === 'ordered' && Number.isFinite(e.position))
			return `${(e.position / (24 * 60)) * 100}%`;
		return yForTime(e.t);
	}

	async function toggleEntry(e) {
		if (e.auto) {
			// Calendar-sourced entry: the checkbox toggles the entity itself.
			// Apply the PUT result locally and broadcast a scoped metadata patch
			// so other views patch their copy instead of refetching everything.
			const patch = { completed: e.done ? 0 : 1 };
			try {
				const updated = await api.updateEntity(e.entity_id, patch);
				setDueEntities((prev) =>
					prev.map((x) =>
						x.id === e.entity_id
							? {
									...x,
									...patch,
									...(updated?.updated_at
										? { updated_at: updated.updated_at }
										: {}),
								}
							: x,
					),
				);
				const row = dueEntities.find((x) => x.id === e.entity_id);
				const eventEntity = { ...(row || {}), ...(updated || {}), ...patch, id: e.entity_id };
				dispatchEntityUpdate({
					entity: eventEntity,
					entityId: e.entity_id,
					patch,
					entityType: eventEntity.type || 'task',
					source: 'timeline',
					origin: originRef.current,
				});
				onTimelineChange?.(entries);
			} catch {}
			return;
		}
		try {
			const updated = await api.updateTimelineEntry(entityId, e.id, {
				done: e.done ? 0 : 1,
			});
			const next = entries.map((x) =>
				x.id === e.id
					? updated?.id
						? { ...x, ...updated }
						: { ...x, done: e.done ? 0 : 1 }
					: x,
			);
			setEntries(next);
			emitTimelineChange(entityId, true);
			onTimelineChange?.(next);
		} catch {}
	}

	async function removeEntry(id) {
		try {
			await api.deleteTimelineEntry(entityId, id);
			const next = entries.filter((x) => x.id !== id);
			setEntries(next);
			emitTimelineChange(entityId, true);
			onTimelineChange?.(next);
		} catch {}
	}

	async function saveInline(e, patch) {
		try {
			const updated = await api.updateTimelineEntry(entityId, e.id, patch);
			if (updated?.id) {
				const next = entries.map((x) => (x.id === e.id ? { ...x, ...updated } : x));
				setEntries(next);
				emitTimelineChange(entityId, true);
				onTimelineChange?.(next);
			} else {
				loadTimeline();
				emitTimelineChange(entityId, true);
				onTimelineChange?.();
			}
		} catch {}
	}

	function handleTrackClick(ev) {
		if (ev.target.closest('.timeline-entry')) return;
		if (!trackRef.current) return;
		const rect = trackRef.current.getBoundingClientRect();
		const y = ev.clientY - rect.top;
		const pct = y / rect.height;
		const mins = Math.round((pct * 24 * 60) / 15) * 15;
		const xPct = (ev.clientX - rect.left) / rect.width;
		const isLeft = xPct < 0.5;
		if (isLeft) {
			setDraft({ t: toHHMM(mins), text: '', kind: 'timed', position: mins });
		} else {
			// Ordered: no clock time, floats between timed anchors at this Y
			setDraft({ t: '', text: '', kind: 'ordered', position: mins });
		}
	}

	function applyHover(h) {
		const el = hoverLineRef.current;
		if (!el || !h) return;
		el.style.top = `${h.y}%`;
		const pill = el.querySelector('.timeline-hover-time');
		if (!pill) return;
		if (h.isLeft) {
			pill.textContent = h.t;
			pill.classList.remove('ordered');
		} else {
			const timed = entries
				.filter((e) => (e.kind || 'timed') === 'timed')
				.sort((a, b) => (a.position ?? toMinutes(a.t)) - (b.position ?? toMinutes(b.t)));
			let prev = null,
				next = null;
			for (const te of timed) {
				const tp = te.position ?? toMinutes(te.t);
				if (tp <= h.mins) prev = te;
				if (tp > h.mins && !next) next = te;
			}
			if (prev && next) pill.textContent = `→ between ${prev.t} & ${next.t}`;
			else if (prev) pill.textContent = `→ after ${prev.t}`;
			else if (next) pill.textContent = `→ before ${next.t}`;
			else pill.textContent = '→ ordered';
			pill.classList.add('ordered');
		}
	}

	function hideHover() {
		const el = hoverLineRef.current;
		if (el) {
			el.style.opacity = '0';
			el.classList.remove('is-visible');
		}
		if (hoverDelayRef.current) {
			clearTimeout(hoverDelayRef.current);
			hoverDelayRef.current = null;
		}
	}

	function handleTrackMove(ev) {
		// Hide only when the pointer is actually over an entry row (including
		// the open draft row). Focus sitting in a textbox must not kill the
		// preview elsewhere on the track.
		if (ev.target.closest('.timeline-entry')) {
			hideHover();
			return;
		}
		if (!trackRef.current || !hoverLineRef.current) return;
		const rect = trackRef.current.getBoundingClientRect();
		const y = ev.clientY - rect.top;
		const pct = Math.max(0, Math.min(1, y / rect.height));
		const mins = Math.round((pct * 24 * 60) / 15) * 15;
		const xPct = (ev.clientX - rect.left) / rect.width;
		const isLeft = xPct < 0.5;
		hoverLatestRef.current = { y: pct * 100, t: toHHMM(mins), isLeft, mins };
		const el = hoverLineRef.current;
		const isVisible = el.classList.contains('is-visible');

		// Already visible → follow smoothly with no extra delay
		if (isVisible) {
			if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
			hoverRafRef.current = requestAnimationFrame(() => {
				applyHover(hoverLatestRef.current);
				hoverRafRef.current = null;
			});
			return;
		}

		// Hidden → debounce the first appearance so it doesn't flash on pass-through
		if (hoverDelayRef.current) clearTimeout(hoverDelayRef.current);
		hoverDelayRef.current = setTimeout(() => {
			hoverDelayRef.current = null;
			if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
			hoverRafRef.current = requestAnimationFrame(() => {
				const h = hoverLatestRef.current;
				applyHover(h);
				if (hoverLineRef.current) {
					hoverLineRef.current.classList.add('is-visible');
					hoverLineRef.current.style.opacity = '1';
				}
				hoverRafRef.current = null;
			});
		}, HOVER_DELAY);
	}

	function handleTrackLeave() {
		hideHover();
	}

	async function commitDraft() {
		if (!draft || !draft.text.trim()) return;
		let targetId = entityId;
		if (!targetId && ensureDaily) {
			try {
				const created = await ensureDaily();
				targetId = created?.id || null;
			} catch {}
		}
		if (!targetId) return;
		try {
			const payload =
				draft.kind === 'ordered'
					? {
							t: '',
							text: draft.text.trim(),
							kind: 'ordered',
							position: draft.position,
						}
					: {
							t: draft.t,
							text: draft.text.trim(),
							kind: 'timed',
							position: draft.position,
						};
			const created = await api.addTimelineEntry(targetId, payload);
			setDraft(null);
			if (targetId !== entityId) {
				// Just created the daily note: load its timeline (DailyNote's
				// entity state update also re-runs this panel's prop effect).
				api.getTimeline(targetId)
					.then(setEntries)
					.catch(() => {});
			} else if (created?.id) {
				const next = [...entries, created];
				setEntries(next);
				onTimelineChange?.(next);
			} else {
				loadTimeline();
				onTimelineChange?.();
			}
			emitTimelineChange(targetId, true);
		} catch {}
	}

	function handleDraftKey(e) {
		if (e.key === 'Enter') {
			e.preventDefault();
			commitDraft();
		}
		if (e.key === 'Escape') {
			e.preventDefault();
			setDraft(null);
		}
	}

	const hours = Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, i) => START_HOUR + i);

	// Merged plan rows (calendar auto entries + timeline entries), sorted by
	// time, with side-by-side lanes assigned to colliding rows.
	const laidOut = useMemo(() => {
		const merged = dueEntities
			.map((e) => {
				const dd = e.due_date || '';
				const t = localTime(dd);
				const [h, m] = t.split(':').map(Number);
				return {
					id: `auto:${e.id}`,
					entity_id: e.id,
					t,
					text: e.title,
					done: !!e.completed,
					position: (h || 0) * 60 + (m || 0),
					kind: 'timed',
					type: e.type,
					auto: true,
				};
			})
			.concat(entries)
			.slice()
			.sort((a, b) => entryPos(a) - entryPos(b));
		// Sweep: smallest free lane per row; lanes free up LANE_GAP after a row.
		const open = [];
		const withLane = merged.map((e) => {
			const p = entryPos(e);
			for (let i = open.length - 1; i >= 0; i--) {
				if (open[i].until <= p) open.splice(i, 1);
			}
			const used = new Set(open.map((o) => o.lane));
			let lane = 0;
			while (used.has(lane)) lane++;
			open.push({ until: p + LANE_GAP, lane });
			return { e, p, lane };
		});
		// Normalize: each connected overlap cluster shares lanes = max lane + 1.
		const out = [];
		let cluster = [];
		let clusterUntil = -Infinity;
		const flush = () => {
			if (cluster.length === 0) return;
			const lanes = Math.max(...cluster.map((c) => c.lane)) + 1;
			for (const c of cluster) out.push({ e: c.e, lane: c.lane, lanes });
			cluster = [];
		};
		for (const c of withLane) {
			if (c.p >= clusterUntil) {
				flush();
				clusterUntil = -Infinity;
			}
			cluster.push(c);
			clusterUntil = Math.max(clusterUntil, c.p + LANE_GAP);
		}
		flush();
		return out;
	}, [dueEntities, entries]);

	return (
		<div className="timeline-panel" data-plan>
			<div className="timeline-title">Plan</div>
			<div
				className="timeline-vertical"
				ref={trackRef}
				onClick={handleTrackClick}
				onMouseMove={handleTrackMove}
				onMouseLeave={handleTrackLeave}
			>
				<div className="timeline-ruler">
					{hours.map((h) => (
						<div
							key={h}
							className="timeline-hour-label"
							style={{ top: `${(h / 24) * 100}%` }}
						>
							{String(h).padStart(2, '0')}:00
						</div>
					))}
				</div>
				<div className="timeline-track">
					<div ref={hoverLineRef} className="timeline-hover-line" style={{ opacity: 0 }}>
						<span className="timeline-hover-dot" />
						<span className="timeline-hover-time">00:00</span>
					</div>
					{/* grid lines */}
					{hours.map((h) => (
						<div
							key={`line-${h}`}
							className="timeline-grid-major"
							style={{ top: `${(h / 24) * 100}%` }}
						/>
					))}
					{hours.slice(0, -1).map((h) => (
						<div
							key={`half-${h}`}
							className="timeline-grid-minor"
							style={{ top: `${((h + 0.5) / 24) * 100}%` }}
						/>
					))}

					{/* Calendar-sourced entries: anything due on this date, read-only */}
					{laidOut.map(({ e, lane, lanes }) => {
						const isOrdered = (e.kind || 'timed') === 'ordered';
						return (
							<div
								key={e.id}
								className={`timeline-entry${e.done ? ' done' : ''}${isOrdered ? ' ordered' : ''}${e.auto ? ' auto' : ''}${lanes > 1 ? ' laned' : ''}`}
								style={{
									top: yForEntry(e),
									...(lanes > 1
										? {
												left: `calc(6px + (100% - 12px) * ${lane} / ${lanes})`,
												right: 'auto',
												width: `calc((100% - 12px) / ${lanes} - 4px)`,
											}
										: null),
								}}
							>
								<span
									className={`timeline-dot${isOrdered ? ' ordered' : ''}${e.auto ? ' auto' : ''}`}
								/>
								{!isOrdered ? (
									e.auto ? (
										<span className="timeline-time">{e.t}</span>
									) : (
										<input
											className="timeline-time"
											value={e.t}
											onChange={(ev) => {
												const v = ev.target.value;
												setEntries((prev) =>
													prev.map((x) =>
														x.id === e.id ? { ...x, t: v } : x,
													),
												);
											}}
											onBlur={(ev) => saveInline(e, { t: ev.target.value })}
											onKeyDown={(ev) =>
												ev.key === 'Enter' && ev.target.blur()
											}
										/>
									)
								) : (
									<span
										className="timeline-order-badge"
										title="Ordered — no fixed time"
									>
										↳
									</span>
								)}
								<button
									className="timeline-check"
									title={e.done ? 'Mark as to-do' : 'Mark done'}
									onClick={() => toggleEntry(e)}
								>
									{e.done ? <Check size={10} /> : null}
								</button>
								{e.auto ? (
									<span
										className="timeline-text"
										title={
											e.text
												? `${e.text} (from calendar — opens the item)`
												: 'From calendar — opens the item'
										}
										onClick={() =>
											openEntity(e.entity_id, e.text, e.type || 'task')
										}
									>
										<Calendar size={10} className="timeline-auto-icon" />
										{e.text}
									</span>
								) : editingId === e.id ? (
									<input
										key={`edit-${e.id}`}
										className="timeline-text"
										defaultValue={e.text}
										autoFocus
										onBlur={(ev) => {
											setEditingId(null);
											if (ev.target.value !== e.text) {
												saveInline(e, { text: ev.target.value });
											}
										}}
										onKeyDown={(ev) => {
											if (ev.key === 'Enter') ev.target.blur();
											if (ev.key === 'Escape') setEditingId(null);
										}}
									/>
								) : (
									<TimelineTextView
										key={`view-${e.id}`}
										text={e.text}
										expanded={expandedId === e.id}
										onToggleExpand={() =>
											setExpandedId((prev) => (prev === e.id ? null : e.id))
										}
										onEdit={() => setEditingId(e.id)}
									/>
								)}
								{!e.auto && (
									<button
										className="timeline-entry-del"
										title="Remove"
										onClick={() => removeEntry(e.id)}
									>
										<X size={11} />
									</button>
								)}
							</div>
						);
					})}

					{draft && (
						<div
							className={`timeline-entry new-row${draft.kind === 'ordered' ? ' ordered' : ''}`}
							style={{
								top:
									draft.kind === 'ordered'
										? `${(draft.position / (24 * 60)) * 100}%`
										: yForTime(draft.t),
							}}
						>
							<span
								className={`timeline-dot draft${draft.kind === 'ordered' ? ' ordered' : ''}`}
							/>
							{draft.kind !== 'ordered' ? (
								<input
									className="timeline-time"
									value={draft.t}
									onChange={(ev) =>
										setDraft((d) => ({ ...d, t: ev.target.value }))
									}
									onKeyDown={handleDraftKey}
								/>
							) : (
								<span className="timeline-order-badge">↳</span>
							)}
							<input
								ref={draftInputRef}
								className="timeline-text"
								value={draft.text}
								placeholder={
									draft.kind === 'ordered' ? 'ordered task…' : 'type to add…'
								}
								onChange={(ev) =>
									setDraft((d) => ({ ...d, text: ev.target.value }))
								}
								onKeyDown={handleDraftKey}
								onBlur={commitDraft}
							/>
							<button
								className="timeline-entry-del"
								title="Cancel"
								onClick={() => setDraft(null)}
							>
								<X size={11} />
							</button>
						</div>
					)}
				</div>
			</div>
			<div className="timeline-hint">Click left for a time · right for an ordered task</div>
		</div>
	);
}
