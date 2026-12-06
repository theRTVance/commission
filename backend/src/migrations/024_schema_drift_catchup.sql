-- 024: capture columns/tables that exist in production but were never in a migration.
--
-- Found 2026-08-29 by diffing the live `choreboard` schema against a database built
-- from 001..023. These objects had been added by hand at some point, so a fresh clone
-- of this repo produced a database the app could not run against:
--
--   * chores.deleted_at / deleted_by_user_id — soft delete. Every "WHERE deleted_at
--     IS NULL" in the codebase referenced a column no migration created.
--   * app_settings — read by the TTS layer (app_settings.tts_model). Missing entirely.
--   * device_requests.approved_key / poll_token — device auth pairing.
--
-- All idempotent: safe to run against the live DB, which already has them.

ALTER TABLE chores ADD COLUMN IF NOT EXISTS deleted_at         TIMESTAMPTZ;
ALTER TABLE chores ADD COLUMN IF NOT EXISTS deleted_by_user_id INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'chores'::regclass AND conname = 'chores_deleted_by_user_id_fkey'
  ) THEN
    ALTER TABLE chores
      ADD CONSTRAINT chores_deleted_by_user_id_fkey
      FOREIGN KEY (deleted_by_user_id) REFERENCES users(id);
  END IF;
END $$;

-- Soft-deleted rows are excluded from nearly every read path; index the live ones.
CREATE INDEX IF NOT EXISTS idx_chores_not_deleted ON chores (deleted_at) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE device_requests ADD COLUMN IF NOT EXISTS approved_key TEXT;
ALTER TABLE device_requests ADD COLUMN IF NOT EXISTS poll_token   TEXT;
