// Browser probe for the reminders poll: forces Notification.permission to
// 'granted', enables the reminders setting on the target env, loads the app,
// then records every /api request (URL, method, encoded wire bytes) for
// <seconds> — long enough to catch at least one 60 s poll tick.
// Usage: node reminders-browser-probe.mjs <baseURL> <label> [seconds=66]
import { chromium } from "/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs";

const [base = "http://localhost:3969", label = "probe", secsArg = "66"] =
	process.argv.slice(2);
const secs = Number(secsArg);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Enable reminders in the target env's settings (scratch env copy only).
const setRes = await fetch(base + "/api/settings", {
	method: "PUT",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify({ reminders_enabled: "true" }),
});
if (!setRes.ok) throw new Error("failed to enable reminders setting");

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript(() => {
	window.__notifications = [];
	class FakeNotification {
		static get permission() {
			return "granted";
		}
		constructor(title, opts) {
			window.__notifications.push({ title, opts });
		}
	}
	try {
		Object.defineProperty(window, "Notification", {
			value: FakeNotification,
			configurable: true,
		});
	} catch {}
	try {
		Object.defineProperty(navigator, "serviceWorker", {
			value: { getRegistration: async () => null },
			configurable: true,
		});
	} catch {}
});
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
await cdp.send("Network.enable");
const reqs = [];
const byId = new Map();
cdp.on("Network.requestWillBeSent", (e) => {
	const u = e.request.url.replace(base, "");
	if (!u.startsWith("/api/")) return;
	const rec = { at: Date.now(), url: u, method: e.request.method, bytes: 0 };
	reqs.push(rec);
	byId.set(e.requestId, rec);
});
cdp.on("Network.loadingFinished", (e) => {
	const r = byId.get(e.requestId);
	if (r) r.bytes = e.encodedDataLength;
});

await page.goto(base + "/", { waitUntil: "domcontentloaded", timeout: 180000 });
await page.waitForSelector(".sidebar", { timeout: 120000 });
// Wait for the hook's first check to land (it fires once settings load and the
// page settles), then start the measured window so we capture the next tick.
const waitStart = Date.now();
while (Date.now() - waitStart < 45000) {
	if (await page.evaluate(() => window.__notifications.length > 0)) break;
	await sleep(250);
}
await sleep(1000);
const beforeClear = await page.evaluate(() => window.__notifications.length);
await page.evaluate(() => {
	window.__notifications = [];
});
const t0 = Date.now();
reqs.length = 0;
await sleep(secs * 1000);
const api = reqs.map((r) => ({
	at: +((r.at - t0) / 1000).toFixed(1),
	url: r.url.slice(0, 60),
	method: r.method,
	bytes: r.bytes,
}));
const pol = api.filter(
	(r) => r.url.startsWith("/api/entities") || r.url.startsWith("/api/reminders"),
);
const sum = (arr) => arr.reduce((a, b) => a + b.bytes, 0);
const byUrl = {};
for (const r of api) byUrl[r.url.split("?")[0]] = (byUrl[r.url.split("?")[0]] || 0) + 1;
console.log(
	JSON.stringify(
		{
			label,
			base,
			windowSeconds: secs,
			notificationsOnFirstEnable: beforeClear,
			notificationsDuringWindow: await page.evaluate(() => window.__notifications.length),
			pollRequests: pol.map((r) => ({ at: r.at, url: r.url, bytes: r.bytes })),
			pollBytesTotal: sum(pol),
			byUrl,
		},
		null,
		2,
	),
);
await browser.close();
