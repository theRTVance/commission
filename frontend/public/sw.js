// Choreboard Service Worker — handles push notifications and offline caching
// This file is referenced by vite-plugin-pwa; the generated SW will import this.

self.addEventListener('push', event => {
  if (!event.data) return;

  let payload;
  try { payload = event.data.json(); } catch { payload = { title: 'Choreboard', body: event.data.text() }; }

  const options = {
    body: payload.body || '',
    icon: '/icon-192.png',
    badge: '/badge-72.png',
    tag: payload.tag || 'choreboard',
    data: payload.data || {},
    actions: payload.actions || [],
    requireInteraction: false,
    silent: false,
  };

  event.waitUntil(self.registration.showNotification(payload.title || 'Choreboard', options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const { action } = event;
  const { choreId, type } = event.notification.data || {};

  if (action === 'tts') {
    // Open app with TTS flag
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

  // Default: open app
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
