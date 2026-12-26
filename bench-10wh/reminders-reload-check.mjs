// Checks the ss-reminders-notified persistence bug: fires first check, reloads,
// counts notifications fired again after reload (baseline trims to 200 keys).
// Usage: node reminders-reload-check.mjs <baseURL> <label>
import { chromium } from "/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs";

const [base = "http://localhost:3970", label = "reload"] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await fetch(base + "/api/settings", {
	method: "PUT",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify({ reminders_enabled: "true" }),
});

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
		Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true });
	} catch {}
	try {
		Object.defineProperty(navigator, "serviceWorker", {
			value: { getRegistration: async () => null },
			configurable: true,
		});
	} catch {}
});
const page = await context.newPage();
async function firstCheckCount() {
	const start = Date.now();
	while (Date.now() - start < 60000) {
		const n = await page.evaluate(() => window.__notifications.length);
		if (n > 0) {
			await sleep(1500);
			return await page.evaluate(() => window.__notifications.length);
		}
		await sleep(250);
	}
	return await page.evaluate(() => window.__notifications.length);
}
await page.goto(base + "/", { waitUntil: "domcontentloaded", timeout: 180000 });
await page.waitForSelector(".sidebar", { timeout: 120000 });
const firstLoad = await firstCheckCount();
const stored = await page.evaluate(
	() => JSON.parse(localStorage.getItem("ss-reminders-notified") || "[]").length,
);
await page.reload({ waitUntil: "domcontentloaded", timeout: 180000 });
await page.waitForSelector(".sidebar", { timeout: 120000 });
await sleep(3000);
// Give the reloaded hook time to run its first check.
const start = Date.now();
let afterReload = 0;
while (Date.now() - start < 20000) {
	afterReload = await page.evaluate(() => window.__notifications.length);
	if (afterReload > 0) break;
	await sleep(250);
}
await sleep(1000);
afterReload = await page.evaluate(() => window.__notifications.length);
console.log(
	JSON.stringify({ label, firstLoadNotifications: firstLoad, storedKeys: stored, notificationsAfterReload: afterReload }, null, 2),
);
await browser.close();
