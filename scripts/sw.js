// Service worker of PolyTool. The build fills in FILES and CORE.
const CACHE = 'polytool-files';
const FILES = new Set(/* __FILES__ */ []);
const CORE = /* __CORE__ */ [];

const href = (path) => new URL(path, self.registration.scope).href;

self.addEventListener('install', (event) => {
  // Hashed files never change, so only fetch the ones that are missing.
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      for (const path of CORE) {
        if (path.startsWith('assets/') && (await cache.match(href(path)))) continue;
        await cache.add(new Request(href(path), { cache: 'no-cache' }));
      }
    }),
  );
});

// Runs once no tab uses the previous version any more: drop its files.
self.addEventListener('activate', (event) => {
  const keep = new Set([...FILES].map(href));
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      for (const request of await cache.keys()) if (!keep.has(request.url)) await cache.delete(request);
    }),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  const path = url.href.slice(self.registration.scope.length).replace(/[?#].*$/, '');
  if (path.startsWith('assets/')) event.respondWith(cacheFirst(request, href(path)));
  else event.respondWith(networkFirst(request, href(request.mode === 'navigate' && path === '' ? 'index.html' : path)));
});

async function cacheFirst(request, key) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(key, { ignoreVary: true });
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok && response.status === 200) await cache.put(key, response.clone());
  return response;
}

async function networkFirst(request, key) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && response.status === 200) await cache.put(key, response.clone());
    return response;
  } catch (error) {
    const hit = await cache.match(key, { ignoreVary: true });
    if (hit) return hit;
    throw error;
  }
}
