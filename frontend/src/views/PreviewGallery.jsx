import { useState, useEffect, useRef, useCallback } from 'react';

const FALLBACK_THEMES = [
	{
		id: 'minimalist-modern',
		label: '01 · Minimalist Modern',
		folder: false,
		file: '/previews/minimalist-modern.html',
	},
	{ id: 'newsprint', label: '02 · Newsprint', folder: false, file: '/previews/newsprint.html' },
	{ id: 'swiss', label: '03 · Swiss', folder: false, file: '/previews/swiss.html' },
];
const VIEWS = ['index', 'dashboard', 'notes', 'board', 'calendar', 'detail'];
const VIEW_LABELS = {
	index: 'All — Long page',
	dashboard: 'Dashboard',
	notes: 'Notes',
	board: 'Board',
	calendar: 'Calendar',
	detail: 'Detail',
};

function fileFor(theme, view) {
	if (!theme) return '';
	if (theme.folder) {
		const v = VIEWS.includes(view) ? view : 'index';
		return `${theme.dir}/${v}.html`;
	}
	return theme.file;
}

function getInitialTheme(themes) {
	const q = new URLSearchParams(window.location.search).get('t');
	if (q && themes.find((x) => x.id === q)) return q;
	const ls = localStorage.getItem('preview-theme');
	if (ls && themes.find((x) => x.id === ls)) return ls;
	return themes[0]?.id || FALLBACK_THEMES[0].id;
}
function getInitialView() {
	const q = new URLSearchParams(window.location.search).get('v');
	if (q && VIEWS.includes(q)) return q;
	const ls = localStorage.getItem('preview-view');
	if (ls && VIEWS.includes(ls)) return ls;
	return 'index';
}

export default function PreviewGallery() {
	const [themes, setThemes] = useState(FALLBACK_THEMES);
	const [active, setActive] = useState(() => getInitialTheme(FALLBACK_THEMES));
	const [view, setView] = useState(getInitialView);
	const iframeRef = useRef(null);

	useEffect(() => {
		fetch('/previews/manifest.json')
			.then((r) => r.json())
			.then((data) => {
				if (Array.isArray(data) && data.length) {
					setThemes(data);
					const q = new URLSearchParams(window.location.search).get('t');
					const ls = localStorage.getItem('preview-theme');
					const hasQ = q && data.find((x) => x.id === q);
					const hasLs = ls && data.find((x) => x.id === ls);
					if (!hasQ && !hasLs) setActive(data[0].id);
					else if (hasQ) setActive(q);
					else if (hasLs) setActive(ls);
				}
			})
			.catch(() => {});
	}, []);

	const theme = themes.find((x) => x.id === active) || themes[0];
	const file = fileFor(theme, view);

	useEffect(() => {
		localStorage.setItem('preview-theme', active);
		localStorage.setItem('preview-view', view);
		const url = new URL(window.location.href);
		url.searchParams.set('t', active);
		url.searchParams.set('v', view);
		window.history.replaceState(null, '', url);
	}, [active, view]);

	useEffect(() => {
		function onPop() {
			const q = new URLSearchParams(window.location.search).get('t');
			const v = new URLSearchParams(window.location.search).get('v');
			if (q && themes.find((x) => x.id === q)) setActive(q);
			if (v && VIEWS.includes(v)) setView(v);
		}
		window.addEventListener('popstate', onPop);
		return () => window.removeEventListener('popstate', onPop);
	}, [themes]);

	const step = useCallback(
		(dir) => {
			setActive((prev) => {
				const idx = themes.findIndex((x) => x.id === prev);
				const next = (idx + dir + themes.length) % themes.length;
				return themes[next].id;
			});
		},
		[themes],
	);

	const handleKey = useCallback(
		(e) => {
			const tag = e.target && e.target.tagName;
			if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
			if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && e.key === 'ArrowLeft') {
				e.preventDefault();
				step(-1);
			}
			if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && e.key === 'ArrowRight') {
				e.preventDefault();
				step(1);
			}
			if (!e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
				const idx = parseInt(e.key, 10) - 1;
				if (idx < themes.length) setActive(themes[idx].id);
			}
		},
		[step, themes],
	);

	useEffect(() => {
		window.addEventListener('keydown', handleKey);
		return () => window.removeEventListener('keydown', handleKey);
	}, [handleKey]);

	const attachIframeKeys = useCallback(() => {
		try {
			const iframe = iframeRef.current;
			if (!iframe) return;
			const win = iframe.contentWindow;
			if (win) win.addEventListener('keydown', handleKey);
		} catch {}
	}, [handleKey]);

	return (
		<div
			style={{
				display: 'flex',
				flexDirection: 'column',
				height: 'calc(100vh - 96px)',
				margin: '-2rem -2.5rem',
				minHeight: 0,
			}}
		>
			<div
				style={{
					height: 56,
					display: 'flex',
					alignItems: 'center',
					gap: '0.5rem',
					padding: '0 0.75rem',
					background: 'var(--card)',
					borderBottom: '1px solid var(--border)',
					flexShrink: 0,
					flexWrap: 'wrap',
				}}
			>
				<div
					style={{
						fontFamily: 'var(--font-display)',
						fontSize: '1rem',
						whiteSpace: 'nowrap',
					}}
				>
					Theme <span style={{ color: 'var(--accent)' }}>Previews</span>
				</div>
				<select
					value={active}
					onChange={(e) => setActive(e.target.value)}
					aria-label="Theme"
					style={{
						padding: '0.4rem 0.6rem',
						border: '1px solid var(--border)',
						borderRadius: 8,
						background: 'var(--card)',
						fontSize: '0.8125rem',
						fontWeight: 500,
						minWidth: 160,
					}}
				>
					{themes.map((t) => (
						<option key={t.id} value={t.id}>
							{t.label}
						</option>
					))}
				</select>
				<select
					value={view}
					onChange={(e) => setView(e.target.value)}
					aria-label="View"
					style={{
						padding: '0.4rem 0.6rem',
						border: '1px solid var(--border)',
						borderRadius: 8,
						background: 'var(--card)',
						fontSize: '0.8125rem',
						fontWeight: 500,
						minWidth: 130,
					}}
				>
					{VIEWS.map((v) => (
						<option key={v} value={v}>
							{VIEW_LABELS[v]}
						</option>
					))}
				</select>
				<button
					onClick={() => step(-1)}
					title="Previous theme (Shift+←)"
					style={{
						width: '2rem',
						height: '2rem',
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'center',
						border: '1px solid var(--border)',
						borderRadius: 8,
						background: 'var(--card)',
						cursor: 'pointer',
					}}
				>
					←
				</button>
				<button
					onClick={() => step(1)}
					title="Next theme (Shift+→)"
					style={{
						width: '2rem',
						height: '2rem',
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'center',
						border: '1px solid var(--border)',
						borderRadius: 8,
						background: 'var(--card)',
						cursor: 'pointer',
					}}
				>
					→
				</button>
				<div style={{ flex: 1 }} />
				<div
					style={{
						fontSize: '0.6875rem',
						color: 'var(--muted-fg)',
						display: 'flex',
						gap: '0.5rem',
						alignItems: 'center',
					}}
				>
					<span>
						<kbd
							style={{
								fontFamily: 'var(--font-mono)',
								fontSize: '0.625rem',
								background: 'var(--muted)',
								padding: '0.15rem 0.35rem',
								borderRadius: 4,
								border: '1px solid var(--border)',
							}}
						>
							Shift
						</kbd>{' '}
						+{' '}
						<kbd
							style={{
								fontFamily: 'var(--font-mono)',
								fontSize: '0.625rem',
								background: 'var(--muted)',
								padding: '0.15rem 0.35rem',
								borderRadius: 4,
								border: '1px solid var(--border)',
							}}
						>
							←/→
						</kbd>
					</span>
					<span>
						<kbd
							style={{
								fontFamily: 'var(--font-mono)',
								fontSize: '0.625rem',
								background: 'var(--muted)',
								padding: '0.15rem 0.35rem',
								borderRadius: 4,
								border: '1px solid var(--border)',
							}}
						>
							1-9
						</kbd>
					</span>
				</div>
				<a
					href={file}
					target="_blank"
					rel="noopener"
					style={{
						fontSize: '0.75rem',
						color: 'var(--accent)',
						fontWeight: 500,
						textDecoration: 'none',
						whiteSpace: 'nowrap',
					}}
				>
					Open standalone ↗
				</a>
			</div>
			<iframe
				ref={iframeRef}
				key={`${active}-${view}`}
				src={file}
				title={`Preview ${theme?.label} ${view}`}
				onLoad={attachIframeKeys}
				style={{ flex: 1, border: 0, width: '100%', background: '#fff', minHeight: 0 }}
			/>
			<div
				style={{
					padding: '0.5rem 1rem',
					fontSize: '0.6875rem',
					color: 'var(--muted-fg)',
					borderTop: '1px solid var(--border)',
					background: 'var(--card)',
				}}
			>
				Static dummy — vanilla HTML/CSS, split <code>tokens.css</code> +{' '}
				<code>layout.css</code> + <code>components.css</code> per theme in{' '}
				<code>public/previews/&lt;theme&gt;/</code>. Add a folder + update{' '}
				<code>manifest.json</code> to add a theme — no app rebuild needed.
			</div>
		</div>
	);
}
