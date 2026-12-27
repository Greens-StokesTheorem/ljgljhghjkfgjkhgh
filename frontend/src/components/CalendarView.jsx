import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { entityDotColor, entityHue } from '../color.js';
import { api } from '../api.js';
import { onCalendarJump, dispatchCalendarJump, applyEntityPatch } from '../events.js';
import useEntityChange from '../hooks/useEntityChange.js';
import { useTabs } from '../contexts/TabContext.jsx';
import CalendarTimeGrid from './CalendarTimeGrid.jsx';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
];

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

// Virtualization: the stream is a window of week rows that slides LOAD_STEP
// weeks at a time as the top/bottom sentinels are crossed, so the DOM stays
// small no matter how far you scroll. The window length is derived from the
// scroller height (see the ResizeObserver below): the content must exceed
// viewport + 2×sentinel margin + one slide, otherwise a post-slide landing
// sits inside the opposite sentinel's trigger zone and the stream ping-pongs
// (scroll down → slide → bounced back up).
const LOAD_STEP = 4;
const INIT_WEEKS = 14; // before the scroller is measured
const SENTINEL_MARGIN = 120; // px, applied top+bottom via rootMargin

// Best-effort height guess for a week row that was never measured (should
// not happen — every rendered row is measured before it can be pruned).
function fallbackHeight(heights) {
	if (heights.size === 0) return 90;
	let sum = 0;
	for (const h of heights.values()) sum += h;
	return sum / heights.size;
}

export default function CalendarView() {
	const [entities, setEntities] = useState([]);
	const [categories, setCategories] = useState([]);
	const [loading, setLoading] = useState(true);
	const [selected, setSelected] = useState(() => new Date());
	const [firstWeek, setFirstWeek] = useState(-LOAD_STEP);
	const [weekCount, setWeekCount] = useState(INIT_WEEKS);
	const [scrollTarget, setScrollTarget] = useState(null); // { week, token }
	// Day / Week / Month view — persisted like the Notes view mode
	const [viewMode, setViewMode] = useState(() => {
		const saved = localStorage.getItem('ss-cal-view');
		return saved === 'week' || saved === 'day' ? saved : 'month';
	});
	function setMode(m) {
		setViewMode(m);
		localStorage.setItem('ss-cal-view', m);
	}
	const { openEntity } = useTabs();
	const selfRef = useRef(null);
	const scrollerRef = useRef(null);
	const titleRef = useRef(null);
	const weekRefs = useRef(new Map());
	const heightRef = useRef(new Map()); // week index → last measured row height
	const prevWindowRef = useRef(-LOAD_STEP); // firstWeek at the previous commit
	const armedRef = useRef({ top: true, bottom: true });

	const anchorWeek = useMemo(() => {
		const now = new Date();
		const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
		d.setDate(d.getDate() - d.getDay()); // Sunday of this week
		return d;
	}, []);

	function weekStart(w) {
		const d = new Date(anchorWeek);
		d.setDate(d.getDate() + w * 7);
		return d;
	}

	function weekForDate(date) {
		const ms = 24 * 60 * 60 * 1000;
		const a = new Date(anchorWeek.getFullYear(), anchorWeek.getMonth(), anchorWeek.getDate());
		const t = new Date(date.getFullYear(), date.getMonth(), date.getDate());
		return Math.round((t - a) / ms / 7);
	}

	const today = new Date();
	const todayKey = dayKey(today);

	// The focused month: which month sits at the top edge of the stream. The
	// header controls and out-of-month dimming all follow this (Apple-style),
	// not the selected day. Declared early so years can derive from it.
	const [titleMonth, setTitleMonth] = useState(() => {
		const n = new Date();
		return { y: n.getFullYear(), mo: n.getMonth() };
	});
	const titleRafRef = useRef(null);

	// Day/Week view state: which day is at the left edge of the time grid
	// (day view = the selected day; week view = the Sunday of the selected
	// week). The mini month's due-dot data is reused for its day cells.
	const [gridStart, setGridStart] = useState(() => {
		const n = new Date();
		return new Date(n.getFullYear(), n.getMonth(), n.getDate() - n.getDay());
	});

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

	// dayKey → entities (built once per entity change; cells just look up)
	const byDay = useMemo(() => {
		const map = new Map();
		for (const e of entities) {
			const due = parseDueDate(e.due_date);
			if (!due) continue;
			const k = dayKey(due);
			if (!map.has(k)) map.set(k, []);
			map.get(k).push(e);
		}
		return map;
	}, [entities]);

	const years = useMemo(() => {
		const baseYear = today.getFullYear();
		const minYear = Math.min(baseYear - 10, titleMonth.y);
		const maxYear = Math.max(baseYear + 10, titleMonth.y);
		const out = [];
		for (let y = minYear; y <= maxYear; y++) out.push(y);
		return out;
	}, [titleMonth.y]);

	// The month the header selects show: the scroll-focused month in month
	// view, the visible period's month in day/week views.
	const headerMonth =
		viewMode === 'month'
			? titleMonth
			: { y: gridStart.getFullYear(), mo: gridStart.getMonth() };

	// Days under the day/week clock columns (empty in month view)
	const gridDays = useMemo(() => {
		if (viewMode === 'day') return [new Date(gridStart)];
		return Array.from(
			{ length: 7 },
			(_, i) =>
				new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i),
		);
	}, [viewMode, gridStart]);

	// Big sticky masthead label for the day view only (week view drops it —
	// the clock grid's day header already carries the dates; month view
	// derives its own from the scroll position).
	const masthead = useMemo(() => {
		if (viewMode !== 'day') return '';
		return gridStart.toLocaleDateString('en-US', {
			weekday: 'long',
			month: 'long',
			day: 'numeric',
		});
	}, [viewMode, gridStart]);

	function titleH() {
		return titleRef.current?.offsetHeight ?? 0;
	}

	function jumpToMonth(y, mo) {
		const target = new Date(y, mo, 1);
		const w = weekForDate(target);
		const el = weekRefs.current.get(w);
		if (el && w >= firstWeek && w < firstWeek + weekCount) {
			// Land below the sticky masthead instead of under it
			scrollerRef.current?.scrollTo({ top: el.offsetTop - titleH() });
		} else {
			setFirstWeek(w - 1);
			setScrollTarget({ week: w, token: Date.now() });
		}
	}

	function stepMonth(dir) {
		// Step from the focused month (what's in view), not the window edge
		jumpToMonth(titleMonth.y, titleMonth.mo + dir);
	}

	// Apply queued scroll targets after the window re-render
	useEffect(() => {
		if (!scrollTarget) return;
		const el = weekRefs.current.get(scrollTarget.week);
		if (el) {
			if (scrollerRef.current) scrollerRef.current.scrollTop = el.offsetTop - titleH();
			setScrollTarget(null);
		}
	}, [scrollTarget, firstWeek]);

	// Scroll compensation: sliding the window forward prunes weeks off the top
	// (content shifts up by their height), sliding it back prepends weeks
	// (content pushed down) — offset scrollTop by the measured heights so the
	// viewport stays glued to the same days. Pruned rows are already unmounted
	// by the time this runs, so their heights come from heightRef (recorded on
	// every commit while mounted); prepended rows are measured live. Runs as a
	// layout effect so the correction lands before the paint (no flicker).
	useLayoutEffect(() => {
		const scroller = scrollerRef.current;
		const prev = prevWindowRef.current;
		const delta = firstWeek - prev;
		for (const [w, el] of weekRefs.current) {
			heightRef.current.set(w, el.offsetHeight);
		}
		// |delta| > LOAD_STEP means a month jump, not a scroll slide — the
		// scrollTarget effect positions the viewport instead.
		if (scroller && delta !== 0 && Math.abs(delta) <= LOAD_STEP) {
			let h = 0;
			if (delta > 0) {
				for (let w = prev; w < firstWeek; w++) {
					h += heightRef.current.get(w) ?? fallbackHeight(heightRef.current);
				}
				scroller.scrollTop -= h;
			} else {
				for (let w = firstWeek; w < prev; w++) {
					const el = weekRefs.current.get(w);
					h += el
						? el.offsetHeight
						: (heightRef.current.get(w) ?? fallbackHeight(heightRef.current));
				}
				scroller.scrollTop += h;
			}
		}
		prevWindowRef.current = firstWeek;
	}, [firstWeek]);

	// Size the window to the scroller: content must exceed viewport +
	// 2×SENTINEL_MARGIN + one slide, so a post-slide landing always settles
	// in the neutral band between the two sentinels' trigger zones.
	// Keyed on viewMode too: the stream unmounts while the day/week clock
	// grid is showing and must re-measure + re-arm when it comes back.
	useEffect(() => {
		const scroller = scrollerRef.current;
		if (!scroller || viewMode !== 'month') return;
		const measure = () => {
			const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
			const rowMin = (scroller.clientWidth <= 900 ? 6 : 9) * rem;
			const needed =
				Math.ceil((scroller.clientHeight + 2 * SENTINEL_MARGIN + 56) / rowMin) +
				LOAD_STEP +
				1;
			setWeekCount((w) => (w === needed ? w : needed));
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(scroller);
		return () => ro.disconnect();
	}, [loading, viewMode]);

	// Sentinels: slide the window in the direction you scroll. Each sentinel
	// re-arms only after leaving the observer margin, so a sentinel that
	// stays inside the margin after a slide can't cause runaway advancement,
	// and the two directions never block each other.
	useEffect(() => {
		const root = scrollerRef.current;
		if (!root || viewMode !== 'month') return;
		const io = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					const which = entry.target.dataset.sentinel;
					if (!entry.isIntersecting) {
						armedRef.current[which] = true;
						continue;
					}
					if (!armedRef.current[which]) continue;
					armedRef.current[which] = false;
					setFirstWeek((f) => f + (which === 'top' ? -LOAD_STEP : LOAD_STEP));
					break;
				}
			},
			{ root, rootMargin: `${SENTINEL_MARGIN}px 0px` },
		);
		const tops = root.querySelectorAll('[data-sentinel]');
		tops.forEach((t) => io.observe(t));
		return () => io.disconnect();
	}, [loading, viewMode]);

	function goToday() {
		const n = new Date(today.getFullYear(), today.getMonth(), today.getDate());
		setSelected(n);
		if (viewMode === 'day') {
			setGridStart(n);
		} else if (viewMode === 'week') {
			setGridStart(new Date(n.getFullYear(), n.getMonth(), n.getDate() - n.getDay()));
		} else {
			jumpToMonth(today.getFullYear(), today.getMonth());
		}
	}

	function selectDay(d) {
		setSelected(d);
		dispatchCalendarJump(dayKey(d));
	}

	// Time-grid navigation: ‹ › moves the visible period (day view ± 1 day,
	// week view ± 7 days) — selection stays put unless you click a day.
	function stepGrid(dir) {
		const step = viewMode === 'day' ? 1 : 7;
		const g = gridStart;
		setGridStart(new Date(g.getFullYear(), g.getMonth(), g.getDate() + dir * step));
	}

	// Sidebar mini-month jump: select the date and bring its week to the top
	// of the stream. Weeks already on screen are left alone (clicking a visible
	// day must not move anything); anything else re-windows around the target
	// so the jump can't be eaten by sentinel slides.
	useEffect(
		() =>
			onCalendarJump((ev) => {
				const iso = ev?.detail?.date;
				if (!iso) return;
				const [y, m, dd] = iso.split('-').map(Number);
				const date = new Date(y, m - 1, dd);
				if (viewMode === 'month') {
					const w = weekForDate(date);
					setSelected(date);
					const loaded = w >= firstWeek && w < firstWeek + weekCount;
					const el = loaded ? weekRefs.current.get(w) : null;
					const scroller = scrollerRef.current;
					if (el && scroller) {
						const r = el.getBoundingClientRect();
						const s = scroller.getBoundingClientRect();
						if (r.bottom > s.top && r.top < s.bottom) return;
					}
					// Target one week into the window so the row is clear of the
					// masthead and of both sentinels. scrollTarget lands the exact
					// position after the re-render; the scroll-compensation effect
					// yields to a jump this size.
					setFirstWeek(w - 1);
					setScrollTarget({ week: w, token: Date.now() });
				} else {
					// Day/week views: the mini month is the navigator — flip the
					// grid to the picked day (week view snaps to that Sunday)
					setSelected(date);
					setGridStart(
						viewMode === 'day'
							? date
							: new Date(
									date.getFullYear(),
									date.getMonth(),
									date.getDate() - date.getDay(),
								),
					);
				}
			}),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[firstWeek, weekCount, viewMode],
	);

	useEffect(() => {
		function handler(e) {
			if (e.ctrlKey || e.metaKey || e.altKey) return;
			if (!selfRef.current || selfRef.current.getClientRects().length === 0) return;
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
			if (e.key === 'ArrowLeft') {
				e.preventDefault();
				if (viewMode === 'month') stepMonth(-1);
				else stepGrid(-1);
			} else if (e.key === 'ArrowRight') {
				e.preventDefault();
				if (viewMode === 'month') stepMonth(1);
				else stepGrid(1);
			}
		}
		window.addEventListener('keydown', handler);
		return () => window.removeEventListener('keydown', handler);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [firstWeek, viewMode, gridStart]);

	const selectedLabel = selected.toLocaleDateString('en-US', {
		weekday: 'long',
		month: 'long',
		day: 'numeric',
		year: 'numeric',
	});
	const weeks = [];
	for (let w = firstWeek; w < firstWeek + weekCount; w++) weeks.push(w);

	// Mode switches land on the current period so the grid is never empty
	function switchMode(m) {
		setMode(m);
		if (m === 'day') {
			setGridStart(new Date(selected.getFullYear(), selected.getMonth(), selected.getDate()));
		} else if (m === 'week') {
			setGridStart(
				new Date(
					selected.getFullYear(),
					selected.getMonth(),
					selected.getDate() - selected.getDay(),
				),
			);
		}
	}

	// Apple-style floating title: the month label is absolutely positioned at
	// the top of the stream and just changes text as the grid scrolls under
	// it — no sticky dividers inside the content.

	const computeTitle = useCallback(() => {
		const scroller = scrollerRef.current;
		if (!scroller) return;
		// Focus line ~30% down the viewport: the month that dominates the view,
		// not a sliver at the very edge.
		const edge = scroller.scrollTop + scroller.clientHeight * 0.3;
		let month = null;
		for (const [w, el] of weekRefs.current) {
			const top = el.offsetTop;
			const bottom = top + el.offsetHeight;
			if (edge >= top && edge < bottom) {
				const f = (edge - top) / el.offsetHeight;
				const d = weekStart(w);
				d.setDate(d.getDate() + Math.floor(f * 7));
				month = { y: d.getFullYear(), mo: d.getMonth() };
				break;
			}
		}
		if (month) {
			setTitleMonth((prev) => (prev.y === month.y && prev.mo === month.mo ? prev : month));
		}
	}, []);

	const onStreamScroll = useCallback(() => {
		if (titleRafRef.current) return;
		titleRafRef.current = requestAnimationFrame(() => {
			titleRafRef.current = null;
			computeTitle();
		});
	}, [computeTitle]);

	useEffect(
		() => () => {
			if (titleRafRef.current) cancelAnimationFrame(titleRafRef.current);
		},
		[],
	);

	// On first load — and on every return to month view — open with the
	// current week near the top instead of the top of the window (which would
	// be ~a month back and misfocus the header).
	const didInitScrollRef = useRef(false);
	const selectedRef = useRef(selected);
	selectedRef.current = selected;
	useEffect(() => {
		if (loading) return;
		if (viewMode !== 'month') {
			didInitScrollRef.current = false; // re-land when month view returns
			return;
		}
		if (didInitScrollRef.current) return;
		didInitScrollRef.current = true;
		const scroller = scrollerRef.current;
		// Land on the selected date's week (first load: today; returning from
		// day/week: wherever the mini month or grid navigation left it)
		const el = weekRefs.current.get(weekForDate(selectedRef.current));
		if (scroller && el) {
			scroller.scrollTop = Math.max(0, el.offsetTop - el.offsetHeight - titleH());
		}
		computeTitle();
	}, [loading, viewMode, computeTitle]);

	return (
		<div className="calendar-page" ref={selfRef}>
			{loading ? (
				<div className="loading">Loading calendar...</div>
			) : (
				<div className="calendar">
					<div className="calendar-header">
						<div className="calendar-month-picker">
							<select
								className="calendar-select"
								value={headerMonth.mo}
								onChange={(e) => jumpToMonth(headerMonth.y, +e.target.value)}
								aria-label="Month"
							>
								{MONTH_NAMES.map((name, i) => (
									<option key={name} value={i}>
										{name}
									</option>
								))}
							</select>
							<select
								className="calendar-select"
								value={headerMonth.y}
								onChange={(e) => jumpToMonth(+e.target.value, headerMonth.mo)}
								aria-label="Year"
							>
								{years.map((y) => (
									<option key={y} value={y}>
										{y}
									</option>
								))}
							</select>
						</div>
						<div className="calendar-header-right">
							<div
								className="cal-view-switch"
								role="tablist"
								aria-label="Calendar view"
							>
								{['day', 'week', 'month'].map((m) => (
									<button
										key={m}
										role="tab"
										aria-selected={viewMode === m}
										className={`cal-view-btn${viewMode === m ? ' active' : ''}`}
										onClick={() => switchMode(m)}
									>
										{m[0].toUpperCase() + m.slice(1)}
									</button>
								))}
							</div>
							<div className="calendar-nav calendar-nav-joined">
								<button
									className="calendar-nav-btn"
									onClick={() =>
										viewMode === 'month' ? stepMonth(-1) : stepGrid(-1)
									}
									title={
										viewMode === 'month' ? 'Previous month (←)' : 'Previous (←)'
									}
								>
									<ChevronLeft size={16} />
								</button>
								<button className="calendar-today-btn" onClick={goToday}>
									Today
								</button>
								<button
									className="calendar-nav-btn"
									onClick={() =>
										viewMode === 'month' ? stepMonth(1) : stepGrid(1)
									}
									title={viewMode === 'month' ? 'Next month (→)' : 'Next (→)'}
								>
									<ChevronRight size={16} />
								</button>
							</div>
						</div>
					</div>
					{viewMode === 'month' && (
						<div className="cal-weekday-row">
							{DAY_NAMES.map((d, i) => (
								<div
									key={d}
									className={`calendar-day-header${i === 0 || i === 6 ? ' weekend-head' : ''}`}
								>
									{d}
								</div>
							))}
						</div>
					)}
					{viewMode === 'month' ? (
						<div className="cal-stream" ref={scrollerRef} onScroll={onStreamScroll}>
							<div className="cal-month-title" ref={titleRef} aria-hidden="true">
								<span
									key={`${titleMonth.y}-${titleMonth.mo}`}
									className="cal-month-title-text"
								>
									{new Date(titleMonth.y, titleMonth.mo, 1).toLocaleDateString(
										'en-US',
										{ month: 'long', year: 'numeric' },
									)}
								</span>
							</div>
							<div data-sentinel="top" className="cal-sentinel" aria-hidden="true" />
							{weeks.map((w) => {
								const start = weekStart(w);
								const days = Array.from({ length: 7 }, (_, i) => {
									const d = new Date(
										start.getFullYear(),
										start.getMonth(),
										start.getDate() + i,
									);
									return d;
								});
								return (
									<div key={w}>
										<div
											className="cal-week"
											ref={(el) => {
												if (el) weekRefs.current.set(w, el);
												else weekRefs.current.delete(w);
											}}
										>
											{days.map((d) => {
												const k = dayKey(d);
												const isToday = k === todayKey;
												const isSelected = dayKey(selected) === k;
												const isOther =
													d.getMonth() !== titleMonth.mo ||
													d.getFullYear() !== titleMonth.y;
												const isWeekend =
													d.getDay() === 0 || d.getDay() === 6;
												const items = byDay.get(k) || [];
												return (
													<div
														key={k}
														className={`calendar-day${isToday ? ' today' : ''}${
															isSelected ? ' selected' : ''
														}${isOther ? ' other-month' : ''}${
															isWeekend ? ' weekend' : ''
														}`}
														onClick={() => selectDay(d)}
													>
														<div className="calendar-day-num">
															{d.getDate()}
														</div>
														{items.slice(0, 3).map((ent) => {
															const catEnt = categories.find(
																(c) => c.id === ent.category_id,
															);
															const hue = entityHue(ent, catEnt);
															return (
																<div
																	key={ent.id}
																	className={`calendar-day-event${
																		ent.completed
																			? ' completed'
																			: ''
																	}`}
																	{...(hue === null || hue === undefined
																		? {}
																		: {
																				style: {
																					background: `hsl(${Math.round(hue)} var(--ev-s) var(--ev-l))`,
																				},
																			})}
																	onClick={(e) => {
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
																	{catEnt && (
																		<span
																			className="cal-event-dot"
																			style={{
																				background:
																					entityDotColor(
																						ent,
																						catEnt,
																					),
																			}}
																		/>
																	)}
																	{ent.title}
																</div>
															);
														})}
														{items.length > 3 && (
															<div className="calendar-day-more">
																+{items.length - 3} more
															</div>
														)}
													</div>
												);
											})}
										</div>
									</div>
								);
							})}
							<div
								data-sentinel="bottom"
								className="cal-sentinel"
								aria-hidden="true"
							/>
						</div>
					) : (
						<CalendarTimeGrid
							days={gridDays}
							byDay={byDay}
							categories={categories}
							openEntity={openEntity}
							selected={selected}
							onSelectDay={selectDay}
							todayKey={todayKey}
							title={masthead}
							hideHeadDates={viewMode === 'day'}
						/>
					)}
					{viewMode !== 'day' && (
						<div className="calendar-footer">
							<span className="calendar-selected-label">{selectedLabel}</span>
						</div>
					)}
				</div>
			)}
		</div>
	);
}
