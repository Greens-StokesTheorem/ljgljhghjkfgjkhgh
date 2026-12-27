// 10WH notes-virtualization benchmark (before/after).
// Measures /notes on large & huge datasets:
//   load (list-ready, DOM, heap, long tasks, bytes), search typing, search clear,
//   sort toggle, favorite star toggle (UI latency + post-response render latency),
//   scroll sentinel / load-more behavior, list & gallery view switches.
//
// usage:
//   node bench-10wh/notes-virtualization.mjs --port 3987 --label after-huge --cpu 1 \
//        --out bench-10wh/results/notes-virtualization.jsonl
// The page is a real production build served by the backend. Fixture-free; the
// only write is the favorite toggle, which is toggled back to its initial state.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs";

function arg(name, def) {
	const i = process.argv.indexOf("--" + name);
	if (i === -1) return def;
	const v = process.argv[i + 1];
	return v === undefined || v.startsWith("--") ? true : v;
}
const port = arg("port", "3987");
const out = arg("out", "bench-10wh/results/notes-virtualization.jsonl");
const label = arg("label", "run");
const cpuRate = Number(arg("cpu", 1));
const skipFav = arg("skip-fav", false) === true;
// Optional bad condition: after the initial load, throttle network like slow
// 3G (150 ms RTT, 200 kbps down / 100 kbps up) for all interactions.
const slowAfterLoad = arg("slow-after-load", false) === true;

const INSTRUMENT = `(() => {
  const B = { longtasks: [], fcp: 0, cls: 0, inflight: 0, fetchCount: 0, lastActivity: performance.now(), errors: [], respLog: [], starToggles: [] };
  window.__bench = B;
  const touch = () => { B.lastActivity = performance.now(); };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { B.longtasks.push({ start: e.startTime, dur: e.duration }); touch(); } }).observe({ type: 'longtask', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') B.fcp = e.startTime; }).observe({ type: 'paint', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) B.cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch {}
  const origFetch = window.fetch;
  window.fetch = function (...a) {
    B.inflight++; B.fetchCount++; touch();
    let p;
    try { p = origFetch.apply(this, a); } catch (e) { B.inflight--; touch(); throw e; }
    B.lastFetchStart = performance.now();
    return Promise.resolve(p).finally(() => { B.inflight--; touch(); });
  };
  const origJson = Response.prototype.json;
  Response.prototype.json = function (...a) {
    const url = this.url || '';
    const t0 = performance.now();
    return origJson.apply(this, a).then((v) => {
      const t1 = performance.now();
      B.respLog.push({ url, t0, t1 });
      if (B.respLog.length > 400) B.respLog.splice(0, 200);
      touch();
      return v;
    });
  };
  window.addEventListener('error', (e) => { B.errors.push(String(e.message || e.error || 'error')); });
  window.addEventListener('unhandledrejection', (e) => { B.errors.push('rejection: ' + String(e.reason)); });
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (t && t.closest && t.closest('.note-star')) B.lastStarClick = performance.now();
  }, true);
  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.target && m.target.classList && m.target.classList.contains('note-star')) {
        B.starToggles.push({ t: performance.now(), on: m.target.classList.contains('on') });
      }
    }
  });
  document.addEventListener('DOMContentLoaded', () => {
    mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
  });
})();`;

const INPUT_TRACK = `
window.__lat = [];
window.addEventListener('keydown', function (e) {
  const t = e.target;
  if (!t || !t.tagName || !['INPUT','TEXTAREA'].includes(t.tagName)) return;
  const t0 = performance.now();
  const lt0 = window.__bench.longtasks.length;
  setTimeout(function () {
    const jsMs = performance.now() - t0;
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      window.__lat.push({ key: e.key, jsMs: +jsMs.toFixed(1), paintMs: +(performance.now() - t0).toFixed(1), lts: window.__bench.longtasks.slice(lt0).map(function (x) { return Math.round(x.dur); }) });
    }); });
  }, 0);
}, true);
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n, d = 1) => +Number(n).toFixed(d);
fs.mkdirSync(path.dirname(out), { recursive: true });
const browser = await chromium.launch({
	headless: true,
	args: [
		"--no-sandbox",
		"--disable-dev-shm-usage",
		"--enable-precise-memory-info",
		"--js-flags=--expose-gc",
	],
});
const records = [];
function save(name, data) {
	const rec = { label, port: String(port), cpuRate, name, ...data };
	records.push(rec);
	fs.appendFileSync(out, JSON.stringify(rec) + "\n");
	console.log(`[${label} cpu${cpuRate}] ${name}: ${JSON.stringify(data)}`);
}

async function newPage() {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	await context.addInitScript({ content: INSTRUMENT + INPUT_TRACK });
	const page = await context.newPage();
	page.setDefaultTimeout(180000);
	const errors = [];
	page.on("pageerror", (e) =>
		errors.push(String(e.message || e).slice(0, 200)),
	);
	const cdp = await context.newCDPSession(page);
	if (cpuRate > 1)
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
	await cdp.send("Network.enable");
	const net = { bytes: 0, reqs: new Map(), byUrl: {} };
	let netActive = true;
	const netReset = () => {
		net.bytes = 0;
		net.byUrl = {};
	};
	cdp.on("Network.requestWillBeSent", (e) => {
		net.reqs.set(e.requestId, {
			url: e.request.url,
			method: e.request.method,
			bytes: 0,
		});
	});
	cdp.on("Network.loadingFinished", (e) => {
		const r = net.reqs.get(e.requestId);
		const bytes = e.encodedDataLength || 0;
		if (!netActive) return;
		net.bytes += bytes;
		if (r) {
			r.bytes = bytes;
			const key = `${r.method} ${r.url.replace(/^https?:\/\/[^/]+/, "")}`;
			net.byUrl[key] = (net.byUrl[key] || 0) + bytes;
		}
	});
	return { context, page, cdp, net, netReset, errors };
}

async function waitQuiet(page, quietMs = 500, maxMs = 120000) {
	const t0 = Date.now();
	let lastLt = -1;
	let lastChange = Date.now();
	while (Date.now() - t0 < maxMs) {
		const r0 = Date.now();
		let s;
		try {
			s = await Promise.race([
				page.evaluate(() => ({
					now: performance.now(),
					lt: window.__bench.longtasks.length,
					ltEnd: window.__bench.longtasks.reduce(
						(m, x) => Math.max(m, x.start + x.dur),
						0,
					),
				})),
				sleep(1500),
			]);
		} catch {
			s = null;
		}
		const rt = Date.now() - r0;
		if (s) {
			if (s.lt !== lastLt) {
				lastLt = s.lt;
				lastChange = Date.now();
			}
			if (
				Date.now() - lastChange >= quietMs &&
				rt < 400 &&
				s.now >= s.ltEnd
			)
				return { waitedMs: Date.now() - t0 };
		}
		await sleep(80);
	}
	return { waitedMs: Date.now() - t0, timedOut: true };
}

async function waitSettled(
	page,
	{ quietMs = 800, minMs = 400, maxMs = 240000 } = {},
) {
	const t0 = Date.now();
	let last = null;
	while (Date.now() - t0 < maxMs) {
		const snap = await Promise.race([
			page.evaluate(() => {
				const B = window.__bench;
				return {
					now: performance.now(),
					lastActivity: B.lastActivity,
					inflight: B.inflight,
					fetchCount: B.fetchCount,
					lt: B.longtasks.length,
					ltEnd: B.longtasks.reduce(
						(m, x) => Math.max(m, x.start + x.dur),
						0,
					),
				};
			}),
			sleep(1500),
		]);
		if (snap) {
			last = snap;
			const ref = Math.max(snap.lastActivity, snap.ltEnd);
			if (
				snap.inflight === 0 &&
				snap.now - ref >= quietMs &&
				snap.now >= minMs &&
				snap.fetchCount > 0
			)
				return { settled: true, waitedMs: Date.now() - t0 };
		}
		await sleep(120);
	}
	return { settled: false, waitedMs: Date.now() - t0, snap: last };
}

async function pageStats(page, gc = false) {
	const raw = await page.evaluate((gc) => {
		if (gc && typeof window.gc === "function") {
			try {
				window.gc();
				window.gc();
			} catch {}
		}
		const countEl = document.querySelector(".notes-count");
		const countText = countEl ? countEl.textContent.trim() : "";
		const m = countText.match(/(\d[\d,]*)\s+notes/);
		const total = m ? Number(m[1].replace(/,/g, "")) : null;
		const q = (sel) => document.querySelectorAll(sel).length;
		const cards = q(".note-card");
		const listRows = q(".note-list-row");
		const gallery = q(".gallery-card");
		const container = document.querySelector(
			".notes-grid, .notes-list, .notes-gallery",
		);
		return {
			domNodes: q("*"),
			mainDomNodes: document.querySelectorAll(".main-content *").length,
			notesDomNodes: container
				? container.querySelectorAll("*").length
				: 0,
			noteCards: cards,
			noteListRows: listRows,
			galleryCards: gallery,
			treeRows: q(".tree-row"),
			totalNotes: total,
			countText,
			loadMore: q(".notes-loadmore"),
			heapUsedMB: performance.memory
				? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1)
				: null,
			heapTotalMB: performance.memory
				? +(performance.memory.totalJSHeapSize / 1048576).toFixed(1)
				: null,
			scrollHeight: document.documentElement.scrollHeight,
		};
	}, gc);
	return raw;
}

async function longTasks(page, n) {
	return page.evaluate((n) => {
		const lts = window.__bench.longtasks
			.slice(n)
			.map((x) => Math.round(x.dur));
		return {
			longtasks: lts.slice(0, 10),
			longtaskCount: lts.length,
			longtaskTotalMs: lts.reduce((a, b) => a + b, 0),
			longtaskMaxMs: Math.max(0, ...lts),
		};
	}, n);
}

function readLat(lat) {
	const paint = lat.map((x) => x.paintMs).filter((x) => x > 0);
	const js = lat.map((x) => x.jsMs).filter((x) => x > 0);
	const avg = (a) =>
		a.length ? +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(1) : 0;
	const max = (a) => (a.length ? Math.max(...a) : 0);
	return {
		count: lat.length,
		jsAvgMs: avg(js),
		jsMaxMs: max(js),
		paintAvgMs: avg(paint),
		paintMaxMs: max(paint),
		perKey: lat.map((x) => ({
			key: x.key,
			js: x.jsMs,
			paint: x.paintMs,
			lts: x.lts,
		})),
	};
}

async function loadAndSettle(page, p) {
	const t0 = Date.now();
	await page.goto(`http://localhost:${port}${p}`, {
		waitUntil: "commit",
		timeout: 30000,
	});
	await page.waitForSelector(".note-card, .note-list-row, .gallery-card", {
		state: "attached",
		timeout: 240000,
	});
	const listReadyMs = Date.now() - t0;
	const s = await waitSettled(page, { maxMs: 240000, quietMs: 800 });
	return { wallMs: Date.now() - t0, listReadyMs, settled: s.settled };
}

async function action(page, fn, opts = {}) {
	await waitQuiet(page, 400, 60000);
	const n = await page.evaluate(() => window.__bench.longtasks.length);
	const w0 = Date.now();
	await fn();
	let waitErr = null;
	if (opts.waitFor) {
		try {
			await page.waitForSelector(opts.waitFor, {
				timeout: opts.timeout || 60000,
			});
		} catch (e) {
			waitErr = String(e.message || e).slice(0, 100);
		}
	}
	const q = await waitQuiet(page, opts.quietMs ?? 600, opts.maxMs ?? 120000);
	const lts = await longTasks(page, n);
	return {
		wallMs: Date.now() - w0,
		timedOut: !!q.timedOut,
		waitErr,
		...lts,
		...(await pageStats(page)),
	};
}

// ---------------- run ----------------
{
	const { context, page, cdp, net, netReset, errors } = await newPage();
	netReset();
	const load = await loadAndSettle(page, "/notes");
	const stats = await pageStats(page, true);
	const lts0 = await page.evaluate(() =>
		window.__bench.longtasks.map((x) => Math.round(x.dur)),
	);
	save("load", {
		...load,
		...stats,
		renderedCards:
			stats.noteCards + stats.noteListRows + stats.galleryCards,
		totalBytes: net.bytes,
		byUrl: net.byUrl,
		fetchCount: await page.evaluate(() => window.__bench.fetchCount),
		longtaskTotalMs: lts0.reduce((a, b) => a + b, 0),
		longtaskMaxMs: Math.max(0, ...lts0),
		longtasks: lts0.slice(0, 12),
		errors: [...errors],
	});

	if (slowAfterLoad) {
		await cdp.send("Network.emulateNetworkConditions", {
			offline: false,
			latency: 150,
			downloadThroughput: (200 * 1024) / 8,
			uploadThroughput: (100 * 1024) / 8,
		});
		save("net:slow", {
			latencyMs: 150,
			downloadKbps: 200,
			uploadKbps: 100,
		});
	}
	// ---- search typing 9 keys ('lattice s') ----
	const nLT0 = await page.evaluate(() => {
		window.__lat = [];
		return window.__bench.longtasks.length;
	});
	const tw0 = Date.now();
	await page.click(".notes-primary-search input");
	await page.keyboard.type("lattice s", { delay: 120 });
	await waitQuiet(page, 800, 120000);
	const typing = readLat(
		await page.evaluate(() => {
			const l = window.__lat || [];
			window.__lat = [];
			return l;
		}),
	);
	const afterTyping = await pageStats(page, true);
	const ltTyping = await longTasks(page, nLT0);
	save("search:type9", {
		wallMs: Date.now() - tw0,
		...typing,
		...ltTyping,
		renderedCards:
			afterTyping.noteCards +
			afterTyping.noteListRows +
			afterTyping.galleryCards,
		countText: afterTyping.countText,
		domNodes: afterTyping.domNodes,
		heapUsedMB: afterTyping.heapUsedMB,
	});

	// ---- clear search ----
	const clearN = await page.evaluate(() => window.__bench.longtasks.length);
	const cw0 = Date.now();
	await page.fill(".notes-primary-search input", "");
	await waitQuiet(page, 800, 120000);
	const clearLt = await longTasks(page, clearN);
	const afterClear = await pageStats(page, true);
	save("search:clear", {
		wallMs: Date.now() - cw0,
		...clearLt,
		...afterClear,
		renderedCards:
			afterClear.noteCards +
			afterClear.noteListRows +
			afterClear.galleryCards,
	});

	// ---- sort direction toggle ----
	const sortRes = await action(page, () => page.click(".notes-sort-dir"), {
		quietMs: 700,
	});
	save("sort:dir", {
		...sortRes,
		renderedCards:
			sortRes.noteCards + sortRes.noteListRows + sortRes.galleryCards,
	});
	// restore descending sort (updated_at desc) so the first card stays first after favorite updates updated_at
	await page.click(".notes-sort-dir");
	await waitQuiet(page, 600, 120000);

	// ---- scroll sentinel / load-more ----
	await waitQuiet(page, 400, 60000);
	const scrollRes = await page.evaluate(async () => {
		const sc = document.querySelector(".main-content");
		const target =
			sc && sc.scrollHeight > sc.clientHeight + 50
				? sc
				: document.scrollingElement;
		const y0 = target.scrollTop;
		target.scrollTop = 0;
		await new Promise((r) => setTimeout(r, 250));
		const before = document.querySelectorAll(".note-card").length;
		const hasLoadMore = !!document.querySelector(".notes-loadmore");
		const t0 = performance.now();
		target.scrollTop = target.scrollHeight;
		window.dispatchEvent(new Event("scroll"));
		let after = before;
		const deadline = performance.now() + 15000;
		while (performance.now() < deadline) {
			await new Promise((r) => setTimeout(r, 100));
			after = document.querySelectorAll(".note-card").length;
			if (after > before) break;
		}
		const loadMs = +(performance.now() - t0).toFixed(1);
		return {
			scroller: target === sc ? ".main-content" : "document",
			scrollHeight: target.scrollHeight,
			cardsBefore: before,
			cardsAfter: after,
			appended: after - before,
			hasLoadMore,
			loadMs: after > before ? loadMs : null,
			scrollTopRestored: y0,
		};
	});
	const nScroll = await page.evaluate(() => window.__bench.longtasks.length);
	await waitQuiet(page, 500, 60000);
	const scrollLt = await longTasks(page, nScroll);
	const scrollStats = await pageStats(page, true);
	save("scroll:sentinel", {
		...scrollRes,
		...scrollLt,
		renderedCards:
			scrollStats.noteCards +
			scrollStats.noteListRows +
			scrollStats.galleryCards,
		domNodes: scrollStats.domNodes,
		mainDomNodes: scrollStats.mainDomNodes,
		notesDomNodes: scrollStats.notesDomNodes,
		heapUsedMB: scrollStats.heapUsedMB,
		scrollHeightAfter: scrollStats.scrollHeight,
		loadMoreAfter: await page.evaluate(
			() =>
				document
					.querySelector(".notes-loadmore")
					?.textContent?.trim()
					.replace(/\s+/g, " ") || null,
		),
	});
	// back to top
	await page.evaluate(() => {
		const sc = document.querySelector(".main-content");
		(sc && sc.scrollHeight > sc.clientHeight + 50
			? sc
			: document.scrollingElement
		).scrollTop = 0;
		document.scrollingElement.scrollTop = 0;
	});
	await sleep(300);

	// ---- favorite star toggle (2 trials: on, then back off) ----
	if (!skipFav) {
		const favResults = [];
		for (let trial = 0; trial < 2; trial++) {
			await waitQuiet(page, 400, 60000);
			const before = await page.evaluate(() => {
				const star = document.querySelector(".note-card .note-star");
				if (!star) return null;
				star.dataset.benchStar = "1";
				return {
					on: star.classList.contains("on"),
					lts: window.__bench.longtasks.length,
					starToggles: window.__bench.starToggles.length,
					respLog: window.__bench.respLog.length,
				};
			});
			if (!before) break;
			netReset();
			const w0 = Date.now();
			let toggled = false;
			let phaseError = null;
			try {
				await page
					.locator('.note-star[data-bench-star="1"]')
					.click({ timeout: 60000 });
				try {
					await page.waitForFunction(
						(prevOn) => {
							const s = document.querySelector(
								'.note-star[data-bench-star="1"]',
							);
							return s && s.classList.contains("on") !== prevOn;
						},
						before.on,
						{ timeout: 120000, polling: 50 },
					);
					toggled = true;
				} catch {}
			} catch (e) {
				phaseError = String(e.message || e).slice(0, 200);
			}
			const uiMs = Date.now() - w0;
			if (phaseError) {
				favResults.push({
					trial,
					initialOn: before.on,
					toggled: false,
					uiMs,
					error: phaseError,
				});
				break;
			}
			const q = await waitQuiet(page, 700, 240000);
			const afterRaw = await page.evaluate(
				({ lts, starToggles, respLog }) => {
					const B = window.__bench;
					const toggles = B.starToggles.slice(starToggles);
					const clicks = B.lastStarClick;
					const notesResp = B.respLog
						.slice(respLog)
						.filter((r) => /\/api\/entities\?type=note/.test(r.url))
						.sort((a, b) => b.t1 - a.t1);
					const jsonEnd = notesResp[0]?.t1 ?? null;
					const firstToggle = toggles[0] || null;
					const ltsNew = B.longtasks
						.slice(lts)
						.map((x) => Math.round(x.dur));
					const s = document.querySelector(
						'.note-star[data-bench-star="1"]',
					);
					return {
						onAfter: s ? s.classList.contains("on") : null,
						toggled: !!firstToggle,
						clickToToggleMs:
							firstToggle && clicks
								? +(firstToggle.t - clicks).toFixed(1)
								: null,
						postParseRenderMs:
							firstToggle && jsonEnd
								? +(firstToggle.t - jsonEnd).toFixed(1)
								: null,
						jsonEndAfterClickMs:
							jsonEnd && clicks
								? +(jsonEnd - clicks).toFixed(1)
								: null,
						noteFetchCount: notesResp.length,
						longtasks: ltsNew.slice(0, 10),
						longtaskCount: ltsNew.length,
						longtaskTotalMs: ltsNew.reduce((a, b) => a + b, 0),
						longtaskMaxMs: Math.max(0, ...ltsNew),
					};
				},
				{
					lts: before.lts,
					starToggles: before.starToggles,
					respLog: before.respLog,
				},
			);
			const st = await pageStats(page, true);
			favResults.push({
				trial,
				initialOn: before.on,
				toggled,
				uiMs,
				quietWallMs: Date.now() - w0,
				timedOut: !!q.timedOut,
				...afterRaw,
				apiBytes: net.bytes,
				byUrl: net.byUrl,
				renderedCards: st.noteCards + st.noteListRows + st.galleryCards,
				domNodes: st.domNodes,
				mainDomNodes: st.mainDomNodes,
				heapUsedMB: st.heapUsedMB,
				scrollHeight: st.scrollHeight,
			});
			// clear attribute for next trial (re-marked each trial)
			await page.evaluate(() =>
				document
					.querySelector('.note-star[data-bench-star="1"]')
					?.removeAttribute("data-bench-star"),
			);
		}
		save("favorite:toggle", { trials: favResults, errors: [...errors] });
	}

	// ---- view switches (same page; localStorage reset not needed) ----
	await page.evaluate(() => {
		const sc = document.querySelector(".main-content");
		(sc && sc.scrollHeight > sc.clientHeight + 50
			? sc
			: document.scrollingElement
		).scrollTop = 0;
	});
	for (const [viewName, selector, success] of [
		["list", 'button[title="List view"]', ".note-list-row"],
		["gallery", 'button[title="Gallery view"]', ".gallery-card"],
		["grid", 'button[title="Grid view"]', ".note-card"],
	]) {
		try {
			await waitQuiet(page, 400, 60000);
			const res = await action(
				page,
				() => page.click(selector, { timeout: 30000 }),
				{
					waitFor: success,
					quietMs: 700,
				},
			);
			save(`view:${viewName}`, {
				...res,
				renderedCards:
					res.noteCards + res.noteListRows + res.galleryCards,
			});
		} catch (e) {
			save(`view:${viewName}`, {
				error: String(e.message || e).slice(0, 200),
			});
		}
	}

	save("errors", { errors: [...errors] });
	await context.close();
}
await browser.close();
