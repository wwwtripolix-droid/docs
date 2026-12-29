/* Offline support: keeps the reader working without internet after the first visit. */
const CACHE = 'pdocs-v5';
const CORE = ['./', './index.html', './ocr.js', './mrz.traineddata', './manifest.webmanifest', './icon-192.png', './icon-512.png', './pdf.min.js', './pdf.worker.min.js', './style.css',
  './fonts/plex-arabic-ar-400.woff2', './fonts/plex-arabic-ar-600.woff2', './fonts/plex-arabic-ar-700.woff2',
  './fonts/plex-arabic-la-400.woff2', './fonts/plex-arabic-la-600.woff2', './fonts/plex-arabic-la-700.woff2',
  './fonts/plex-mono-400.woff2', './fonts/plex-mono-600.woff2'];

function simd() {
  try { return WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11])); }
  catch (e) { return false; }
}

self.addEventListener('install', (e) => {
  const files = CORE.concat([simd() ? './core.js' : './core-nosimd.js']);
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(files)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      });
    })
  );
});
