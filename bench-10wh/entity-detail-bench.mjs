// Reproducible 10WH entity-projections benchmark.
// Usage: node entity-detail-bench.mjs <port> <dataset: large|huge|bignote> [out.json]
// Measures, per condition: median TTFB over 5 runs, response bytes, and the
// latency of a concurrent /api/health request fired 2ms after a heavy GET
// starts (median over 3 runs).
import http from "node:http";
import fs from "node:fs";

const [port, dataset = "huge", outFile] = process.argv.slice(2);
if (!port || !["large", "huge", "bignote"].includes(dataset)) {
	console.error("usage: node entity-detail-bench.mjs <port> <large|huge|bignote> [out.json]");
	process.exit(1);
}
const base = `http://localhost:${port}`;

function get(path) {
	return new Promise((resolve, reject) => {
		const t0 = performance.now();
		const req = http.request(
			base + path,
			{ headers: { Connection: "close" } },
			(res) => {
				const ttfb = performance.now() - t0;
				let bytes = 0;
				res.on("data", (chunk) => {
					bytes += chunk.length;
				});
				res.on("end", () => {
					resolve({
						status: res.statusCode,
						ttfbMs: +(ttfb.toFixed(2)),
						totalMs: +(performance.now() - t0).toFixed(2),
						bytes,
					});
				});
				res.on("error", reject);
			},
		);
		req.on("error", reject);
		req.end();
	});
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (arr) => {
	const s = [...arr].sort((a, b) => a - b);
	return s[Math.floor(s.length / 2)];
};

async function stallOnce(path) {
	const heavy = get(path);
	await sleep(2);
	const h = await get("/api/health");
	const heavyRes = await heavy;
	return {
		healthMs: h.totalMs,
		heavyStatus: heavyRes.status,
		heavyMs: heavyRes.totalMs,
	};
}

const CONDITIONS = {
	large: [
		{
			name: "large hub detail (400 links / 399 backlinks)",
			path: "/api/entities/c9653374-2048-41cf-a396-d127dc65a058",
		},
	],
	huge: [
		{
			name: "huge hub detail (1200 links / 1200 backlinks)",
			path: "/api/entities/bb76e37e-e137-44f3-a90d-ce5d2dc3ef4f",
		},
		{
			name: "huge children (folder w/ 7 children)",
			path: "/api/entities/c9f210ed-bab1-4ae1-80b4-5d5c89df6a32/children",
		},
		{
			name: "huge plain note detail (no links/versions)",
			path: "/api/entities/a51bdf61-438e-46d3-8813-7167f1074b7a",
		},
	],
	bignote: [
		{
			name: "bignote master detail (273KB content, 300 backlinks)",
			path: "/api/entities/e43ee556-52ed-4b40-8874-4903a5a09fcf",
		},
		{
			name: "bignote master versions (150 snapshots)",
			path: "/api/entities/e43ee556-52ed-4b40-8874-4903a5a09fcf/versions",
		},
	],
};

const results = {
	label: process.argv[4] || "",
	dataset,
	port: Number(port),
	measuredAt: new Date().toISOString(),
	conditions: [],
};

for (const c of CONDITIONS[dataset]) {
	const runs = [];
	for (let i = 0; i < 5; i++) {
		runs.push(await get(c.path));
	}
	const stalls = [];
	for (let i = 0; i < 3; i++) {
		stalls.push(await stallOnce(c.path));
	}
	const row = {
		name: c.name,
		path: c.path,
		status: runs[0].status,
		bytes: runs[0].bytes,
		ttfbMs: median(runs.map((r) => r.ttfbMs)),
		totalMs: median(runs.map((r) => r.totalMs)),
		runsMs: runs.map((r) => r.ttfbMs),
		stallMs: median(stalls.map((s) => s.healthMs)),
		stallRunsMs: stalls.map((s) => s.healthMs),
		heavyDuringStallMs: median(stalls.map((s) => s.heavyMs)),
	};
	results.conditions.push(row);
	console.log(
		`${c.name.padEnd(56)} status=${row.status} bytes=${row.bytes} ttfbMedian=${row.ttfbMs}ms (runs ${row.runsMs.join("/")}) total=${row.totalMs}ms stall=${row.stallMs}ms (runs ${row.stallRunsMs.join("/")})`,
	);
}

if (outFile) {
	fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
	console.log(`wrote ${outFile}`);
}
