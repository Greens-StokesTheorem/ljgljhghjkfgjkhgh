// Yearly US holidays shown as DASHBOARD COUNTDOWNS (not calendar events).
//
// These two are pure date math — fixed July 4th and Thanksgiving (4th
// Thursday of November) — so they roll forward on their own every year and
// never clutter the calendar as entity rows.
//
// The rollover rule, in one line: the countdown points at the occurrence ON
// the day itself (so Jul 4 reads "Today"), and switches to NEXT year's the
// very next day. No cron, no writes, no midnight job — the date is derived
// from `new Date()` every time the dashboard renders.

function iso(y, m, d) {
	return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function todayISO(d = new Date()) {
	return iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

// Nth weekday of a month (n=1..4, month 1-12, weekday 0=Sun..6=Sat)
function nthWeekday(year, month, weekday, n) {
	const first = new Date(year, month - 1, 1);
	const delta = (weekday - first.getDay() + 7) % 7;
	return iso(year, month, 1 + delta + (n - 1) * 7);
}

function thanksgiving(year) {
	return nthWeekday(year, 11, 4, 4); // 4th Thursday of November
}

// The next occurrence of an annually-fixed month/day, on or after `today`.
// `thisYear` is returned when today IS the date; the day after, the following
// year's is returned instead.
function nextAnniversary(today, thisYear, nextYear) {
	return thisYear >= today ? thisYear : nextYear;
}

// The two always-on countdown cards. `theme` drives the card artwork
// (usa / thanks) in Workspace.jsx; `key` labels the prop chip.
export function yearlyCountdowns(today = todayISO()) {
	const year = Number(today.slice(0, 4));
	return [
		{
			key: 'Holiday',
			title: 'Independence Day',
			date: nextAnniversary(today, iso(year, 7, 4), iso(year + 1, 7, 4)),
			theme: 'usa',
		},
		{
			key: 'Holiday',
			title: 'Thanksgiving',
			date: nextAnniversary(today, thanksgiving(year), thanksgiving(year + 1)),
			theme: 'thanks',
		},
	];
}
