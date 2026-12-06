/**
 * CHOREBOARD CENTRAL CONFIGURATION
 * All tuneable values live here. Edit this file to adjust behavior.
 */

const path = require('path');

// Repo root (backend/src/config.js -> backend/src -> backend -> repo root).
// Used as the base for storage-path defaults so a fresh clone works out of the
// box without any install-specific absolute path baked in. Override any of
// these via env vars for a real deployment (see backend/.env.example).
const REPO_ROOT = path.join(__dirname, '..', '..');

// ── TTS / Voice Cloning — admin opt-in ───────────────────────────────────────
// Set TTS_ENABLED=true in backend/.env after installing Chatterbox and placing
// backend/voice-clones/grandpa_choreous.wav. Without it the app uses browser
// speechSynthesis and hides the Grandpa Choragous avatar + character branding.
const TTS_AVAILABLE = process.env.TTS_ENABLED === 'true';

// ── Dev-mode time override ────────────────────────────────────────────────────
// Resets to null on every server restart.
let _fakeNow = null;

const timeOverride = {
  /** Returns the effective "now" — fake if set, real otherwise */
  getNow() { return _fakeNow ? new Date(_fakeNow) : new Date(); },
  /** Set a fake timestamp (ISO string or Date) or null to clear */
  setFakeNow(val) { _fakeNow = val ? new Date(val) : null; },
  /** Current fake value (null = real time) */
  get fakeNow() { return _fakeNow; },
};

module.exports = Object.assign(timeOverride, {
  // ──────────────────────────────────────────────
  // Payment Settings
  // ──────────────────────────────────────────────

  /** Weekly payout day (0=Sun … 5=Fri … 6=Sat) */
  PAYDAY_DOW: 5, // Friday

  /** Weekly payout hour (24h, local time) */
  PAYDAY_HOUR: 23, // 11 PM (payout fires at 23:59)

  /** How often (minutes) to process "Pay Immediately" chores */
  IMMEDIATE_PAY_INTERVAL_MINUTES: 60,

  /** Auto-delete paid chores after this many days */
  PAID_CHORE_RETENTION_DAYS: 90,

  /** Currency symbol shown in UI */
  CURRENCY_SYMBOL: '₢',

  // ──────────────────────────────────────────────
  // Validation Settings
  // ──────────────────────────────────────────────

  /** Minimum characters required for rejection explanations */
  MIN_REJECTION_NOTE_LENGTH: 10,

  /** Minimum characters required when marking a chore unpaid */
  MIN_UNPAID_REASON_LENGTH: 10,

  /** Minimum characters required for payment adjustment reason */
  MIN_ADJUSTMENT_REASON_LENGTH: 10,

  // ──────────────────────────────────────────────
  // Notification Settings
  // ──────────────────────────────────────────────

  /** How often (minutes) to send overdue reminders */
  OVERDUE_NOTIFICATION_INTERVAL_MINUTES: 60,

  /** Maximum overdue reminders before stopping (999 = effectively unlimited) */
  MAX_OVERDUE_NOTIFICATIONS: 999,

  // ──────────────────────────────────────────────
  // Image Settings
  // ──────────────────────────────────────────────

  /** Output format for all uploaded images */
  IMAGE_FORMAT: 'webp',

  /** Minimum stored image width (pixels) */
  IMAGE_MIN_WIDTH: 1280,

  /** Minimum stored image height (pixels) */
  IMAGE_MIN_HEIGHT: 960,

  /** WebP quality (1-100) */
  IMAGE_COMPRESSION_QUALITY: 85,

  /** Maximum reference images per chore (from spec: up to 21) */
  MAX_REFERENCE_IMAGES: 21,

  /** Anthropic API key for Claude Vision bulk chore detection (optional) */
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || '',

  // ──────────────────────────────────────────────
  // Authentication
  // ──────────────────────────────────────────────

  /** Default PIN digit length */
  DEFAULT_PIN_LENGTH: 4,

  /** If true, letters are allowed in PINs */
  ALLOW_ALPHANUMERIC_PIN: false,

  /** Session cookie max age in milliseconds (30 days, rolling) */
  SESSION_MAX_AGE_MS: 30 * 24 * 60 * 60 * 1000,

  /** Failed PIN attempts before lockout */
  PIN_LOCKOUT_ATTEMPTS: 5,

  /** Lockout duration in minutes */
  PIN_LOCKOUT_MINUTES: 15,

  // ──────────────────────────────────────────────
  // Scheduling
  // ──────────────────────────────────────────────

  /** School year start date (affects notification quiet-hours logic) */
  SCHOOL_YEAR_START: '2026-08-15',

  // ──────────────────────────────────────────────
  // Server
  // ──────────────────────────────────────────────

  PORT: process.env.PORT || 3001,

  // ──────────────────────────────────────────────
  // WebAuthn
  // ──────────────────────────────────────────────
  // 'localhost' is a WebAuthn-spec-valid RP ID for local dev. Set WEBAUTHN_RP_ID
  // to your real domain in backend/.env for any real (non-localhost) deployment.
  WEBAUTHN_RP_ID:   process.env.WEBAUTHN_RP_ID || 'localhost',
  EXTERNAL_PORT:    process.env.EXTERNAL_PORT  || '',
  WEBAUTHN_ORIGIN:  `https://${process.env.WEBAUTHN_RP_ID || 'localhost'}`,
  WEBAUTHN_ORIGINS: (() => {
    const host = process.env.WEBAUTHN_RP_ID || 'localhost';
    const port = process.env.EXTERNAL_PORT  || '';
    return port ? [`https://${host}`, `https://${host}:${port}`] : [`https://${host}`];
  })(),
  WEBAUTHN_STEP_UP_WINDOW_MS: 5 * 60 * 1000, // 5 minutes

  /** Absolute path where images are stored (outside web root) */
  UPLOAD_DIR: process.env.UPLOAD_DIR || path.join(REPO_ROOT, 'backend', 'uploads', 'images'),

  // ──────────────────────────────────────────────
  // Web Push (VAPID) – run `npm run gen-vapid` to populate these
  // ──────────────────────────────────────────────
  VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY || '',
  VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY || '',
  VAPID_SUBJECT: process.env.VAPID_SUBJECT || 'mailto:admin@choreboard.local',

  // ──────────────────────────────────────────────
  // Banking Settings
  // ──────────────────────────────────────────────
  ALLOW_NEGATIVE_BALANCE: true,
  KID_SPENDING_BLOCKED_AT_ZERO: true,
  PUNISHMENT_DISPUTE_WINDOW_HOURS: 168, // 7 days
  PUNISHMENT_AUTO_APPROVE_ON_TIMEOUT: true,
  EXPENSE_REVERSAL_WINDOW_DAYS: 14,
  RECEIPT_PENALTY_PERCENTAGE: 10,
  MIN_EXPENSE_REJECTION_NOTE_LENGTH: 10,
  MIN_PUNISHMENT_EXPLANATION_LENGTH: 25,
  AUTO_GENERATE_MONTHLY_STATEMENT: true,
  LEDGER_ACTIVE_DISPLAY_DAYS: 90,

  RECEIPTS_DIR:  process.env.RECEIPTS_DIR  || path.join(REPO_ROOT, 'receipts'),
  STATEMENTS_DIR: process.env.STATEMENTS_DIR || path.join(REPO_ROOT, 'statements'),
  ARCHIVES_DIR:  process.env.ARCHIVES_DIR  || path.join(REPO_ROOT, 'archives'),

  // ──────────────────────────────────────────────
  // TTS / Voice Cloning (optional — see INSTALL.md)
  // ──────────────────────────────────────────────
  TTS_AVAILABLE,           // bool — false if Chatterbox or reference WAV missing

  // [Lavinia_claude BEGIN]
  /** Whether the choreboard-chatterbox systemd service is installed on this host.
   *  Set HAS_CHATTERBOX=false in backend/.env to skip all systemctl calls on
   *  machines where Chatterbox is not installed (default: true). */
  HAS_CHATTERBOX: process.env.HAS_CHATTERBOX !== 'false',
  // [Lavinia_claude END]

  CHATTERBOX_SERVER_URL:       'http://127.0.0.1:5050',
  CHATTERBOX_TURBO_SERVER_URL: 'http://127.0.0.1:5051',
  AUDIO_DIR:               process.env.AUDIO_DIR || path.join(REPO_ROOT, 'uploads', 'audio'),
  // Per-chore audio is kept until its chore is finished, then this many days more.
  // (audit F-03 2026-08-15 — the old blanket mtime TTL deleted audio for chores that
  // were still open, so the cache could never finish filling.)
  AUDIO_GRACE_DAYS_AFTER_COMPLETE: 7,
  AUDIO_MAX_MB: 4096,              // audio folder size cap; oldest unprotected clips go first
  AUDIO_GRACE_DAYS_AI_CHORE: 14,   // AI-created one-off chores: reaped 14 days after paid/deleted
  // Fallback sweep for files that cannot be attributed to any chore at all.
  AUDIO_TTL_ORPHAN_DAYS:      90,
  AUDIO_TTL_FREQUENT_DAYS:    90,
  AUDIO_TTL_INFREQUENT_DAYS:  7, // [Hyrum_claude 2026-04-09T15:00] reduced from 14; submit phrases re-seed from source on next assignment
  AUDIO_FREQUENT_THRESHOLD:   5,

  // ──────────────────────────────────────────────
  // AI Features — each independently opt-in at install time via
  // install/setup-wizard.js (or hand-edit backend/.env). See aiProvider.js
  // for how *_PROVIDER/*_MODEL are actually consumed; these are read-only
  // mirrors for UI/status display (e.g. admin health checks).
  // ──────────────────────────────────────────────
  /** Bulk chore-detection from photos (backend/src/utils/claudeVision.js) */
  BULK_DETECT_ENABLED:  process.env.BULK_DETECT_ENABLED !== 'false',
  BULK_DETECT_PROVIDER: process.env.BULK_DETECT_PROVIDER || 'anthropic', // 'anthropic' | 'openrouter'
  BULK_DETECT_MODEL:    process.env.BULK_DETECT_MODEL || '',

  /** AI completion review — Grandpa Choragous judgment (backend/src/utils/aiReview.js) */
  AI_REVIEW_ENABLED:  process.env.AI_REVIEW_ENABLED !== 'false',
  AI_REVIEW_PROVIDER: process.env.AI_REVIEW_PROVIDER || 'anthropic',
  AI_REVIEW_MODEL:    process.env.AI_REVIEW_MODEL || '',

  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY || '',
  OPENROUTER_MODEL:   process.env.OPENROUTER_MODEL || '',
});
