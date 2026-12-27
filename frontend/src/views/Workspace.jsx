import { useState, useEffect, useCallback, useRef, Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { applyEntityPatch } from '../events.js';
import useContentPatches from '../hooks/useContentPatches.js';
import useEntityChange from '../hooks/useEntityChange.js';
import { useTabs } from '../contexts/TabContext.jsx';
import { yearlyCountdowns } from '../holidays.js';
import { parseTags } from '../tags.js';
import CountdownPicker from '../components/CountdownPicker.jsx';
import {
	FileText,
	CheckSquare,
	Calendar,
	Clock,
	SlidersHorizontal,
	Eye,
	EyeOff,
	GripVertical,
	Timer,
	Plus,
	X,
} from 'lucide-react';

// Dashboard customization: which sections show, and in what order.
// Persisted to localStorage; unknown/new section ids are appended so
// freshly shipped sections always appear by default.
const LAYOUT_KEY = 'ss-dashboard-layout';
const SECTIONS = [
	{ id: 'stats', label: 'Overview cards' },
	{ id: 'glance', label: 'Activity glance' },
	{ id: 'courses', label: 'Course Hub' },
	{ id: 'countdowns', label: 'Countdowns' },
	{ id: 'due', label: 'Due reminders' },
	{ id: 'insights', label: 'Insights' },
	{ id: 'activity', label: 'Recent activity' },
];

function loadLayout() {
	try {
		const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}');
		const all = SECTIONS.map((s) => s.id);
		const known = (id) => all.includes(id);
		const order = Array.isArray(raw.order) ? raw.order.filter(known) : [];
		const hidden = Array.isArray(raw.hidden) ? raw.hidden.filter(known) : [];
		return {
			order: [...order, ...all.filter((id) => !order.includes(id))],
			hidden,
		};
	} catch {
		return { order: SECTIONS.map((s) => s.id), hidden: [] };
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

function parseDueDate(str) {
	if (!str) return null;
	if (str.includes('T')) return new Date(str);
	const [y, m, d] = str.split('-').map(Number);
	if (!y || !m || !d) return null;
	return new Date(y, m - 1, d);
}

function getIcon(type) {
	switch (type) {
		case 'note':
			return <FileText size={14} />;
		case 'task':
			return <CheckSquare size={14} />;
		case 'event':
			return <Calendar size={14} />;
		default:
			return <Clock size={14} />;
	}
}

export default function Workspace() {
	const [rawEntities, setEntities] = useState([]);
	// Content-only saves patch `updated_at`/content locally via the saved
	// summary (recent order refreshes immediately, no full-list refetch).
	const {
		merged: entities,
		onContentOnly,
		mergeFetched,
	} = useContentPatches(rawEntities, { withContent: false });
	const [categories, setCategories] = useState([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState(null);
	const [layout, setLayout] = useState(loadLayout);
	const [customizing, setCustomizing] = useState(false);
	const [dragId, setDragId] = useState(null);
	const [dropTarget, setDropTarget] = useState(null); // { id, pos: 'before'|'after' }
	const [insights, setInsights] = useState(null);
	const [countdownOpen, setCountdownOpen] = useState(false);
	// Dismissed countdowns (removed from the dashboard, entity + date prop
	// untouched) persist per browser.
	const [hiddenCDs, setHiddenCDs] = useState(() => {
		try {
			return JSON.parse(localStorage.getItem('ss-hidden-countdowns') || '[]');
		} catch {
			return [];
		}
	});
	useEffect(() => {
		try {
			localStorage.setItem('ss-hidden-countdowns', JSON.stringify(hiddenCDs));
		} catch {}
	}, [hiddenCDs]);
	// The picker can clear a dismissal on save — re-sync when it closes.
	useEffect(() => {
		if (!countdownOpen) {
			try {
				setHiddenCDs(JSON.parse(localStorage.getItem('ss-hidden-countdowns') || '[]'));
			} catch {}
		}
	}, [countdownOpen]);

	const navigate = useNavigate();
	const { openEntity } = useTabs();

	useEffect(() => {
		localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
	}, [layout]);

	const toggleHidden = useCallback((id) => {
		setLayout((l) => ({
			...l,
			hidden: l.hidden.includes(id) ? l.hidden.filter((h) => h !== id) : [...l.hidden, id],
		}));
	}, []);

	// Drag-to-reorder in the Customize panel: move `dragId` before/after
	// `targetId` in the section order (hidden sections stay in place, just faded).
	const reorder = useCallback((dragId, targetId, pos) => {
		setLayout((l) => {
			const order = l.order.filter((id) => id !== dragId);
			const idx = order.indexOf(targetId);
			if (idx === -1) return l;
			order.splice(pos === 'before' ? idx : idx + 1, 0, dragId);
			return { ...l, order };
		});
	}, []);

	const changeVersionRef = useRef(0);
	const fetchAll = useCallback(() => {
		const version = changeVersionRef.current;
		Promise.all([api.getEntities(), api.getCategories()])
			.then(([ents, cats]) => {
				if (changeVersionRef.current !== version) {
					fetchAll();
					return;
				}
				setEntities(mergeFetched(ents));
				setCategories(cats);
			})
			.catch((err) => {
				if (changeVersionRef.current !== version) return;
				setError(err.message);
			})
			.finally(() => {
				if (changeVersionRef.current === version) setLoading(false);
			});
	}, [mergeFetched]);

	useEffect(() => {
		fetchAll();
	}, [fetchAll]);

	const fetchInsights = useCallback(() => {
		const version = changeVersionRef.current;
		api.getInsights()
			.then((data) => {
				if (changeVersionRef.current !== version) {
					fetchInsights();
					return;
				}
				setInsights(data);
			})
			.catch(() => {});
	}, []);

	useEffect(() => {
		fetchInsights();
	}, [fetchInsights]);

	const DATE_TITLE_RE = /^\d{4}-\d{2}-\d{2}$/;
	// Scoped metadata events patch the one entity locally (cards, due lists,
	// countdowns and recent order all derive from `entities`); insights only
	// refetch when completion changed. Content-only autosaves patch the saved
	// summary locally (previews/updated_at order) — no whole-list refetch.
	// Plain/unknown events refresh both.
	useEntityChange(
		(detail, kind) => {
			if (kind === 'contentOnly') {
				if (detail?.updatedAt || detail?.updated_at) {
					onContentOnly(detail);
					return true;
				}
				return false;
			}
			if (kind === 'patch') {
				setEntities((prev) =>
					applyEntityPatch(prev, detail, {
						upsert: true,
						accept: (e) => !DATE_TITLE_RE.test(e.title || ''),
					}),
				);
				if ('completed' in detail.patch) fetchInsights();
				return true;
			}
			if (kind === 'reorder') {
				const ids = new Set(detail.ids);
				const updatesById = new Map(
					(detail.updates || []).map((u) => [u.id, u]),
				);
				const patchesById = new Map(
					(detail.patches || []).map((p) => [p.entityId, p.patch]),
				);
				setEntities((prev) =>
					prev.map((e) => {
						const update = updatesById.get(e.id);
						const extra = patchesById.get(e.id);
						if (!update && !ids.has(e.id) && !extra) return e;
						return {
							...e,
							...(update
								? {
										position: update.position,
										status: update.status ?? null,
										updated_at: update.updated_at,
									}
								: ids.has(e.id)
									? { updated_at: detail.updatedAt }
									: {}),
							...(extra || {}),
						};
					}),
				);
				return true;
			}
			// timelineOnly / links / columns never change dashboard data.
			return true;
		},
		(detail, kind) => {
			fetchAll();
			// Note body autosaves never move productivity metrics.
			if (kind !== 'contentOnly') fetchInsights();
		},
		changeVersionRef,
	);

	if (loading) return <div className="loading">Loading workspace...</div>;
	if (error) return <div className="error-message">{error}</div>;

	const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
	const notes = entities.filter((e) => e.type === 'note' && !DATE_RE.test(e.title || ''));
	const tasks = entities.filter((e) => e.type === 'task');
	const events = entities.filter((e) => e.type === 'event');
	const recent = [...entities]
		.filter((e) => !DATE_RE.test(e.title || ''))
		.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
		.slice(0, 4);
	const today = new Date().toLocaleDateString('en-US', {
		day: 'numeric',
		month: 'short',
		year: 'numeric',
	});
	const now = new Date();
	const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const dueToday = entities.filter((e) => {
		if (e.completed) return false;
		const due = parseDueDate(e.due_date);
		if (!due) return false;
		return (
			due.getTime() <= todayStart.getTime() + 86400000 &&
			due.getTime() >= todayStart.getTime()
		);
	});
	const overdue = entities.filter((e) => {
		if (e.completed) return false;
		const due = parseDueDate(e.due_date);
		if (!due) return false;
		return due.getTime() < todayStart.getTime();
	});
	const dueSoon = entities.filter((e) => {
		if (e.completed) return false;
		const due = parseDueDate(e.due_date);
		if (!due) return false;
		const diff = due.getTime() - todayStart.getTime();
		return diff > 86400000 && diff <= 7 * 86400000;
	});

	// Countdowns: any date-valued custom property in the future (Exam,
	// Deadline, Trip…). Sorted soonest first.
	const countdowns = [];
	for (const e of entities) {
		for (const [key, value] of Object.entries(e.props || {})) {
			const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
			if (!m) continue;
			const d = parseDueDate(m[1]);
			if (!d) continue;
			const days = Math.round((d.getTime() - todayStart.getTime()) / 86400000);
			if (days < 0) continue;
			countdowns.push({ entity: e, key, date: m[1], days });
		}
	}

	// July 4th + Thanksgiving always show as countdowns (pure date math, so
	// they roll forward every year) — never as calendar events.
	for (const h of yearlyCountdowns()) {
		const d = parseDueDate(h.date);
		if (!d) continue;
		const days = Math.round((d.getTime() - todayStart.getTime()) / 86400000);
		if (days < 0) continue;
		countdowns.push({
			entity: { id: `holiday:${h.theme}`, title: h.title, type: 'note' },
			key: h.key,
			date: h.date,
			days,
			theme: h.theme,
			yearly: true,
		});
	}
	countdowns.sort((a, b) => a.days - b.days);

	const cdKey = (c) => `${c.entity.id}:${c.key}`;
	const visibleCountdowns = countdowns.filter((c) => !hiddenCDs.includes(cdKey(c)));
	// July 4th and Thanksgiving are pinned: they're what the section is
	// guaranteed to show, so a busy list of nearer countdowns can never push
	// them off. Remaining slots go to the soonest prop countdowns, and the
	// whole list stays in date order.
	const pinned = visibleCountdowns.filter((c) => c.yearly);
	const others = visibleCountdowns.filter((c) => !c.yearly);
	const shownCountdowns = [...pinned, ...others.slice(0, 6 - pinned.length)].sort(
		(a, b) => a.days - b.days,
	);
	// Card artwork: yearly holidays bring their own theme, anything else can
	// opt in by name.
	const cdTheme = (c) =>
		c.theme ||
		(/thanksgiving/i.test(`${c.entity.title} ${c.key}`)
			? 'thanks'
			: /independence/i.test(`${c.entity.title} ${c.key}`)
				? 'usa'
				: '');

	function open(e, entity) {
		openEntity(entity.id, entity.title, entity.type || 'note', entity.status, e.shiftKey);
	}

	function renderSection(id) {
		switch (id) {
			case 'stats':
				return (
					<div key={id} className="summary-grid section-gap">
						<div
							className="summary-card animate-in animate-in-1"
							onClick={() => navigate('/notes')}
						>
							<div className="summary-card-value accent">{notes.length}</div>
							<div className="summary-card-label">Notes</div>
							<div className="summary-card-desc">
								{notes.length > 0 ? `${notes.length} total` : 'No notes yet'}
							</div>
						</div>
						<div
							className="summary-card animate-in animate-in-2"
							onClick={() => navigate('/board')}
						>
							<div className="summary-card-value">{tasks.length}</div>
							<div className="summary-card-label">Tasks</div>
							<div className="summary-card-desc">
								{tasks.filter((t) => t.due_date).length} with due dates
							</div>
						</div>
						<div
							className="summary-card animate-in animate-in-3"
							onClick={() => navigate('/calendar')}
						>
							<div className="summary-card-value accent">{events.length}</div>
							<div className="summary-card-label">Events</div>
							<div className="summary-card-desc">
								{events.length > 0 ? `${events.length} upcoming` : 'No events'}
							</div>
						</div>
						<div
							className="summary-card animate-in animate-in-4"
							onClick={() => navigate('/notes')}
						>
							<div className="summary-card-value">{categories.length}</div>
							<div className="summary-card-label">Categories</div>
							<div className="summary-card-desc">
								{categories.length > 0
									? `${categories.length} active`
									: 'No categories'}
							</div>
						</div>
					</div>
				);
			case 'glance':
				return (
					<div key={id} className="inverted-section animate-in">
						<h3>
							Activity at a <span className="gradient-word">Glance</span>
						</h3>
						<p>
							Track your workspace momentum with real-time updates across all
							entities.
						</p>
						<div className="inverted-stats">
							<div>
								<div className="inverted-stat-value">{entities.length}</div>
								<div className="inverted-stat-label">Total entities</div>
							</div>
							<div>
								<div className="inverted-stat-value">
									{tasks.filter((t) => t.completed || t.status === 'done').length}
								</div>
								<div className="inverted-stat-label">Tasks completed</div>
							</div>
							<div>
								<div className="inverted-stat-value">{notes.length}</div>
								<div className="inverted-stat-label">Notes created</div>
							</div>
							<div>
								<div className="inverted-stat-value">{categories.length}</div>
								<div className="inverted-stat-label">Categories</div>
							</div>
						</div>
					</div>
				);
			case 'courses': {
				const courseMap = new Map();
				for (const e of entities) {
					const course = e.props?.Course;
					if (course) {
						if (!courseMap.has(course)) courseMap.set(course, []);
						courseMap.get(course).push(e);
					}
				}
				if (courseMap.size === 0) return null;
				const sorted = [...courseMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
				return (
					<div key={id} className="course-hub animate-in">
						<div className="section-label">
							<span className="section-label-dot"></span>
							<span className="section-label-text">Courses</span>
						</div>
						<div className="course-grid">
							{sorted.map(([name, list]) => (
								<div
									key={name}
									className="course-card"
									onClick={() => navigate('/notes')}
								>
									<div className="course-card-name">{name}</div>
									<div className="course-card-count">{list.length} notes</div>
									<div className="course-card-preview">
										{list.slice(0, 3).map((n) => (
											<span
												key={n.id}
												className="course-card-note"
												onClick={(e) => {
													e.stopPropagation();
													open(e, n);
												}}
											>
												{n.title}
											</span>
										))}
									</div>
								</div>
							))}
						</div>
					</div>
				);
			}
			case 'countdowns':
				return (
					<div key={id} className="due-reminders animate-in">
						<div className="section-label">
							<span className="section-label-dot"></span>
							<span className="section-label-text">Countdowns</span>
							<button
								className="countdown-add-btn"
								onClick={() => setCountdownOpen(true)}
								title="Add countdown"
							>
								<Plus size={12} /> Add
							</button>
						</div>
						{countdowns.length === 0 ? (
							<div className="empty-state">
								<div className="empty-state-text">
									No countdowns yet. Add one to count down to an exam,
									deadline, or trip.
								</div>
							</div>
						) : (
							<div className="countdown-list">
								{shownCountdowns.map((c) => {
									const { entity, key, date, days, yearly } = c;
										const theme = cdTheme(c);
										return (
											<div
												key={entity.id + key}
												className={`countdown-item${theme ? ` ${theme}` : ''}`}
												onClick={(e) => {
													if (yearly) return; // no entity to open
													open(e, entity);
												}}
											>
												<span
													className={`countdown-badge${days <= 7 ? ' urgent' : ''}`}
													title={key}
												>
													<Timer size={12} strokeWidth={1.75} />
													{days === 0
														? 'Today'
														: days === 1
															? 'Tomorrow'
															: `in ${days}d`}
												</span>
												<strong>{entity.title}</strong>
												{theme !== '' && (
													<div className="countdown-big" aria-hidden="true">
														<span className={`countdown-big-num${days === 0 ? ' word' : ''}`}>
															{days === 0 ? 'Today' : days}
														</span>
														<span className="countdown-big-label">
															{days === 0 ? 'is here' : days === 1 ? 'day to go' : 'days to go'}
														</span>
													</div>
												)}
												<div className="countdown-meta">
													<span className="countdown-key">{key}</span>
													<span className="countdown-date">{date}</span>
												</div>
												{theme === 'thanks' && (
													<span className="thanks-leaves" aria-hidden="true">
														<span className="leaf leaf-1">🍂</span>
														<span className="leaf leaf-2">🍁</span>
														<span className="leaf leaf-3">🍂</span>
													</span>
												)}
												{theme === 'usa' && (
													<span className="usa-sparkles" aria-hidden="true">
														<span className="spark spark-1">✨</span>
														<span className="spark spark-2">⭐</span>
														<span className="spark spark-3">✨</span>
													</span>
												)}
												{!yearly && (
													<button
														className="countdown-dismiss"
														title="Remove from dashboard (keeps the date)"
														aria-label="Remove from dashboard"
														onClick={(e) => {
															e.stopPropagation();
															setHiddenCDs((prev) =>
																prev.includes(`${entity.id}:${key}`)
																	? prev
																	: [...prev, `${entity.id}:${key}`],
															);
														}}
													>
														<X size={12} />
													</button>
												)}
											</div>
										);
									})}
							</div>
						)}
					</div>
				);
			case 'due':
				if (overdue.length === 0 && dueToday.length === 0 && dueSoon.length === 0)
					return null;
				return (
					<div key={id} className="due-reminders animate-in">
						<div className="section-label">
							<span className="section-label-dot"></span>
							<span className="section-label-text">Due</span>
						</div>
						{overdue.length > 0 && (
							<div className="due-section">
								<h4 className="due-section-title overdue">
									Overdue ({overdue.length})
								</h4>
								<div className="due-list">
									{overdue.map((entity) => (
										<div
											key={entity.id}
											className="due-item"
											onClick={(e) => open(e, entity)}
										>
											<span className="due-item-type">{entity.type}</span>
											<strong>{entity.title}</strong>
											<span className="due-item-date overdue">
												{entity.due_date
													? entity.due_date.slice(0, 10)
													: ''}
											</span>
										</div>
									))}
								</div>
							</div>
						)}
						{dueToday.length > 0 && (
							<div className="due-section">
								<h4 className="due-section-title today">
									Due today ({dueToday.length})
								</h4>
								<div className="due-list">
									{dueToday.map((entity) => (
										<div
											key={entity.id}
											className="due-item"
											onClick={(e) => open(e, entity)}
										>
											<span className="due-item-type">{entity.type}</span>
											<strong>{entity.title}</strong>
											<span className="due-item-date today">
												{entity.due_date
													? entity.due_date.slice(0, 10)
													: ''}
											</span>
										</div>
									))}
								</div>
							</div>
						)}
						{dueSoon.length > 0 && (
							<div className="due-section">
								<h4 className="due-section-title soon">
									Upcoming ({dueSoon.length})
								</h4>
								<div className="due-list">
									{dueSoon.map((entity) => (
										<div
											key={entity.id}
											className="due-item"
											onClick={(e) => open(e, entity)}
										>
											<span className="due-item-type">{entity.type}</span>
											<strong>{entity.title}</strong>
											<span className="due-item-date soon">
												{entity.due_date
													? entity.due_date.slice(0, 10)
													: ''}
											</span>
										</div>
									))}
								</div>
							</div>
						)}
					</div>
				);
			case 'insights': {
				const focus = insights?.focus;
				const doneLast = insights?.tasksCompletedLast7 ?? 0;
				const donePrev = insights?.tasksCompletedPrev7 ?? 0;
				const reviews = insights?.reviewStats;
				const notesThis = insights?.notesCreatedThisWeek ?? 0;
				const notesPrev = insights?.notesCreatedPrevWeek ?? 0;
				const accuracy =
					reviews && reviews.reviews30 > 0
						? Math.round((reviews.correct30 / reviews.reviews30) * 100)
						: null;

				function delta(cur, prev) {
					if (cur > prev)
						return <span className="insights-delta up">▲ {cur - prev}</span>;
					if (cur < prev)
						return <span className="insights-delta down">▼ {prev - cur}</span>;
					return <span className="insights-delta flat">—</span>;
				}

				return (
					<div key={id} className="summary-grid section-gap animate-in">
						<div className="summary-card animate-in animate-in-1">
							<div className="summary-card-value accent">
								{focus && (focus.todayMinutes > 0 || focus.weekMinutes > 0)
									? `${Math.round(focus.todayMinutes)}m`
									: '—'}
							</div>
							<div className="summary-card-label">Focus today</div>
							<div className="summary-card-desc">
								{focus && focus.weekMinutes > 0
									? `${Math.round(focus.weekMinutes)}m this week`
									: 'No sessions yet'}
							</div>
						</div>
						<div className="summary-card animate-in animate-in-2">
							<div className="summary-card-value">
								{doneLast === 0 && donePrev === 0 ? '—' : doneLast}
							</div>
							<div className="summary-card-label">Tasks done &middot; 7d</div>
							<div className="summary-card-desc">
								{delta(doneLast, donePrev)} vs previous 7 days
							</div>
						</div>
						<div className="summary-card animate-in animate-in-3">
							<div className="summary-card-value">
								{accuracy === null ? '—' : `${accuracy}%`}
							</div>
							<div className="summary-card-label">Review accuracy</div>
							<div className="summary-card-desc">
								{reviews && reviews.reviews30 > 0
									? `${reviews.correct30}/${reviews.reviews30} in 30d`
									: 'No reviews yet'}
							</div>
						</div>
						<div className="summary-card animate-in animate-in-4">
							<div className="summary-card-value">
								{notesThis === 0 && notesPrev === 0 ? '—' : notesThis}
							</div>
							<div className="summary-card-label">Notes this week</div>
							<div className="summary-card-desc">
								{delta(notesThis, notesPrev)} vs previous week
							</div>
						</div>
					</div>
				);
			}
			case 'activity':
				return (
					<Fragment key={id}>
						<div className="section-header animate-in animate-in-1">
							<h2>
								Recent <span className="gradient-word">Activity</span>
							</h2>
						</div>

						{recent.length === 0 ? (
							<div className="empty-state section-gap">
								<div className="empty-state-icon">~</div>
								<div className="empty-state-text">
									No entities yet. Create a note, task, or event to get started.
								</div>
							</div>
						) : (
							<div className="feed-list section-gap">
								{recent.map((entity, i) => (
									<div
										key={entity.id}
										className={`feed-item animate-in animate-in-${i + 1}`}
										onClick={(e) => open(e, entity)}
									>
										<div className="feed-item-icon">{getIcon(entity.type)}</div>
										<div className="feed-item-text">
											<strong>{entity.title}</strong>
										</div>
										<div className="feed-item-time">
											{formatDate(entity.updated_at)}
										</div>
									</div>
								))}
							</div>
						)}
					</Fragment>
				);
			default:
				return null;
		}
	}

	return (
		<div>
			<div className="section-header animate-in animate-in-1 dash-header-row">
				<h1>
					Your <span className="gradient-word">Workspace</span>
				</h1>
				<span className="section-sub">
					Last updated {today} &middot; Everything in one place
				</span>
				<div className="dash-customize-wrap">
					<button
						className={`dash-customize-btn${customizing ? ' active' : ''}`}
						onClick={() => setCustomizing(!customizing)}
						title="Choose what shows on your dashboard"
					>
						<SlidersHorizontal size={13} /> Customize
					</button>
					{customizing && (
						<div className="dash-customize-panel">
							<div className="dash-customize-title">Dashboard sections</div>
							{layout.order
								.map((id) => SECTIONS.find((s) => s.id === id))
								.map((s) => {
									const hidden = layout.hidden.includes(s.id);
									const isDragging = dragId === s.id;
									const dropPos =
										dropTarget?.id === s.id && dragId && !isDragging
											? dropTarget.pos
											: null;
									return (
										<div
											key={s.id}
											className={`dash-customize-row${hidden ? ' off' : ''}${
												isDragging ? ' dragging' : ''
											}${dropPos ? ` drop-${dropPos}` : ''}`}
											draggable={!hidden}
											onDragStart={(e) => {
												setDragId(s.id);
												e.dataTransfer.effectAllowed = 'move';
												e.dataTransfer.setData('text/plain', s.id);
											}}
											onDragEnter={(e) => {
												if (!dragId || dragId === s.id || hidden) return;
												const r = e.currentTarget.getBoundingClientRect();
												setDropTarget({
													id: s.id,
													pos:
														e.clientY < r.top + r.height / 2
															? 'before'
															: 'after',
												});
											}}
											onDragOver={(e) => {
												if (!dragId || dragId === s.id || hidden) return;
												e.preventDefault();
												e.dataTransfer.dropEffect = 'move';
												const r = e.currentTarget.getBoundingClientRect();
												setDropTarget({
													id: s.id,
													pos:
														e.clientY < r.top + r.height / 2
															? 'before'
															: 'after',
												});
											}}
											onDrop={(e) => {
												e.preventDefault();
												if (
													dragId &&
													dropTarget &&
													dropTarget.id !== dragId
												)
													reorder(dragId, dropTarget.id, dropTarget.pos);
												setDragId(null);
												setDropTarget(null);
											}}
											onDragEnd={() => {
												setDragId(null);
												setDropTarget(null);
											}}
										>
											<span
												className="dash-customize-grip"
												title="Drag to reorder"
											>
												<GripVertical size={13} />
											</span>
											<button
												className="dash-customize-eye"
												title={hidden ? 'Show section' : 'Hide section'}
												onClick={() => toggleHidden(s.id)}
											>
												{hidden ? <EyeOff size={13} /> : <Eye size={13} />}
											</button>
											<span className="dash-customize-label">{s.label}</span>
										</div>
									);
								})}
							<div className="dash-customize-hint">
								Drag rows to reorder · hidden sections stay in place — flip the eye
								to bring them back.
							</div>
						</div>
					)}
				</div>
			</div>

			{layout.order
				.filter((id) => !layout.hidden.includes(id))
				.map((id) => renderSection(id))}
			{countdownOpen && (
				<CountdownPicker
					entities={entities}
					onClose={() => setCountdownOpen(false)}
				/>
			)}
		</div>
	);
}
