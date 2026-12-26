import { useState, useRef, useEffect } from 'react';
import { Sparkles } from 'lucide-react';
import { api } from '../api.js';
import { useTabs } from '../contexts/TabContext.jsx';
import '../ai.css';

export default function Ask() {
	const { openEntity } = useTabs();
	const [question, setQuestion] = useState('');
	const [turns, setTurns] = useState([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState('');
	const [configured, setConfigured] = useState(true);
	const endRef = useRef(null);

	useEffect(() => {
		endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
	}, [turns, loading]);

	const setupNeeded = !configured || /configured/i.test(error);

	async function submit(e) {
		e.preventDefault();
		const q = question.trim();
		if (!q || loading) return;
		setLoading(true);
		setError('');
		try {
			const r = await api.askWorkspace(q);
			setTurns((prev) => [
				...prev,
				{ question: q, answer: r?.answer || '', sources: r?.sources || [] },
			]);
			setQuestion('');
		} catch (err) {
			const msg = err.message || 'Something went wrong';
			setError(msg);
			if (/configured/i.test(msg)) setConfigured(false);
		}
		setLoading(false);
	}

	return (
		<div className="ask-page">
			<div className="ask-header">
				<h1 className="page-title">Ask your workspace</h1>
				<p className="ask-sub">
					Ask a question and the answer is drawn only from your own notes, with sources
					cited.
				</p>
			</div>

			{setupNeeded && (
				<div className="ask-setup">
					<Sparkles size={16} />
					<div>
						<strong>AI isn’t set up yet.</strong> Add an OpenAI-compatible API key in
						Settings → AI, then ask again.
					</div>
				</div>
			)}

			<form className="ask-form" onSubmit={submit}>
				<input
					className="ask-input"
					type="text"
					placeholder="What did I decide about…?"
					value={question}
					onChange={(e) => setQuestion(e.target.value)}
					disabled={loading}
					autoFocus
				/>
				<button
					className="btn btn-primary ask-submit"
					type="submit"
					disabled={loading || !question.trim()}
				>
					{loading ? 'Thinking…' : 'Ask'}
				</button>
			</form>

			{turns.length === 0 && !loading && (
				<div className="ask-empty">
					<Sparkles size={22} />
					<span>Answers will appear here. Try “What are my open questions?”</span>
				</div>
			)}

			<div className="ask-turns">
				{turns.map((turn, i) => (
					<div className="ask-turn" key={i}>
						<div className="ask-turn-q">{turn.question}</div>
						<div className="ask-answer">{turn.answer}</div>
						{turn.sources?.length > 0 && (
							<div className="ask-answer-sources">
								<span className="ask-sources-label">Sources</span>
								{turn.sources.map((s, si) => (
									<button
										className="ask-source-chip"
										key={s.id}
										title={`Open ${s.title}`}
										onClick={(e) =>
											openEntity(
												s.id,
												s.title,
												s.type || 'note',
												null,
												e.shiftKey,
											)
										}
									>
										<span className="ask-source-num">{si + 1}</span>
										{s.title}
									</button>
								))}
							</div>
						)}
					</div>
				))}
				{loading && (
					<div className="ask-turn ask-turn-pending">
						<div className="ask-turn-q">{question}</div>
						<div className="ask-answer ask-answer-loading">Searching your notes…</div>
					</div>
				)}
			</div>
			<div ref={endRef} />
		</div>
	);
}
