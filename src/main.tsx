import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// ------------------------------------------------------------------------------
// Legacy Browser & Older iOS Safari Polyfill (iOS 12-15 compatibility)
// ------------------------------------------------------------------------------
if (typeof window !== 'undefined') {
  if (typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout !== 'function') {
    (AbortSignal as any).timeout = function (ms: number) {
      const controller = new AbortController();
      setTimeout(() => {
        try { controller.abort(); } catch {}
      }, ms);
      return controller.signal;
    };
  }
}

// Service Worker Handling:
// In Native Tauri Desktop application, unregister any service worker to ensure fresh local assets.
// In Browser / Mobile PWA, register service worker and auto-update for offline support.
const isTauri = 
  typeof window !== 'undefined' && (
    (window as any).__TAURI__ !== undefined || 
    (window as any).__TAURI_INTERNALS__ !== undefined ||
    window.location.hostname === 'tauri.localhost' ||
    window.location.protocol === 'tauri:'
  );

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    (window as any).__arka_deferred_pwa_prompt = e;
    window.dispatchEvent(new CustomEvent('arka_pwa_prompt_ready'));
  });
}

const isCloudPreview =
  typeof window !== 'undefined' && window.location.hostname.endsWith('.run.app');

if ('serviceWorker' in navigator && !isTauri && !isCloudPreview) {
  const registerSw = () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((err) => {
      console.warn('Arka PWA ServiceWorker registration failed:', err);
    });
  };
  if (document.readyState === 'complete') {
    registerSw();
  } else {
    window.addEventListener('load', registerSw, { once: true });
  }
} else if ('serviceWorker' in navigator && isCloudPreview) {
  navigator.serviceWorker.getRegistrations().then((regs) => {
    for (const reg of regs) {
      reg.unregister().catch(() => {});
    }
  }).catch(() => {});
}

// Auto-check for server version updates and reload automatically if app is updated
if (typeof window !== 'undefined') {
  let initialVersion: string | null = null;
  const checkVersion = async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => { try { controller.abort(); } catch {} }, 4000) : null;
      try {
        const res = await fetch('/api/version?t=' + Date.now(), {
          cache: 'no-store',
          ...(controller ? { signal: controller.signal } : {})
        });
        if (res.ok) {
          const ct = res.headers.get('content-type') || '';
          if (!ct.includes('application/json')) return;
          const data = await res.json();
          const currentVer = data.version || data.lastUpdated?.toString();
          if (!initialVersion) {
            initialVersion = currentVer;
          } else if (currentVer && currentVer !== initialVersion) {
            console.log('New app version detected, reloading...');
            window.location.reload();
          }
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch (e) {}
  };
  setInterval(checkVersion, 20000); // Check every 20 seconds
  window.addEventListener('focus', checkVersion);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
