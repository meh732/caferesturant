const fs = require('fs');
const path = require('path');
const { syncAllBrandIcons } = require('./fix-ico.cjs');

const publicDir = path.join(__dirname, 'public');
fs.mkdirSync(publicDir, { recursive: true });

const brandStampFile = path.join(publicDir, '.icon-brand-v2');
const forceRegen = process.argv.includes('--force');

function getPngDims(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 24) return 0;
    return Math.max(buf.readUInt32BE(16), buf.readUInt32BE(20));
  } catch {
    return 0;
  }
}

function getIcoMaxDim(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 6 || buf[2] !== 1) return 0;
    const count = buf.readUInt16LE(4);
    let max = 0;
    for (let i = 0; i < count; i++) {
      const off = 6 + i * 16;
      if (off + 2 > buf.length) break;
      max = Math.max(max, buf[off] || 256, buf[off + 1] || 256);
    }
    return max;
  } catch {
    return 0;
  }
}

const iconsValid =
  fs.existsSync(brandStampFile) &&
  getPngDims(path.join(publicDir, 'pwa-512x512.png')) >= 512 &&
  getPngDims(path.join(__dirname, 'electron', 'resources', 'icon.png')) >= 512 &&
  getPngDims(path.join(__dirname, 'src-tauri', 'icons', 'icon.png')) >= 512 &&
  getIcoMaxDim(path.join(__dirname, 'electron', 'resources', 'icon.ico')) >= 256 &&
  getIcoMaxDim(path.join(__dirname, 'src-tauri', 'icons', 'icon.ico')) >= 256;

if (forceRegen || !iconsValid) {
  syncAllBrandIcons();
  fs.writeFileSync(brandStampFile, 'v2-web-gradient-matched\n', 'utf8');
}

// Manifest file
const manifest = {
  id: '/',
  name: 'سامانه صندوقداری و رستوران آرکا',
  short_name: 'آرکا پوز',
  description: 'سامانه یکپارچه فروش، حسابداری، انبارداری و سفارش‌گیری آنلاین آرکا',
  theme_color: '#007AFF',
  background_color: '#0f172a',
  display: 'standalone',
  display_override: ['standalone', 'minimal-ui'],
  orientation: 'any',
  start_url: '/',
  scope: '/',
  lang: 'fa',
  dir: 'rtl',
  categories: ['business', 'productivity', 'food'],
  prefer_related_applications: false,
  icons: [
    {
      src: '/pwa-192x192.png',
      sizes: '192x192',
      type: 'image/png',
      purpose: 'any'
    },
    {
      src: '/pwa-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any'
    },
    {
      src: '/pwa-maskable-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable'
    }
  ]
};

fs.writeFileSync(path.join(publicDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
fs.writeFileSync(path.join(publicDir, 'manifest.webmanifest'), JSON.stringify(manifest, null, 2));

// Standalone Service Worker with Network-First strategy
const swContent = `// Arka POS Standalone Service Worker
const CACHE_NAME = 'arka-pos-cache-v5';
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
  if (event.request.method !== 'GET' || event.request.url.includes('/api/')) {
    return;
  }

  // Network-First strategy so clients always get latest code when connected
  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && event.request.url.startsWith(self.location.origin)) {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseToCache)).catch(() => {});
        }
        return networkResponse;
      })
      .catch(() => {
        return caches.match(event.request).then((cachedResponse) => {
          if (cachedResponse) return cachedResponse;
          if (event.request.mode === 'navigate') {
            return caches.match('/').then((rootRes) => rootRes || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
          }
          return new Response('', { status: 503 });
        });
      })
  );
});

self.addEventListener('push', (event) => {
  let payload = { title: 'اعلان جدید آرکا', body: 'یک رویداد جدید ثبت شد.', data: {} };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = {
        title: parsed.title || payload.title,
        body: parsed.body || payload.body,
        data: parsed.data || {}
      };
    }
  } catch {
    try {
      if (event.data) payload.body = event.data.text();
    } catch {}
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      dir: 'rtl',
      lang: 'fa',
      vibrate: [160, 70, 160],
      data: payload.data
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = event.notification.data || {};
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsList) => {
      for (const client of clientsList) {
        if ('focus' in client) {
          client.postMessage({
            type: 'ARKA_NOTIFICATION_CLICK',
            targetTab: notifData.targetTab,
            channelId: notifData.channelId
          });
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
`;

fs.writeFileSync(path.join(publicDir, 'sw.js'), swContent);
console.log('Successfully created public PWA manifest, service worker and 100% compliant icon assets.');
