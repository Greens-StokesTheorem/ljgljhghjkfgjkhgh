#!/usr/bin/env node
// 10WH css-idle: measure idle Dashboard layout/style/animation work.
// usage: node bench-10wh/css-idle-bench.mjs <baseUrl> [idleSeconds] [--json]
// Exits after printing one JSON blob (and a readable summary to stderr).
import { chromium } from "/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs";

const url = process.argv[2] || "http://localhost:3978";
const idleSeconds = Number(process.argv[3] || 20);
const jsonOnly = process.argv.includes("--json");

const LAYOUT_PROPS = new Set([
	"top", "left", "right", "bottom", "width", "height", "min-width", "min-height",
	"max-width", "max-height", "margin", "margin-top", "margin-left", "margin-right",
	"margin-bottom", "padding", "padding-top", "padding-left", "padding-right",
	"padding-bottom", "border-width", "font-size", "line-height", "flex", "flex-basis",
	"grid-template-columns", "grid-template-rows", "inset",
]);

const browser = await chromium.launch({ headless: true });

async function measure({ label, reducedMotion = false, hiddenTab = false }) {
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const page = await context.newPage();
	if (reducedMotion) await page.emulateMedia({ reducedMotion: "reduce" });
	const cdp = await context.newCDPSession(page);
	await cdp.send("Performance.enable");
	await page.goto(url + "/", { waitUntil: "networkidle" });
	await page.waitForSelector(".countdown-item.usa", { timeout: 15000 });
	await page.waitForSelector(".countdown-item.thanks", { timeout: 15000 });
	await page.waitForTimeout(2000);

	// Long-task observer injected before the measurement window.
	await page.evaluate(() => {
		window.__lt = { count: 0, total: 0, max: 0 };
		try {
			new PerformanceObserver((list) => {
				for (const e of list.getEntries()) {
					window.__lt.count++;
					window.__lt.total += e.duration;
					window.__lt.max = Math.max(window.__lt.max, e.duration);
				}
			}).observe({ entryTypes: ["longtask"] });
		} catch {}
	});

	// Snapshot animation descriptors + a leaf's computed style twice to prove motion.
	const animInfo = await page.evaluate((layoutProps) => {
		const anims = document.getAnimations({ subtree: true });
		let layoutAnim = 0;
		const names = {};
		const props = {};
		for (const a of anims) {
			const timing = a.effect?.getComputedTiming?.();
			const name = a.animationName || a.transitionProperty || a.constructor.name;
			if (a.playState === "running" || a.playState === "pending") {
				names[name] = (names[name] || 0) + 1;
				const kfs = a.effect?.getKeyframes?.() || [];
				const keys = new Set();
				for (const k of kfs) for (const p of Object.keys(k)) if (p !== "offset" && p !== "computedOffset" && p !== "easing" && p !== "composite") keys.add(p);
				props[name] = [...keys];
				if ([...keys].some((k) => layoutProps.includes(k))) layoutAnim++;
			}
		}
		const leaf = document.querySelector(".thanks-leaves .leaf-1");
		const cs = leaf ? getComputedStyle(leaf) : null;
		const thanks = document.querySelector(".countdown-item.thanks");
		const usa = document.querySelector(".countdown-item.usa");
		return {
			totalAnimations: anims.length,
			runningAnimations: Object.values(names).reduce((a, b) => a + b, 0),
			runningLayoutAnimations: layoutAnim,
			byName: names,
			animatedProps: props,
			leaf: cs ? { top: cs.top, transform: cs.transform, animationName: cs.animationName, willChange: cs.willChange } : null,
			thanksLeavesDisplay: document.querySelector(".thanks-leaves") ? getComputedStyle(document.querySelector(".thanks-leaves")).display : null,
			usaAfterDisplay: usa ? getComputedStyle(usa, "::after").display : null,
			overflow: {
				docScrollW: document.documentElement.scrollWidth,
				docClientW: document.documentElement.clientWidth,
				docScrollH: document.documentElement.scrollHeight,
				docClientH: document.documentElement.clientHeight,
				bodyScrollW: document.body.scrollWidth,
				bodyScrollH: document.body.scrollHeight,
			},
			leafBox: leaf ? (() => { const r = leaf.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })() : null,
		};
	}, [...LAYOUT_PROPS]);

	const transformBefore = await page.evaluate(() => getComputedStyle(document.querySelector(".thanks-leaves .leaf-1") || document.body).transform);

	let m0;
	let lifecycle = "active";
	if (hiddenTab) {
		// Headless Chromium keeps every page visible (bringToFront does not fire
		// visibilitychange), so emulate a backgrounded tab with lifecycle frozen.
		await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
		lifecycle = "frozen";
		await page.waitForTimeout(200);
	}
	const visibility = await page.evaluate(() => document.visibilityState);
	m0 = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
	const t0 = Date.now();
	await page.waitForTimeout(idleSeconds * 1000);
	const t1 = Date.now();
	const m1 = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
	const lt = await page.evaluate(() => window.__lt);
	const transformAfter = await page.evaluate(() => getComputedStyle(document.querySelector(".thanks-leaves .leaf-1") || document.body).transform);

	const keys = [
		"LayoutCount", "RecalcStyleCount", "LayoutDuration", "RecalcStyleDuration",
		"ScriptDuration", "TaskDuration", "TaskOtherDuration", "JSHeapUsedSize",
		"Nodes", "Documents",
	];
	const delta = {};
	for (const k of keys) delta[k] = (m1[k] ?? 0) - (m0[k] ?? 0);
	const wall = (t1 - t0) / 1000;
	const result = {
		label,
		url,
		idleSeconds: wall,
		visibilityState: visibility,
		lifecycle,
		reducedMotion,
		metrics: Object.fromEntries(keys.map((k) => [k, m1[k]])),
		delta: {
			...delta,
			// convenience: rates + percentages
			layoutsPerSec: delta.LayoutCount / wall,
			recalcStylePerSec: delta.RecalcStyleCount / wall,
			taskDurationPct: (delta.TaskDuration / wall) * 100,
			layoutDurationMs: delta.LayoutDuration * 1000,
			recalcStyleDurationMs: delta.RecalcStyleDuration * 1000,
			taskDurationMs: delta.TaskDuration * 1000,
			scriptDurationMs: delta.ScriptDuration * 1000,
			longTasks: lt.count,
			longTaskMaxMs: lt.max,
		},
		animations: animInfo,
		leafTransformChanged: transformBefore !== transformAfter,
		transformBefore,
		transformAfter,
	};
	await context.close();
	return result;
}

const out = { url, idleSeconds, runs: {} };
try {
	const only = process.env.BENCH_ONLY;
	if (!only || only === "idle") out.runs.idle = await measure({ label: "idle" });
	if (!only) {
		out.runs.reducedMotion = await measure({ label: "reducedMotion", reducedMotion: true });
		out.runs.hiddenTab = await measure({ label: "hiddenTab", hiddenTab: true });
	}
} finally {
	await browser.close();
}
if (jsonOnly) {
	console.log(JSON.stringify(out, null, 2));
} else {
	console.log(JSON.stringify(out, null, 2));
}
