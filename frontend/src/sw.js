import { precacheAndRoute, cleanupOutdatedCaches, createHandlerBoundToURL } from 'workbox-precaching';
import { clientsClaim } from 'workbox-core';
import { registerRoute, NavigationRoute } from 'workbox-routing';
import { NetworkFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';

// Don't call skipWaiting() unconditionally — wait for the app to tell us
self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});
clientsClaim();

precacheAndRoute(self.__WB_MANIFEST || []);
cleanupOutdatedCaches();

// Navigation fallback — serve index.html for all SPA routes EXCEPT /api/ paths.
// Without the denylist, opening /api/... in a new tab returns the app HTML.
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), {
  denylist: [/^\/api\//],
}));

registerRoute(
  /^\/api\//,
  new NetworkFirst({
    cacheName: 'api-cache',
    // Must exceed the longest client-side AbortController timeout (api.js) —
    // otherwise the SW falls back to cache before the page's own timeout
    // logic gets a chance, which broke login on high-latency links (e.g. a
    // kid's phone) even after that logic was tuned up (2026-07-27).
    networkTimeoutSeconds: 25,
    plugins: [
      // Expire cached API responses after 24 hours so stale auth/data never gets served
      new ExpirationPlugin({ maxAgeSeconds: 24 * 60 * 60, purgeOnQuotaError: true }),
    ],
  }),
  'GET'
);

// ── Push Notifications ────────────────────────────────────────────────────────

self.addEventListener('push', event => {
  if (!event.data) return;

  let payload;
  try { payload = event.data.json(); } catch { payload = { title: 'Commission', body: event.data.text() }; }

  const options = {
    body: payload.body || '',
    icon: '/icon-512.png',
    badge: '/badge-72.png',
    tag: payload.tag || 'commission',
    data: payload.data || {},
    actions: payload.actions || [],
    requireInteraction: false,
    silent: false,
    // Same-tag notifications replace each other silently unless renotify is set —
    // without it every nag after the first would arrive with no sound.
    renotify: !!payload.renotify,
    vibrate: payload.renotify ? [300, 150, 300, 150, 300] : undefined,
  };

  // PWAs can't pick their own notification sound (Android uses the Chrome channel's).
  // If the app is open and visible, ask it to play the chime itself.
  const chime = clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    list.forEach(c => { if (c.visibilityState === 'visible') c.postMessage({ type: 'PLAY_NAG_SOUND' }); });
  });

  event.waitUntil(Promise.all([
    self.registration.showNotification(payload.title || 'Commission', options),
    payload.renotify ? chime : null,
  ]));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const { action } = event;
  const { choreId, type } = event.notification.data || {};

  if (action === 'tts') {
    event.waitUntil(
      clients.openWindow(`/?tts=${encodeURIComponent(event.notification.body)}`)
    );
    return;
  }

  if (action === 'approve' && choreId) {
    event.waitUntil(
      clients.openWindow(`/?quickApprove=${choreId}`)
    );
    return;
  }

  const url = choreId ? `/?choreId=${choreId}` : '/';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clientList => {
      for (const client of clientList) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          client.postMessage({ type: 'NOTIFICATION_CLICK', choreId, notifType: type });
          return client.focus();
        }
      }
      return clients.openWindow(url);
    })
  );
});
