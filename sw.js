/**
 * sw.js — service worker for the inspector offline app shell.
 *
 * Registered only from inspector.html. Rules (in order):
 *   1. /api/* and any *.supabase.co request: NEVER intercepted — network only.
 *   2. GET for same-origin static assets (.html/.css/.js/.webmanifest/.png)
 *      and GETs to the Supabase SDK CDN (cdn.jsdelivr.net): cache-first
 *      against 'inspector-static-v1', network fallback.
 *   3. Everything else: default browser behavior.
 */

const CACHE_NAME = 'inspector-static-v1';
const PRECACHE_URLS = ['./inspector.html', './manifest.webmanifest'];
const STATIC_EXTENSIONS = ['.html', '.css', '.js', '.webmanifest', '.png'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Rule 1: live data is never cached.
  if (url.pathname.startsWith('/api/')) return;
  if (url.hostname.endsWith('.supabase.co')) return;

  const isSameOriginStatic = url.origin === self.location.origin
    && STATIC_EXTENSIONS.some(ext => url.pathname.toLowerCase().endsWith(ext));
  const isSdkCdn = url.hostname === 'cdn.jsdelivr.net';

  if (!isSameOriginStatic && !isSdkCdn) return;

  // Rule 2: cache-first with network fallback.
  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(response => {
        if (response && (response.ok || response.type === 'opaque')) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
