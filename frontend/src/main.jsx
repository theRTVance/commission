import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/global.css';
import { getDeviceFingerprint } from './utils/fingerprint';

// [Thaddeus_claude BEGIN]
// ── Service Worker update lifecycle ──────────────────────────────────────────
//
// PROBLEM FIXED (2026-04-09): On mobile PWAs, `registerType: 'autoUpdate'`
// combined with a `controllerchange → window.location.reload()` listener caused
// a hard reload immediately after login on every app update. Desktop browsers
// batch this more gracefully; Android Chrome fires it visibly mid-session.
//
// FIX: If a waiting SW exists at startup, we send SKIP_WAITING here and wait
// for controllerchange (max 8s) before arming the in-session reload listener.
// The reload listener is only armed AFTER this drain finishes, so it only
// fires for updates found during an active session (not the one we just
// burned through at startup).
//
// UPDATE (2026-07-26): this used to run BEFORE React mounted, blocking first
// paint for up to 8s. It now runs concurrently with mount instead — the ONLY
// ordering constraint that matters for the original bug is "arm the reload
// listener after drain finishes," not "mount after drain finishes." Don't
// re-couple mount timing to this drain.

const SW_SKIP_TIMEOUT_MS = 8000;

/**
 * If a waiting SW exists (or installs before the timeout), activate it and
 * wait for the browser to acknowledge the new controller. Resolves when done
 * or when the timeout fires, whichever comes first.
 */
function drainPendingSW(reg) {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, SW_SKIP_TIMEOUT_MS);
    const done = () => { clearTimeout(timer); resolve(); };

    function skipWorker(worker) {
      // One-shot: resolve as soon as the controller flips
      navigator.serviceWorker.addEventListener('controllerchange', done, { once: true });
      worker.postMessage({ type: 'SKIP_WAITING' });
    }

    if (reg.waiting) {
      // A new SW is already installed and waiting — activate it now
      skipWorker(reg.waiting);
      return;
    }

    // No waiting SW yet. Listen for one that finishes installing during reg.update()
    reg.addEventListener('updatefound', () => {
      const newWorker = reg.installing;
      if (!newWorker) { resolve(); return; }

      newWorker.addEventListener('statechange', () => {
        if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
          skipWorker(newWorker);
        }
      });
    });

    // If no updatefound fires quickly the timeout will release us
  });
}

/**
 * Drain any pending SW activation in the background, then arm the in-session
 * reload listener. Runs concurrently with React mounting below — it no longer
 * blocks first paint (was costing up to 8s of blank screen on slow networks).
 * Arming order is still preserved: the listener is only attached AFTER the
 * drain finishes, so an activation from this startup drain can't trigger the
 * reload-after-login regression this whole mechanism exists to prevent.
 */
async function bootstrap() {
  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        // Trigger an update check, then wait for any pending activation to finish
        reg.update().catch(() => {});
        await drainPendingSW(reg);

        // NOW arm the in-session reload listener. Any further controller change
        // (new update found while the app is open) will reload at next natural
        // opportunity. This listener was intentionally moved here — arming it
        // before drainPendingSW would cause the startup drain itself to reload.
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          window.location.reload();
        });
      }
    } catch {
      // SW unavailable or blocked — proceed to mount without it
    }
  }
}

// SW drain runs in the background — NOT awaited. Mounting no longer waits on
// it (that was the up-to-8s blank-screen cause); React's own loading state
// (App.jsx's MIN_LOADING_MS placeholder) covers the gap instead.
bootstrap();

// ── App render ─────────────────────────────────────────────────────────────
ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
// [Thaddeus_claude END]

// ── LAN key refresh — runs on every app load ──────────────────────────────────
// Calls /api/devices/refresh with the stored fingerprint.
// If on LAN and key is within 7-day expiry window, backend returns a new key.
// If external (403) or not yet due (refreshed: false), silently ignores.
// Runs after a short delay so it doesn't block the initial render.

async function tryLanRefresh() {
  try {
    const fp = await getDeviceFingerprint();
    const res = await fetch('/api/devices/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fingerprint: fp }),
    });
    if (!res.ok) return; // 403 (external), 401 (not logged in), etc.
    const data = await res.json();
    if (data.refreshed && data.key) {
      localStorage.setItem('commission_device_key', data.key);
    }
  } catch {
    // Network error — silently ignore
  }
}

setTimeout(tryLanRefresh, 3000); // after initial auth + render settle

// ── PWA install prompt ───────────────────────────────────────────────────────
// Store the beforeinstallprompt event so Settings tab can show "Install App".
// After install, show the "Enable outside access?" modal.

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  window.__PWA_INSTALL_PROMPT = e;
  window.dispatchEvent(new CustomEvent('pwa-installable'));
});

window.addEventListener('appinstalled', () => {
  window.__PWA_INSTALL_PROMPT = null;
  window.dispatchEvent(new CustomEvent('pwa-installed'));
});

// ── Nag chime ────────────────────────────────────────────────────────────────
// The service worker can't choose the OS notification sound, so when a nag push
// lands while the app is visible it posts PLAY_NAG_SOUND and we play it here.
// Browsers block audio until the user has interacted once; failures are ignored.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data?.type !== 'PLAY_NAG_SOUND') return;
    try { new Audio('/nag.wav').play().catch(() => {}); } catch { /* ignore */ }
  });
}
