const SHELL_CACHE = 'bussola-shell-v3';
const CONTENT_CACHE = 'bussola-content-v1';

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/offline-queue.js',
  '/views/onboarding.js',
  '/views/study.js',
  '/views/plan.js',
  '/views/writing.js',
  '/views/library.js',
  '/views/phase2.js',
  '/views/phase3.js',
  '/views/settings.js',
];

function isCacheableContentApi(pathname) {
  return (
    pathname === '/v1/materials' ||
    /^\/v1\/materials\/[^/]+$/.test(pathname) ||
    /^\/v1\/students\/[^/]+\/skills$/.test(pathname) ||
    /^\/v1\/students\/[^/]+\/lessons\/[^/]+$/.test(pathname)
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {}),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  const valid = new Set([SHELL_CACHE, CONTENT_CACHE]);
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => !valid.has(k)).map((k) => caches.delete(k))),
    ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;

  if (url.pathname.startsWith('/v1/')) {
    if (!isCacheableContentApi(url.pathname)) return;
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CONTENT_CACHE).then((c) => c.put(event.request, copy));
          }
          return res;
        })
        .catch(() => caches.match(event.request)),
    );
    return;
  }

  // Network-first para assets do shell (evita UI velha online, mantém funcionamento offline)
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request)),
  );
});
