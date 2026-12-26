import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useTabs } from '../contexts/TabContext.jsx';

export default function GraphView() {
	const [data, setData] = useState({ nodes: [], edges: [] });
	const [filterTag, setFilterTag] = useState('');
	const [selected, setSelected] = useState(null);
	const [positions, setPositions] = useState(new Map());
	const svgRef = useRef(null);
	const { openEntity } = useTabs();
	const navigate = useNavigate();

	useEffect(() => {
		api.getGraph(filterTag ? { tag: filterTag } : {})
			.then(setData)
			.catch(() => {});
	}, [filterTag]);

	// Simple force layout: circular initial + spring iterations
	useEffect(() => {
		if (data.nodes.length === 0) return;
		const nodes = data.nodes;
		const edges = data.edges;
		const w = 800,
			h = 500;
		const pos = new Map();
		// circular init
		nodes.forEach((n, i) => {
			const angle = (2 * Math.PI * i) / nodes.length;
			const r = Math.min(180, nodes.length * 12);
			pos.set(n.id, {
				x: w / 2 + Math.cos(angle) * r + (Math.random() - 0.5) * 30,
				y: h / 2 + Math.sin(angle) * r + (Math.random() - 0.5) * 30,
				vx: 0,
				vy: 0,
			});
		});
		// Run 120 iterations of spring + repulsion
		for (let iter = 0; iter < 120; iter++) {
			// repulsion
			for (let i = 0; i < nodes.length; i++) {
				for (let j = i + 1; j < nodes.length; j++) {
					const a = pos.get(nodes[i].id);
					const b = pos.get(nodes[j].id);
					const dx = a.x - b.x;
					const dy = a.y - b.y;
					const dist = Math.sqrt(dx * dx + dy * dy) || 1;
					const force = 900 / (dist * dist);
					const fx = (dx / dist) * force;
					const fy = (dy / dist) * force;
					a.vx += fx;
					a.vy += fy;
					b.vx -= fx;
					b.vy -= fy;
				}
			}
			// attraction along edges
			for (const e of edges) {
				const a = pos.get(e.source_id);
				const b = pos.get(e.target_id);
				if (!a || !b) continue;
				const dx = b.x - a.x;
				const dy = b.y - a.y;
				const dist = Math.sqrt(dx * dx + dy * dy) || 1;
				const force = (dist - 80) * 0.02;
				const fx = (dx / dist) * force;
				const fy = (dy / dist) * force;
				a.vx += fx;
				a.vy += fy;
				b.vx -= fx;
				b.vy -= fy;
			}
			// integrate + center gravity + damp
			for (const n of nodes) {
				const p = pos.get(n.id);
				// gravity to center
				p.vx += (w / 2 - p.x) * 0.005;
				p.vy += (h / 2 - p.y) * 0.005;
				p.x += p.vx;
				p.y += p.vy;
				p.vx *= 0.85;
				p.vy *= 0.85;
				// clamp
				p.x = Math.max(40, Math.min(w - 40, p.x));
				p.y = Math.max(30, Math.min(h - 30, p.y));
			}
		}
		setPositions(new Map(pos));
	}, [data]);

	const tags = [
		...new Set(
			data.nodes.flatMap((n) => {
				try {
					return JSON.parse(n.tags || '[]');
				} catch {
					return [];
				}
			}),
		),
	].sort();

	if (data.nodes.length === 0) {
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

	const orphans = data.nodes.filter(
		(n) => !data.edges.some((e) => e.source_id === n.id || e.target_id === n.id),
	);

	return (
		<div className="graph-page">
			<div className="graph-header">
				<h1 className="page-title">Graph</h1>
				<div className="graph-stats">
					{data.nodes.length} nodes · {data.edges.length} links
					{orphans.length > 0 && ` · ${orphans.length} orphans`}
				</div>
			</div>
			{tags.length > 0 && (
				<div className="filter-row">
					<button
						className={`filter-chip${filterTag === '' ? ' active' : ''}`}
						onClick={() => setFilterTag('')}
					>
						All
					</button>
					{tags.map((t) => (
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
			<div className="graph-canvas-wrap">
				<svg ref={svgRef} viewBox="0 0 800 500" className="graph-svg">
					{data.edges.map((e, i) => {
						const a = positions.get(e.source_id);
						const b = positions.get(e.target_id);
						if (!a || !b) return null;
						return (
							<line
								key={i}
								x1={a.x}
								y1={a.y}
								x2={b.x}
								y2={b.y}
								stroke="var(--border)"
								strokeWidth="1.2"
								opacity="0.6"
							/>
						);
					})}
					{data.nodes.map((n) => {
						const p = positions.get(n.id);
						if (!p) return null;
						const isSelected = selected === n.id;
						const isOrphan = !data.edges.some(
							(e) => e.source_id === n.id || e.target_id === n.id,
						);
						return (
							<g
								key={n.id}
								transform={`translate(${p.x},${p.y})`}
								onClick={() => setSelected(n.id)}
								onDoubleClick={() =>
									openEntity(n.id, n.title, n.type || 'note', n.status, false)
								}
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
									stroke={isSelected ? 'var(--accent)' : 'var(--border-strong)'}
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
									{n.title.slice(0, 18)}
								</text>
							</g>
						);
					})}
				</svg>
				{selected && (
					<div className="graph-detail">
						{(() => {
							const n = data.nodes.find((x) => x.id === selected);
							if (!n) return null;
							return (
								<>
									<strong>{n.title}</strong>
									<span className="graph-detail-type">{n.type}</span>
									<button
										className="btn"
										onClick={() =>
											openEntity(
												n.id,
												n.title,
												n.type || 'note',
												n.status,
												false,
											)
										}
									>
										Open
									</button>
								</>
							);
						})()}
					</div>
				)}
			</div>
		</div>
	);
}
