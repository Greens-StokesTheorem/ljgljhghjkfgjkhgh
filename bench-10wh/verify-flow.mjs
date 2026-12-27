// Correctness check for the capped link picker on a large dataset:
// search finds a target outside the first 50 rows, clicking creates the link,
// the UI reflects it, and the link is removed afterwards.
// Usage: node bench-10wh/verify-flow.mjs --url http://localhost:3988 \
//   --source <note-id> --query "Page 0004 consectetur" --target <target-id>
import { chromium } from '/Users/autumn/Documents/syncedspace/node_modules/playwright/index.mjs';

const args = Object.fromEntries(
	process.argv.slice(2).reduce((acc, a, i, arr) => {
		if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1]]);
		return acc;
	}, []),
);
const URL_ = args.url || 'http://localhost:3988';
const SOURCE = args.source;
const TARGET = args.target;
const QUERY = args.query;
const api = (p, opts) => fetch(`${URL_}/api${p}`, opts);

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
await page.goto(`${URL_}/entity/${SOURCE}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForSelector('.entity-detail .detail-action', { timeout: 120000 });
await page.waitForTimeout(1200);

const linksBtn = () =>
	page.evaluate(
		() =>
			[...document.querySelectorAll('.detail-action')]
				.find((b) => b.textContent.trim().startsWith('Links'))
				?.textContent.trim(),
	);
const before = await linksBtn();

await page.locator('.detail-action', { hasText: 'Links' }).click();
await page.waitForSelector('.link-dropdown-item');
const total = await page.locator('.link-dropdown-item').count();
const countLine = await page.locator('.link-dropdown-count').textContent();

await page.locator('.link-dropdown-search').fill(QUERY);
await page.waitForFunction(
	(q) => {
		const items = [...document.querySelectorAll('.link-dropdown-item')];
		return items.length > 0 && items.every((i) => i.textContent.toLowerCase().includes(q.toLowerCase()));
	},
	QUERY,
);
const afterSearch = await page.locator('.link-dropdown-item').count();
const firstText = await page.locator('.link-dropdown-item').first().textContent();

// Non-matching search shows the empty state.
await page.locator('.link-dropdown-search').fill('zzz-definitely-no-match-xyz');
await page.waitForSelector('.link-dropdown-empty');
const emptyText = await page.locator('.link-dropdown-empty').textContent();
const emptyRows = await page.locator('.link-dropdown-item').count();

// Back to the target, click to link.
await page.locator('.link-dropdown-search').fill(QUERY);
await page.waitForSelector('.link-dropdown-item');
await page.locator('.link-dropdown-item').first().click();
await page.waitForSelector('.link-dropdown-menu', { state: 'detached' });
await page.waitForFunction(
	(prev) => {
		const b = [...document.querySelectorAll('.detail-action')].find((x) =>
			x.textContent.trim().startsWith('Links'),
		);
		return b && b.textContent.trim() !== prev;
	},
	before,
	{ timeout: 10000 },
);
const afterLink = await linksBtn();
const src = await (await api(`/entities/${SOURCE}`)).json();
const linked = src.links.some((l) => l.id === TARGET);
const tgt = await (await api(`/entities/${TARGET}`)).json();
const backlinked = tgt.backlinks.some((l) => l.id === SOURCE);

// Cleanup: remove the link.
const del = await api('/entities/links', {
	method: 'DELETE',
	headers: { 'Content-Type': 'application/json' },
	body: JSON.stringify({ sourceId: SOURCE, targetId: TARGET }),
});
const src2 = await (await api(`/entities/${SOURCE}`)).json();
const cleaned = !src2.links.some((l) => l.id === TARGET);

console.log(
	JSON.stringify(
		{
			before,
			renderedRows: total,
			countLine,
			searchQuery: QUERY,
			searchRows: afterSearch,
			firstResult: firstText?.trim(),
			emptyText,
			emptyRows,
			afterLink,
			linked,
			backlinked,
			cleanupStatus: del.status,
			cleaned,
		},
		null,
		2,
	),
);
await browser.close();
