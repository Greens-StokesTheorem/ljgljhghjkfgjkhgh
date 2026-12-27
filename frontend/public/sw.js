const CACHE = 'syncedspace-v2';
const APP_SHELL = ['/', '/manifest.webmanifest'];
// Vite emits content-hashed filenames under /assets/ using base64url-ish
// hashes (mixed case, digits, "-" and "_"), e.g. editor-DU3islHy.js.
const HASHED_ASSET = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.(js|css)$/;

// Warm the cache with the shell HTML plus every hashed asset it references so
// the very first load is enough to boot offline (the install runs while the
// page is still fetching its first module graph, before the SW controls it).
// Vite lists every lazy route chunk in the entry bundle's preload map, so the
// entry JS is parsed for those filenames and cached as well.
async function precacheShell() {
	const cache = await caches.open(CACHE);
	const res = await fetch('/');
	if (!res.ok) throw new Error('shell fetch failed');
	await cache.put('/', res.clone());
	const html = await res.text();
	const cached = new Set(['/']);
	const pending = new Set(APP_SHELL.filter((url) => url !== '/'));
	for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
		pending.add(m[1]);
	}
	for (const url of [...pending]) {
		if (!url.endsWith('.js')) continue;
		try {
			const r = await fetch(url);
			if (!r.ok) continue;
			await cache.put(url, r.clone());
			cached.add(url);
			const js = await r.text();
			for (const m of js.matchAll(
				/["'`](assets\/[A-Za-z0-9_.-]+\.(?:js|css))["'`]/g,
			)) {
				const dep = '/' + m[1];
				if (!cached.has(dep)) pending.add(dep);
			}
		} catch {
			// Non-fatal: cached on first controlled fetch instead.
		}
	}
	await Promise.all(
		[...pending]
			.filter((url) => !cached.has(url))
			.map((url) =>
				cache.add(url).catch(() => {
					// Non-fatal: the fetch handler caches it on first controlled use.
				}),
			),
	);
}

self.addEventListener('install', (event) => {
	event.waitUntil(
		precacheShell()
			.catch(() => {})
			.then(() => self.skipWaiting()),
	);
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) =>
				Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))),
			)
			.then(() => self.clients.claim()),
	);
});

self.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;
	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;

	// API calls always hit the network (offline-first drafts handle failures).
	if (url.pathname.startsWith('/api/')) return;

	// Hashed build assets: cache-first.
	if (HASHED_ASSET.test(url.pathname)) {
		event.respondWith(
			caches.match(request, { ignoreVary: true }).then(
				(cached) =>
					cached ||
					fetch(request).then((res) => {
						if (res.ok) {
							const copy = res.clone();
							caches.open(CACHE).then((cache) => cache.put(request, copy));
						}
						return res;
					}),
			),
		);
		return;
	}

	// Navigations: network-first, fall back to the cached shell.
	if (request.mode === 'navigate') {
		event.respondWith(
			fetch(request)
				.then((res) => {
					if (res.ok && url.pathname === '/') {
						const copy = res.clone();
						caches.open(CACHE).then((cache) => cache.put('/', copy));
					}
					return res;
				})
				.catch(() =>
					caches
						.match(request, { ignoreVary: true })
						.then((cached) => cached || caches.match('/', { ignoreVary: true })),
				),
		);
	}
});
