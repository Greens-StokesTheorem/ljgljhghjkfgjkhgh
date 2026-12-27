import { useState, useMemo } from 'react';
import { X, FileText, CheckSquare, Calendar, Search } from 'lucide-react';
import { api } from '../api.js';
import { dispatchEntityUpdate } from '../events.js';

function typeIcon(type) {
	if (type === 'task') return <CheckSquare size={13} />;
	if (type === 'event') return <Calendar size={13} />;
	return <FileText size={13} />;
}

function dateSources(entity) {
	const out = [];
	if (entity.due_date) out.push({ key: 'Due date', date: entity.due_date.slice(0, 10) });
	for (const [key, value] of Object.entries(entity.props || {})) {
		const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
		if (m) out.push({ key, date: m[1] });
	}
	return out;
}

function todayISO() {
	const n = new Date();
	return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(
		n.getDate(),
	).padStart(2, '0')}`;
}

// Add-countdown picker: choose an entity to count down to, pick (or add) the
// date, and save it as a date-valued custom property — which is what the
// Countdowns section derives from.
export default function CountdownPicker({ entities, onClose }) {
	const [query, setQuery] = useState('');
	const [selectedId, setSelectedId] = useState(null);
	const [label, setLabel] = useState('Countdown');
	const [date, setDate] = useState(todayISO());
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState('');

	const results = useMemo(() => {
		const q = query.trim().toLowerCase();
		const list = entities.filter((e) => !/^\d{4}-\d{2}-\d{2}$/.test(e.title || ''));
		if (!q) return list.slice(0, 8);
		return list
			.filter((e) => (e.title || '').toLowerCase().includes(q))
			.slice(0, 8);
	}, [entities, query]);

	const selected = entities.find((e) => e.id === selectedId) || null;
	const sources = selected ? dateSources(selected) : [];

	function pick(entity) {
		setSelectedId(entity.id);
		setError('');
		const srcs = dateSources(entity);
		if (srcs.length > 0) {
			setLabel(srcs[0].key === 'Due date' ? 'Countdown' : srcs[0].key);
			setDate(srcs[0].date);
		} else {
			setLabel('Countdown');
			setDate(todayISO());
		}
	}

	async function save() {
		if (!selected) {
			setError('Choose an event first.');
			return;
		}
		const name = label.trim();
		if (!name) {
			setError('Give the countdown a name.');
			return;
		}
		if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
			setError('Pick a valid date.');
			return;
		}
		setSaving(true);
		try {
			const full = await api.getEntity(selected.id);
			const props = { ...(full.props || {}), [name]: date };
			const updated = await api.updateEntity(selected.id, { props });
			// Re-adding unhides: saving the same countdown clears its dismissal.
			try {
				const hid = JSON.parse(
					localStorage.getItem('ss-hidden-countdowns') || '[]',
				);
				localStorage.setItem(
					'ss-hidden-countdowns',
					JSON.stringify(hid.filter((k) => k !== `${selected.id}:${name}`)),
				);
			} catch {}
			dispatchEntityUpdate({
				entity: { ...full, ...(updated || {}), props, id: selected.id },
				entityId: selected.id,
				patch: { props },
				entityType: full.type || 'note',
				source: 'countdown-picker',
			});
			onClose();
		} catch (err) {
			setError(err.message || 'Could not save.');
		}
		setSaving(false);
	}

	return (
		<div className="overlay" onClick={onClose}>
			<div className="overlay-modal" onClick={(e) => e.stopPropagation()}>
				<div className="overlay-header">
					<h2>Add countdown</h2>
					<button className="overlay-close-btn" onClick={onClose} aria-label="Close">
						<X size={15} />
					</button>
				</div>
				<div className="overlay-body">
					<label className="countdown-picker-label">Count down to</label>
					<div className="countdown-picker-search">
						<Search size={13} />
						<input
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							placeholder="Search notes, tasks, events…"
							autoFocus
						/>
					</div>
					<div className="countdown-picker-results">
						{results.length === 0 && (
							<div className="countdown-picker-empty">No matches.</div>
						)}
						{results.map((e) => (
							<button
								key={e.id}
								className={`countdown-picker-row${e.id === selectedId ? ' selected' : ''}`}
								onClick={() => pick(e)}
							>
								<span className="countdown-picker-icon">{typeIcon(e.type)}</span>
								<span className="countdown-picker-title">{e.title || 'Untitled'}</span>
								<span className="countdown-picker-meta">
									{dateSources(e).length > 0
										? dateSources(e)[0].date
										: 'no date yet'}
								</span>
							</button>
						))}
					</div>
					{selected && (
						<>
							{sources.length > 0 && (
								<>
									<label className="countdown-picker-label">Use an existing date</label>
									<div className="countdown-picker-chips">
										{sources.map((s) => (
											<button
												key={s.key}
												className={`countdown-picker-chip${
													label === (s.key === 'Due date' ? 'Countdown' : s.key) &&
													date === s.date
														? ' selected'
														: ''
												}`}
												onClick={() => {
													setLabel(s.key === 'Due date' ? 'Countdown' : s.key);
													setDate(s.date);
												}}
											>
												{s.key} · {s.date}
											</button>
										))}
									</div>
								</>
							)}
							<div className="countdown-picker-form">
								<div className="countdown-picker-field">
									<label className="countdown-picker-label">Name</label>
									<input
										value={label}
										onChange={(e) => setLabel(e.target.value)}
										placeholder="Countdown"
									/>
								</div>
								<div className="countdown-picker-field">
									<label className="countdown-picker-label">Date</label>
									<input
										type="date"
										value={date}
										onChange={(e) => setDate(e.target.value)}
									/>
								</div>
							</div>
						</>
					)}
					{error && <div className="countdown-picker-error">{error}</div>}
					<div className="countdown-picker-actions">
						<button className="btn btn-ghost" onClick={onClose}>
							Cancel
						</button>
						<button
							className="btn btn-primary"
							onClick={save}
							disabled={saving || !selected}
						>
							{saving ? 'Saving…' : 'Add countdown'}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
