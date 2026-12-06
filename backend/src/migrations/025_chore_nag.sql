-- 025_chore_nag.sql  (2026-10-31)
-- "Annoy the child": repeat the push reminder every N minutes, starting at the
-- chore's due time, until it is submitted. NULL = nagging off.
-- Default 60 so every chore (including the INSERTs that don't mention the column)
-- nags hourly. Recurring-chore INSERTs MUST copy the template's value, or a
-- spawned instance silently reverts to 60 (same trap as series_id).
ALTER TABLE chores ADD COLUMN IF NOT EXISTS nag_interval_minutes INT DEFAULT 60;
ALTER TABLE chores ADD COLUMN IF NOT EXISTS last_nag_sent_at TIMESTAMPTZ;
-- Escalating mode: gaps shrink 60 -> 30 -> 15 -> 7 -> 1 min (then stay at 1) until submitted.
-- nag_count is how many nags this chore has had; it picks the rung of the ladder.
ALTER TABLE chores ADD COLUMN IF NOT EXISTS nag_escalate BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE chores ADD COLUMN IF NOT EXISTS nag_count INT NOT NULL DEFAULT 0;
