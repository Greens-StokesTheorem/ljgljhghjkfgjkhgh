import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../api.js';
import { entityDotColor } from '../color.js';
import { applyEntityPatch } from '../events.js';
import useEntityChange from '../hooks/useEntityChange.js';
import { useTabs } from '../contexts/TabContext.jsx';

function parseDueDate(str) {
	if (!str) return null;
	if (str.includes('T')) return new Date(str);
	const [y, m, d] = str.split('-').map(Number);
	if (!y || !m || !d) return null;
	return new Date(y, m - 1, d);
}

function dayKey(d) {
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
		d.getDate(),
	).padStart(2, '0')}`;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Standalone Agenda page: everything with a due date, grouped by day.
// Overdue first, then the next N days rolling forward.
export default function AgendaView() {
	const [entities, setEntities] = useState([]);
	const [categories, setCategories] = useState([]);
	const [loading, setLoading] = useState(true);
	const [range, setRange] = useState(14);
	const [offset, setOffset] = useState(0); // days from today for the window start
	const { openEntity } = useTabs();
	const selfRef = useRef(null);

	const changeVersionRef = useRef(0);
	const fetchEntities = useCallback(() => {
		const version = changeVersionRef.current;
		Promise.all([
			api.getEntities({ due: 1 }).then((all) => all.filter((e) => e.due_date)),
			api.getCategories(),
		])
			.then(([ents, cats]) => {
				if (changeVersionRef.current !== version) {
					fetchEntities();
					return;
				}
				setEntities(ents);
				setCategories(cats);
			})
			.catch(() => {})
			.finally(() => {
				if (changeVersionRef.current === version) setLoading(false);
			});
	}, []);

	useEffect(() => {
		fetchEntities();
	}, [fetchEntities]);

	// Scoped metadata events patch the due-dated row locally (title, due date,
	// completion, color/hue, category, end prop…); rows that gain/lose a due
	// date enter/leave the list through the updated entity in the event detail.
	// Plain events (create/delete/import…) and unknown payloads still refetch.
	useEntityChange(
		(detail, kind) => {
			if (kind === 'patch') {
				setEntities((prev) =>
					applyEntityPatch(prev, detail, {
						upsert: true,
						accept: (e) => !!e.due_date,
					}),
				);
			}
			// timelineOnly / contentOnly / links / reorder / columns can't change
			// due-dated items' dates, titles, colors or completion.
			return true;
		},
		fetchEntities,
		changeVersionRef,
	);

	const today = useMemo(() => {
		const n = new Date();
		return new Date(n.getFullYear(), n.getMonth(), n.getDate());
	}, []);

	// Window: [today + offset, today + offset + range)
	const windowStart = useMemo(
		() => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset),
		[today, offset],
	);

	const buckets = useMemo(() => {
		const map = new Map();
		for (const e of entities) {
			const due = parseDueDate(e.due_date);
			if (!due) continue;
			const k = dayKey(due);
			if (!map.has(k)) map.set(k, []);
			map.get(k).push(e);
		}
		for (const list of map.values())
			list.sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''));
		return map;
	}, [entities]);

	// Overdue = before the window start (only shown when the window begins today)
	const overdue = useMemo(() => {
		if (offset !== 0) return [];
		const out = [];
		for (const [k, list] of buckets) {
			if (k < dayKey(today)) out.push(...list);
		}
		return out.sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''));
	}, [buckets, offset, today]);

	const days = useMemo(() => {
		return Array.from({ length: range }, (_, i) => {
			const d = new Date(
				windowStart.getFullYear(),
				windowStart.getMonth(),
				windowStart.getDate() + i,
			);
			return { date: d, items: buckets.get(dayKey(d)) || [] };
		});
	}, [windowStart, range, buckets]);

	useEffect(() => {
		function handler(e) {
			if (e.ctrlKey || e.metaKey || e.altKey) return;
			if (!selfRef.current || selfRef.current.getClientRects().length === 0) return;
			const node = e.target && e.target.nodeType === 3 ? e.target.parentNode : e.target;
			if (
				node &&
				(node.isContentEditable ||
					node.tagName === 'INPUT' ||
					node.tagName === 'SELECT' ||
					node.tagName === 'TEXTAREA')
			)
				return;
			if (e.key === 'ArrowLeft') {
				e.preventDefault();
				setOffset((o) => o - 7);
			} else if (e.key === 'ArrowRight') {
				e.preventDefault();
				setOffset((o) => o + 7);
			}
		}
		window.addEventListener('keydown', handler);
		return () => window.removeEventListener('keydown', handler);
	}, []);

	const open = (ent, e) => {
		e.stopPropagation();
		openEntity(ent.id, ent.title, ent.type || 'task', ent.status, e.shiftKey);
	};

	const catDot = (ent) => {
		const cat = categories.find((c) => c.id === ent.category_id);
		return cat ? (
			<span className="cal-event-dot" style={{ background: entityDotColor(ent, cat) }} />
		) : null;
	};

	const windowLabel = `${windowStart.toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
	})} – ${new Date(days[days.length - 1].date).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
	})}`;

	return (
		<div className="agenda-page" ref={selfRef}>
			{loading ? (
				<div className="loading">Loading agenda...</div>
			) : (
				<div className="agenda">
					<div className="agenda-header">
						<div className="calendar-nav">
							<button
								className="calendar-nav-btn"
								onClick={() => setOffset((o) => o - 7)}
								title="Previous week (←)"
							>
								<ChevronLeft size={16} />
							</button>
						</div>
						<div className="agenda-title">
							Agenda
							<span className="agenda-range">{windowLabel}</span>
						</div>
						<div className="calendar-nav">
							<button
								className="calendar-nav-btn"
								onClick={() => setOffset((o) => o + 7)}
								title="Next week (→)"
							>
								<ChevronRight size={16} />
							</button>
							<button
								className="calendar-today-btn"
								onClick={() => setOffset(0)}
								disabled={offset === 0}
							>
								Today
							</button>
						</div>
					</div>

					{overdue.length > 0 && (
						<div className="agenda-day overdue-block">
							<div className="agenda-day-head">
								<span className="agenda-day-name">Overdue</span>
								<span className="agenda-day-count">{overdue.length}</span>
							</div>
							{overdue.map((ent) => (
								<div
									key={ent.id}
									className={`agenda-item${ent.completed ? ' completed' : ''}`}
									onClick={(e) => open(ent, e)}
								>
									{catDot(ent)}
									<span className="agenda-item-time">
										{ent.due_date.includes('T')
											? ent.due_date.slice(11, 16)
											: ent.due_date.slice(5, 10)}
									</span>
									<span className="agenda-item-title">{ent.title}</span>
								</div>
							))}
						</div>
					)}

					{days.map(({ date: d, items }) => {
						const isToday = dayKey(d) === dayKey(today);
						return (
							<div key={dayKey(d)} className={`agenda-day${isToday ? ' today' : ''}`}>
								<div className="agenda-day-head">
									<span className="agenda-day-name">
										{DAY_NAMES[d.getDay()]} {d.getDate()}
										{isToday && (
											<span className="agenda-today-pill">Today</span>
										)}
									</span>
									{items.length > 0 && (
										<span className="agenda-day-count">{items.length}</span>
									)}
								</div>
								{items.length === 0 ? (
									<div className="agenda-empty">Nothing due</div>
								) : (
									items.map((ent) => (
										<div
											key={ent.id}
											className={`agenda-item${ent.completed ? ' completed' : ''}`}
											onClick={(e) => open(ent, e)}
										>
											{catDot(ent)}
											<span className="agenda-item-time">
												{ent.due_date.includes('T')
													? ent.due_date.slice(11, 16)
													: 'all-day'}
											</span>
											<span className="agenda-item-title">{ent.title}</span>
										</div>
									))
								)}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}
