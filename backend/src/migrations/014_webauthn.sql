-- WebAuthn credentials + session extensions for step-up auth (Phase 2)

CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id             SERIAL PRIMARY KEY,
  user_id        INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id  TEXT NOT NULL UNIQUE,
  public_key     TEXT NOT NULL,
  counter        BIGINT DEFAULT 0,
  device_type    TEXT,
  transports     TEXT[],
  created_at     TIMESTAMPTZ DEFAULT NOW(),
  last_used      TIMESTAMPTZ
);

-- Challenge stored between options request and verify request
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS webauthn_challenge TEXT;

-- Stamped after successful auth-verify, checked by requireStepUp middleware
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS webauthn_verified_at TIMESTAMPTZ;
