/* speed-sw.js — instant page loads. Loaded by firebase-messaging-sw.js (one service worker per site).
   Serves the saved copy of a page/file at once, then refreshes it in the background.
   Never touches /api, Firestore, Auth or uploads, so it adds no Firebase reads.
   Kill switch: set SPEED_ON = false and deploy. */
const SPEED_ON = true;
const V = 'msb-speed-v1';
const PAGES = V + '-pages', FILES = V + '-files', MEDIA = V + '-media', META = V + '-meta';
const TABS = ['/', '/articles', '/books', '/library', '/messages', '/profile'];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys())
    if (k.startsWith('msb-speed') && (!SPEED_ON || !k.startsWith(V))) await caches.delete(k);
  await self.clients.claim();
})()));

async function trim(name, max) {
  const c = await caches.open(name), keys = await c.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) await c.delete(k);
}

// Saved copy first, fresh copy saved for next time.
async function swr(e, name, max, isPage) {
  const cache = await caches.open(name);
  const saved = await cache.match(e.request);
  const fresh = fetch(e.request).then(async res => {
    if (isPage && res.status === 503) await caches.delete(PAGES);   // maintenance mode
    else if (isPage && (res.status === 404 || res.status === 410 || res.redirected)) await cache.delete(e.request);
    else if ((res.ok && res.status === 200 && !/no-store/.test(res.headers.get('Cache-Control') || '')) || res.type === 'opaque') {
      // A changed script, style or main page means a new deploy. Leave the open page alone; the next one starts clean.
      const watched = name === FILES || (isPage && TABS.includes(new URL(e.request.url).pathname));
      if (watched && saved && saved.headers.get('ETag') !== res.headers.get('ETag'))
        await (await caches.open(META)).put('/__updated', new Response('1'));
      try { await cache.put(e.request, res.clone()); await trim(name, max); } catch (_) {}
    }
    return res;
  });
  e.waitUntil(fresh.catch(() => {}));
  if (isPage && !saved && e.resultingClientId) freshPages.add(e.resultingClientId);
  return saved || fresh;
}

const freshPages = new Set();   // pages that were NOT shown from the saved copy
async function networkFirst(e) {
  const cache = await caches.open(FILES);
  try {
    const res = await fetch(e.request);
    if (res.ok) e.waitUntil(cache.put(e.request, res.clone()).catch(() => {}));
    return res;
  } catch (err) { const saved = await cache.match(e.request); if (saved) return saved; throw err; }
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (!SPEED_ON || req.method !== 'GET' || req.headers.has('range')) return;
  const url = new URL(req.url), own = url.origin === self.location.origin;

  if (own && /^\/(api|admin)(\/|$)|admin|sw\.js$/.test(url.pathname)) return;
  if (req.mode === 'navigate') {
    if (own) e.respondWith((async () => {
      const meta = await caches.open(META);
      if (await meta.match('/__updated')) {   // after a deploy: throw away every old page and script together
        await Promise.all([caches.delete(PAGES), caches.delete(FILES), meta.delete('/__updated')]);
      }
      return swr(e, PAGES, 60, true);
    })());
    return;
  }

  if (own && /\.(js|css)$/.test(url.pathname)) e.respondWith(freshPages.has(e.clientId) ? networkFirst(e) : swr(e, FILES, 120));
  else if (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) e.respondWith(swr(e, MEDIA, 250));
  else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') e.respondWith(swr(e, MEDIA, 250));
  else if (own && req.destination === 'image') e.respondWith(swr(e, MEDIA, 250));
});
