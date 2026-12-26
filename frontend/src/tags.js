// Tags are stored as a JSON array string on the entity row. These helpers keep
// the parsing in one place and tolerate both string and array inputs.

export function parseTags(v) {
	if (Array.isArray(v)) return v;
	if (typeof v === 'string' && v.trim()) {
		try {
			const parsed = JSON.parse(v);
			if (Array.isArray(parsed)) return parsed;
		} catch {}
	}
	return [];
}

export function normalizeTags(tags) {
	if (Array.isArray(tags)) {
		return JSON.stringify([...new Set(tags.map((t) => String(t).trim()).filter(Boolean))]);
	}
	return '[]';
}
