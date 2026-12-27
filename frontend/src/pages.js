// Page-key ↔ route map shared by the router, tab URL sync, and initial tab
// hydration (a direct load of /notes etc. opens its page tab in one commit).
export const PAGE_ROUTES = {
	dashboard: '/',
	notes: '/notes',
	board: '/board',
	calendar: '/calendar',
	agenda: '/agenda',
	preview: '/preview',
	changelog: '/changelog',
	daily: '/daily',
	graph: '/graph',
	review: '/review',
	ask: '/ask',
};

export function pageFromPath(pathname) {
	return Object.keys(PAGE_ROUTES).find((page) => PAGE_ROUTES[page] === pathname) || null;
}

export function pageTitle(page) {
	return page.charAt(0).toUpperCase() + page.slice(1);
}
