const CACHE = 'syncedspace-v1';
const APP_SHELL = ['/', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
	event.waitUntil(
		caches
			.open(CACHE)
			.then((cache) => cache.addAll(APP_SHELL))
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
	const url = new URL(request.url);

	// API calls always hit the network (offline-first drafts handle failures).
	if (url.pathname.startsWith('/api/')) return;

	// Hashed build assets: cache-first.
	if (event.request.mode === 'same-origin' && /\.[a-f0-9]{8}\.(js|css)$/.test(url.pathname)) {
		event.respondWith(
			caches.match(request).then(
				(cached) =>
					cached ||
					fetch(request).then((res) => {
						const copy = res.clone();
						caches.open(CACHE).then((cache) => cache.put(request, copy));
						return res;
					}),
			),
		);
		return;
	}

	// Navigations: network-first, fall back to the cached shell.
	if (request.mode === 'navigate') {
		event.respondWith(
			fetch(request).catch(() => caches.match('/')),
		);
	}
});
