#!/usr/bin/env node
// Screenshot the graph canvas for visual before/after comparison.
//   node bench-10wh/screenshot-graph.mjs --env <envdir> --n 3000 --out file.png [--payload raw|projected]
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';

function arg(name, def) {
	const i = process.argv.indexOf('--' + name);
	if (i === -1) return def;
	const v = process.argv[i + 1];
	return v === undefined || v.startsWith('--') ? true : v;
}
const envDir = arg('env');
const n = Number(arg('n', '3000'));
const out = arg('out', 'graph.png');
const payload = arg('payload', 'raw');
const port = Number(arg('port', '3968'));
const dataDir = arg('data-dir', '/private/var/folders/x1/j8r8p9z94bnbjp4sy7dyxy900000gn/T/opencode/wh/envs/fix-graph-layout-data/dbs');
const backendDir = path.join(envDir, 'backend');
for (const f of ['workspace.db', 'workspace.db-wal', 'workspace.db-shm']) fs.rmSync(path.join(backendDir, f), { force: true });
fs.copyFileSync(path.join(dataDir, `graph-${n}.db`), path.join(backendDir, 'workspace.db'));
const child = spawn('node', ['server.js'], { cwd: backendDir, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
process.on('exit', () => { try { child.kill('SIGTERM'); } catch {} });
let up = false;
for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://localhost:${port}/api/health`)).ok) { up = true; break; } } catch {} await new Promise((r) => setTimeout(r, 100)); }
if (!up) throw new Error('server did not start (port busy?)');
let projBody = null;
if (payload === 'projected') {
	const raw = await (await fetch(`http://localhost:${port}/api/graph`)).text();
	const d = JSON.parse(raw);
	projBody = JSON.stringify({ nodes: d.nodes.map((x) => ({ id: x.id, title: x.title, type: x.type, status: x.status, tags: x.tags })), edges: d.edges.map((e) => ({ source_id: e.source_id, target_id: e.target_id })) });
}
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
try {
	const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	if (projBody) await ctx.route('**/api/graph*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: projBody }));
	const page = await ctx.newPage();
	await page.goto(`http://localhost:${port}/graph`, { waitUntil: 'commit' });
	await page.waitForSelector('.graph-svg g, .graph-canvas-wrap[data-graph-ready="true"] canvas.graph-canvas', { timeout: 120000 });
	await page.waitForTimeout(300);
	fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
	await page.locator('.graph-page').screenshot({ path: out });
	console.log('saved', out, await page.locator('.graph-stats').textContent());
} finally {
	await browser.close();
	child.kill('SIGTERM');
	await new Promise((r) => child.once('exit', r));
	fs.rmSync(path.join(backendDir, 'backups'), { recursive: true, force: true });
}
