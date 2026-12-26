const STATIC_CACHE = 'krikbuzz-static-v1';
const DATA_CACHE = 'krikbuzz-public-data-v1';

const APP_SHELL_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

const SENSITIVE_PATH_PREFIXES = ['/api/auth', '/ws'];

function isSensitiveRequest(request, url) {
  if (request.method !== 'GET') return true;
  if (request.headers.has('Authorization')) return true;
  for (const prefix of SENSITIVE_PATH_PREFIXES) {
    if (url.pathname.startsWith(prefix)) return true;
  }
  if (url.pathname.includes('/predictions/me')) return true;
  return false;
}

function isCacheablePublicMatchData(url) {
  return (
    url.pathname === '/api/matches' ||
    /^\/api\/matches\/[^/]+$/.test(url.pathname) ||
    /^\/api\/matches\/[^/]+\/(leaderboard|summaries)$/.test(url.pathname)
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(APP_SHELL_URLS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== STATIC_CACHE && key !== DATA_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Only handle same-origin requests.
  if (url.origin !== self.location.origin) {
    return;
  }

  // Strictly NEVER cache mutations, auth routes, or requests carrying Authorization headers.
  if (isSensitiveRequest(request, url)) {
    return;
  }

  // Navigation requests: network-first, falling back to cached app shell offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            void caches.open(STATIC_CACHE).then((cache) => cache.put('/index.html', clone));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match('/index.html');
          return cached || Response.error();
        }),
    );
    return;
  }

  // Public read-only match scorecard / summaries / leaderboard: network-first with offline cache fallback.
  if (isCacheablePublicMatchData(url)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && !response.headers.get('Cache-Control')?.includes('no-store')) {
            const clone = response.clone();
            void caches.open(DATA_CACHE).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          return cached || new Response(JSON.stringify({ error: 'OFFLINE' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }),
    );
    return;
  }

  // Other API routes (e.g. /balls?since=, /chat, /health): network only (no stale replay).
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  // Hashed static assets & icons: cache-first with background refresh.
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            void caches.open(STATIC_CACHE).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => cached || Response.error());

      return cached || networkFetch;
    }),
  );
});
