'use strict';

const CACHE = 'circulo360-v13-render-assets';
const APP_SHELL = [
  '/',
  '/index.html',
  '/css/styles.css?v=5.3.0',
  '/js/app.js?v=5.3.0',
  '/manifest.json?v=5.3.0',
  '/assets/icon.svg',
  '/js/runtime-config.js?v=5.3.0',
  '/vendor/socket.io/socket.io.min.js?v=4.8.1',
  '/vendor/leaflet/leaflet.css?v=1.9.4',
  '/vendor/leaflet/leaflet.js?v=1.9.4'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => Promise.allSettled(APP_SHELL.map(url => cache.add(url))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response.ok) caches.open(CACHE).then(cache => cache.put('/index.html', response.clone()));
          return response;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // CSS, JS, imagens e manifest nunca recebem index.html como fallback.
  event.respondWith(
    caches.match(request).then(cached => {
      const network = fetch(request).then(response => {
        if (response.ok) caches.open(CACHE).then(cache => cache.put(request, response.clone()));
        return response;
      });
      return cached || network;
    }).catch(() => caches.match(request))
  );
});
