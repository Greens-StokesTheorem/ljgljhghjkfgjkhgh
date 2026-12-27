import { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useTabs } from '../contexts/TabContext.jsx';
import { complete, resolveLine, matchEntity, findCommand, collectTags } from '../cmd.js';
import { Command as CmdIcon } from 'lucide-react';

const PAGES = [
	{ id: 'dashboard', label: 'Dashboard', route: '/' },
	{ id: 'notes', label: 'Notes', route: '/notes' },
	{ id: 'board', label: 'Tasks', route: '/board' },
	{ id: 'calendar', label: 'Calendar', route: '/calendar' },
	{ id: 'agenda', label: 'Agenda', route: '/agenda' },
	{ id: 'preview', label: 'Previews', route: '/preview' },
];

const HISTORY_KEY = 'ss-ex-history';

function entityExcerpt(entity) {
	if (typeof entity?.excerpt === 'string' && entity.excerpt) {
		return entity.excerpt.replace(/\s+/g, ' ').trim().slice(0, 150);
	}
	try {
		const doc =
			typeof entity?.content === 'string' ? JSON.parse(entity.content) : entity?.content;
		let text = '';
		const walk = (n) => {
			if (!n) return;
			if (n.type === 'text' && n.text) text += `${n.text} `;
			(n.content || []).forEach(walk);
		};
		(doc?.content || []).forEach(walk);
		return text.replace(/\s+/g, ' ').trim().slice(0, 150);
	} catch {
		return '';
	}
}

function entityTags(entity) {
	try {
		const t = JSON.parse(entity?.tags || '[]');
		return Array.isArray(t) ? t : [];
	} catch {
		return [];
	}
}

// CommandPalette has two modes sharing ONE element:
//  - jump mode: existing fuzzy navigation (default)
//  - cmd mode:  when the input starts with ':' — Neovim-style ex commands
//    (':notes', ':q', ':w', ':e <title>', ':new note Foo', …). `initialPrefix`
//    lets App open it already in command mode via Alt+;
export default function CommandPalette({ open, onClose, initialPrefix = '', cmdCtx = null }) {
	const { openEntity, openPage } = useTabs();
	const navigate = useNavigate();
	const [q, setQ] = useState('');
	const [entities, setEntities] = useState([]);
	const [views, setViews] = useState([]);
	const [index, setIndex] = useState(0);
	const inputRef = useRef(null);
	const indexRef = useRef(0);
	const itemRefs = useRef([]);
	const historyRef = useRef(
		(() => {
			try {
				return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
			} catch {
				return [];
			}
		})(),
	);
	const historyIdxRef = useRef(-1);

	// Reset the input SYNCHRONOUSLY on the render where the palette opens —
	// the effect-based reset could otherwise lose to typing that lands in the
	// same tick (input showing "new note..." without the leading ':').
	const wasOpenRef = useRef(false);
	if (open && !wasOpenRef.current) {
		wasOpenRef.current = true;
		setQ(initialPrefix || '');
		historyIdxRef.current = -1;
	}
	if (!open) wasOpenRef.current = false;

	const cmdMode = q.trimStart().startsWith(':');
	const line = cmdMode && q.includes(':') ? q.slice(q.indexOf(':') + 1) : '';

	useEffect(() => {
		if (!open) return;
		setIndex(0);
		indexRef.current = 0;
		requestAnimationFrame(() => inputRef.current && inputRef.current.focus());
		api.getPickerEntities()
			.then(setEntities)
			.catch(() => setEntities([]));
		api.getViews()
			.then(setViews)
			.catch(() => setViews([]));
	}, [open, initialPrefix]);

	const term = q.trim().toLowerCase();
	// Entity lists can hold tens of thousands of rows — parse tags and
	// lowercase titles once per fetched list instead of on every keystroke.
	const allTags = useMemo(() => collectTags(entities), [entities]);
	const foldersFirst = useMemo(() => {
		const folders = [];
		const rest = [];
		for (const e of entities) {
			if (e.type === 'folder') folders.push(e);
			else rest.push(e);
		}
		return [...folders, ...rest];
	}, [entities]);
	const loweredTitles = useMemo(
		() => entities.map((e) => ({ e, t: (e.title || '').toLowerCase() })),
		[entities],
	);
	const resultList = cmdMode
		? complete(line, { entities, views })
		: (() => {
				if (!term) return [...PAGES, ...foldersFirst].slice(0, 12);
				const pageHits = PAGES.filter((p) => p.label.toLowerCase().includes(term));
				const tagTerm = term.startsWith('#') ? term.slice(1) : term;
				const tagHits = allTags
					.filter(([name]) => name.toLowerCase().includes(tagTerm))
					.sort(([a], [b]) => {
						const aExact = a.toLowerCase() === tagTerm;
						const bExact = b.toLowerCase() === tagTerm;
						return Number(bExact) - Number(aExact) || a.localeCompare(b);
					})
					.map(([name, count]) => ({ type: 'tag', name, count }));
				const entityHits = loweredTitles
					.filter(({ e, t }) => !term.startsWith('#') && e.title && t.includes(term))
					.map(({ e }) => e)
					.sort((a, b) => {
						if (a.type === 'folder' && b.type !== 'folder') return -1;
						if (a.type !== 'folder' && b.type === 'folder') return 1;
						return 0;
					})
					.slice(0, 10);
				return [...pageHits, ...entityHits, ...tagHits].slice(0, 12);
			})();

	// Live preview for the highlighted command-mode candidate.
	const preview = (() => {
		if (!cmdMode) return null;
		const selected = resultList[index];
		if (!selected) return null;
		if ((selected.type === 'entity' || selected.type === 'searchhit') && selected.entity) {
			return { kind: 'entity', entity: selected.entity };
		}
		if (selected.type === 'view') {
			return { kind: 'view', name: selected.name };
		}
		if (selected.type === 'tag') {
			const tagged = entities.filter((e) => entityTags(e).includes(selected.name));
			return { kind: 'tag', name: selected.name, count: tagged.length, tagged };
		}
		return null;
	})();

	function toast(msg, type) {
		if (cmdCtx?.toast) cmdCtx.toast(msg, type);
	}

	function pushHistory(entry) {
		if (!entry || !entry.trim()) return;
		const list = historyRef.current.filter((h) => h !== entry).slice(0, 29);
		list.unshift(entry);
		historyRef.current = list;
		try {
			localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
		} catch {}
	}

	function runCommand(cmd, args, lineForHistory) {
		try {
			// Blend the palette's freshly-fetched entity/view lists into the
			// context so :open / :e and :view can resolve by name.
			cmd.run({ ...cmdCtx, entities, views }, args || '');
		} catch (err) {
			toast(`Command failed: ${err.message}`, 'error');
		}
		pushHistory(lineForHistory || '');
		onClose();
	}

	// Execute the current cmd-mode selection.
	async function cmdEnter(lineStr) {
		const theLine = lineStr !== undefined ? lineStr : line;
		const res = resolveLine(theLine);
		if (!res.cmd) {
			if (!res.name) {
				onClose();
				return;
			}
			toast(`E492: Not an editor command “${res.name}”`, 'error');
			return;
		}
		// Bare arg-requiring command → complete the name, stay open for args.
		if (res.cmd.args !== 'none' && !res.args.trim()) {
			setQ(`:${res.cmd.name} `);
			setIndex(0);
			indexRef.current = 0;
			return;
		}
		// Entity commands: if the opened palette's fetch hasn't landed yet,
		// refetch once so :e right after Alt+; still resolves titles.
		if (res.cmd.args === 'entity' && !matchEntity(res.args, entities)) {
			try {
				const fresh = await api.getPickerEntities();
				setEntities(fresh);
				const e = matchEntity(res.args, fresh);
				if (e) {
					openEntity(e.id, e.title, e.type || 'note', e.status, true);
					pushHistory(theLine);
					onClose();
					return;
				}
			} catch {}
		}
		runCommand(res.cmd, res.args, theLine);
	}

	function cmdPick(candidate) {
		if (candidate.type === 'entity' || candidate.type === 'searchhit') {
			const e = candidate.entity;
			openEntity(e.id, e.title, e.type || 'note', e.status, true);
			pushHistory(`${resolveLine(line).name || 'open'} ${e.title}`);
			onClose();
			return;
		}
		if (candidate.type === 'tag') {
			const tagCmd = findCommand('tag');
			if (tagCmd) runCommand(tagCmd, candidate.name, `${line} ${candidate.name}`.trim());
			return;
		}
		if (candidate.type === 'date') {
			const daily = resolveLine(line).cmd;
			if (daily) runCommand(daily, candidate.value, `${line} ${candidate.value}`.trim());
			return;
		}
		if (candidate.type === 'view') {
			const viewCmd = findCommand('view');
			if (viewCmd) runCommand(viewCmd, candidate.name, `${line} ${candidate.name}`.trim());
			return;
		}
		if (candidate.type === 'kind' || candidate.type === 'choice') {
			const base = resolveLine(line);
			const value = candidate.kind || candidate.value;
			setQ(base.cmd ? `:${base.cmd.name} ${value} ` : `:new ${value} `);
			setIndex(0);
			indexRef.current = 0;
			return;
		}
		// command candidate
		if (candidate.args === 'none') {
			runCommand(candidate, '', resolveLine(line).name || candidate.name);
		} else {
			setQ(`:${candidate.name} `);
			setIndex(0);
			indexRef.current = 0;
		}
	}

	function pick(item) {
		onClose();
		if (item.route) {
			openPage(item.id, item.label);
			navigate(item.route);
		} else if (item.id) {
			if (item.type === 'folder') {
				try {
					localStorage.setItem('ss-notes-folder', JSON.stringify(item.id));
				} catch {}
				window.dispatchEvent(new CustomEvent('ss-folder-open', { detail: item.id }));
				openPage('notes', 'Notes');
				navigate(`/notes?folder=${item.id}`);
				return;
			}
			openEntity(item.id, item.title, item.type || 'note', item.status, true);
		} else if (item.type === 'tag') {
			openPage('notes', 'Notes');
			navigate('/notes');
			setTimeout(
				() =>
					window.dispatchEvent(
						new CustomEvent('ss-filter-tag', { detail: { tag: item.name } }),
					),
				150,
			);
		}
	}

	function scrollActiveIntoView() {
		const el = itemRefs.current[indexRef.current];
		if (el && el.scrollIntoView) {
			el.scrollIntoView({ block: 'nearest' });
		}
	}

	useEffect(() => {
		if (!open) return;
		function handleKey(e) {
			if (e.key === 'Escape') {
				e.preventDefault();
				onClose();
				return;
			}
			// Read the live input — the listener capture `line` from the last
			// render, which can lag a keystroke when typing fast.
			const raw = inputRef.current?.value ?? '';
			const curMode = raw.trimStart().startsWith(':');
			const curLine = curMode && raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : '';
			const len = resultList.length;
			// cmd mode: Up/Down recall command history when no candidates.
			if (curMode && len === 0 && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
				e.preventDefault();
				const hist = historyRef.current;
				if (hist.length === 0) return;
				if (e.key === 'ArrowUp') {
					historyIdxRef.current = Math.min(historyIdxRef.current + 1, hist.length - 1);
				} else {
					historyIdxRef.current = Math.max(historyIdxRef.current - 1, -1);
				}
				if (historyIdxRef.current === -1) {
					setQ(':');
				} else {
					setQ(`:${hist[historyIdxRef.current]}`);
				}
				setIndex(0);
				indexRef.current = 0;
				return;
			}
			if (len === 0) {
				if (curMode && e.key === 'Enter') {
					e.preventDefault();
					cmdEnter(curLine);
					return;
				}
				return;
			}
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				indexRef.current = (indexRef.current + 1) % len;
				setIndex(indexRef.current);
				scrollActiveIntoView();
			} else if (e.key === 'ArrowUp') {
				e.preventDefault();
				indexRef.current = (indexRef.current - 1 + len) % len;
				setIndex(indexRef.current);
				scrollActiveIntoView();
			} else if (e.key === 'Enter') {
				e.preventDefault();
				if (curMode) {
					cmdEnter(curLine);
				} else {
					pick(resultList[indexRef.current]);
				}
			} else if ((e.key === 'Tab' || e.key === 'Shift') && curMode && len > 0) {
				// Tab completes the highlighted candidate (Shift ignored; cycles)
				e.preventDefault();
				const cand = resultList[indexRef.current];
				const base = resolveLine(curLine);
				if (cand.type === 'kind' || cand.type === 'choice') {
					const value = cand.kind || cand.value;
					setQ(base.cmd ? `:${base.cmd.name} ${value} ` : `:new ${value} `);
					setIndex(0);
					indexRef.current = 0;
				} else if (cand.type === 'date') {
					setQ(base.cmd ? `:${base.cmd.name} ${cand.value} ` : ':');
					setIndex(0);
					indexRef.current = 0;
				} else if (cand.type === 'view') {
					setQ(base.cmd ? `:${base.cmd.name} ${cand.name} ` : `:view ${cand.name} `);
					setIndex(0);
					indexRef.current = 0;
				} else if (cand.type === 'tag') {
					setQ(`:tag ${cand.name} `);
					setIndex(0);
					indexRef.current = 0;
				} else if (cand.type === 'searchhit') {
					setQ(`:search ${cand.title} `);
					setIndex(0);
					indexRef.current = 0;
				} else if (cand.type === 'cmd') {
					setQ(`:${cand.name} `);
					setIndex(0);
					indexRef.current = 0;
				} else {
					// entity candidate — complete the title
					setQ(`:${curLine.split(/\s+/)[0]} ${cand.title} `);
					setIndex(0);
					indexRef.current = 0;
				}
			}
		}
		window.addEventListener('keydown', handleKey);
		return () => window.removeEventListener('keydown', handleKey);
	}, [open, resultList, onClose]);

	if (!open) return null;

	return (
		<div className="command-palette-overlay" onMouseDown={onClose}>
			<div className="command-palette" onMouseDown={(e) => e.stopPropagation()}>
				<div className="command-palette-field">
					{cmdMode && <span className="command-palette-prompt">:</span>}
					<input
						ref={inputRef}
						className={`command-palette-input${cmdMode ? ' cmd-mode' : ''}`}
						placeholder={
							cmdMode
								? 'command — try :help'
								: 'Jump to a page, note, folder, task or event… (prefix : for commands)'
						}
						value={q}
						onChange={(e) => {
							setQ(e.target.value);
							setIndex(0);
							indexRef.current = 0;
						}}
						onMouseDown={(e) => e.stopPropagation()}
					/>
				</div>
				<div className="command-palette-body">
					<div className="command-palette-list">
						{resultList.length === 0 ? (
							<div className="command-palette-empty">
								{cmdMode && q.trim() ? 'Enter to run, or no matches' : 'No matches'}
							</div>
						) : (
							resultList.map((item, i) => (
								<button
									key={
										(item.type === 'entity' &&
											item.entity &&
											`e-${item.entity.id}`) ||
										(item.type === 'cmd' && `c-${item.name}`) ||
										`k-${item.kind || item.value || item.id || i}`
									}
									ref={(el) => {
										itemRefs.current[i] = el;
									}}
									className={`command-palette-item${i === index ? ' active' : ''}${
										item.type === 'cmd' ? ' cmd-item' : ''
									}`}
									onMouseEnter={() => {
										indexRef.current = i;
										setIndex(i);
									}}
									onMouseDown={(e) => e.preventDefault()}
									onClick={() => (cmdMode ? cmdPick(item) : pick(item))}
								>
									{item.type === 'cmd' ? (
										<>
											<span className="command-palette-kind cmd-kind">
												<CmdIcon size={11} /> :{item.name}
												{item.aliases && item.aliases.length > 0
													? ` (${item.aliases.join(',')})`
													: ''}
											</span>
											<span className="command-palette-title cmd-desc">
												{item.desc}
											</span>
										</>
									) : item.route ? (
										<span className="command-palette-kind">
											Page · {item.label}
										</span>
									) : item.type === 'kind' ? (
										<>
											<span className="command-palette-kind cmd-kind">
												{item.kind}
											</span>
											<span className="command-palette-title cmd-desc">
												new {item.kind}
											</span>
										</>
									) : item.type === 'date' ? (
										<>
											<span className="command-palette-kind cmd-kind">
												{item.value}
											</span>
											<span className="command-palette-title cmd-desc">
												daily note for {item.value}
											</span>
										</>
									) : item.type === 'view' ? (
										<>
											<span className="command-palette-kind cmd-kind">
												view
											</span>
											<span className="command-palette-title">
												{item.name}
											</span>
										</>
									) : item.type === 'choice' ? (
										<>
											<span className="command-palette-kind cmd-kind">
												{item.value}
											</span>
											<span className="command-palette-title cmd-desc">
												{line.split(/\s+/)[0]} → {item.value}
											</span>
										</>
									) : item.type === 'tag' ? (
										<>
											<span className="command-palette-kind cmd-kind">
												Tag
											</span>
											<span className="command-palette-title">
												#{item.name}
											</span>
											<span className="command-palette-count">
												{item.count}
											</span>
										</>
									) : (
										// Jump-mode entities (note/task/folder…) and cmd-mode
										// entity candidates both render as badge + title.
										<>
											<span
												className={`entity-type-badge-mini ${
													item.entity?.type || item.type || 'note'
												}`}
											>
												{item.entity?.type || item.type || 'note'}
											</span>
											<span className="command-palette-title">
												{item.title}
											</span>
										</>
									)}
								</button>
							))
						)}
					</div>
					{preview && (
						<div className="command-palette-preview">
							{preview.kind === 'entity' ? (
								<>
									<div className="cp-preview-title">
										<span className="cp-preview-icon">
											{preview.entity.icon || ''}
										</span>
										{preview.entity.title}
									</div>
									<div className="cp-preview-badges">
										<span
											className={`entity-type-badge-mini ${
												preview.entity.type || 'note'
											}`}
										>
											{preview.entity.type || 'note'}
										</span>
										{entityTags(preview.entity)
											.slice(0, 4)
											.map((t) => (
												<span key={t} className="cp-preview-tag">
													#{t}
												</span>
											))}
									</div>
									<div className="cp-preview-excerpt">
										{entityExcerpt(preview.entity) || 'Empty note'}
									</div>
									<div className="cp-preview-hint">Enter opens</div>
								</>
							) : preview.kind === 'tag' ? (
								<>
									<div className="cp-preview-title"># {preview.name}</div>
									<div className="cp-preview-badges">
										<span className="cp-preview-tag">#{preview.name}</span>
										<span className="cp-preview-count">
											{preview.count} note{preview.count === 1 ? '' : 's'}
										</span>
									</div>
									<div className="cp-preview-excerpt">
										{preview.tagged.slice(0, 6).map((e) => (
											<div key={e.id} className="cp-preview-note">
												{e.title}
											</div>
										))}
									</div>
									<div className="cp-preview-hint">Enter filters Notes</div>
								</>
							) : (
								<>
									<div className="cp-preview-title">🕶 {preview.name}</div>
									<div className="cp-preview-excerpt">
										Saved smart view — applies its filters, sort, and mode.
									</div>
									<div className="cp-preview-hint">Enter applies</div>
								</>
							)}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
