-- Migration 005: release_after column for repeat chores
-- Prevents children from seeing the next repeat instance until after their sleep_end time.
-- Safe to re-run (IF NOT EXISTS).

ALTER TABLE chores ADD COLUMN IF NOT EXISTS release_after TIMESTAMPTZ;
