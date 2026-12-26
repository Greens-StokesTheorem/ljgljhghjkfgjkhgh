import { useState, useEffect, useCallback } from 'react';
import { X, RefreshCw, Plus, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { useToast } from '../toast.jsx';
import { dispatchEntityChanged } from '../events.js';
import '../ai.css';

export default function AiFlashcards({ entityId, entityTitle, onClose, onAppend }) {
	const toast = useToast();
	const [cards, setCards] = useState([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState('');
	const [saving, setSaving] = useState(false);

	const generate = useCallback(() => {
		setLoading(true);
		setError('');
		api.generateFlashcards(entityId)
			.then((r) =>
				setCards(
					(r?.cards || []).map((c) => ({
						front: String(c.front || ''),
						back: String(c.back || ''),
					})),
				),
			)
			.catch((err) => setError(err.message || 'Could not generate flashcards'))
			.finally(() => setLoading(false));
	}, [entityId]);

	useEffect(generate, [generate]);

	function updateCard(index, key, value) {
		setCards((prev) => prev.map((c, i) => (i === index ? { ...c, [key]: value } : c)));
	}

	function removeCard(index) {
		setCards((prev) => prev.filter((_, i) => i !== index));
	}

	function addCard() {
		setCards((prev) => [...prev, { front: '', back: '' }]);
	}

	async function addToReview() {
		const clean = cards
			.map((c) => ({
				front: c.front.trim(),
				back: c.back.trim(),
			}))
			.filter((c) => c.front && c.back);
		if (clean.length === 0) {
			toast('Add at least one complete card first', 'error');
			return;
		}
		setSaving(true);
		try {
			if (onAppend) {
				// Append as flashcard blocks to the note itself: the doc is the
				// single source of truth, so the cards survive later note edits
				// (a DB-only write would be wiped by the next doc save) and a
				// skippable duplicate is reported instead of silently saved.
				const added = await onAppend(clean);
				if (added > 0) {
					dispatchEntityChanged();
					toast(
						`Added ${added} card${added === 1 ? '' : 's'} to ${entityTitle || 'the note'} — they are in review now`,
						'success',
					);
					onClose();
				} else {
					toast('Those cards are already in this note', 'error');
				}
			} else {
				await api.syncCards(entityId, clean);
				dispatchEntityChanged();
				toast(
					`Added ${clean.length} card${clean.length === 1 ? '' : 's'} to review`,
					'success',
				);
				onClose();
			}
		} catch (err) {
			toast(`Could not save cards: ${err.message}`, 'error');
		}
		setSaving(false);
	}

	const configError = /config|api key|key/i.test(error);
	const usable = cards.filter((c) => c.front.trim() && c.back.trim()).length;

	return (
		<div className="overlay" onClick={onClose}>
			<div className="overlay-modal ai-flash-modal" onClick={(e) => e.stopPropagation()}>
				<div className="overlay-header">
					<h2>AI flashcards</h2>
					<button className="overlay-close-btn" onClick={onClose}>
						<X size={16} />
					</button>
				</div>
				<div className="overlay-body ai-flash-body">
					{entityTitle && (
						<p className="ai-flash-sub">
							Generated from <strong>{entityTitle}</strong>
						</p>
					)}

					{loading ? (
						<div className="ai-flash-loading" aria-busy="true">
							{[0, 1, 2].map((i) => (
								<div className="ai-flash-skeleton" key={i}>
									<div className="ai-flash-skeleton-line" />
									<div className="ai-flash-skeleton-line short" />
								</div>
							))}
							<p className="ai-flash-hint">Asking the model for cards…</p>
						</div>
					) : error ? (
						<div className="ai-flash-error">
							<p>{error}</p>
							{configError && (
								<p className="ai-flash-hint">
									Add an API key in Settings → AI to enable generation.
								</p>
							)}
							<button className="btn" onClick={generate}>
								<RefreshCw size={13} /> Retry
							</button>
						</div>
					) : (
						<>
							{cards.length === 0 ? (
								<div className="ai-flash-empty">
									No cards came back for this note. You can add some by hand.
								</div>
							) : (
								<div className="ai-flash-list">
									{cards.map((card, i) => (
										<div className="ai-flash-card" key={i}>
											<div className="ai-flash-card-index">{i + 1}</div>
											<div className="ai-flash-fields">
												<textarea
													className="ai-flash-input"
													placeholder="Front (question)"
													value={card.front}
													rows={2}
													onChange={(e) =>
														updateCard(i, 'front', e.target.value)
													}
												/>
												<textarea
													className="ai-flash-input"
													placeholder="Back (answer)"
													value={card.back}
													rows={2}
													onChange={(e) =>
														updateCard(i, 'back', e.target.value)
													}
												/>
											</div>
											<button
												className="ai-flash-remove"
												title="Remove card"
												onClick={() => removeCard(i)}
											>
												<Trash2 size={14} />
											</button>
										</div>
									))}
								</div>
							)}
							<button className="ai-flash-add" onClick={addCard}>
								<Plus size={14} /> Blank card
							</button>
							<p className="ai-flash-hint">
								Cards are appended to the note when you press “Add” below —
								closing this window first discards them.
							</p>
						</>
					)}
				</div>
				{!loading && !error && (
					<div className="ai-flash-footer">
						<button className="btn" onClick={onClose}>
							Cancel
						</button>
						<button
							className="btn btn-primary"
							onClick={addToReview}
							disabled={saving || usable === 0}
						>
							{saving ? 'Saving…' : `Add ${usable} to review`}
						</button>
					</div>
				)}
			</div>
		</div>
	);
}
