import { useEffect, useState, useCallback } from 'react';
import { api } from '../utils/api';

/**
 * Registers for Web Push notifications and exposes status.
 * Returns { permission, subscribed, supported, enable, sendTest, testResult }
 */
export function usePush() {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [permission, setPermission]   = useState(supported ? Notification.permission : 'unsupported');
  const [subscribed, setSubscribed]   = useState(false);
  const [testResult, setTestResult]   = useState(null); // null | {ok, error}

  // Check current subscription state
  const checkSubscription = useCallback(async () => {
    if (!supported) return;
    setPermission(Notification.permission);
    if (Notification.permission !== 'granted') { setSubscribed(false); return; }
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      setSubscribed(!!sub);
    } catch {
      setSubscribed(false);
    }
  }, [supported]);

  // Auto-register on mount if already granted; report disabled status if not
  useEffect(() => {
    if (!supported) return;
    checkSubscription().then(async () => {
      if (Notification.permission === 'granted') {
        await registerPush().catch(console.warn);
        await checkSubscription(); // sync UI after re-registration (e.g. after SW update)
      } else {
        // Silently report — backend daily cron will alert parents if needed
        api.post('/notifications/report-status', { enabled: false }).catch(() => {});
      }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Manually enable (requests permission + subscribes)
  const enable = useCallback(async () => {
    if (!supported) return { error: 'Push not supported in this browser' };
    try {
      const result = await registerPush();
      await checkSubscription();
      return result;
    } catch (err) {
      return { error: err.message };
    }
  }, [supported, checkSubscription]);

  // Send a test push via the backend
  const sendTest = useCallback(async () => {
    setTestResult(null);
    try {
      const r = await api.post('/notifications/test', {});
      setTestResult({ ok: true, sent: r.sent });
    } catch (err) {
      setTestResult({ ok: false, error: err.message });
    }
  }, []);

  // Remove this device's push subscription
  const unsubscribe = useCallback(async () => {
    if (!supported) return { error: 'Push not supported' };
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await api.delete('/notifications/unsubscribe', { endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      await checkSubscription();
      return { ok: true };
    } catch (err) {
      return { error: err.message };
    }
  }, [supported, checkSubscription]);

  return { permission, subscribed, supported, enable, unsubscribe, sendTest, testResult, checkSubscription };
}

async function registerPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('Push not supported');
  }
  if (!('Notification' in window)) {
    throw new Error('Notifications not supported');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(`Permission ${permission} — check browser notification settings`);
  }

  const { publicKey } = await api.get('/notifications/vapid-key');
  if (!publicKey) throw new Error('Server VAPID not configured');

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();

  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  await api.post('/notifications/subscribe', {
    endpoint: sub.endpoint,
    keys: {
      p256dh: arrayBufferToBase64(sub.getKey('p256dh')),
      auth:   arrayBufferToBase64(sub.getKey('auth')),
    },
  });

  return { ok: true };
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64  = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  return new Uint8Array([...rawData].map(c => c.charCodeAt(0)));
}

function arrayBufferToBase64(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}
