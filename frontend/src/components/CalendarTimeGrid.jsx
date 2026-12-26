import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { dispatchEntityChanged } from '../events.js';
import { useToast } from '../toast.jsx';
import { entityHue, DEFAULT_EVENT_HUE, rollEventColor } from '../color.js';

const HOUR_PX = 56; // must match --tg-hour in index.css (desktop)
const BLOCK_MIN = 60; // default block when an event has no end prop
const DAY_MIN = 24 * 60;
const SNAP = 15; // drag snaps to quarter hours

function dayKey(d) {
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
		d.getDate(),
	).padStart(2, '0')}`;
}

function hhmm(mins) {
	return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}

function snap(mins) {
	return Math.max(0, Math.min(DAY_MIN, Math.round(mins / SNAP) * SNAP));
}

// End-of-event minutes from the `end` custom prop ("HH:mm", same day).
// Returns null when absent/invalid → caller falls back to a one-hour block.
function endMinsOf(ent) {
	const raw = ent.props?.end ?? ent.props?.End;
	if (typeof raw !== 'string' || !/^\d{1,2}:\d{2}/.test(raw)) return null;
	const [h, m] = raw.split(':').map(Number);
	if (h > 24 || m > 59) return null;
	return h * 60 + m;
}

// Pack blocks into side-by-side lanes so overlapping events never cover each
// other (same rule as the daily timeline's laidOut) — using real ends when a
// block has one so a long event frees its lane at the right time.
function packLanes(events) {
	const ends = [];
	return events
		.map((e) => {
			const due = new Date(e.due_date);
			const mins = due.getHours() * 60 + due.getMinutes();
			const end = Math.max(mins + SNAP, Math.min(DAY_MIN, endMinsOf(e) ?? mins + BLOCK_MIN));
			return { ent: e, mins, end };
		})
		.sort((a, b) => a.mins - b.mins)
		.map(({ ent, mins, end }) => {
			let lane = ends.findIndex((t) => t <= mins);
			if (lane === -1) {
				lane = ends.length;
				ends.push(end);
			} else {
				ends[lane] = end;
			}
			return { ent, mins, end, lane };
		})
		.map((x) => ({ ...x, lanes: ends.length }));
}

// Apple-style clock columns for the calendar's day/week views: a fixed 24h
// ruler on the left, one column per day, due-dated entities as blocks. Date-only
// due dates are all-day chips pinned in the day header (outside the scroll).
// Click-drag on a column sketches a new event (15-min snap); releasing opens
// an inline name box that creates a real event (due_date start + end prop).
export default function CalendarTimeGrid({
	days,
	byDay,
	categories,
	openEntity,
	selected,
	onSelectDay,
	todayKey,
	title,
	hideHeadDates,
}) {
	const scrollRef = useRef(null);
	const lastKeyRef = useRef('');
	const [now, setNow] = useState(() => new Date());
	const colRefs = useRef(new Map());
	const dragRef = useRef(null); // { idx, anchor } while the button is down
	const [ghost, setGhost] = useState(null); // { idx, startMin, endMin }
	const [pending, setPending] = useState(null); // { idx, startMin, endMin }
	const [createTitle, setCreateTitle] = useState('');
	const [saving, setSaving] = useState(false);
	const cancelRef = useRef(false);
	const inputRef = useRef(null);
	const [selEvent, setSelEvent] = useState(null); // single-click selected event
	const [armed, setArmed] = useState(false); // ⌫ pressed once — awaiting confirm
	const armTimerRef = useRef(null);
	const toast = useToast();

	const selEnt = useMemo(() => {
		if (!selEvent) return null;
		for (const d of days) {
			for (const e of byDay.get(dayKey(d)) || []) {
				if (e.id === selEvent) return e;
			}
		}
		return null;
	}, [selEvent, days, byDay]);

	// Selection moved/dropped → the delete confirm never carries over
	useEffect(() => {
		setArmed(false);
		if (armTimerRef.current) clearTimeout(armTimerRef.current);
	}, [selEvent]);

	useEffect(
		() => () => {
			if (armTimerRef.current) clearTimeout(armTimerRef.current);
		},
		[],
	);

	// ⌫ on a selected event: first press arms (red block + hint toast), second
	// press within the window confirms — soft-deletes to Trash, undoable.
	useEffect(() => {
		if (!selEnt) return;
		function onKey(e) {
			if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
			if (e.key === 'Escape') {
				setArmed(false);
				return;
			}
			if (e.key !== 'Backspace' && e.key !== 'Delete') return;
			const raw = e.target;
			const node = raw && raw.nodeType === 3 ? raw.parentNode : raw;
			if (
				node &&
				(node.isContentEditable ||
					node.tagName === 'INPUT' ||
					node.tagName === 'SELECT' ||
					node.tagName === 'TEXTAREA')
			)
				return;
			// Only when this grid is the visible tab
			if (!scrollRef.current || scrollRef.current.getClientRects().length === 0) return;
			e.preventDefault();
			if (!armed) {
				setArmed(true);
				armTimerRef.current = setTimeout(() => setArmed(false), 5000);
				toast(`Press ⌫ again to delete “${selEnt.title}”`);
			} else {
				setArmed(false);
				const ent = selEnt;
				api.deleteEntity(ent.id).then(() => {
					setSelEvent(null);
					dispatchEntityChanged();
					toast('Event moved to trash', 'info', {
						label: 'Undo',
						onClick: () =>
							api.restoreEntity(ent.id).then(() => dispatchEntityChanged()),
					});
				});
			}
		}
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [selEnt, armed, toast]);

	// The coral now-thread stays honest (refreshes every minute)
	useEffect(() => {
		const t = setInterval(() => setNow(new Date()), 60_000);
		return () => clearInterval(t);
	}, []);

	// Land at 07:00 — or an hour earlier when something is scheduled before it.
	// Runs once per day-set (navigating weeks re-lands, entity refreshes don't).
	useEffect(() => {
		const key = days.map(dayKey).join(',');
		if (lastKeyRef.current === key) return;
		lastKeyRef.current = key;
		const el = scrollRef.current;
		if (!el) return;
		const hourPx = parseFloat(getComputedStyle(el).getPropertyValue('--tg-hour')) || HOUR_PX;
		let target = 7 * hourPx;
		for (const d of days) {
			for (const e of byDay.get(dayKey(d)) || []) {
				if (!e.due_date || !e.due_date.includes('T')) continue;
				const due = new Date(e.due_date);
				const top = ((due.getHours() * 60 + due.getMinutes()) / 60) * hourPx;
				target = Math.min(target, Math.max(0, top - hourPx));
			}
		}
		el.scrollTop = Math.max(0, target - 8);
	}, [days, byDay]);

	// Focus the inline name box as soon as a drag sketch is released
	useEffect(() => {
		if (pending) inputRef.current?.focus();
	}, [pending]);

	function colMins(e, idx) {
		const el = colRefs.current.get(idx);
		if (!el) return 0;
		const rect = el.getBoundingClientRect();
		return snap(((e.clientY - rect.top) / rect.height) * DAY_MIN);
	}

	function pointerDown(e, idx) {
		if (e.button !== 0) return;
		if (e.target.closest('.tg-event, .tg-allday, .tg-create, input')) return;
		const el = colRefs.current.get(idx);
		if (!el) return;
		cancelRef.current = false;
		setSelEvent(null); // clicking empty space drops the selection
		const anchor = colMins(e, idx);
		dragRef.current = { idx, anchor };
		el.setPointerCapture(e.pointerId);
		setGhost({ idx, startMin: anchor, endMin: anchor });
	}

	function pointerMove(e) {
		if (!dragRef.current) return;
		const { idx, anchor } = dragRef.current;
		const m = colMins(e, idx);
		setGhost({
			idx,
			startMin: Math.min(anchor, m),
			endMin: Math.max(anchor, m),
		});
	}

	function pointerUp() {
		const st = dragRef.current;
		if (!st) return;
		dragRef.current = null;
		const g = ghost;
		setGhost(null);
		if (!g) return;
		// A plain click sketches nothing — quick-create a one-hour block there
		const click = g.endMin - g.startMin < SNAP;
		const start = click ? Math.min(g.startMin, DAY_MIN - BLOCK_MIN) : g.startMin;
		const end = click ? start + BLOCK_MIN : Math.max(g.endMin, g.startMin + SNAP);
		setPending({ idx: st.idx, startMin: start, endMin: end });
	}

	// Touch scroll / system gesture take-over: abort the sketch, never open
	// the name box (this is not a deliberate drag release).
	function pointerCancel() {
		dragRef.current = null;
		setGhost(null);
	}

	async function savePending() {
		if (!pending || saving) return;
		const name = createTitle.trim();
		if (!name || cancelRef.current) {
			setPending(null);
			setCreateTitle('');
			return;
		}
		setSaving(true);
		try {
			await api.createEntity({
				type: 'event',
				title: name,
				due_date: `${dayKey(days[pending.idx])}T${hhmm(pending.startMin)}`,
				props: { end: hhmm(pending.endMin) },
				// A fresh brushstroke per event — random palette hue so new
				// blocks don't all render in default coral
				color: rollEventColor(),
			});
			dispatchEntityChanged();
		} finally {
			setSaving(false);
			setPending(null);
			setCreateTitle('');
		}
	}

	const nowMins = now.getHours() * 60 + now.getMinutes();
	const nowKey = dayKey(now);
	const hasToday = days.some((d) => dayKey(d) === nowKey);
	// Day view hides the per-column date labels (the masthead already says the
	// date); the header row itself stays only as a home for all-day chips.
	const hasAnyAllday = days.some((d) =>
		(byDay.get(dayKey(d)) || []).some((e) => !e.due_date || !e.due_date.includes('T')),
	);

	return (
		<div className={`cal-timegrid${ghost ? ' dragging' : ''}`}>
			{(!hideHeadDates || hasAnyAllday) && (
				<div className="tg-head" style={{ '--tg-cols': days.length }}>
					<div className="tg-head-corner" aria-hidden="true" />
					{days.map((d) => {
						const k = dayKey(d);
						const isToday = k === todayKey;
						const isSel = dayKey(selected) === k;
						const isWeekend = d.getDay() === 0 || d.getDay() === 6;
						const allday = (byDay.get(k) || []).filter(
							(e) => !e.due_date || !e.due_date.includes('T'),
						);
						return (
							<div
								key={k}
								className={`tg-head-day${isWeekend ? ' weekend' : ''}${
									isToday ? ' today' : ''
								}${isSel ? ' sel' : ''}`}
								onClick={() => onSelectDay(d)}
							>
								{!hideHeadDates && (
									<>
										<span className="tg-head-dow">
											{d.toLocaleDateString('en-US', { weekday: 'short' })}
										</span>
										<span className="tg-head-num">{d.getDate()}</span>
									</>
								)}
								{allday.map((ent) => (
									<button
										key={ent.id}
										className={`tg-allday${ent.completed ? ' completed' : ''}${
											selEvent === ent.id
												? armed
													? ' sel armed'
													: ' sel'
												: ''
										}`}
										title={ent.title}
										style={{
											'--ev-h':
												entityHue(
													ent,
													categories.find(
														(c) => c.id === ent.category_id,
													),
												) ?? DEFAULT_EVENT_HUE,
										}}
										onClick={(e) => {
											e.stopPropagation();
											setSelEvent(ent.id);
										}}
										onDoubleClick={(e) => {
											e.stopPropagation();
											openEntity(
												ent.id,
												ent.title,
												ent.type || 'event',
												ent.status,
												e.shiftKey,
											);
										}}
									>
										{ent.title}
									</button>
								))}
							</div>
						);
					})}
				</div>
			)}
			<div className="tg-scroll" ref={scrollRef}>
				{title && (
					<div className="cal-month-title" aria-hidden="true">
						<span key={title} className="cal-month-title-text">
							{title}
						</span>
					</div>
				)}
				<div className="tg-body" style={{ '--tg-cols': days.length }}>
					<div className="tg-ruler" aria-hidden="true">
						{Array.from({ length: 24 }, (_, h) => (
							<span key={h} className="tg-hour" style={{ top: `${(h / 24) * 100}%` }}>
								{String(h).padStart(2, '0')}:00
							</span>
						))}
					</div>
					{days.map((d, i) => {
						const k = dayKey(d);
						const isToday = k === todayKey;
						const isWeekend = d.getDay() === 0 || d.getDay() === 6;
						const dayItems = byDay.get(k) || [];
						const timed = packLanes(
							dayItems.filter((e) => e.due_date && e.due_date.includes('T')),
						);
						return (
							<div
								key={k}
								className={`tg-col${isWeekend ? ' weekend' : ''}${
									isToday ? ' today' : ''
								}`}
								ref={(el) => {
									if (el) colRefs.current.set(i, el);
									else colRefs.current.delete(i);
								}}
								onPointerDown={(e) => pointerDown(e, i)}
								onPointerMove={pointerMove}
								onPointerUp={pointerUp}
								onPointerCancel={pointerCancel}
							>
								{hasToday && isToday && (
									<div
										className="tg-now"
										style={{ top: `${(nowMins / DAY_MIN) * 100}%` }}
									/>
								)}
								{timed.map(({ ent, mins, end, lane, lanes }) => {
									const cat = categories.find((c) => c.id === ent.category_id);
									const tall = end - mins >= 45;
									return (
										<button
											key={ent.id}
											className={`tg-event${ent.completed ? ' completed' : ''}${
												tall ? '' : ' short'
											}${
												selEvent === ent.id
													? armed
														? ' sel armed'
														: ' sel'
													: ''
											}`}
											style={{
												top: `${(mins / DAY_MIN) * 100}%`,
												height: `${((end - mins) / DAY_MIN) * 100}%`,
												left: `calc(${(lane / lanes) * 100}% + 3px)`,
												width: `calc(${(1 / lanes) * 100}% - 6px)`,
												'--ev-h': entityHue(ent, cat) ?? DEFAULT_EVENT_HUE,
											}}
											title={`${hhmm(mins)} – ${hhmm(end)} · ${ent.title}`}
											onClick={(e) => {
												e.stopPropagation();
												setSelEvent(ent.id);
											}}
											onDoubleClick={(e) => {
												e.stopPropagation();
												openEntity(
													ent.id,
													ent.title,
													ent.type || 'event',
													ent.status,
													e.shiftKey,
												);
											}}
										>
											{tall ? (
												<>
													<span className="tg-event-time">
														{hhmm(mins)} – {hhmm(end)}
													</span>
													<span className="tg-event-title">
														{ent.title}
													</span>
												</>
											) : (
												// Short blocks can't fit two stacked lines — time and
												// title share one inline row (title ellipsizes)
												<span className="tg-event-inline">
													<span className="tg-event-time">
														{hhmm(mins)}
													</span>
													<span className="tg-event-title">
														{ent.title}
													</span>
												</span>
											)}
										</button>
									);
								})}
								{ghost?.idx === i && (
									<div
										className="tg-ghost"
										style={{
											top: `${(ghost.startMin / DAY_MIN) * 100}%`,
											height: `${((ghost.endMin - ghost.startMin) / DAY_MIN) * 100}%`,
										}}
									>
										{hhmm(ghost.startMin)} –{' '}
										{hhmm(Math.max(ghost.endMin, ghost.startMin + SNAP))}
									</div>
								)}
								{pending?.idx === i && (
									<div
										className="tg-create"
										style={{
											top: `${(pending.startMin / DAY_MIN) * 100}%`,
											height: `${((pending.endMin - pending.startMin) / DAY_MIN) * 100}%`,
										}}
									>
										<input
											ref={inputRef}
											className="tg-create-input"
											placeholder="Event name"
											value={createTitle}
											disabled={saving}
											onChange={(e) => setCreateTitle(e.target.value)}
											onBlur={savePending}
											onKeyDown={(e) => {
												if (e.key === 'Enter') {
													e.preventDefault();
													savePending();
												} else if (e.key === 'Escape') {
													e.preventDefault();
													cancelRef.current = true;
													setPending(null);
													setCreateTitle('');
												}
											}}
										/>
										<span className="tg-create-hint">↵ save · esc cancel</span>
									</div>
								)}
								{days.length === 1 && dayItems.length === 0 && !pending && (
									<div className="tg-empty">Nothing planned</div>
								)}
							</div>
						);
					})}
				</div>
			</div>
		</div>
	);
}
