// Arka POS Standalone Service Worker (Net-Melli & Offline-First Optimized)
const CACHE_NAME = 'arka-pos-cache-v6';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/manifest.webmanifest',
  '/apple-touch-icon.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/arka_logo.png'
];

function fetchWithTimeout(request, timeoutMs = 3500) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (controller) {
        try { controller.abort(); } catch {}
      }
      reject(new Error('SW_FETCH_TIMEOUT'));
    }, timeoutMs);

    fetch(request, controller ? { signal: controller.signal } : undefined)
      .then((res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
  });
}

function isImmutableStaticAsset(urlObj) {
  const p = urlObj.pathname;
  return (
    p.startsWith('/assets/') ||
    /\.(woff2?|ttf|eot|png|jpe?g|webp|svg|ico)$/i.test(p)
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch(() => {});
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
          return Promise.resolve();
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  let urlObj;
  try {
    urlObj = new URL(event.request.url);
  } catch {
    return;
  }

  // Never intercept API calls or cross-origin requests (avoid VPN stalling external probes)
  if (urlObj.origin !== self.location.origin || urlObj.pathname.startsWith('/api/')) {
    return;
  }

  // 1. Hashed JS/CSS bundles, fonts, and images: Cache-First (instant 0ms load on Net-Melli / VPN)
  if (isImmutableStaticAsset(urlObj)) {
    event.respondWith(
      caches.match(event.request).then((cachedResponse) => {
        const networkPromise = fetchWithTimeout(event.request, 8000)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
              const copy = networkResponse.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
            }
            return networkResponse;
          })
          .catch(() => null);

        if (cachedResponse) {
          // Refresh silently in background only if not a content-hashed /assets/ bundle
          if (!urlObj.pathname.startsWith('/assets/')) {
            event.waitUntil(networkPromise);
          }
          return cachedResponse;
        }
        return networkPromise.then((res) => res || new Response('', { status: 503 }));
      })
    );
    return;
  }

  // 2. HTML navigations & manifest: Network-First with fast 3.5s timeout -> instant cached shell fallback
  event.respondWith(
    fetchWithTimeout(event.request, 3500)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseToCache)).catch(() => {});
        }
        return networkResponse;
      })
      .catch(() => {
        return caches.match(event.request).then((cachedResponse) => {
          if (cachedResponse) return cachedResponse;
          if (event.request.mode === 'navigate') {
            return caches.match('/').then((rootRes) =>
              rootRes ||
              caches.match('/index.html').then((idxRes) =>
                idxRes ||
                new Response('Offline', {
                  status: 503,
                  headers: { 'Content-Type': 'text/plain; charset=utf-8' }
                })
              )
            );
          }
          return new Response('', { status: 503 });
        });
      })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsList) => {
      for (const client of clientsList) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
      return undefined;
    })
  );
});
