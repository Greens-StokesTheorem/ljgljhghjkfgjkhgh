// Force-directed graph layout for GraphView.
//
// Pure JS (no DOM) so the exact same code runs in the Web Worker, on the main
// thread as the small-graph / fallback path, and in Node benchmarks.
//
// The original view ran 120 iterations of ALL-PAIRS repulsion (O(n²) per
// iteration) synchronously on the main thread. This version keeps the same
// physics but evaluates repulsion with a Barnes-Hut quadtree (O(n log n) per
// iteration):
//   - repulsion 900 / r² (softened below 1px)
//   - spring along links: (r - 80) * 0.02
//   - gravity toward the 800×500 centre: 0.005 * offset
//   - integrate, velocity damping 0.85, clamp x∈[40,760] y∈[30,470]
//
// Initial placement is deterministic (golden-angle spiral + seeded jitter), so
// the same graph always produces the same picture. Iterations adapt to graph
// size (48–80) and stop early once the largest per-iteration move drops below
// 0.05px.

export const GRAPH_W = 800;
export const GRAPH_H = 500;

const CX = GRAPH_W / 2;
const CY = GRAPH_H / 2;
const MIN_X = 40;
const MAX_X = GRAPH_W - 40;
const MIN_Y = 30;
const MAX_Y = GRAPH_H - 30;

const REPULSION = 900;
const SPRING_REST = 80;
const SPRING_K = 0.02;
const GRAVITY = 0.005;
const DAMPING = 0.85;

// Barnes-Hut opening angle. Cells that contain the query node are never
// approximated (checked explicitly), so this can safely exceed 1/√2.
const THETA = 0.85;
// Points per quadtree leaf before splitting.
const BUCKET = 6;
const MAX_DEPTH = 16;

const DEFAULT_MIN_ITERATIONS = 24;
const SETTLE_EPS2 = 0.05 * 0.05;

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const SEED = 0x51f15e;

function mulberry32(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function defaultIterations(n) {
	// Large dense graphs are chaotic — past ~48 iterations the picture only
	// churns, so cap them lower; small graphs keep the longer original budget.
	if (n > 1500) return 48;
	if (n > 600) return 64;
	return 80;
}

/**
 * Lay out `n` nodes linked by `edgeSrc[k] → edgeDst[k]` (both typed arrays or
 * plain arrays of node indices). Returns `{ x, y, iterations }` where x/y are
 * Float32Arrays in the 800×500 viewBox coordinate space.
 */
export function layoutGraph(n, edgeSrc, edgeDst, opts = {}) {
	const maxIterations = Math.max(1, opts.maxIterations ?? defaultIterations(n));
	const minIterations = Math.min(maxIterations, opts.minIterations ?? DEFAULT_MIN_ITERATIONS);
	const theta = Math.min(opts.theta ?? THETA, 0.95);
	const theta2 = theta * theta;
	const needContainCheck = theta > Math.SQRT1_2 + 1e-6;
	const edgeCount = edgeSrc ? Math.min(edgeSrc.length, edgeDst.length) : 0;

	if (!n || n <= 0) {
		return { x: new Float32Array(0), y: new Float32Array(0), iterations: 0 };
	}

	const xs = new Float64Array(n);
	const ys = new Float64Array(n);
	const vx = new Float64Array(n);
	const vy = new Float64Array(n);

	// --- Deterministic initial placement --------------------------------
	const rand = mulberry32(SEED ^ Math.imul(n, 0x9e3779b1));
	if (n <= 30) {
		// Preserve the original circular start for tiny graphs.
		const r = Math.min(180, n * 12);
		for (let i = 0; i < n; i++) {
			const angle = (2 * Math.PI * i) / n;
			xs[i] = CX + Math.cos(angle) * r + (rand() - 0.5) * 30;
			ys[i] = CY + Math.sin(angle) * r + (rand() - 0.5) * 30;
		}
	} else {
		// Sunflower disk: even density in the same radius the old circular start
		// used, so the first iterations spread instead of exploding off a ring.
		const r = 180;
		for (let i = 0; i < n; i++) {
			const rad = r * Math.sqrt((i + 0.5) / n);
			const angle = i * GOLDEN_ANGLE;
			xs[i] = CX + Math.cos(angle) * rad + (rand() - 0.5) * 2;
			ys[i] = CY + Math.sin(angle) * rad + (rand() - 0.5) * 2;
		}
	}

	// --- Reusable quadtree storage --------------------------------------
	// Nodes are allocated 4 at a time (the children of a split leaf); node 0 is
	// the root. Leaves hold a linked list of bucket points (head/next).
	let cap = Math.max(64, n * 2 + 16);
	let mx = new Float64Array(cap);
	let my = new Float64Array(cap);
	let half = new Float64Array(cap);
	let width2 = new Float64Array(cap);
	let mass = new Float64Array(cap);
	let sx = new Float64Array(cap);
	let sy = new Float64Array(cap);
	let cx = new Float64Array(cap);
	let cy = new Float64Array(cap);
	let childBase = new Int32Array(cap);
	let head = new Int32Array(cap);
	const next = new Int32Array(n);
	const bucketTmp = new Int32Array(BUCKET + 1);
	const stack = new Int32Array(512);

	const rootHalf = 464; // square [-64, 864] × [-214, 714] covers the viewBox
	mx[0] = CX;
	my[0] = CY;
	half[0] = rootHalf;
	width2[0] = rootHalf * 2 * (rootHalf * 2);
	let nextNode = 1;

	function grow() {
		const newCap = cap * 2;
		const growF64 = (arr) => {
			const out = new Float64Array(newCap);
			out.set(arr);
			return out;
		};
		const growI32 = (arr) => {
			const out = new Int32Array(newCap);
			out.set(arr);
			return out;
		};
		mx = growF64(mx);
		my = growF64(my);
		half = growF64(half);
		width2 = growF64(width2);
		mass = growF64(mass);
		sx = growF64(sx);
		sy = growF64(sy);
		cx = growF64(cx);
		cy = growF64(cy);
		childBase = growI32(childBase);
		head = growI32(head);
		cap = newCap;
	}

	function insert(node, depth, i, px, py) {
		mass[node] += 1;
		sx[node] += px;
		sy[node] += py;
		const base = childBase[node];
		if (base !== -1) {
			const q = (px >= mx[node] ? 1 : 0) | (py >= my[node] ? 2 : 0);
			insert(base + q, depth + 1, i, px, py);
			return;
		}
		if (mass[node] <= BUCKET || depth >= MAX_DEPTH) {
			next[i] = head[node];
			head[node] = i;
			return;
		}
		// Leaf overflow: collect the bucket, turn this node into an internal
		// node with 4 fresh leaf children, and re-insert everything.
		let p = head[node];
		let k = 0;
		while (p !== -1) {
			bucketTmp[k++] = p;
			p = next[p];
		}
		head[node] = -1;
		mass[node] = 0;
		sx[node] = 0;
		sy[node] = 0;
		if (nextNode + 4 > cap) grow();
		const cb = nextNode;
		nextNode += 4;
		childBase[node] = cb;
		const h = half[node] / 2;
		const nmx = mx[node];
		const nmy = my[node];
		for (let c = 0; c < 4; c++) {
			const idx = cb + c;
			mx[idx] = nmx + (c & 1 ? h : -h);
			my[idx] = nmy + (c & 2 ? h : -h);
			half[idx] = h;
			width2[idx] = h * 2 * (h * 2);
			mass[idx] = 0;
			sx[idx] = 0;
			sy[idx] = 0;
			childBase[idx] = -1;
			head[idx] = -1;
		}
		for (let j = 0; j < k; j++) {
			const old = bucketTmp[j];
			insert(node, depth, old, xs[old], ys[old]);
		}
		insert(node, depth, i, px, py);
	}

	// --- Force iterations -----------------------------------------------
	let iterations = 0;
	for (let iter = 0; iter < maxIterations; iter++) {
		iterations = iter + 1;

		// Build the quadtree from scratch for the current positions.
		nextNode = 1;
		mass[0] = 0;
		sx[0] = 0;
		sy[0] = 0;
		childBase[0] = -1;
		head[0] = -1;
		for (let i = 0; i < n; i++) insert(0, 0, i, xs[i], ys[i]);
		for (let j = 0; j < nextNode; j++) {
			const m = mass[j];
			cx[j] = sx[j] / m;
			cy[j] = sy[j] / m;
		}

		// Barnes-Hut repulsion: approximate a cell by its centre of mass when
		// its width is smaller than theta × distance.
		for (let i = 0; i < n; i++) {
			const xi = xs[i];
			const yi = ys[i];
			let fx = 0;
			let fy = 0;
			let sp = 0;
			stack[sp++] = 0;
			while (sp > 0) {
				const node = stack[--sp];
				const m = mass[node];
				const dx = xi - cx[node];
				const dy = yi - cy[node];
				const d2 = dx * dx + dy * dy;
				const nodeHalf = half[node];
				if (
					width2[node] < theta2 * d2 &&
					(!needContainCheck ||
						Math.abs(xi - mx[node]) > nodeHalf ||
						Math.abs(yi - my[node]) > nodeHalf)
				) {
					// Far cell: one aggregate force from its centre of mass.
					const dd = d2 < 1 ? 1 : d2;
					const inv = (REPULSION * m) / (dd * Math.sqrt(dd));
					fx += dx * inv;
					fy += dy * inv;
				} else if (childBase[node] === -1) {
					if (m > BUCKET) {
						// Max-depth leaf: points coincide (or sit within ~0.01px,
						// e.g. many nodes clamped onto the same corner). Pairwise
						// exact summing would be O(k²), so approximate the bucket
						// as one body of mass k-1.
						const effM = m - 1;
						if (effM > 0) {
							const dd = d2 < 1 ? 1 : d2;
							const inv = (REPULSION * effM) / (dd * Math.sqrt(dd));
							fx += dx * inv;
							fy += dy * inv;
						}
					} else {
						// Near leaf: exact pairwise sum over its bucket.
						for (let p = head[node]; p !== -1; p = next[p]) {
							if (p === i) continue;
							const px = xi - xs[p];
							const py = yi - ys[p];
							let pd2 = px * px + py * py;
							if (pd2 < 1) pd2 = 1;
							const inv = REPULSION / (pd2 * Math.sqrt(pd2));
							fx += px * inv;
							fy += py * inv;
						}
					}
				} else {
					const b = childBase[node];
					stack[sp++] = b;
					stack[sp++] = b + 1;
					stack[sp++] = b + 2;
					stack[sp++] = b + 3;
				}
			}
			vx[i] += fx;
			vy[i] += fy;
		}

		// Spring attraction along links.
		for (let e = 0; e < edgeCount; e++) {
			const a = edgeSrc[e];
			const b = edgeDst[e];
			if (a === b) continue;
			const dx = xs[b] - xs[a];
			const dy = ys[b] - ys[a];
			const dist = Math.sqrt(dx * dx + dy * dy) || 1;
			const force = ((dist - SPRING_REST) * SPRING_K) / dist;
			const fx = dx * force;
			const fy = dy * force;
			vx[a] += fx;
			vy[a] += fy;
			vx[b] -= fx;
			vy[b] -= fy;
		}

		// Gravity, integrate, damp, clamp.
		let maxDisp2 = 0;
		for (let i = 0; i < n; i++) {
			const ax = vx[i] + (CX - xs[i]) * GRAVITY;
			const ay = vy[i] + (CY - ys[i]) * GRAVITY;
			let px = xs[i] + ax;
			let py = ys[i] + ay;
			if (px < MIN_X) px = MIN_X;
			else if (px > MAX_X) px = MAX_X;
			if (py < MIN_Y) py = MIN_Y;
			else if (py > MAX_Y) py = MAX_Y;
			const ddx = px - xs[i];
			const ddy = py - ys[i];
			const disp2 = ddx * ddx + ddy * ddy;
			if (disp2 > maxDisp2) maxDisp2 = disp2;
			xs[i] = px;
			ys[i] = py;
			vx[i] = ax * DAMPING;
			vy[i] = ay * DAMPING;
		}

		if (iterations >= minIterations && maxDisp2 < SETTLE_EPS2) break;
	}

	const x = new Float32Array(n);
	const y = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		x[i] = xs[i];
		y[i] = ys[i];
	}
	return { x, y, iterations };
}
