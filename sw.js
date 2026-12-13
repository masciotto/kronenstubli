/* ============================================================
   sw.js – Service Worker: cache offline per la PWA
   Strategia: cache-first per gli asset statici, fallback offline.
   ============================================================ */

const CACHE = 'kronenstubli-v2';
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './js/i18n.js',
  './js/data.js',
  './js/app.js',
  './fonts/cormorant-500.woff2',
  './fonts/cormorant-600.woff2',
  './fonts/cormorant-700.woff2',
  './fonts/cormorant-500-italic.woff2',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon.ico',
  // foto dei piatti
  './img/dishes/m1-1-medaglione.webp',
  './img/dishes/m1-2-elixir.webp',
  './img/dishes/m1-3-baccala.webp',
  './img/dishes/m1-4-black-angus.webp',
  './img/dishes/m1-5-foresta-nera.webp',
  './img/dishes/m2-1-tartare-gambero.webp',
  './img/dishes/m2-2-puntarelle.webp',
  './img/dishes/m2-3-minestrone.webp',
  './img/dishes/m2-4-tagliatelle.webp',
  './img/dishes/m2-5-salmerino.webp',
  './img/dishes/m2-6-agnello.webp',
  './img/dishes/m2-7-bigne.webp',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((cached) => {
      return cached || fetch(e.request).then((resp) => {
        const copy = resp.clone();
        if (resp.ok && new URL(e.request.url).origin === location.origin) {
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return resp;
      }).catch(() => caches.match('./index.html'));
    })
  );
});
