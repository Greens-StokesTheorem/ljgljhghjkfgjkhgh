// HSL color system for category & event colors.
//
// Only the HUE is meaningful. Saturation + lightness are pinned by the theme
// via the --ev-s / --ev-l tokens (light: deep tones, dark: lifted tones), so
// any hue picked here automatically stays on-brand in both themes — the hues
// vary, everything else stays constant.

// The pickable palette: evenly spread hues (12 stops).
export const HUES = [0, 18, 38, 55, 90, 145, 175, 205, 235, 262, 292, 330];

// Default hue for calendar event blocks when neither the event nor its
// category has a color (coral — matches --accent-2's family).
export const DEFAULT_EVENT_HUE = 4;

// Roll a random hue from the palette — new events get one so a fresh
// calendar isn't a wall of default coral.
export function rollEventColor() {
	return toHsl(HUES[Math.floor(Math.random() * HUES.length)]);
}

export function toHsl(hue) {
	return `hsl(${Math.round(((hue % 360) + 360) % 360)} var(--ev-s) var(--ev-l))`;
}

// Fixed-color variant (no theme vars) — for places that render outside the
// app's CSS scope or need a literal string. Mirrors the light theme's pins.
export function toHslFixed(hue) {
	return `hsl(${Math.round(((hue % 360) + 360) % 360)} 80% 45%)`;
}

// Extract the hue from a stored color. Accepts hsl()/hsla() strings (the
// native format) and legacy hex swatches so old categories keep working.
// Near-gray hexes (chroma < 0.1) return null → muted gray fallback.
export function hueOf(color) {
	const s = String(color || '').trim();
	let m = /^hsla?\(\s*([\d.]+)/i.exec(s);
	if (m) return ((parseFloat(m[1]) % 360) + 360) % 360;
	m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
	if (m) {
		let hex = m[1];
		if (hex.length === 3)
			hex = hex
				.split('')
				.map((c) => c + c)
				.join('');
		const r = parseInt(hex.slice(0, 2), 16) / 255;
		const g = parseInt(hex.slice(2, 4), 16) / 255;
		const b = parseInt(hex.slice(4, 6), 16) / 255;
		const max = Math.max(r, g, b);
		const min = Math.min(r, g, b);
		const d = max - min;
		if (d < 0.1) return null;
		let h;
		if (max === r) h = ((g - b) / d) % 6;
		else if (max === g) h = (b - r) / d + 2;
		else h = (r - g) / d + 4;
		return (((h * 60) % 360) + 360) % 360;
	}
	return null;
}

const GRAY = 'hsl(180 8% 55%)';

// Color for a category dot: hue repinned to the theme's S/L, gray when unset.
export function catColor(cat) {
	const h = hueOf(cat?.color);
	return h === null ? GRAY : `hsl(${Math.round(h)} var(--ev-s) var(--ev-l))`;
}

// Hue for an entity: its own color wins, then its category's, else null.
export function entityHue(ent, cat) {
	return hueOf(ent?.color) ?? hueOf(cat?.color);
}

// Dot color from an entity (+ optional category fallback).
export function entityDotColor(ent, cat) {
	const h = entityHue(ent, cat);
	return h === null ? GRAY : `hsl(${Math.round(h)} var(--ev-s) var(--ev-l))`;
}
