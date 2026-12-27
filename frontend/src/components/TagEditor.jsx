import { useState, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { api } from '../api.js';
import { parseTags } from '../tags.js';

export default function TagEditor({ tags = [], onChange }) {
	const [input, setInput] = useState('');
	const [all, setAll] = useState([]);
	const [open, setOpen] = useState(false);
	const ref = useRef(null);

	useEffect(() => {
		api.getPickerEntities()
			.then((list) => {
				const set = new Set();
				list.forEach((e) => parseTags(e.tags).forEach((t) => set.add(t)));
				setAll([...set]);
			})
			.catch(() => {});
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
