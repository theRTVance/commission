-- Device authentication tables (Phase 1)

CREATE TABLE IF NOT EXISTS devices (
  id                   SERIAL PRIMARY KEY,
  fingerprint          TEXT NOT NULL,
  nickname             TEXT NOT NULL DEFAULT '',
  key_hash             TEXT NOT NULL,
  expires_at           TIMESTAMPTZ NOT NULL,
  revoked              BOOLEAN DEFAULT FALSE,
  external_access      BOOLEAN DEFAULT FALSE,
  last_seen            TIMESTAMPTZ,
  last_ip              TEXT,
  created_at           TIMESTAMPTZ DEFAULT NOW(),
  updated_at           TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS device_users (
  device_id  INT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  user_id    INT NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  PRIMARY KEY (device_id, user_id)
);

CREATE TABLE IF NOT EXISTS device_requests (
  id           SERIAL PRIMARY KEY,
  fingerprint  TEXT NOT NULL,
  nickname     TEXT NOT NULL DEFAULT '',
  requested_by INT REFERENCES users(id),
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending','approved','rejected')),
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_totp (
  user_id     INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret      TEXT NOT NULL,
  confirmed   BOOLEAN DEFAULT FALSE,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  last_used   TIMESTAMPTZ
);
