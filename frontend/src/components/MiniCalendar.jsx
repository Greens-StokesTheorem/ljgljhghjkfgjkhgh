import { useState, useEffect, useCallback } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../api.js';
import { onCalendarJump, dispatchCalendarJump } from '../events.js';
import useEntityRefresh from '../hooks/useEntityRefresh.js';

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

// Apple-style mini month for the sidebar (shown instead of Categories on the
// calendar page): arrows flip months, dots mark days with due items, clicking
// a day jumps the main week stream to that week (and selects the day).
export default function MiniCalendar() {
	const now = new Date();
	const [view, setView] = useState({ y: now.getFullYear(), mo: now.getMonth() });
	const [dueDays, setDueDays] = useState(new Set());
	const [sel, setSel] = useState(toISO(now));

	const loadDots = useCallback(() => {
		api.getEntities()
			.then((all) => {
				const s = new Set();
				for (const e of all) {
					if (e.deleted_at) continue;
					const k = dueDayKey(e.due_date);
					if (k) s.add(k);
				}
				setDueDays(s);
			})
			.catch(() => {});
	}, []);

	useEffect(loadDots, [loadDots]);
	// Due-day dots don't depend on note body content — skip content-only saves.
	useEntityRefresh(loadDots, { ignoreContentOnly: true });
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
