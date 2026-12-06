/**
 * Device Auth Middleware
 *
 * LAN requests pass through unconditionally.
 * External requests must present a valid X-Device-Key header.
 * In test mode (NODE_ENV=test), X-Test-Ip overrides req.ip for simulation.
 */

const bcrypt = require('bcrypt');
const db     = require('../db');

/**
 * Returns true if the IP is a local/private network address.
 * RFC1918 + loopback + Tailscale CGNAT range (100.64.0.0/10) — matches
 * nginx-geoip2.conf's $is_tailscale, which already treats tailnet traffic as trusted.
 */
function isLanIp(ip) {
  if (!ip) return false;
  // Strip IPv4-mapped IPv6 prefix (e.g. ::ffff:127.0.0.1 → 127.0.0.1)
  const addr = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  return /^(127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)/.test(addr)
    || /^(::1$|fe80:|fc|fd)/i.test(addr);
}

// Paths that are LAN-only regardless of device key
const LAN_ONLY_PATHS = new Set(['/api/devices/refresh']);

// Paths exempt from device key requirement (external access allowed without key)
const PUBLIC_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/me',
  '/api/devices/request',
  '/api/devices/activate',
  '/api/auth/webauthn/auth-options',
  '/api/auth/webauthn/auth-verify',  // passkey challenge response must complete before device key exists
]);

async function deviceAuth(req, res, next) {
  // Allow X-Test-Ip override in test mode to simulate external requests
  const effectiveIp = (process.env.NODE_ENV === 'test' && req.headers['x-test-ip'])
    ? req.headers['x-test-ip']
    : (req.headers['x-real-ip'] || req.ip || '');

  const isLan = isLanIp(effectiveIp);

  // LAN-only endpoints — reject externals before key check
  if (!isLan && LAN_ONLY_PATHS.has(req.path)) {
    return res.status(403).json({ error: 'This endpoint is only available on the local network' });
  }

  // LAN requests pass through without a device key
  if (isLan) {
    return next();
  }

  // Public paths — external access allowed without device key
  if (PUBLIC_PATHS.has(req.path)) {
    return next();
  }

  // External request — require X-Device-Key header
  const key = req.headers['x-device-key'];
  if (!key) {
    return res.status(401).json({ error: 'Device not authorized', code: 'DEVICE_REQUIRED' });
  }

  try {
    // Fetch all non-revoked, non-expired, external-access-enabled devices
    // We can't query by hash directly, so fetch candidates and bcrypt.compare
    // In practice the number of active devices is small (< 20), so this is fine
    const { rows } = await db.query(
      `SELECT id, key_hash FROM devices
       WHERE revoked = FALSE
         AND external_access = TRUE
         AND expires_at > NOW()`
    );

    let matchedId = null;
    for (const row of rows) {
      const ok = await bcrypt.compare(key, row.key_hash);
      if (ok) { matchedId = row.id; break; }
    }

    if (!matchedId) {
      return res.status(401).json({ error: 'Device not authorized', code: 'DEVICE_REQUIRED' });
    }

    // Update last_seen and last_ip
    await db.query(
      `UPDATE devices SET last_seen = NOW(), last_ip = $1, updated_at = NOW() WHERE id = $2`,
      [effectiveIp, matchedId]
    );

    req.deviceId = matchedId;
    next();
  } catch (err) {
    console.error('deviceAuth error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/** Middleware: reject non-LAN requests with 403 */
function requireLan(req, res, next) {
  const effectiveIp = (process.env.NODE_ENV === 'test' && req.headers['x-test-ip'])
    ? req.headers['x-test-ip']
    : (req.headers['x-real-ip'] || req.ip || '');
  if (!isLanIp(effectiveIp)) {
    return res.status(403).json({ error: 'This endpoint is only available on the local network' });
  }
  next();
}

module.exports = deviceAuth;
module.exports.isLanIp  = isLanIp;
module.exports.requireLan = requireLan;
