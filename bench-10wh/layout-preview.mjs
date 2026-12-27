#!/usr/bin/env node
// Visual + numeric comparison of baseline all-pairs layout vs Barnes-Hut layout.
//   node bench-10wh/layout-preview.mjs [--ns 250,500,1000] [--out-dir <dir>]
// Writes layout-n<N>.png (left: baseline, right: new) and prints boundary/edge stats.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';

const require = createRequire(import.meta.url);
const Database = require('/Users/autumn/Documents/syncedspace/backend/node_modules/better-sqlite3');

function arg(name, def) {
	const i = process.argv.indexOf('--' + name);
	if (i === -1) return def;
	const v = process.argv[i + 1];
	return v === undefined || v.startsWith('--') ? true : v;
}
const dataDir = arg('data-dir', '/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh/envs/fix-graph-layout-data/dbs');
const outDir = arg('out-dir', '/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh/envs/fix-graph-layout-data/results/layout');
const ns = String(arg('ns', '250,500,1000,2000,3000')).split(',').map(Number);
const doBaseline = arg('baseline', '1') !== '0';
const theta = arg('theta', undefined);
const maxIter = arg('max-iter', undefined);
const { layoutGraph } = await import(pathToFileURL(path.resolve('frontend/src/views/graphLayout.js')).href);
fs.mkdirSync(outDir, { recursive: true });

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
	return { nodes, edges, edgeSrc: Uint32Array.from(edges, (e) => e.a), edgeDst: Uint32Array.from(edges, (e) => e.b) };
}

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
	const x = new Float32Array(nodes.length),
		y = new Float32Array(nodes.length);
	nodes.forEach((n, i) => {
		const p = pos.get(n.id);
		x[i] = p.x;
		y[i] = p.y;
	});
	return { x, y };
}

function boundaryStats(x, y, n) {
	let bx = 0,
		by = 0;
	for (let i = 0; i < n; i++) {
		if (x[i] <= 40.01 || x[i] >= 759.99) bx++;
		if (y[i] <= 30.01 || y[i] >= 469.99) by++;
	}
	return { onLeftRight: bx, onTopBottom: by, pct: +(((bx + by) / n) * 100).toFixed(1) };
}

function svgPanel(x, y, edges, n, title) {
	const xs = [];
	const ys = [];
	for (let i = 0; i < n; i++) {
		xs.push(x[i].toFixed(1));
		ys.push(y[i].toFixed(1));
	}
	const path = [];
	for (const e of edges) path.push(`M${xs[e.a]} ${ys[e.a]}L${xs[e.b]} ${ys[e.b]}`);
	const filled = new Set();
	for (const e of edges) {
		filled.add(e.a);
		filled.add(e.b);
	}
	const circles = [];
	for (let i = 0; i < n; i++) {
		circles.push(
			`<circle cx="${xs[i]}" cy="${ys[i]}" r="12" fill="${filled.has(i) ? '#fff' : '#8a9a96'}" stroke="#ddd5c7" stroke-width="1.2"/>`,
		);
	}
	return `<div style="border:1px solid #e8e0d3;border-radius:12px;overflow:hidden;background:#fff;width:820px">
    <div style="font:12px monospace;padding:6px 10px;border-bottom:1px solid #e8e0d3">${title}</div>
    <svg viewBox="0 0 800 500" width="800" height="500" style="display:block;background:#fdfbf7">
      <path d="${path.join('')}" fill="none" stroke="#e8e0d3" stroke-width="1.2" opacity="0.6"/>
      ${circles.join('')}
    </svg></div>`;
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
for (const n of ns) {
	const { nodes, edges, edgeSrc, edgeDst } = load(n);
	const t0 = performance.now();
	const neuOpts = { ...(theta !== undefined ? { theta: Number(theta) } : {}), ...(maxIter !== undefined ? { maxIterations: Number(maxIter), minIterations: 1 } : {}) };
	const neu = layoutGraph(n, edgeSrc, edgeDst, neuOpts);
	const newMs = performance.now() - t0;
	let base = null;
	if (doBaseline) {
		const t1 = performance.now();
		base = baselineLayout(nodes, edges);
		base.ms = performance.now() - t1;
	}
	const panels = [];
	if (base) panels.push(svgPanel(base.x, base.y, edges, n, `baseline all-pairs 120 iters — ${base.ms.toFixed(0)}ms — ${JSON.stringify(boundaryStats(base.x, base.y, n))}`));
	panels.push(svgPanel(neu.x, neu.y, edges, n, `Barnes-Hut ${neu.iterations} iters — ${newMs.toFixed(0)}ms — ${JSON.stringify(boundaryStats(neu.x, neu.y, n))}`));
	const html = `<!doctype html><html><body style="margin:0;padding:16px;background:#f4f1ea;display:flex;gap:16px;flex-wrap:wrap">${panels.join('')}</body></html>`;
	const page = await browser.newPage({ viewport: { width: 1680, height: 560 } });
	await page.setContent(html);
	const file = path.join(outDir, `layout-${n}.png`);
	await page.screenshot({ path: file, fullPage: true });
	await page.close();
	console.log(`n=${n} new=${newMs.toFixed(1)}ms iters=${neu.iterations} ${JSON.stringify(boundaryStats(neu.x, neu.y, n))}${base ? ` | base=${base.ms.toFixed(0)}ms ${JSON.stringify(boundaryStats(base.x, base.y, n))}` : ''} -> ${file}`);
}
await browser.close();
