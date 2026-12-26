#!/usr/bin/env node
// Summarize bench-graph jsonl files into markdown tables (median per group).
//   node bench-10wh/summarize.mjs <before.jsonl> <after.jsonl>
import fs from 'node:fs';

function load(file) {
	if (!fs.existsSync(file)) return [];
	return fs
		.readFileSync(file, 'utf8')
		.trim()
		.split('\n')
		.filter(Boolean)
		.map((l) => JSON.parse(l));
}
function median(a) {
	const s = a.filter((x) => typeof x === 'number' && !Number.isNaN(x)).sort((x, y) => x - y);
	if (!s.length) return null;
	const m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function fmt(v, d = 0) {
	if (v === null || v === undefined) return '–';
	return d ? v.toFixed(d) : Math.round(v).toLocaleString('en-US');
}
function group(rows) {
	const g = new Map();
	for (const r of rows) {
		const key = `${r.n}|${r.cpuRate}|${r.payload}`;
		if (!g.has(key)) g.set(key, []);
		g.get(key).push(r);
	}
	return g;
}
const [beforeFile, afterFile] = process.argv.slice(2);
const before = load(beforeFile);
const after = load(afterFile);
const gb = group(before);
const ga = group(after);
const keys = [...new Set([...gb.keys(), ...ga.keys()])].sort((a, b) => {
	const [na, ca, pa] = a.split('|');
	const [nb, cb, pb] = b.split('|');
	return +na - +nb || +ca - +cb || pa.localeCompare(pb);
});
const med = (rows, fn) => (rows?.length ? median(rows.map(fn)) : null);
const speedup = (b, a) => (b && a ? (b / a).toFixed(1) + 'x' : '–');
const lines = [];
for (const key of keys) {
	const [n, cpu, payload] = key.split('|');
	const b = gb.get(key) || [];
	const a = ga.get(key) || [];
	lines.push({
		n: +n, cpu: +cpu, payload,
		runs: `${b.length}/${a.length}`,
		paintedB: med(b, (r) => r.paintedMs), paintedA: med(a, (r) => r.paintedMs),
		settledB: med(b, (r) => r.settledMs), settledA: med(a, (r) => r.settledMs),
		ltB: med(b, (r) => r.longtaskTotalMs), ltA: med(a, (r) => r.longtaskTotalMs),
		ltMaxB: med(b, (r) => r.longtaskMaxMs), ltMaxA: med(a, (r) => r.longtaskMaxMs),
		taskB: med(b, (r) => r.cpuDiff?.TaskDuration), taskA: med(a, (r) => r.cpuDiff?.TaskDuration),
		scriptB: med(b, (r) => r.cpuDiff?.ScriptDuration), scriptA: med(a, (r) => r.cpuDiff?.ScriptDuration),
		domB: med(b, (r) => r.domNodes), domA: med(a, (r) => r.domNodes),
		heapB: med(b, (r) => r.heapUsedMB), heapA: med(a, (r) => r.heapUsedMB),
		rawBytes: b[0]?.rawApiBytes ?? a[0]?.rawApiBytes,
		projBytes: b[0]?.projectedApiBytes ?? a[0]?.projectedApiBytes,
	});
}
console.log('| n | cpu | payload | runs | painted ms (before→after) | speedup | settled ms | LT total ms (before→after) | LT total speedup | LT max ms | TaskDuration s | ScriptDuration s | DOM nodes | JS heap MB |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of lines) {
	console.log(
		`| ${r.n} | ${r.cpu}x | ${r.payload} | ${r.runs} | ${fmt(r.paintedB)} → ${fmt(r.paintedA)} | ${speedup(r.paintedB, r.paintedA)} | ${fmt(r.settledB)} → ${fmt(r.settledA)} | ${fmt(r.ltB)} → ${fmt(r.ltA)} | ${speedup(r.ltB, r.ltA)} | ${fmt(r.ltMaxB)} → ${fmt(r.ltMaxA)} | ${r.taskB?.toFixed(2) ?? '–'} → ${r.taskA?.toFixed(2) ?? '–'} | ${r.scriptB?.toFixed(2) ?? '–'} → ${r.scriptA?.toFixed(2) ?? '–'} | ${fmt(r.domB)} → ${fmt(r.domA)} | ${r.heapB?.toFixed(1) ?? '–'} → ${r.heapA?.toFixed(1) ?? '–'} |`,
	);
}
console.log('\nAPI payload bytes (raw → projected):');
for (const r of lines.filter((x) => x.cpu === 1 && x.payload === 'projected')) {
	console.log(`- n=${r.n}: /api/graph raw ${r.rawBytes.toLocaleString()} B, projected ${r.projBytes.toLocaleString()} B`);
}
