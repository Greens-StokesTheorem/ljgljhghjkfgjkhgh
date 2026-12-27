import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../api.js';
import { onCalendarJump, dispatchCalendarJump } from '../events.js';
import useEntityChange from '../hooks/useEntityChange.js';

function toISO(d) {
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
		d.getDate(),
	).padStart(2, '0')}`;
}

function parseISO(s) {
	const [y, m, d] = s.split('-').map(Number);
	return new Date(y, m - 1, d);
}

// Day key for due-dot purposes — same local-date rule as the timeline uses.
function dueDayKey(due) {
	if (!due) return null;
	if (due.includes('T')) return toISO(new Date(due));
	return due.slice(0, 10);
}

const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

// Apply a scoped metadata patch to the dueMap without refetching. Only events
// that can change a due day matter (patch.due_date, or an unseen entity row
// that carries a due date).
function fireDuePatch(setDueMap, detail) {
	const { entityId, patch, entity } = detail;
	if (patch.due_date === undefined && !entity) return;
	setDueMap((prev) => {
		const has = Object.prototype.hasOwnProperty.call(prev, entityId);
		if (patch.due_date === undefined && has) return prev;
		const due = patch.due_date !== undefined ? patch.due_date : (entity?.due_date ?? null);
		const day = dueDayKey(due);
		const oldDay = has ? prev[entityId] : null;
		if (day === oldDay) return prev;
		const next = { ...prev };
		if (day) next[entityId] = day;
		else delete next[entityId];
		return next;
	});
}

// Apple-style mini month for the sidebar (shown instead of Categories on the
// calendar page): arrows flip months, dots mark days with due items, clicking
// a day jumps the main week stream to that week (and selects the day).
export default function MiniCalendar() {
	const now = new Date();
	const [view, setView] = useState({ y: now.getFullYear(), mo: now.getMonth() });
	// entityId → due day key; the dot Set derives from it so a scoped due-date
	// patch can move/remove just that entity's dot without refetching.
	const [dueMap, setDueMap] = useState({});
	const [sel, setSel] = useState(toISO(now));
	const dueDays = useMemo(() => new Set(Object.values(dueMap)), [dueMap]);

	const changeVersionRef = useRef(0);
	const loadDots = useCallback(() => {
		const version = changeVersionRef.current;
		// Lightweight picker list — dots only need id + due_date.
		api.getPickerEntities()
			.then((all) => {
				if (changeVersionRef.current !== version) {
					loadDots();
					return;
				}
				const next = {};
				for (const e of all) {
					if (e.deleted_at) continue;
					const k = dueDayKey(e.due_date);
					if (k) next[e.id] = k;
				}
				setDueMap(next);
			})
			.catch(() => {});
	}, []);

	useEffect(loadDots, [loadDots]);
	useEntityChange(
		(detail, kind) => {
			if (kind === 'patch') fireDuePatch(setDueMap, detail);
			// timelineOnly / contentOnly / links / reorder / columns never move a due dot.
			return true;
		},
		loadDots,
		changeVersionRef,
	);
	useEffect(
		() =>
			onCalendarJump((ev) => {
				const iso = ev?.detail?.date;
				if (!iso) return;
				setSel(iso);
				const d = parseISO(iso);
				setView({ y: d.getFullYear(), mo: d.getMonth() });
			}),
		[],
	);

	const first = new Date(view.y, view.mo, 1);
	const dim = new Date(view.y, view.mo + 1, 0).getDate();
	const cells = [];
	for (let i = 0; i < first.getDay(); i++) {
		cells.push(new Date(view.y, view.mo, 1 - first.getDay() + i));
	}
	for (let d = 1; d <= dim; d++) cells.push(new Date(view.y, view.mo, d));
	while (cells.length % 7 !== 0) {
		const last = cells[cells.length - 1];
		cells.push(new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1));
	}

	const todayISO = toISO(new Date());

	function step(dir) {
		const n = new Date(view.y, view.mo + dir, 1);
		setView({ y: n.getFullYear(), mo: n.getMonth() });
	}

	return (
		<div className="sidebar-section mini-cal">
			<div className="mini-cal-head">
				<button
					className="mini-cal-arrow"
					onClick={() => step(-1)}
					aria-label="Previous month"
				>
					<ChevronLeft size={13} />
				</button>
				<span className="mini-cal-title">
					{first.toLocaleDateString('en-US', {
						month: 'long',
						year: 'numeric',
					})}
				</span>
				<button className="mini-cal-arrow" onClick={() => step(1)} aria-label="Next month">
					<ChevronRight size={13} />
				</button>
			</div>
			<div className="mini-cal-grid">
				{DOW.map((d, i) => (
					<span key={i} className="mini-cal-dow">
						{d}
					</span>
				))}
				{cells.map((d) => {
					const iso = toISO(d);
					const inMonth = d.getMonth() === view.mo;
					return (
						<button
							key={iso}
							data-date={iso}
							className={`mini-cal-day${inMonth ? '' : ' out'}${
								iso === todayISO ? ' today' : ''
							}${iso === sel ? ' sel' : ''}`}
							onClick={() => dispatchCalendarJump(iso)}
						>
							{d.getDate()}
							{dueDays.has(iso) && <span className="mini-cal-dot" />}
						</button>
					);
				})}
			</div>
		</div>
	);
}
