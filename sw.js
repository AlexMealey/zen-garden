// Offline support: precache every app file, serve cache-first, refresh in the background.
const CACHE = 'zen-garden-v14';
const FILES = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
  'vendor/three.module.min.js', 'vendor/addons/OrbitControls.js', 'vendor/addons/BufferGeometryUtils.js',
  'src/main.js', 'src/state.js', 'src/storage.js', 'src/defaults.js', 'src/layout.js', 'src/patterns.js', 'src/util.js',
  'src/courtyard.js', 'src/gravel.js', 'src/sky.js', 'src/bonsai.js', 'src/water.js', 'src/koi.js',
  'src/objects.js', 'src/animals.js', 'src/seasons.js', 'src/audio.js', 'src/input.js', 'src/ui.js', 'src/director.js', 'src/pip.js', 'src/gfx.js', 'src/ticker.js', 'src/waterlayout.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      const fresh = fetch(req).then((res) => {
        if (res.ok) cache.put(req, res.clone());
        return res;
      }).catch(() => cached);
      return cached || fresh;
    }),
  );
});
