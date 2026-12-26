// Print the before/after 10WH page-double-mount table from nav-network results.
// Usage: node compare.mjs bench-10wh/results/before-large-core.json bench-10wh/results/after-large-core.json
import fs from 'node:fs';

const before = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const after = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const scenarios = Object.keys(before.summary).filter((k) => after.summary[k]);
const mb = (b) => (b / 1048576).toFixed(2);
const req = (s, k) => s.api?.[k] ?? 0;
const rows = [];
for (const name of scenarios) {
	const b = before.summary[name];
	const a = after.summary[name];
	const keys = [...new Set([...Object.keys(b.api), ...Object.keys(a.api)])].sort();
	const detail = keys.map((k) => `${k}: ${req(b, k)}→${req(a, k)}`).join('; ');
	rows.push({
		scenario: name,
		apiReq: `${b.apiCount}→${a.apiCount}`,
		apiMB: `${mb(b.apiBytes)}→${mb(a.apiBytes)}`,
		deltaMB: +((b.apiBytes - a.apiBytes) / 1048576).toFixed(2),
		readyMs: `${b.readyMs}→${a.readyMs}`,
		longTaskMs: `${b.longTaskMs}→${a.longTaskMs}`,
		requests: detail,
	});
}
console.log(
	JSON.stringify(
		{ before: before.label, after: after.label, throttle: before.throttle, rows },
		null,
		2,
	),
);
