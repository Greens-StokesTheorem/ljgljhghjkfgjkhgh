import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
	ArrowLeftRight,
	ChevronLeft,
	ChevronRight,
	CalendarDays,
	Flame,
	Expand,
	X,
} from 'lucide-react';
import { api } from '../api.js';
import { dispatchEntityChanged, onSaveNow } from '../events.js';
import useEntityChange from '../hooks/useEntityChange.js';
import { useTabs } from '../contexts/TabContext.jsx';
import TipTapEditor from '../components/TipTapEditor.jsx';
import TimelinePanel from '../components/TimelinePanel.jsx';
import DailyPrep from '../components/DailyPrep.jsx';
import { extractCards } from './EntityDetail.jsx';

function toISO(d) {
	return d.toISOString().slice(0, 10);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FLIP_KEY = 'ss-daily-flip';

function addDays(iso, delta) {
	const d = new Date(iso);
	if (isNaN(d.getTime())) return iso;
	d.setDate(d.getDate() + delta);
	return toISO(d);
}

function monthKey(d) {
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function daysInMonth(year, month) {
	return new Date(year, month + 1, 0).getDate();
}

function isDailyEmptyContent(content, dateStr) {
	if (!content) return true;
	try {
		const doc = typeof content === 'string' ? JSON.parse(content) : content;
		if (!doc || !Array.isArray(doc.content) || doc.content.length === 0) return true;
		let texts = [];
		function walk(n) {
			if (!n) return;
			if (n.type === 'text' && typeof n.text === 'string') texts.push(n.text);
			if (Array.isArray(n.content)) n.content.forEach(walk);
		}
		doc.content.forEach(walk);
		const joined = texts.join(' ').replace(/\s+/g, ' ').trim();
		if (!joined) return true;
		if (joined === dateStr) return true;
		const withoutDate = joined.replace(dateStr, '').trim();
		return withoutDate.length === 0;
	} catch {
		return false;
	}
}

export default function DailyNote() {
	const [searchParams, setSearchParams] = useSearchParams();
	const [date, setDate] = useState(() => {
		const d = searchParams.get('date');
		return d && DATE_RE.test(d) ? d : toISO(new Date());
	});
	const [entity, setEntity] = useState(null);
	const [loading, setLoading] = useState(true);
	const [flipped, setFlipped] = useState(() => {
		try {
			return localStorage.getItem(FLIP_KEY) === '1';
		} catch {
			return false;
		}
	});
	const [dailyDays, setDailyDays] = useState([]);
	const [cursorMonth, setCursorMonth] = useState(() => {
		const d = searchParams.get('date');
		const base = d && DATE_RE.test(d) ? new Date(d) : new Date();
		return new Date(base.getFullYear(), base.getMonth(), 1);
	});
	const [streak, setStreak] = useState(0);
	const [calOpen, setCalOpen] = useState(false);
	const editorRef = useRef(null);
	const { openEntity } = useTabs();

	useEffect(() => {
		try {
			localStorage.setItem(FLIP_KEY, flipped ? '1' : '0');
		} catch {}
	}, [flipped]);

	const fetchDaily = useCallback(async () => {
		setLoading(true);
		try {
			const e = await api.getDaily(date, { create: false });
			setEntity(e);
		} catch {}
		setLoading(false);
	}, [date]);

	useEffect(() => {
		fetchDaily();
	}, [fetchDaily]);

	// keep cursor month in sync when date jumps to another month
	useEffect(() => {
		const d = new Date(date);
		if (!isNaN(d.getTime())) {
			setCursorMonth((prev) => {
				if (prev.getFullYear() === d.getFullYear() && prev.getMonth() === d.getMonth())
					return prev;
				return new Date(d.getFullYear(), d.getMonth(), 1);
			});
		}
	}, [date]);

	const changeVersionRef = useRef(0);
	const fetchDays = useCallback(() => {
		const version = changeVersionRef.current;
		Promise.all([
			api.getDailyDays().catch(() => []),
			api.getDailyStreak().catch(() => ({ streak: 0 })),
		]).then(([rows, streakRes]) => {
			if (changeVersionRef.current !== version) {
				fetchDays();
				return;
			}
			setDailyDays((rows || []).map((r) => r.date || r.title || r));
			setStreak(streakRes?.streak ?? 0);
		});
	}, []);

	useEffect(() => {
		fetchDays();
	}, [fetchDays]);
	// Daily-note calendar days + streak only change when a daily note is
	// created/deleted/renamed (plain events or title patches); all other
	// scoped metadata edits are ignored. Hidden Daily tabs defer refreshes.
	useEntityChange(
		(detail, kind) => {
			// Plan-row changes shift the daily calendar markers/streak — refresh
			// only the tiny days/streak endpoints (not the entity lists).
			if (kind === 'timelineOnly') {
				fetchDays();
				return true;
			}
			if (kind === 'patch') {
				if ('title' in detail.patch) return false;
			}
			return true;
		},
		fetchDays,
		changeVersionRef,
	);

	// `:daily YYYY-MM-DD` while already on the daily page
	useEffect(() => {
		const d = searchParams.get('date');
		if (d && DATE_RE.test(d)) setDate(d);
	}, [searchParams]);

	// `:w` force-saves the zen editor like any other note
	useEffect(() => onSaveNow(() => editorRef.current?.saveNow?.()), []);

	// Close calendar popup on Escape
	useEffect(() => {
		if (!calOpen) return;
		function onKey(e) {
			if (e.key === 'Escape') setCalOpen(false);
		}
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [calOpen]);

	// Opened via the sidebar Daily ▸ expand button (takes over daily view with calendar)
	useEffect(() => {
		function openFromSidebar() {
			setCalOpen(true);
		}
		// one-shot for mount race: Sidebar sets sessionStorage before navigation
		try {
			if (sessionStorage.getItem('ss-daily-cal-open') === '1') {
				sessionStorage.removeItem('ss-daily-cal-open');
				setCalOpen(true);
			}
		} catch {}
		window.addEventListener('ss-open-daily-calendar', openFromSidebar);
		return () => window.removeEventListener('ss-open-daily-calendar', openFromSidebar);
	}, []);

	const ensureDaily = useCallback(async () => {
		if (entity?.id && entity.exists !== false) return entity;
		try {
			const created = await api.createDaily(date);
			setEntity(created);
			fetchDays();
			dispatchEntityChanged();
			return created;
		} catch {
			return entity;
		}
	}, [entity, date, fetchDays]);

	const cleanupIfEmpty = useCallback(
		async (entries) => {
			if (!entity?.id || entity.exists === false) return;
			if (!isDailyEmptyContent(entity.content, date)) return;
			try {
				// TimelinePanel passes its just-updated rows so a plan action
				// doesn't trigger an extra timeline fetch; callers without rows
				// (e.g. a content save) still ask the server.
				const tl = Array.isArray(entries)
					? entries
					: await api.getTimeline(entity.id).catch(() => []);
				if (!tl || tl.length === 0) {
					try {
						await api.permanentDelete(entity.id);
					} catch {
						try {
							await api.deleteEntity(entity.id);
						} catch {}
					}
					setEntity({
						id: null,
						title: date,
						type: 'note',
						content: entity.content,
						props: {},
						created_at: null,
						updated_at: null,
						exists: false,
					});
					dispatchEntityChanged();
					fetchDays();
				}
			} catch {}
		},
		[entity, date, fetchDays],
	);

	async function handleDailySave(content) {
		if (!entity) return;
		const empty = isDailyEmptyContent(content, date);
		// Empty saves shouldn't materialize a daily note
		if ((!entity.id || entity.exists === false) && empty) return;
		// If clearing an existing note to empty and no timeline, delete it entirely (no note)
		if (empty && entity.id && entity.exists !== false) {
			try {
				const tl = await api.getTimeline(entity.id).catch(() => []);
				if (!tl || tl.length === 0) {
					try {
						await api.permanentDelete(entity.id);
					} catch {
						try {
							await api.deleteEntity(entity.id);
						} catch {}
					}
					// back to virtual empty state
					setEntity({
						id: null,
						title: date,
						type: 'note',
						content: content || entity.content,
						props: {},
						created_at: null,
						updated_at: null,
						exists: false,
					});
					dispatchEntityChanged();
					fetchDays();
					return;
				}
			} catch {}
		}
		let target = entity;
		if (!entity.id || entity.exists === false) {
			target = await ensureDaily();
			if (!target?.id) return;
		}
		try {
			await api.updateEntity(target.id, { content });
			setEntity((prev) => (prev ? { ...prev, content, exists: true, id: target.id } : prev));
			dispatchEntityChanged();
			fetchDays();
			try {
				await api.syncCards(target.id, extractCards(content));
			} catch {}
		} catch {}
	}

	const openFromEditor = useCallback(
		(id, title, type, status, shiftKey) =>
			openEntity(id, title, type || 'note', status, shiftKey),
		[openEntity],
	);

	function selectDate(next) {
		setDate(next);
		setSearchParams(next === toISO(new Date()) ? {} : { date: next });
		setCalOpen(false);
	}

	const todayISO = toISO(new Date());
	const hasSet = new Set(dailyDays);
	const year = cursorMonth.getFullYear();
	const month = cursorMonth.getMonth();
	const firstDow = new Date(year, month, 1).getDay(); // 0 Sun
	const dim = daysInMonth(year, month);
	const monthLabel = cursorMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
	const weekDays = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

	if (loading) return <div className="loading">Loading daily note...</div>;
	if (!entity) return <div className="empty-state">No note for this day.</div>;

	return (
		<div className="daily-page daily-zen">
			<div className="daily-zen-head" title={date}>
				<span className="daily-date-head">{date}</span>
				<div className="daily-head-actions">
					<button
						className="daily-expand-btn"
						onClick={() => setCalOpen(true)}
						title="Open calendar"
						aria-label="Open calendar"
					>
						<CalendarDays size={13} />
						<Expand size={12} />
					</button>
					<button
						className={`daily-flip-btn${flipped ? ' active' : ''}`}
						onClick={() => setFlipped((v) => !v)}
						title="Swap the editor and timeline"
					>
						<ArrowLeftRight size={13} />
					</button>
				</div>
			</div>

			{calOpen && (
				<div className="daily-cal-overlay" onClick={() => setCalOpen(false)}>
					<div
						className="daily-calendar daily-calendar-popup"
						onClick={(e) => e.stopPropagation()}
					>
						<button
							className="daily-cal-close"
							onClick={() => setCalOpen(false)}
							title="Close calendar"
							aria-label="Close calendar"
						>
							<X size={14} />
						</button>
						<div className="daily-cal-header">
							<div className="daily-cal-title">
								<CalendarDays size={14} />
								<span>{monthLabel}</span>
								{streak > 0 && (
									<span className="daily-streak">
										<Flame size={12} /> {streak}
									</span>
								)}
							</div>
							<div className="daily-cal-nav">
								<button
									className="daily-cal-arrow"
									onClick={() => setCursorMonth(new Date(year, month - 1, 1))}
									title="Previous month"
								>
									<ChevronLeft size={14} />
								</button>
								<button
									className="daily-cal-today"
									onClick={() => selectDate(todayISO)}
								>
									Today
								</button>
								<button
									className="daily-cal-arrow"
									onClick={() => setCursorMonth(new Date(year, month + 1, 1))}
									title="Next month"
								>
									<ChevronRight size={14} />
								</button>
							</div>
						</div>
						<div className="daily-cal-weekdays">
							{weekDays.map((w) => (
								<span key={w}>{w}</span>
							))}
						</div>
						<div className="daily-cal-grid">
							{Array.from({ length: firstDow }).map((_, i) => (
								<span key={`pad-${i}`} className="daily-cal-cell empty" />
							))}
							{Array.from({ length: dim }).map((_, i) => {
								const day = i + 1;
								const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
								const isToday = iso === todayISO;
								const isSelected = iso === date;
								const hasNote = hasSet.has(iso);
								return (
									<button
										key={iso}
										className={`daily-cal-cell${isToday ? ' today' : ''}${isSelected ? ' selected' : ''}${hasNote ? ' has-note' : ''}`}
										onClick={() => selectDate(iso)}
										title={iso + (hasNote ? ' · has note' : '')}
									>
										<span className="daily-cal-daynum">{day}</span>
										{hasNote && <span className="daily-cal-dot" />}
									</button>
								);
							})}
						</div>
						<div className="daily-cal-footer">
							<input
								type="date"
								className="daily-cal-dateinput"
								value={date}
								onChange={(e) => {
									const v = e.target.value;
									if (DATE_RE.test(v)) selectDate(v);
								}}
							/>
							<div className="daily-cal-navdays">
								<button
									className="daily-cal-arrow"
									onClick={() => selectDate(addDays(date, -1))}
									title="Previous day"
								>
									<ChevronLeft size={13} /> Prev
								</button>
								<span className="daily-cal-current">{date}</span>
								<button
									className="daily-cal-arrow"
									onClick={() => selectDate(addDays(date, 1))}
									title="Next day"
								>
									Next <ChevronRight size={13} />
								</button>
							</div>
						</div>
					</div>
				</div>
			)}
			<div className={`daily-split${flipped ? ' flipped' : ''}`}>
				<div className="daily-split-left">
					<DailyPrep
						key={`prep-${date}`}
						date={date}
						entityId={entity.id || null}
						ensureDaily={ensureDaily}
					/>
					<TipTapEditor
						ref={editorRef}
						key={entity.id || date}
						content={entity.content}
						onSave={handleDailySave}
						onEntityNavigate={openFromEditor}
						entityId={entity.id || null}
						zen
					/>
				</div>
				<div className="daily-split-right">
					<TimelinePanel
						entityId={entity.id || null}
						date={date}
						ensureDaily={ensureDaily}
						onTimelineChange={cleanupIfEmpty}
					/>
				</div>
			</div>
		</div>
	);
}
