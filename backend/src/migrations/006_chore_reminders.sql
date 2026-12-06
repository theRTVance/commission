-- Migration 006: Chore reminder scheduling
-- Creates the chore_reminders table for per-chore push notification reminders.

CREATE TABLE IF NOT EXISTS chore_reminders (
  id            SERIAL PRIMARY KEY,
  chore_id      INT NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
  remind_at     TIMESTAMPTZ NOT NULL,
  reminder_type TEXT NOT NULL DEFAULT 'custom', -- 'preset_15m','preset_1h','preset_1d','custom'
  sent          BOOLEAN NOT NULL DEFAULT false,
  sent_at       TIMESTAMPTZ,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chore_reminders_pending
  ON chore_reminders(remind_at) WHERE sent = false;
