/* Círculo360 5.5 — Service Worker seguro */
'use strict';

const VERSION = '5.5.0';
const CACHE = `circulo360-v15-sw-safe-${VERSION}`;
const APP_SHELL = [
  '/',
  '/index.html',
  `/css/styles.css?v=${VERSION}`,
  `/js/runtime-config.js?v=${VERSION}`,
  `/js/bootstrap.js?v=${VERSION}`,
  '/manifest.json',
  '/assets/icon.svg'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.allSettled(APP_SHELL.map(url => cache.add(new Request(url, { cache: 'reload' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('circulo360-') && key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

function offlineResponse(request) {
  const isDocument = request.mode === 'navigate' || request.destination === 'document';
  const body = isDocument
    ? '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Círculo360 offline</title><style>body{font-family:system-ui;margin:0;padding:32px;background:#f5f7fb;color:#172033}main{max-width:520px;margin:auto;background:white;padding:28px;border-radius:20px}button{padding:12px 18px;border:0;border-radius:12px;background:#0f6fff;color:white;font-weight:700}</style><main><h1>Sem ligação</h1><p>Não foi possível contactar o servidor. Verifique a Internet e tente novamente.</p><button onclick="location.reload()">Tentar novamente</button></main>'
    : 'Recurso temporariamente indisponível.';
  return new Response(body, {
    status: 503,
    headers: { 'Content-Type': isDocument ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8' }
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) return;

  event.respondWith((async () => {
    try {
      // Rede primeiro para evitar manter versões antigas de JS/CSS após deploy.
      const response = await fetch(request);
      if (response && response.ok) {
        // Todas as cópias são criadas imediatamente, antes de devolver a resposta.
        const requestCopy = response.clone();
        const indexCopy = request.mode === 'navigate' ? response.clone() : null;
        try {
          const cache = await caches.open(CACHE);
          await cache.put(request, requestCopy);
          if (indexCopy) await cache.put('/index.html', indexCopy);
        } catch (error) {
          console.warn('[SW] Não foi possível actualizar o cache:', error);
        }
      }
      return response;
    } catch (networkError) {
      const cached = await caches.match(request);
      if (cached) return cached;
      if (request.mode === 'navigate') {
        const index = await caches.match('/index.html');
        if (index) return index;
      }
      return offlineResponse(request);
    }
  })());
});
