import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useId } from 'react';
import { api } from '../api.js';
import { useTabs } from '../contexts/TabContext.jsx';
import { layoutGraph, GRAPH_W, GRAPH_H } from './graphLayout.js';

// Small graphs lay out inline (a few ms) and skip the worker round-trip.
const SYNC_LAYOUT_LIMIT = 300;
// Up to this size the graph keeps the original SVG DOM exactly: one <line> per
// edge plus <g>/<circle>/<text> per node. Above it the whole graph paints on
// one focusable <canvas>: at 3k nodes SVG needs 40k+ DOM nodes and hundreds of
// ms to commit, while a batched canvas draw is a few ms.
const SVG_NODE_LIMIT = 400;

function readTheme(canvas) {
	const cs = getComputedStyle(canvas);
	// Forced-colors (Windows High Contrast): canvas pixels don't inherit CSS
	// forced colors, so resolve system colors through a temporary probe and
	// draw with the user's palette instead of the app's theme hues.
	if (
		typeof window.matchMedia === 'function' &&
		window.matchMedia('(forced-colors: active)').matches
	) {
		const probe = document.createElement('span');
		probe.style.cssText =
			'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;';
		(canvas.parentNode || document.body).appendChild(probe);
		const sys = (keyword, fallback) => {
			probe.style.color = keyword;
			const c = getComputedStyle(probe).color;
			return c && c !== 'rgba(0, 0, 0, 0)' ? c : fallback;
		};
		const theme = {
			border: sys('GrayText', '#8a9a96'),
			borderStrong: sys('CanvasText', '#1a2e2a'),
			card: sys('Canvas', '#ffffff'),
			fg: sys('CanvasText', '#1a2e2a'),
			mutedFg: sys('GrayText', '#8a9a96'),
			accent: sys('Highlight', '#0d9488'),
			fontFamily: cs.fontFamily || 'system-ui, sans-serif',
		};
		probe.remove();
		return theme;
	}
	const v = (name, fallback) => (cs.getPropertyValue(name) || '').trim() || fallback;
	return {
		border: v('--border', '#e8e0d3'),
		borderStrong: v('--border-strong', '#ddd5c7'),
		card: v('--card', '#ffffff'),
		fg: v('--fg', '#1a2e2a'),
		mutedFg: v('--muted-fg', '#8a9a96'),
		accent: v('--accent', '#0d9488'),
		fontFamily: cs.fontFamily || 'system-ui, sans-serif',
	};
}

const TAU = Math.PI * 2;

// Canvas renderer for large graphs. Draws the same thing as the SVG branch —
// edges (one batched stroke), node circles (batched by fill), truncated title
// labels, orphan coloring and selected styling — with hit-tested clicks.
// Because the nodes are no longer DOM elements, the canvas itself is focusable
// and keyboard-operable (arrows cycle nodes, Enter/Space opens, Escape clears)
// and a polite live region + the DOM detail panel expose the selection to
// assistive tech without adding thousands of hidden nodes.
function GraphCanvas({ model, positions, selected, onSelect, onOpen }) {
	const canvasRef = useRef(null);
	const drawRef = useRef(null);
	const drawnSizeRef = useRef('');
	const helpId = useId();

	const draw = useCallback(() => {
		const canvas = canvasRef.current;
		if (!canvas || !positions) return;
		const rect = canvas.getBoundingClientRect();
		const cssW = Math.max(1, Math.round(rect.width));
		const cssH = Math.max(1, Math.round(rect.height));
		const dpr = Math.min(window.devicePixelRatio || 1, 2);
		const bw = Math.round(cssW * dpr);
		const bh = Math.round(cssH * dpr);
		if (canvas.width !== bw || canvas.height !== bh) {
			canvas.width = bw;
			canvas.height = bh;
		}
		drawnSizeRef.current = `${cssW}x${cssH}@${dpr}`;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, cssW, cssH);
		// Same letterboxing as preserveAspectRatio="xMidYMid meet" on the SVG.
		const scale = Math.min(cssW / GRAPH_W, cssH / GRAPH_H);
		const ox = (cssW - GRAPH_W * scale) / 2;
		const oy = (cssH - GRAPH_H * scale) / 2;
		ctx.translate(ox, oy);
		ctx.scale(scale, scale);

		const colors = readTheme(canvas);
		const { x, y } = positions;
		const n = model.n;

		// Edges in one path, one stroke.
		if (model.edgeCount > 0) {
			ctx.beginPath();
			for (let e = 0; e < model.edgeCount; e++) {
				const a = model.edgeSrc[e];
				const b = model.edgeDst[e];
				ctx.moveTo(x[a], y[a]);
				ctx.lineTo(x[b], y[b]);
			}
			ctx.strokeStyle = colors.border;
			ctx.lineWidth = 1.2;
			ctx.globalAlpha = 0.6;
			ctx.stroke();
			ctx.globalAlpha = 1;
		}

		let sel = -1;
		if (selected != null) {
			const idx = model.index.get(selected);
			if (idx !== undefined) sel = idx;
		}

		// Node circles: batch by fill (card / orphan muted), then one stroke pass.
		const r = 12;
		const addCircle = (i) => {
			ctx.moveTo(x[i] + r, y[i]);
			ctx.arc(x[i], y[i], r, 0, TAU);
		};
		ctx.beginPath();
		for (let i = 0; i < n; i++) if (i !== sel && !model.orphan[i]) addCircle(i);
		ctx.fillStyle = colors.card;
		ctx.fill();
		ctx.beginPath();
		for (let i = 0; i < n; i++) if (i !== sel && model.orphan[i]) addCircle(i);
		ctx.fillStyle = colors.mutedFg;
		ctx.fill();
		ctx.beginPath();
		for (let i = 0; i < n; i++) if (i !== sel) addCircle(i);
		ctx.strokeStyle = colors.borderStrong;
		ctx.lineWidth = 1.2;
		ctx.stroke();

		// Title labels.
		ctx.textAlign = 'center';
		ctx.textBaseline = 'alphabetic';
		ctx.fillStyle = colors.fg;
		ctx.font = `500 9px ${colors.fontFamily}`;
		for (let i = 0; i < n; i++) {
			if (i !== sel) ctx.fillText(model.labels[i], x[i], y[i] + 26);
		}

		// Selected node on top.
		if (sel !== -1) {
			const sx = x[sel];
			const sy = y[sel];
			ctx.beginPath();
			ctx.arc(sx, sy, 18, 0, TAU);
			ctx.fillStyle = colors.accent;
			ctx.fill();
			ctx.strokeStyle = colors.accent;
			ctx.lineWidth = 3;
			ctx.stroke();
			ctx.fillStyle = colors.fg;
			ctx.font = `700 11px ${colors.fontFamily}`;
			ctx.fillText(model.labels[sel], sx, sy + 32);
		}
	}, [model, positions, selected]);

	drawRef.current = draw;
	// Layout effect so the first canvas frame paints in the same commit as
	// data-graph-ready=true (no blank frame between commit and paint).
	useLayoutEffect(() => {
		draw();
	}, [draw]);

	// Redraw on resize, theme switch, and once webfonts finish loading.
	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		let alive = true;
		const redraw = () => {
			if (alive) drawRef.current?.();
		};
		const ro =
			typeof ResizeObserver !== 'undefined'
				? new ResizeObserver(() => {
						const rect = canvas.getBoundingClientRect();
						const key = `${Math.max(1, Math.round(rect.width))}x${Math.max(1, Math.round(rect.height))}@${Math.min(window.devicePixelRatio || 1, 2)}`;
						if (key !== drawnSizeRef.current) redraw();
					})
				: null;
		ro?.observe(canvas);
		const mo = new MutationObserver(redraw);
		mo.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
		window.addEventListener('resize', redraw);
		const forcedColors =
			typeof window.matchMedia === 'function'
				? window.matchMedia('(forced-colors: active)')
				: null;
		forcedColors?.addEventListener?.('change', redraw);
		document.fonts?.ready?.then(redraw).catch(() => {});
		return () => {
			alive = false;
			ro?.disconnect();
			mo.disconnect();
			forcedColors?.removeEventListener?.('change', redraw);
			window.removeEventListener('resize', redraw);
		};
	}, []);

	const hitTest = useCallback(
		(e) => {
			const canvas = canvasRef.current;
			if (!canvas || !positions) return -1;
			const rect = canvas.getBoundingClientRect();
			if (!rect.width || !rect.height) return -1;
			const scale = Math.min(rect.width / GRAPH_W, rect.height / GRAPH_H);
			const ox = (rect.width - GRAPH_W * scale) / 2;
			const oy = (rect.height - GRAPH_H * scale) / 2;
			const gx = (e.clientX - rect.left - ox) / scale;
			const gy = (e.clientY - rect.top - oy) / scale;
			const { x, y } = positions;
			let best = -1;
			let bestD2 = 18 * 18;
			for (let i = 0; i < model.n; i++) {
				const dx = x[i] - gx;
				const dy = y[i] - gy;
				const d2 = dx * dx + dy * dy;
				if (d2 <= bestD2) {
					bestD2 = d2;
					best = i;
				}
			}
			return best;
		},
		[model, positions],
	);

	const handleClick = (e) => {
		const i = hitTest(e);
		if (i !== -1) onSelect(model.nodes[i].id);
	};
	const handleDoubleClick = (e) => {
		const i = hitTest(e);
		if (i !== -1) onOpen(model.nodes[i]);
	};
	const handleMouseMove = (e) => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		canvas.style.cursor = hitTest(e) !== -1 ? 'pointer' : 'default';
	};

	const selectedIdx = selected != null ? model.index.get(selected) : undefined;
	const selectedNode = selectedIdx !== undefined ? model.nodes[selectedIdx] : null;
	const announcement = selectedNode
		? `Selected ${selectedNode.title}, ${selectedNode.type || 'note'}${model.orphan[selectedIdx] ? ', orphan' : ''}. Press Enter to open.`
		: '';

	const handleKeyDown = (e) => {
		// Leave modified shortcuts (Alt+Shift+Arrow tabs, Alt+Left history, etc.)
		// to the browser and global keybinds.
		if (e.altKey || e.ctrlKey || e.metaKey) return;
		const key = e.key;
		if (
			key !== 'ArrowRight' &&
			key !== 'ArrowDown' &&
			key !== 'ArrowLeft' &&
			key !== 'ArrowUp' &&
			key !== 'Home' &&
			key !== 'End' &&
			key !== 'Enter' &&
			key !== ' ' &&
			key !== 'Escape'
		) {
			return;
		}
		// Keep graph navigation from leaking to global shortcuts/page scroll.
		e.preventDefault();
		e.stopPropagation();
		if (key === 'Escape') {
			if (selected != null) onSelect(null);
			return;
		}
		if (key === 'Enter' || key === ' ') {
			if (selectedNode) onOpen(selectedNode);
			else if (model.n > 0) onSelect(model.nodes[0].id);
			return;
		}
		const n = model.n;
		if (!n) return;
		let next;
		if (selectedIdx === undefined) {
			next = key === 'ArrowLeft' || key === 'ArrowUp' || key === 'End' ? n - 1 : 0;
		} else if (key === 'Home') {
			next = 0;
		} else if (key === 'End') {
			next = n - 1;
		} else if (key === 'ArrowRight' || key === 'ArrowDown') {
			next = (selectedIdx + 1) % n;
		} else {
			next = (selectedIdx - 1 + n) % n;
		}
		onSelect(model.nodes[next].id);
	};

	return (
		<>
			<canvas
				ref={canvasRef}
				className="graph-canvas"
				tabIndex={0}
				role="application"
				aria-roledescription="interactive graph"
				aria-label={`Graph of ${model.n} nodes and ${model.edgeCount} links`}
				aria-describedby={helpId}
				aria-keyshortcuts="ArrowLeft ArrowRight Home End Enter Space Escape"
				onClick={handleClick}
				onDoubleClick={handleDoubleClick}
				onMouseMove={handleMouseMove}
				onKeyDown={handleKeyDown}
			>
				Graph of {model.n} nodes and {model.edgeCount} links. Use the Left and Right arrow
				keys to select a node and Enter to open it.
			</canvas>
			<span id={helpId} className="graph-sr-only graph-help">
				Use the Left and Right arrow keys to move between nodes, Home and End to jump to the
				first or last node, Enter or Space to open the selected node, and Escape to clear
				the selection. The selected node is also shown in the detail panel below the graph.
			</span>
			<span className="graph-sr-only graph-live" role="status" aria-live="polite">
				{announcement}
			</span>
		</>
	);
}

export default function GraphView() {
	const [data, setData] = useState({ nodes: [], edges: [] });
	const [filterTag, setFilterTag] = useState('');
	const [selected, setSelected] = useState(null);
	const [layout, setLayout] = useState(null);
	const jobRef = useRef(0);
	const { openEntity } = useTabs();

	useEffect(() => {
		// Ignore responses from superseded filters so fast tag switching always
		// lands on the last clicked filter.
		let cancelled = false;
		api.getGraph(filterTag ? { tag: filterTag } : {})
			.then((d) => {
				if (!cancelled) setData(d);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [filterTag]);

	// One pass over the payload: edge indices, degree/orphan flags, labels and
	// tags. Nothing here depends on selection or layout, so re-renders never
	// re-scan edges per node (the old code ran edges.some(...) for every node).
	const model = useMemo(() => {
		const nodes = data.nodes || [];
		const n = nodes.length;
		const index = new Map();
		for (let i = 0; i < n; i++) index.set(nodes[i].id, i);
		const src = [];
		const dst = [];
		const degree = new Uint32Array(n);
		for (const e of data.edges || []) {
			const a = index.get(e.source_id);
			const b = index.get(e.target_id);
			if (a === undefined || b === undefined) continue;
			src.push(a);
			dst.push(b);
			degree[a]++;
			degree[b]++;
		}
		const labels = new Array(n);
		const orphan = new Uint8Array(n);
		const tagSet = new Set();
		let orphanCount = 0;
		for (let i = 0; i < n; i++) {
			const node = nodes[i];
			labels[i] = String(node.title ?? '').slice(0, 18);
			if (degree[i] === 0) {
				orphan[i] = 1;
				orphanCount++;
			}
			let list = node.tags;
			if (typeof list === 'string') {
				try {
					list = JSON.parse(list || '[]');
				} catch {
					list = [];
				}
			}
			if (Array.isArray(list)) {
				for (const t of list) tagSet.add(t);
			}
		}
		return {
			nodes,
			n,
			index,
			labels,
			orphan,
			orphanCount,
			edgeSrc: Uint32Array.from(src),
			edgeDst: Uint32Array.from(dst),
			edgeCount: src.length,
			tags: [...tagSet].sort(),
		};
	}, [data]);

	// Layout: inline for small graphs, in a module Web Worker above the limit.
	// Cleanup terminates the worker, so stale jobs are cancelled on data change
	// or unmount and their results can never overwrite newer positions.
	useEffect(() => {
		const n = model.n;
		if (n === 0) {
			setLayout(null);
			return;
		}
		const job = ++jobRef.current;
		let cancelled = false;
		let worker = null;
		const finish = (res) => {
			if (cancelled || jobRef.current !== job) return;
			setLayout({ model, x: res.x, y: res.y });
		};
		const runSync = () => {
			finish(layoutGraph(n, model.edgeSrc, model.edgeDst));
		};
		if (n <= SYNC_LAYOUT_LIMIT || typeof Worker === 'undefined') {
			runSync();
		} else {
			try {
				worker = new Worker(new URL('./graphLayout.worker.js', import.meta.url), {
					type: 'module',
				});
				worker.onmessage = (e) => {
					const msg = e.data;
					if (!msg || msg.type !== 'layout') return;
					worker?.terminate();
					worker = null;
					finish(msg);
				};
				const fallbackToSync = () => {
					// Worker unavailable/failed: degrade to the synchronous path.
					worker?.terminate();
					worker = null;
					if (!cancelled) runSync();
				};
				worker.onerror = fallbackToSync;
				worker.onmessageerror = fallbackToSync;
				worker.postMessage({
					type: 'layout',
					id: job,
					n,
					edgeSrc: model.edgeSrc,
					edgeDst: model.edgeDst,
				});
			} catch {
				runSync();
			}
		}
		return () => {
			cancelled = true;
			if (worker) worker.terminate();
		};
	}, [model]);

	// Positions only apply to the payload they were computed for.
	const positions = layout && layout.model === model ? layout : null;
	const useCanvas = model.n > SVG_NODE_LIMIT;

	const handleOpen = useCallback(
		(node) => {
			openEntity(node.id, node.title, node.type || 'note', node.status, false);
		},
		[openEntity],
	);

	if (model.n === 0) {
		return (
			<div className="graph-page">
				<h1 className="page-title">Graph</h1>
				<div className="empty-state">
					<div className="empty-state-text">
						No links yet. Link notes with @ or [[ to see the graph.
					</div>
				</div>
			</div>
		);
	}

	const selectedIdx = selected != null ? model.index.get(selected) : undefined;
	const selectedNode = selectedIdx !== undefined ? model.nodes[selectedIdx] : null;

	return (
		<div className="graph-page">
			<div className="graph-header">
				<h1 className="page-title">Graph</h1>
				<div className="graph-stats">
					{model.n} nodes · {model.edgeCount} links
					{model.orphanCount > 0 && ` · ${model.orphanCount} orphans`}
				</div>
			</div>
			{model.tags.length > 0 && (
				<div className="filter-row">
					<button
						className={`filter-chip${filterTag === '' ? ' active' : ''}`}
						onClick={() => setFilterTag('')}
					>
						All
					</button>
					{model.tags.map((t) => (
						<button
							key={t}
							className={`filter-chip${filterTag === t ? ' active' : ''}`}
							onClick={() => setFilterTag(t)}
						>
							#{t}
						</button>
					))}
				</div>
			)}
			<div className="graph-canvas-wrap" data-graph-ready={positions ? 'true' : 'false'}>
				{positions && useCanvas ? (
					<GraphCanvas
						model={model}
						positions={positions}
						selected={selected}
						onSelect={setSelected}
						onOpen={handleOpen}
					/>
				) : positions ? (
					<svg viewBox="0 0 800 500" className="graph-svg">
						{Array.from({ length: model.edgeCount }, (_, k) => {
							const a = model.edgeSrc[k];
							const b = model.edgeDst[k];
							return (
								<line
									key={k}
									x1={positions.x[a]}
									y1={positions.y[a]}
									x2={positions.x[b]}
									y2={positions.y[b]}
									stroke="var(--border)"
									strokeWidth="1.2"
									opacity="0.6"
								/>
							);
						})}
						{model.nodes.map((n, i) => {
							const isSelected = selected === n.id;
							const isOrphan = model.orphan[i] === 1;
							return (
								<g
									key={n.id}
									transform={`translate(${positions.x[i]},${positions.y[i]})`}
									onClick={() => setSelected(n.id)}
									onDoubleClick={() => handleOpen(n)}
									style={{ cursor: 'pointer' }}
								>
									<circle
										r={isSelected ? 18 : 12}
										fill={
											isSelected
												? 'var(--accent)'
												: isOrphan
													? 'var(--muted-fg)'
													: 'var(--card)'
										}
										stroke={
											isSelected ? 'var(--accent)' : 'var(--border-strong)'
										}
										strokeWidth={isSelected ? 3 : 1.2}
									/>
									<text
										dy={isSelected ? 32 : 26}
										textAnchor="middle"
										fontSize={isSelected ? 11 : 9}
										fontWeight={isSelected ? 700 : 500}
										fill="var(--fg)"
										style={{ pointerEvents: 'none' }}
									>
										{model.labels[i]}
									</text>
								</g>
							);
						})}
					</svg>
				) : (
					<div className="graph-loading">Laying out {model.n} nodes…</div>
				)}
				{selectedNode && (
					<div className="graph-detail">
						<strong>{selectedNode.title}</strong>
						<span className="graph-detail-type">{selectedNode.type}</span>
						<button className="btn" onClick={() => handleOpen(selectedNode)}>
							Open
						</button>
					</div>
				)}
			</div>
		</div>
	);
}
