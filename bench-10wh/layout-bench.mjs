#!/usr/bin/env node
// Pure layout scaling benchmark (Node, no browser):
//   node bench-10wh/layout-bench.mjs [--data-dir <dir>] [--runs 5] [--baseline 1]
// Compares the original GraphView all-pairs layout loop (exact copy, 120
// iterations) with the Barnes-Hut layoutGraph() module, on the same N-node
// slices of graph.db that bench-graph.mjs serves. Also checks determinism and
// basic layout quality (edge lengths / spread).
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const Database = require('/Users/autumn/Documents/syncedspace/backend/node_modules/better-sqlite3');

function arg(name, def) {
	const i = process.argv.indexOf('--' + name);
	if (i === -1) return def;
	const v = process.argv[i + 1];
	return v === undefined || v.startsWith('--') ? true : v;
}
const dataDir = arg('data-dir', '/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh/envs/fix-graph-layout-data/dbs');
const ns = String(arg('ns', '250,500,1000,2000,3000')).split(',').map(Number);
const runs = Number(arg('runs', '5'));
const doBaseline = arg('baseline', '1') !== '0';
const theta = arg('theta', undefined);

const { layoutGraph } = await import(pathToFileURL(path.resolve('frontend/src/views/graphLayout.js')).href);

function load(n) {
	const db = new Database(path.join(dataDir, `graph-${n}.db`), { readonly: true });
	const nodes = db
		.prepare(
			`SELECT id, title, type FROM entities WHERE deleted_at IS NULL AND type IN ('note','task') AND title NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' ORDER BY rowid`,
		)
		.all();
	const index = new Map(nodes.map((x, i) => [x.id, i]));
	const links = db.prepare('SELECT source_id, target_id FROM entity_links').all();
	db.close();
	const edges = [];
	for (const l of links) {
		const a = index.get(l.source_id);
		const b = index.get(l.target_id);
		if (a !== undefined && b !== undefined) edges.push({ source_id: l.source_id, target_id: l.target_id, a, b });
	}
	const edgeSrc = Uint32Array.from(edges, (e) => e.a);
	const edgeDst = Uint32Array.from(edges, (e) => e.b);
	return { nodes, edges, edgeSrc, edgeDst };
}

function median(a) {
	const s = [...a].sort((x, y) => x - y);
	const m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Exact copy of the original GraphView layout loop (120 × all-pairs).
function baselineLayout(nodes, edges) {
	const w = 800,
		h = 500;
	const pos = new Map();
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
	for (let iter = 0; iter < 120; iter++) {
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
		for (const n of nodes) {
			const p = pos.get(n.id);
			p.vx += (w / 2 - p.x) * 0.005;
			p.vy += (h / 2 - p.y) * 0.005;
			p.x += p.vx;
			p.y += p.vy;
			p.vx *= 0.85;
			p.vy *= 0.85;
			p.x = Math.max(40, Math.min(w - 40, p.x));
			p.y = Math.max(30, Math.min(h - 30, p.y));
		}
	}
	return pos;
}

function stats(x, y, edgeSrc, edgeDst, n) {
	let minX = Infinity,
		maxX = -Infinity,
		minY = Infinity,
		maxY = -Infinity,
		dup = 0;
	const seen = new Map();
	for (let i = 0; i < n; i++) {
		minX = Math.min(minX, x[i]);
		maxX = Math.max(maxX, x[i]);
		minY = Math.min(minY, y[i]);
		maxY = Math.max(maxY, y[i]);
		const key = Math.round(x[i]) + ',' + Math.round(y[i]);
		if (seen.has(key)) dup++;
		seen.set(key, 1);
	}
	const lens = [];
	for (let e = 0; e < edgeSrc.length; e++) {
		const a = edgeSrc[e],
			b = edgeDst[e];
		lens.push(Math.hypot(x[b] - x[a], y[b] - y[a]));
	}
	lens.sort((a, b) => a - b);
	return {
		bbox: `${Math.round(minX)},${Math.round(minY)} → ${Math.round(maxX)},${Math.round(maxY)}`,
		edgeLenMedian: +median(lens).toFixed(1),
		edgeLenP90: +lens[Math.floor(lens.length * 0.9)].toFixed(1),
		overlappingRoundedPoints: dup,
	};
}

const out = { theta, rows: [] };
for (const n of ns) {
	const { nodes, edges, edgeSrc, edgeDst } = load(n);
	const res = [];
	let iterations = 0;
	let lastX, lastY;
	for (let r = 0; r < runs; r++) {
		const t0 = performance.now();
		const o = layoutGraph(n, edgeSrc, edgeDst, theta !== undefined ? { theta: Number(theta) } : {});
		const ms = performance.now() - t0;
		res.push(ms);
		iterations = o.iterations;
		lastX = o.x;
		lastY = o.y;
	}
	// determinism check
	const again = layoutGraph(n, edgeSrc, edgeDst, theta !== undefined ? { theta: Number(theta) } : {});
	let identical = again.iterations === iterations;
	for (let i = 0; identical && i < n; i++) {
		if (again.x[i] !== lastX[i] || again.y[i] !== lastY[i]) identical = false;
	}
	const row = {
		n,
		edges: edgeSrc.length,
		newMedianMs: +median(res).toFixed(2),
		newMinMs: +Math.min(...res).toFixed(2),
		newMaxMs: +Math.max(...res).toFixed(2),
		iterations,
		deterministic: identical,
		quality: stats(lastX, lastY, edgeSrc, edgeDst, n),
	};
	if (doBaseline) {
		const bl = baselineLayout(nodes, edges);
		const bx = new Float32Array(n),
			by = new Float32Array(n);
		nodes.forEach((node, i) => {
			const p = bl.get(node.id);
			bx[i] = p.x;
			by[i] = p.y;
		});
		row.baselineQuality = stats(bx, by, edgeSrc, edgeDst, n);
	}
	out.rows.push(row);
	console.log(
		`n=${n} edges=${row.edges} new=${row.newMedianMs}ms (min ${row.newMinMs}, max ${row.newMaxMs}) iters=${row.iterations} det=${row.deterministic} | quality=${JSON.stringify(row.quality)}${row.baselineQuality ? ' | baselineQuality=' + JSON.stringify(row.baselineQuality) : ''}`,
	);
}
if (doBaseline) {
	console.log('\nBaseline all-pairs layout (exact original loop, Node):');
	for (const n of ns) {
		const { nodes, edges } = load(n);
		const t0 = performance.now();
		baselineLayout(nodes, edges);
		const ms = performance.now() - t0;
		const row = out.rows.find((r) => r.n === n);
		row.baselineMs = +ms.toFixed(1);
		row.speedup = +(ms / row.newMedianMs).toFixed(1);
		console.log(`n=${n} edges=${edges.length} baseline=${row.baselineMs}ms new=${row.newMedianMs}ms speedup=${row.speedup}x`);
	}
}
const outFile = arg('out', null);
if (outFile) {
	const fs = await import('node:fs');
	fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
	fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
}
