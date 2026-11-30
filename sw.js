// Service worker: network first for the app's own files, so a new version on GitHub Pages
// shows up on the next load instead of after the 10-minute HTTP cache. Each request is
// revalidated with the server (a cheap 304 when nothing changed); the last good copy is
// kept and used when offline. Other sites (map tiles, fonts, CDN libraries) are untouched.
const CACHE = 'wanderer-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    try {
      // Navigations can't be rebuilt as a Request with another cache mode; fetch them by URL.
      const res = req.mode === 'navigate' ? await fetch(req.url, { cache: 'no-cache' }) : await fetch(new Request(req, { cache: 'no-cache' }));
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: req.mode === 'navigate' });
      if (hit) return hit;
      throw err;
    }
  })());
});
