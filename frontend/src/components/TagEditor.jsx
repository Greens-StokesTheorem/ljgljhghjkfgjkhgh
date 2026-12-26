import { useState, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { api } from '../api.js';

// Tag names rarely change, so one tiny GET /api/tags is shared across editor
// mounts. Any entity change (save/delete/restore) drops it for a fresh read.
let cachedTags = null;
let inflightTags = null;
let tagsEpoch = 0;

function clearTagsCache() {
	tagsEpoch++;
	cachedTags = null;
	inflightTags = null;
}

if (typeof window !== 'undefined') {
	window.addEventListener('entity-changed', clearTagsCache);
}

function loadTags() {
	if (cachedTags) return Promise.resolve(cachedTags);
	if (inflightTags) return inflightTags;
	const epoch = tagsEpoch;
	const req = api
		.getTags()
		.then((list) => {
			const next = Array.isArray(list) ? list : [];
			if (epoch === tagsEpoch) cachedTags = next;
			return next;
		})
		.finally(() => {
			if (epoch === tagsEpoch) inflightTags = null;
		});
	inflightTags = req;
	return req;
}

export default function TagEditor({ tags = [], onChange }) {
	const [input, setInput] = useState('');
	const [all, setAll] = useState([]);
	const [open, setOpen] = useState(false);
	const ref = useRef(null);

	useEffect(() => {
		let alive = true;
		loadTags()
			.then((list) => {
				if (alive) setAll(list);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, []);

	useEffect(() => {
		function handleClick(e) {
			if (ref.current && !ref.current.contains(e.target)) setOpen(false);
		}
		document.addEventListener('mousedown', handleClick);
		return () => document.removeEventListener('mousedown', handleClick);
	}, []);

	function addTag(tag) {
		const t = String(tag).trim().replace(/^#/, '');
		if (!t) return;
		if (!tags.includes(t)) onChange([...tags, t]);
		setInput('');
		setOpen(false);
	}

	const suggestions = input
		? all
				.filter((t) => !tags.includes(t) && t.toLowerCase().includes(input.toLowerCase()))
				.slice(0, 6)
		: all.filter((t) => !tags.includes(t)).slice(0, 6);

	return (
		<div className="tag-editor" ref={ref}>
			<span className="tag-editor-label">Tags</span>
			{tags.map((tag) => (
				<span key={tag} className="tag-chip">
					{tag}
					<button
						className="tag-chip-remove"
						onClick={() => onChange(tags.filter((t) => t !== tag))}
						title={`Remove #${tag}`}
					>
						<X size={12} strokeWidth={1.75} />
					</button>
				</span>
			))}
			<div className="tag-input-wrap">
				<input
					className="tag-input"
					placeholder="+ tag"
					value={input}
					onChange={(e) => {
						setInput(e.target.value);
						setOpen(true);
					}}
					onFocus={() => setOpen(true)}
					onKeyDown={(e) => {
						if (e.key === 'Enter' || e.key === ',') {
							e.preventDefault();
							addTag(input);
						}
						if (e.key === 'Backspace' && !input && tags.length) {
							onChange(tags.slice(0, -1));
						}
					}}
				/>
				{open && suggestions.length > 0 && (
					<div className="tag-suggest">
						{suggestions.map((s) => (
							<button
								key={s}
								className="tag-suggest-item"
								onMouseDown={(e) => {
									e.preventDefault();
									addTag(s);
								}}
							>
								{s}
							</button>
						))}
					</div>
				)}
			</div>
		</div>
	);
}
