import { useState } from 'react';
import { Sparkles, Plus, Check, X, RefreshCw } from 'lucide-react';
import { api } from '../api.js';
import { useToast } from '../toast.jsx';
import { dispatchEntityChanged } from '../events.js';
import '../ai.css';

// Daily Prep: one AI pass over yesterday's note, today's dues, open tasks,
// due flashcards, and upcoming exams. Read-only until the user taps
// "Add to timeline", which writes a single plan entry via ensureDaily().
export default function DailyPrep({ date, entityId, ensureDaily }) {
	const toast = useToast();
	const [prep, setPrep] = useState(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState('');
	const [adding, setAdding] = useState(false);
	const [added, setAdded] = useState(false);
	const [open, setOpen] = useState(false);

	async function fetchPrep() {
		setLoading(true);
		setError('');
		try {
			const r = await api.getDailyPrep(date);
			if (!r?.prep) throw new Error('Empty prep response');
			setPrep(r.prep);
			setAdded(false);
			setOpen(true);
		} catch (err) {
			setError(err.message || 'Could not prepare your day');
		}
		setLoading(false);
	}

	async function addToTimeline() {
		const text = prep?.suggestion?.text?.trim();
		if (!text || adding || added) return;
		setAdding(true);
		try {
			let targetId = entityId;
			if (!targetId && ensureDaily) {
				const created = await ensureDaily();
				targetId = created?.id || null;
			}
			if (!targetId) throw new Error('Could not create the daily note');
			const t = prep.suggestion.t || '';
			await api.addTimelineEntry(targetId, {
				text,
				t,
				kind: t ? 'timed' : 'ordered',
			});
			dispatchEntityChanged({
				entityId: targetId,
				source: 'daily-prep',
				timelineOnly: true,
			});
			setAdded(true);
			toast('Added to your plan', 'success');
		} catch (err) {
			toast(`Could not add: ${err.message}`, 'error');
		}
		setAdding(false);
	}

	const configError = /config/i.test(error);

	if (!open && !loading && !error) {
		return (
			<button className="prep-trigger" onClick={fetchPrep} title="Prep my day">
				<Sparkles size={13} /> Prep my day
			</button>
		);
	}

	return (
		<div className="prep-card">
			<div className="prep-head">
				<span className="prep-title">
					<Sparkles size={13} /> Daily prep · {date}
				</span>
				<button
					className="prep-close"
					onClick={() => {
						setOpen(false);
						setPrep(null);
						setError('');
					}}
					title="Dismiss"
					aria-label="Dismiss daily prep"
				>
					<X size={13} />
				</button>
			</div>

			{loading && (
				<div className="prep-loading" aria-busy="true">
					<div className="ai-flash-skeleton">
						<div className="ai-flash-skeleton-line" />
						<div className="ai-flash-skeleton-line short" />
					</div>
					<p className="ai-flash-hint">Reading yesterday, today, and your reviews…</p>
				</div>
			)}

			{!loading && error && (
				<div className="prep-error">
					<p>{error}</p>
					{configError && (
						<p className="ai-flash-hint">
							Add an API key in Settings → AI to enable Daily Prep.
						</p>
					)}
					<button className="btn" onClick={fetchPrep}>
						<RefreshCw size={13} /> Retry
					</button>
				</div>
			)}

			{!loading && !error && prep && (
				<>
					{prep.recap && (
						<div className="prep-section">
							<span className="prep-label">Yesterday</span>
							<p>{prep.recap}</p>
						</div>
					)}
					{prep.review && (
						<div className="prep-section">
							<span className="prep-label">Review</span>
							<p>{prep.review}</p>
						</div>
					)}
					{prep.schedule && (
						<div className="prep-section">
							<span className="prep-label">Today</span>
							<p>{prep.schedule}</p>
						</div>
					)}
					{prep.suggestion?.text ? (
						<div className="prep-suggestion">
							<div className="prep-suggestion-text">
								{prep.suggestion.t && (
									<span className="prep-suggestion-time">
										{prep.suggestion.t}
									</span>
								)}
								<span>{prep.suggestion.text}</span>
							</div>
							<button
								className="prep-add-btn"
								onClick={addToTimeline}
								disabled={adding || added}
								title="Add to timeline"
							>
								{added ? <Check size={13} /> : <Plus size={13} />}
								{added ? 'Added' : adding ? 'Adding…' : 'Add to timeline'}
							</button>
						</div>
					) : (
						<div className="prep-footer">
							<button className="btn" onClick={fetchPrep}>
								<RefreshCw size={13} /> Regenerate
							</button>
						</div>
					)}
				</>
			)}
		</div>
	);
}
