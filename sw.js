/* Offline support. Page and code files: newest from the network first, saved copy when offline.
   Large engine files (OCR engine, model, PDF library, fonts): saved copy first. */
const CACHE = 'pdocs-v7';
const SHELL = ['./', './index.html', './style.css', './ocr.js', './manifest.webmanifest'];
const HEAVY = ['./mrz.traineddata', './pdf.min.js', './pdf.worker.min.js', './icon-192.png', './icon-512.png',
  './fonts/plex-arabic-ar-400.woff2', './fonts/plex-arabic-ar-600.woff2', './fonts/plex-arabic-ar-700.woff2',
  './fonts/plex-arabic-la-400.woff2', './fonts/plex-arabic-la-600.woff2', './fonts/plex-arabic-la-700.woff2',
  './fonts/plex-mono-400.woff2', './fonts/plex-mono-600.woff2'];

function simd() {
  try { return WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11])); }
  catch (e) { return false; }
}

self.addEventListener('install', (e) => {
  const files = SHELL.concat(HEAVY, [simd() ? './core.js' : './core-nosimd.js']);
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(files.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const heavy = (url) => /\.(woff2|traineddata|png)$|\/core(-nosimd)?\.js$|\/pdf(\.worker)?\.min\.js$/.test(url.pathname);

self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (heavy(url)) {
    e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).then((res) => {
      if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }
  e.respondWith(fetch(req, { cache: 'no-cache' }).then((res) => {
    if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('./index.html'))));
});
