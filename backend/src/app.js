const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const path = require('path');
const config = require('./config');
const deviceAuth = require('./middleware/deviceAuth');

const app = express();

// ── CORS (allow React dev server + same-origin in prod) ─────────────────────
app.use(cors({
  origin: (origin, cb) => {
    const allowed = [
      'http://localhost:5173',
      'http://localhost:3001',
      /^https?:\/\/192\.168\./,
      /^https?:\/\/10\./,
      /^https?:\/\/172\.(1[6-9]|2\d|3[01])\./,
      /^https?:\/\/100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.\d+\.\d+(:\d+)?$/, // Tailscale CGNAT range — matches nginx-geoip2.conf's $is_tailscale
      /^https:\/\/.*\.duckdns\.org(:\d+)?$/, // any DuckDNS hostname — install sets its own subdomain
    ];
    if (!origin) return cb(null, true);
    const ok = allowed.some(a => typeof a === 'string' ? a === origin : a.test(origin));
    cb(ok ? null : new Error('CORS'), ok);
  },
  credentials: true,
}));

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(cookieParser());

// ── Reachability probe — no auth, no DB. Lets the frontend tell "server is
// slow" apart from "server is unreachable" before committing to a real fetch.
app.get('/api/ping', (req, res) => res.json({ ok: true }));

// ── Device auth — must run before all API routes ─────────────────────────────
app.use(deviceAuth);

// ── API Routes ───────────────────────────────────────────────────────────────
app.use('/api/auth',                    require('./routes/auth'));
app.use('/api/auth/webauthn',           require('./routes/webauthn'));
app.use('/api/devices',                 require('./routes/devices'));
app.use('/api/chores',        require('./routes/chores'));
app.use('/api/bounties',      require('./routes/bounties'));   // Bounty Board (migration 034)
app.use('/api/predefined',    require('./routes/predefined'));
app.use('/api/users',         require('./routes/users'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/banking',        require('./routes/banking'));
app.use('/api/admin',          require('./routes/admin'));
app.use('/api/tts',            require('./routes/tts'));
app.use('/api/sync',           require('./routes/sync'));
app.use('/api/ha',             require('./routes/ha'));
app.use('/api/launcher',       require('./routes/launcher'));
app.use('/api/characters',     require('./routes/characters'));   // Character Studio (Settings -> Characters)

// ── Serve uploaded audio files ───────────────────────────────────────────────
app.use('/uploads/audio', express.static(path.join(__dirname, '../../uploads/audio')));
app.use('/uploads/characters', express.static(path.join(__dirname, '../uploads/characters')));   // pictures uploaded in Character Studio

// ── Serve frontend build in production ──────────────────────────────────────
const frontendDist = path.join(__dirname, '../../frontend/dist');
app.use(express.static(frontendDist));
app.get('*', (req, res) => {
  // Don't catch API 404s
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API endpoint not found' });
  }
  res.sendFile(path.join(frontendDist, 'index.html'));
});

// ── Global error handler ─────────────────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error(err);
  if (err.message === 'CORS') return res.status(403).json({ error: 'CORS' });
  res.status(500).json({ error: 'Internal server error' });
});

module.exports = app;
