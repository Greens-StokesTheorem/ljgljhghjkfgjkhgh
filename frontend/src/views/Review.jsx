import { useState, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import { api } from '../api.js';

import { onEntityChanged, classifyEntityChange } from '../events.js';
import useEntityChange from '../hooks/useEntityChange.js';
import { useTabs } from '../contexts/TabContext.jsx';

const MODE_KEY = 'ss-flash-mode';

// One flashcards section with two modes: Review (grade the due queue) and
// Browse (see every card grouped by note, no grading).
export default function ReviewView() {
	const [params] = useSearchParams();
	const [mode, setMode] = useState(() => {
		if (params.get('mode') === 'browse') return 'browse';
		try {
			return localStorage.getItem(MODE_KEY) === 'browse' ? 'browse' : 'review';
		} catch {
			return 'review';
		}
	});
	const [cards, setCards] = useState([]);
	const [idx, setIdx] = useState(0);
	const [showBack, setShowBack] = useState(false);
	const [stats, setStats] = useState({ due: 0, total: 0, reviewsToday: 0 });
	const [filterTag, setFilterTag] = useState('');
	const [showAll, setShowAll] = useState(false);
	const [query, setQuery] = useState('');
	const changeVersionRef = useRef(0);
	const { openEntity } = useTabs();

	// :cards lands here with ?mode=browse even when the tab is already open
	useEffect(() => {
		if (params.get('mode') === 'browse') setMode('browse');
	}, [params]);

	useEffect(() => {
		try {
			localStorage.setItem(MODE_KEY, mode);
		} catch {}
	}, [mode]);

	function load() {
		const p = {};
		if (filterTag) p.tag = filterTag;
		if (mode === 'browse' || showAll) p.all = 1;
		const version = changeVersionRef.current;
		Promise.all([api.getDueCards(p), api.getCardStats()])
			.then(([next, st]) => {
				if (changeVersionRef.current !== version) {
					load();
					return;
				}
				setCards(next);
				setIdx(0);
				setShowBack(false);
				setStats(st);
			})
			.catch(() => {});
	}

	useEffect(load, [filterTag, showAll, mode]);
	// Review only depends on card data, entity tags (tag filter), titles
	// (browse grouping) and props (Exam ordering). Scoped metadata edits that
	// don't touch those are ignored; plain/unknown events refresh as before.
	// Content autosaves refresh only when the synced card set actually changed.
	// Card-set changes (a content save that synced flashcards) refresh Review
	// immediately even while its tab is hidden — the saved cards are the view's
	// entire data. useEntityChange would queue the contentOnly event until the
	// tab activates, so handle cardsChanged via the raw listener and consume it
	// in the hook's apply handler (no duplicate load).
	const loadRef = useRef(load);
	loadRef.current = load;
	useEffect(
		() =>
			onEntityChanged((e) => {
				const detail = e?.detail;
				if (
					classifyEntityChange(detail) === 'contentOnly' &&
					detail.cardsChanged
				) {
					loadRef.current();
				}
			}),
		[],
	);
	useEntityChange(
		(detail, kind) => {
			if (kind === 'contentOnly') return true;
			if (kind === 'patch') {
				const p = detail.patch;
				if ('title' in p || 'tags' in p || 'props' in p) return false;
			}
			return true;
		},
		load,
		changeVersionRef,
	);

	const card = cards[idx];

	async function grade(g) {
		if (!card) return;
		await api.reviewCard(card.id, g);
		const next = cards.filter((_, i) => i !== idx);
		setCards(next);
		setShowBack(false);
		if (idx >= next.length && next.length > 0) setIdx(next.length - 1);
		// refresh stats
		api.getCardStats()
			.then(setStats)
			.catch(() => {});
	}

	const today = new Date().toISOString().slice(0, 10);

	const groups = useMemo(() => {
		const q = query.trim().toLowerCase();
		const list = q
			? cards.filter(
					(c) =>
						(c.front || '').toLowerCase().includes(q) ||
						(c.back || '').toLowerCase().includes(q) ||
						(c.entity_title || '').toLowerCase().includes(q),
				)
			: cards;
		const map = new Map();
		for (const c of list) {
			const key = c.entity_id;
			if (!map.has(key))
				map.set(key, { title: c.entity_title, id: c.entity_id, items: [] });
			map.get(key).items.push(c);
		}
		return [...map.values()].sort((a, b) =>
			(a.title || '').localeCompare(b.title || ''),
		);
	}, [cards, query]);

	function dueLabel(due) {
		if (!due) return '';
		if (due < today) return 'overdue';
		if (due === today) return 'due today';
		return `due ${due.slice(5, 10)}`;
	}

	function renderBrowse() {
		if (cards.length === 0) {
			return (
				<>
					<div className="review-stats">
						<span>{stats.total} total</span> · <span>{stats.due} due</span>
					</div>
					<div className="empty-state">
						<div className="empty-state-icon">✓</div>
						<div className="empty-state-text">
							{stats.total === 0
								? 'No cards yet. Create cards with /card in any note.'
								: 'No cards match this filter.'}
						</div>
					</div>
				</>
			);
		}
		return (
			<>
				<div className="review-stats">
					<span>{stats.total} total</span> · <span>{stats.due} due</span>
				</div>
				<div className="countdown-picker-search cards-search">
					<Search size={13} />
					<input
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Search fronts, backs, notes…"
						aria-label="Search cards"
					/>
				</div>
				{groups.length === 0 ? (
					<div className="empty-state">
						<div className="empty-state-text">No cards match “{query.trim()}”.</div>
					</div>
				) : (
					<div className="cards-groups">
						{groups.map((g) => (
							<section key={g.id} className="cards-group">
								<button
									className="cards-group-title"
									onClick={() => openEntity(g.id, g.title, 'note', null, false)}
									title={`Open ${g.title}`}
								>
									{g.title || 'Untitled'}
									<span className="agenda-day-count">{g.items.length}</span>
								</button>
								<div className="cards-grid">
									{g.items.map((c) => {
										const overdue = c.due && c.due < today;
										return (
											<div key={c.id} className="cards-card">
												<div className="cards-front">{c.front}</div>
												<div className="cards-back">{c.back}</div>
												{c.due && (
													<div
														className={`cards-due${overdue ? ' overdue' : ''}`}
													>
														{dueLabel(c.due)}
													</div>
												)}
											</div>
										);
									})}
								</div>
							</section>
						))}
					</div>
				)}
			</>
		);
	}

	function renderReviewEmpty() {
		return (
			<>
				<div className="review-stats">
					<span>{stats.due} due</span> · <span>{stats.total} total</span> ·{' '}
					<span>{stats.reviewsToday} today</span>
				</div>
				<div className="empty-state">
					<div className="empty-state-icon">✓</div>
					<div className="empty-state-text">
						{stats.total === 0
							? 'No cards yet. Create cards with /card in any note.'
							: showAll
								? 'No cards match this filter.'
								: 'All caught up! Nothing due — switch to All or Browse to see every card.'}
					</div>
				</div>
				{filterTag && (
					<button className="btn" onClick={() => setFilterTag('')}>
						Clear filter
					</button>
				)}
			</>
		);
	}

	function renderReviewQueue() {
		return (
			<>
				<div className="review-progress">
					{idx + 1} / {cards.length} · due {stats.due}
				</div>
			</>
		);
	}

	return (
		<div className="review-page">
			<div className="review-header">
				<h1 className="page-title">Flashcards</h1>
				<div className="review-mode-toggle">
					<button
						className={`btn${mode === 'review' ? ' btn-primary' : ''}`}
						onClick={() => setMode('review')}
						title="Grade the queue"
					>
						Review
					</button>
					<button
						className={`btn${mode === 'browse' ? ' btn-primary' : ''}`}
						onClick={() => setMode('browse')}
						title="See every card, no grading"
					>
						Browse
					</button>
				</div>
				{mode === 'review' && (
					<div className="review-mode-toggle">
						<button
							className={`btn${!showAll ? ' btn-primary' : ''}`}
							onClick={() => setShowAll(false)}
							title="Only cards due for review"
						>
							Due
						</button>
						<button
							className={`btn${showAll ? ' btn-primary' : ''}`}
							onClick={() => setShowAll(true)}
							title="All cards, including ones not due yet"
						>
							All
						</button>
					</div>
				)}
				<a
					className="btn"
					href="/api/cards/export"
					download
					title="Download all cards as TSV for Anki import"
				>
					Export to Anki
				</a>
				{mode === 'review' && cards.length > 0 && renderReviewQueue()}
			</div>
			{mode === 'browse' ? (
				renderBrowse()
			) : cards.length === 0 ? (
				renderReviewEmpty()
			) : (
				<>
					<div className="review-stats">
						<span>{stats.due} due</span> · <span>{stats.total} total</span> ·{' '}
						<span>{stats.reviewsToday} today</span>
					</div>
					<div className="review-card" onClick={() => setShowBack(!showBack)}>
						<div
							className="review-source"
							onClick={(e) => {
								e.stopPropagation();
								openEntity(card.entity_id, card.entity_title, 'note', null, false);
							}}
						>
							{card.entity_title}
						</div>
						<div className="review-front">{card.front}</div>
						{showBack ? (
							<div className="review-back">{card.back}</div>
						) : (
							<div className="review-hint">Click to reveal</div>
						)}
					</div>
					{showBack && (
						<div className="review-actions">
							<button className="btn btn-danger" onClick={() => grade(0)}>
								Again
							</button>
							<button className="btn" onClick={() => grade(1)}>
								Hard
							</button>
							<button className="btn" onClick={() => grade(2)}>
								Good
							</button>
							<button className="btn btn-primary" onClick={() => grade(3)}>
								Easy
							</button>
						</div>
					)}
				</>
			)}
		</div>
	);
}
