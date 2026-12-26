// Reminder-poll benchmark: one poll of GET /api/entities (baseline) vs
// GET /api/reminders (fixed), plus event-loop stall probes and correctness.
// Usage: node reminders-bench.mjs <port> <label> <path> [--runs 5] [--check]
//   path must be an absolute API path from the server root (e.g. /api/entities
//   or /api/reminders). With --check, also fetches /api/entities once to verify
//   that every entity the hook's JS logic would fire on is present in `path`'s
//   response (and that the response rows are exactly the 5 fields).
const [port, label, path, ...rest] = process.argv.slice(2);
const arg = (n, d) => {
	const i = rest.indexOf(n);
	return i >= 0 ? rest[i + 1] : d;
};
const RUNS = Number(arg("--runs", "5"));
const CHECK = rest.includes("--check");
const base = `http://localhost:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const round = (n, d = 1) => Number(n.toFixed(d));

async function timed(p) {
	const t = performance.now();
	const ctrl = new AbortController();
	const to = setTimeout(() => ctrl.abort(), 300000);
	let res;
	try {
		res = await fetch(base + p, { cache: "no-store", signal: ctrl.signal });
		const buf = Buffer.from(await res.arrayBuffer());
		const ms = performance.now() - t;
		const cl = res.headers.get("content-length");
		const enc = res.headers.get("content-encoding") || "identity";
		return {
			status: res.status,
			ms,
			wireBytes: cl != null ? Number(cl) : buf.length,
			rawBytes: buf.length,
			encoding: enc,
			rows: res.headers.get("content-type")?.includes("json")
				? JSON.parse(buf.toString("utf8")).length
				: null,
			json: res.headers.get("content-type")?.includes("json")
				? JSON.parse(buf.toString("utf8"))
				: null,
		};
	} finally {
		clearTimeout(to);
	}
}

// --- event-loop stall: 1 request, probing /api/health every 15ms while in flight
async function stallProbe(p) {
	const t0 = performance.now();
	let done = false;
	const job = timed(p).then((r) => {
		done = true;
		return r;
	});
	await sleep(10);
	const probes = [];
	while (!done && performance.now() - t0 < 300000) {
		const t = performance.now();
		try {
			const r = await fetch(base + "/api/health", { cache: "no-store" });
			await r.arrayBuffer();
			probes.push(performance.now() - t);
		} catch {
			probes.push(99999);
		}
		if (!done) await sleep(15);
	}
	const jobRes = await job;
	return {
		jobMs: jobRes.ms,
		probes: probes.length,
		maxHealthMs: probes.length ? Math.max(...probes) : 0,
		over100: probes.filter((x) => x > 100).length,
		over500: probes.filter((x) => x > 500).length,
	};
}

// --- warm-up (server/db page cache), not counted
await timed(path);
await sleep(50);

const runs = [];
for (let i = 0; i < RUNS; i++) {
	const r = await timed(path);
	runs.push(r);
	await sleep(40);
}
const stall = await stallProbe(path);

const medMs = median(runs.map((r) => r.ms));
const medWire = median(runs.map((r) => r.wireBytes));
const medRaw = median(runs.map((r) => r.rawBytes));
const rows = runs[0].rows;
const out = {
	label,
	path,
	datasetHint: label,
	runs: RUNS,
	status: runs[0].status,
	rows,
	encoding: runs[0].encoding,
	medianMs: round(medMs),
	minMs: round(Math.min(...runs.map((r) => r.ms))),
	maxMs: round(Math.max(...runs.map((r) => r.ms))),
	medianWireBytes: medWire,
	medianRawBytes: medRaw,
	per10MinWireBytes: medWire * 10,
	per10MinRawBytes: medRaw * 10,
	stall: {
		jobMs: round(stall.jobMs),
		healthProbes: stall.probes,
		maxHealthMsDuring: round(stall.maxHealthMs),
		healthOver100ms: stall.over100,
		healthOver500ms: stall.over500,
	},
};

if (CHECK) {
	const all = await timed("/api/entities");
	const list = all.json;
	const now = new Date();
	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const parseDue = (str) => {
		if (!str) return null;
		if (str.includes("T")) return new Date(str);
		const [y, m, d] = str.split("-").map(Number);
		if (!y || !m || !d) return null;
		return new Date(y, m - 1, d);
	};
	const fireCheck = (e) => {
		if (e.completed) return false;
		if (e.remind_at) {
			const at = new Date(e.remind_at);
			return !isNaN(at) && at <= now && at.getTime() > now.getTime() - 10 * 60 * 1000;
		} else if (e.due_date) {
			const due = parseDue(e.due_date);
			return !!due && !isNaN(due) && due.getTime() < today.getTime() + 86400000;
		}
		return false;
	};
	const oldFire = list.filter(fireCheck).map((e) => e.id);
	const rowsJson = runs[0].json;
	const newIds = new Set(rowsJson.map((r) => r.id));
	const missing = oldFire.filter((id) => !newIds.has(id));
	const keys = new Set();
	for (const r of rowsJson) Object.keys(r).forEach((k) => keys.add(k));
	const badFields = rowsJson.filter(
		(r) =>
			Object.keys(r).length !== 5 ||
			!("id" in r && "title" in r && "due_date" in r && "remind_at" in r && "completed" in r),
	).length;
	const completedRows = rowsJson.filter((r) => r.completed).length;
	const oldCandidates = new Set(
		list
			.filter((e) => !e.completed && (e.remind_at || e.due_date))
			.map((e) => e.id),
	);
	const extra = rowsJson.filter((r) => !oldCandidates.has(r.id)).length;
	out.correctness = {
		entitiesLive: list.length,
		oldWouldFire: oldFire.length,
		newRows: rowsJson.length,
		oldWouldFireMissingFromNew: missing.length,
		newRowsNotCandidateInEntities: extra,
		rowFields: [...keys],
		badFieldRows: badFields,
		completedRows,
	};
}

console.log(JSON.stringify(out, null, 2));
