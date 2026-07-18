/*
 * Service worker — met en cache l'app shell (HTML/CSS/JS/icônes) pour un
 * chargement rapide et une installation PWA. Les appels réseau vers
 * Overpass, l'open data Paris et les tuiles de carte ne sont pas
 * interceptés : ces données doivent toujours être à jour.
 */
const CACHE_NAME = 'a-l-ombre-v26';
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/canicule-paris.html',
  '/ombre-paris.html',
  '/chien-canicule-paris.html',
  '/css/style.min.css',
  '/vendor/leaflet/leaflet.css',
  '/vendor/leaflet/leaflet.js',
  '/js/cities.min.js',
  '/js/sun.min.js',
  '/js/geometry.min.js',
  '/js/geocode.min.js',
  '/js/weather.min.js',
  '/js/overpass.min.js',
  '/js/trees.min.js',
  '/js/shadows.min.js',
  '/js/graph.min.js',
  '/js/comfort.min.js',
  '/js/cool.min.js',
  '/js/guidance.min.js',
  '/js/app.min.js',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Ne jamais intercepter les appels vers des services externes
  // (Overpass, open data Paris, tuiles OSM, Leaflet CDN) : ces données
  // doivent toujours venir du réseau.
  if (url.origin !== self.location.origin) return;
  if (event.request.method !== 'GET') return;

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          return response;
        })
        .catch(() => caches.match('/index.html'));
    })
  );
});
