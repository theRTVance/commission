-- Choreboard Database Schema
-- Run as: psql -U choreuser -d choreboard -f 001_init.sql

BEGIN;

-- ──────────────────────────────────────────────
-- Users
-- ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT UNIQUE,
  role          TEXT NOT NULL CHECK (role IN ('child', 'parent', 'admin')),
  pin_hash      TEXT NOT NULL,
  avatar_color  TEXT DEFAULT '#7c3aed',  -- purple default
  is_active     BOOLEAN DEFAULT TRUE,
  pin_attempts  INT DEFAULT 0,
  locked_until  TIMESTAMPTZ,
  notification_settings JSONB DEFAULT '{
    "chore_assigned": true,
    "submission_received": true,
    "approved": true,
    "rejected": true,
    "payment_adjusted": true,
    "payment_received": true,
    "overdue_task": true,
    "comment_added": true,
    "sleep_start": "21:00",
    "sleep_end": "07:00",
    "school_start": "08:00",
    "school_end": "14:30",
    "school_notifications_blocked": true,
    "push_subscriptions": []
  }'::jsonb,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

-- ──────────────────────────────────────────────
-- Sessions  (HttpOnly cookie auth)
-- ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sessions (
  id            TEXT PRIMARY KEY,            -- random 32-byte hex
  user_id       INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at    TIMESTAMPTZ NOT NULL,
  last_seen     TIMESTAMPTZ DEFAULT NOW(),
  created_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires  ON sessions(expires_at);

-- ──────────────────────────────────────────────
-- Predefined Chore Library
-- ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS predefined_chores (
  id              SERIAL PRIMARY KEY,
  task_name       TEXT NOT NULL UNIQUE,
  emoji           TEXT NOT NULL DEFAULT '📋',
  room_category   TEXT NOT NULL DEFAULT 'General',
  base_units      INT NOT NULL DEFAULT 1,
  rate_per_unit   NUMERIC(10,2) NOT NULL DEFAULT 1.00,
  advanced_pay    BOOLEAN DEFAULT FALSE,   -- child can set unit count
  pay_immediately BOOLEAN DEFAULT FALSE,
  default_notes   TEXT,
  is_active       BOOLEAN DEFAULT TRUE,
  submitted_by    INT REFERENCES users(id),
  approved_by     INT REFERENCES users(id),
  pending_approval BOOLEAN DEFAULT FALSE,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ──────────────────────────────────────────────
-- Chores
-- ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS chores (
  id                    SERIAL PRIMARY KEY,
  task_name             TEXT NOT NULL,
  assigned_user_id      INT NOT NULL REFERENCES users(id),
  created_by_user_id    INT NOT NULL REFERENCES users(id),
  predefined_chore_id   INT REFERENCES predefined_chores(id),

  -- Payment
  base_units            NUMERIC(10,2) NOT NULL DEFAULT 1,
  rate_per_unit         NUMERIC(10,2) NOT NULL DEFAULT 1.00,
  payment_amount        NUMERIC(10,2) GENERATED ALWAYS AS (base_units * rate_per_unit) STORED,
  is_paid_chore         BOOLEAN DEFAULT TRUE,    -- false = "Unpaid" chore
  unpaid_reason         TEXT,                    -- hidden from child
  pay_immediately       BOOLEAN DEFAULT FALSE,

  -- Submission
  submitted_units       NUMERIC(10,2),           -- what child claimed
  adjusted_units        NUMERIC(10,2),           -- parent override
  adjustment_reason     TEXT,

  -- Status
  status TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN (
    'assigned',
    'submitted',
    'rejected',
    'payment_adjusted',
    'approved',
    'paid'
  )),

  -- Scheduling
  due_date              TIMESTAMPTZ,
  deadline_enforced     BOOLEAN DEFAULT FALSE,   -- forfeit if missed

  -- Repeat
  repeat_type           TEXT DEFAULT 'none' CHECK (repeat_type IN ('none','daily','weekly','monthly')),
  repeat_days           INT[],                   -- for weekly: 0=Sun…6=Sat
  repeat_day_of_month   INT,                     -- for monthly
  repeat_time           TIME,
  parent_chore_id       INT REFERENCES chores(id), -- template chore for repeating series

  -- Flags
  overdue_notification_count INT DEFAULT 0,

  created_at            TIMESTAMPTZ DEFAULT NOW(),
  updated_at            TIMESTAMPTZ DEFAULT NOW(),
  paid_at               TIMESTAMPTZ,
  submitted_at          TIMESTAMPTZ,
  approved_at           TIMESTAMPTZ,
  rejected_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_chores_assigned_user  ON chores(assigned_user_id);
CREATE INDEX IF NOT EXISTS idx_chores_created_by     ON chores(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_chores_status         ON chores(status);
CREATE INDEX IF NOT EXISTS idx_chores_due_date       ON chores(due_date);
CREATE INDEX IF NOT EXISTS idx_chores_parent         ON chores(parent_chore_id);

-- ──────────────────────────────────────────────
-- Chore Images
-- ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS chore_images (
  id                SERIAL PRIMARY KEY,
  chore_id          INT NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
  image_path        TEXT NOT NULL,           -- relative to UPLOAD_DIR
  image_type        TEXT NOT NULL CHECK (image_type IN ('reference','proof','markup')),
  uploaded_by       INT NOT NULL REFERENCES users(id),
  parent_image_id   INT REFERENCES chore_images(id), -- for markup: points to original
  original_filename TEXT,
  created_at        TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chore_images_chore ON chore_images(chore_id);

-- ──────────────────────────────────────────────
-- Chore Notes / Comments
-- ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS chore_notes (
  id          SERIAL PRIMARY KEY,
  chore_id    INT NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
  user_id     INT NOT NULL REFERENCES users(id),
  note_text   TEXT NOT NULL,
  note_type   TEXT NOT NULL CHECK (note_type IN ('task','rejection','adjustment','comment','delete_reason','ai_review')),
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chore_notes_chore ON chore_notes(chore_id);

-- ──────────────────────────────────────────────
-- Audit Log (append-only)
-- ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS audit_log (
  id          SERIAL PRIMARY KEY,
  chore_id    INT REFERENCES chores(id) ON DELETE SET NULL,
  user_id     INT REFERENCES users(id)  ON DELETE SET NULL,
  user_name   TEXT NOT NULL,   -- snapshot at time of action
  action_type TEXT NOT NULL,
  description TEXT NOT NULL,
  old_value   JSONB,
  new_value   JSONB,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_chore  ON audit_log(chore_id);
CREATE INDEX IF NOT EXISTS idx_audit_user   ON audit_log(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_type   ON audit_log(action_type);

-- ──────────────────────────────────────────────
-- Bank Balances
-- ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS bank_balances (
  id           SERIAL PRIMARY KEY,
  user_id      INT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  balance      NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  last_updated TIMESTAMPTZ DEFAULT NOW()
);

-- ──────────────────────────────────────────────
-- Bank Transactions
-- ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS bank_transactions (
  id               SERIAL PRIMARY KEY,
  user_id          INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chore_id         INT REFERENCES chores(id) ON DELETE SET NULL,
  amount           NUMERIC(10,2) NOT NULL,
  transaction_type TEXT NOT NULL CHECK (transaction_type IN ('earning','adjustment','deduction')),
  description      TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bank_tx_user ON bank_transactions(user_id);

-- ──────────────────────────────────────────────
-- Push Subscriptions
-- ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id          SERIAL PRIMARY KEY,
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  user_agent  TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, endpoint)
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);

-- ──────────────────────────────────────────────
-- Seed: Predefined Chore Library
-- ──────────────────────────────────────────────
INSERT INTO predefined_chores (task_name, emoji, room_category, base_units, rate_per_unit, advanced_pay, pay_immediately, default_notes) VALUES
  ('Make a Meal',              '🍳', 'Kitchen',     1,  1.00, FALSE, FALSE, 'Prepare a meal for the family with supervision'),
  ('Load the Dishwasher',      '🍽️', 'Kitchen',     1,  1.00, FALSE, FALSE, 'Load all dirty dishes, add soap, start dishwasher cycle'),
  ('Unload the Dishwasher',    '🍽️', 'Kitchen',     1,  1.00, FALSE, FALSE, 'Put all clean dishes away in the right places'),
  ('Sweep Kitchen Floor',      '🧹', 'Kitchen',     1,  1.00, FALSE, FALSE, 'Sweep all crumbs and debris from kitchen floor'),
  ('Wipe Down Counters',       '🧽', 'Kitchen',     1,  1.00, FALSE, FALSE, 'Wipe all kitchen countertops with a damp cloth'),
  ('Take Out Trash',           '🗑️', 'Kitchen',     1,  1.00, FALSE, FALSE, 'Collect trash from kitchen, tie bag, take to outside bin'),
  ('Dukey Scoopy (Dog Poopy)', '💩', 'Outside',     1,  3.00, TRUE,  TRUE,  'Scoop dog poop from yard, weigh it on scale, take photo of scale reading'),
  ('Mow Lawn Front',           '🌱', 'Outside',     1, 10.00, FALSE, TRUE,  'Mow entire front yard, edge sidewalks, bag clippings'),
  ('Mow Lawn Back',            '🌱', 'Outside',     1, 15.00, FALSE, TRUE,  'Mow entire back yard, edge fence line, bag clippings'),
  ('Water Plants',             '🪴', 'Outside',     1,  1.00, FALSE, FALSE, 'Water all outdoor plants and pots'),
  ('Garbage Bins to Street',   '🗑️', 'Outside',     1,  1.00, FALSE, FALSE, 'Roll all garbage and recycling bins to the curb on pickup day'),
  ('Bring Bins In',            '🗑️', 'Outside',     1,  1.00, FALSE, FALSE, 'Bring all garbage and recycling bins back from curb after pickup'),
  ('Clean Bathroom Floor',     '🚿', 'Bathroom',    1,  1.00, FALSE, FALSE, 'Sweep and mop bathroom floor, move bath mat first'),
  ('Clean Toilet',             '🚽', 'Bathroom',    1,  1.00, FALSE, FALSE, 'Scrub toilet bowl, wipe seat, lid, tank, and base'),
  ('Clean Bathroom Sink',      '🪥', 'Bathroom',    1,  1.00, FALSE, FALSE, 'Scrub sink, wipe faucet and counter, wipe mirror'),
  ('Vacuum Living Room',       '🛋️', 'Living Room', 1,  1.00, FALSE, FALSE, 'Vacuum all carpeted areas in living room, move small items'),
  ('Mop Living Room',          '🧹', 'Living Room', 1,  1.00, FALSE, FALSE, 'Mop all hard floors in living room'),
  ('Tidy Living Room',         '🛋️', 'Living Room', 1,  1.00, FALSE, FALSE, 'Pick up clutter, straighten pillows and blankets'),
  ('Clean Bedroom',            '🛏️', 'Bedroom',     1,  1.00, FALSE, FALSE, 'Make bed, put away clothes, vacuum or sweep floor, tidy desk'),
  ('Vacuum Bedroom',           '🛏️', 'Bedroom',     1,  1.00, FALSE, FALSE, 'Vacuum entire bedroom floor including under bed and furniture'),
  ('Feed Dogs',                '🐕', 'Pets',        1,  1.00, FALSE, FALSE, 'Fill food and water bowls for dogs'),
  ('Walk the Dog',             '🦮', 'Pets',        1,  1.00, FALSE, FALSE, 'Take dog for a walk around the block'),
  ('Wash the Dog',             '🐾', 'Pets',        1,  2.00, FALSE, FALSE, 'Bathe the dog with dog shampoo, dry thoroughly'),
  ('Clean Cat Litter Box',     '🐱', 'Pets',        1,  1.00, FALSE, FALSE, 'Scoop litter box, dispose of waste, refill if needed'),
  ('Do Laundry',               '👕', 'Laundry',     1,  1.00, FALSE, FALSE, 'Sort clothes, run washer, transfer to dryer, fold and put away'),
  ('Fold Laundry',             '👕', 'Laundry',     1,  1.00, FALSE, FALSE, 'Fold all clean laundry and put away in correct drawers'),
  ('Wipe Down Appliances',     '🧽', 'Kitchen',     1,  1.00, FALSE, FALSE, 'Wipe down outside of fridge, microwave, toaster')
ON CONFLICT DO NOTHING;

COMMIT;
