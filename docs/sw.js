const CACHE_NAME = 'dealradar-cz-v20';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './shared/catalog.js',
  './shared/currency.js',
  './shared/czGeo.js',
  './shared/filters.js',
  './shared/listingAge.js',
  './shared/marketComps.js',
  './shared/valuation.js',
  './shared/urlParser.js',
  './shared/fbLinks.js',
  './data/deals.json',
  './data/status.json',
  './data/watchlists.json',
  './data/market_comps.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isIcon = url.pathname.includes('/icons/');
  const isLiveData = url.pathname.includes('/data/');

  if (isIcon) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      }))
    );
    return;
  }

  // Network-first pro aktuální data i kód PWA s okamžitým offline fallbackem z cache
  event.respondWith(
    fetch(req, { cache: isLiveData ? 'no-store' : 'no-cache' })
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          return res;
        }
        return caches.match(req).then((cached) => cached || res);
      })
      .catch(() => caches.match(req))
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || './';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          if (targetUrl && targetUrl !== './' && 'navigate' in client) {
            return client.navigate(targetUrl).catch(() => self.clients.openWindow(targetUrl));
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
