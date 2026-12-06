/**
 * Device fingerprinting — SHA-256 hash of stable browser properties.
 * The same algorithm is tested in backend/src/tests/phase2-phase3.test.js.
 *
 * Returns a 64-char hex string.  Call once and cache — it's async due to
 * Web Crypto.  On repeated calls the value is stable for the same browser.
 */

let _cached = null;

export async function getDeviceFingerprint() {
  if (_cached) return _cached;

  const components = {
    ua:    navigator.userAgent || '',
    sw:    String(screen?.width  ?? 0),
    sh:    String(screen?.height ?? 0),
    lang:  navigator.language   || '',
    cores: String(navigator.hardwareConcurrency ?? 0),
    tz:    Intl?.DateTimeFormat().resolvedOptions().timeZone || '',
  };

  const raw = Object.values(components).join('|');
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  _cached = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  return _cached;
}
