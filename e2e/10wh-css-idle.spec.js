import { test, expect } from "@playwright/test";

// The two pinned yearly countdown cards animate forever on the Dashboard. They
// must do so on the compositor (transform/opacity only) so an idle tab does no
// layout work, and stop entirely when the user prefers reduced motion.
// Read-only test: creates nothing, deletes nothing.

const LAYOUT_PROPS = new Set([
	"top",
	"left",
	"right",
	"bottom",
	"width",
	"height",
	"min-width",
	"min-height",
	"max-width",
	"max-height",
	"margin",
	"margin-top",
	"margin-left",
	"margin-right",
	"margin-bottom",
	"padding",
	"padding-top",
	"padding-left",
	"padding-right",
	"padding-bottom",
	"border-width",
	"font-size",
	"line-height",
	"flex",
	"flex-basis",
	"grid-template-columns",
	"grid-template-rows",
	"inset",
]);

test("yearly countdown artwork animates on the compositor, not layout", async ({ page }) => {
	await page.goto("/");
	await expect(page.locator(".countdown-item.thanks")).toBeVisible();
	await expect(page.locator(".countdown-item.usa")).toBeVisible();
	await expect(page.locator(".thanks-leaves .leaf")).toHaveCount(3);
	await expect(page.locator(".usa-sparkles .spark")).toHaveCount(3);
	// Let the delayed sparkles finish their delay so every artwork animation is running.
	await page.waitForTimeout(2000);

	const before = await page.evaluate(() => {
		const running = document
			.getAnimations({ subtree: true })
			.filter((a) => a.playState === "running" || a.playState === "pending");
		const byName = {};
		const animatedKeys = {};
		for (const a of running) {
			const name = a.animationName;
			if (!name) continue;
			byName[name] = (byName[name] || 0) + 1;
			const keys = new Set();
			for (const k of a.effect.getKeyframes()) {
				for (const p of Object.keys(k)) {
					if (!["offset", "computedOffset", "easing", "composite"].includes(p)) keys.add(p);
				}
			}
			animatedKeys[name] = [...new Set([...(animatedKeys[name] || []), ...keys])];
		}
		const leaf = document.querySelector(".thanks-leaves .leaf-1");
		const cs = leaf ? getComputedStyle(leaf) : null;
		const usaAfter = getComputedStyle(document.querySelector(".countdown-item.usa"), "::after");
		return {
			byName,
			animatedKeys,
			leafTop: cs?.top,
			leafTransform: cs?.transform,
			usaAfterContent: usaAfter.content,
			docScrollW: document.documentElement.scrollWidth,
			docClientW: document.documentElement.clientWidth,
		};
	});

	expect(before.byName["leaf-fall"]).toBe(3);
	expect(before.byName["usa-twinkle"]).toBe(3);
	expect(before.byName["usa-boom"]).toBe(1);
	for (const [name, keys] of Object.entries(before.animatedKeys)) {
		for (const k of keys) {
			expect(LAYOUT_PROPS.has(k), `${name} must not animate layout property ${k}`).toBe(false);
		}
	}
	expect(before.animatedKeys["leaf-fall"]).not.toContain("top");
	expect(before.usaAfterContent).toContain("🎆");
	// Leaves fall via transform while their static `top` stays put.
	expect(before.leafTransform).not.toBe("none");
	expect(before.docScrollW).toBeLessThanOrEqual(before.docClientW);

	await page.waitForTimeout(350);
	const after = await page.evaluate(() => {
		const cs = getComputedStyle(document.querySelector(".thanks-leaves .leaf-1"));
		return { top: cs.top, transform: cs.transform };
	});
	expect(after.top).toBe(before.leafTop);
	expect(after.transform).not.toBe(before.leafTransform);
});

test("prefers-reduced-motion disables countdown artwork animation", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/");
	await expect(page.locator(".countdown-item.thanks")).toBeVisible();
	await expect(page.locator(".countdown-item.usa")).toBeVisible();
	await expect(page.locator(".thanks-leaves")).toBeHidden();
	await expect(page.locator(".usa-sparkles")).toBeHidden();
	const state = await page.evaluate(() => {
		const running = document
			.getAnimations({ subtree: true })
			.filter((a) => a.playState === "running" || a.playState === "pending")
			.map((a) => a.animationName || a.transitionProperty)
			.filter(Boolean);
		const leaf = document.querySelector(".thanks-leaves .leaf-1");
		const usa = document.querySelector(".countdown-item.usa");
		return {
			running,
			leafAnimation: leaf ? getComputedStyle(leaf).animationName : null,
			usaAfterDisplay: usa ? getComputedStyle(usa, "::after").display : null,
			usaAfterAnimation: usa ? getComputedStyle(usa, "::after").animationName : null,
			sparkAnimation: getComputedStyle(document.querySelector(".usa-sparkles .spark")).animationName,
		};
	});
	expect(
		state.running.filter((n) => ["leaf-fall", "leaf-fall-px", "usa-boom", "usa-twinkle"].includes(n)),
	).toEqual([]);
	expect(state.leafAnimation).toBe("none");
	expect(state.usaAfterDisplay).toBe("none");
	expect(state.usaAfterAnimation).toBe("none");
	expect(state.sparkAnimation).toBe("none");
});
