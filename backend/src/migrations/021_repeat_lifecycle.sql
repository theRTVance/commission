-- Repeat-chain lifecycle controls (2026-07-17)
-- repeat_stopped_at: set on the ROOT template (parent_chore_id IS NULL) when a parent
--   deletes "this and all future" (scope=all). Distinct from status so paid/approved
--   history rows are untouched, but spawnerOverhaul.js's spawner must stop for this
--   chain regardless of the root's current status. Fixes: repeating chores (e.g. "School")
--   that had ever been paid/approved were permanently un-deletable via the API, because
--   DELETE scope=all explicitly excludes status IN ('paid','approved','deleted') from the
--   rows it's willing to touch, and the spawner only checked status='deleted'.
ALTER TABLE chores ADD COLUMN IF NOT EXISTS repeat_stopped_at TIMESTAMPTZ;

-- auto_remove_days: per-chore override for how many days past due_date an unsubmitted
-- chore auto-deletes. NULL = use the global default (7 days, spawnerOverhaul.js
-- LIFETIME_PAST_DUE_DAYS). Distinct from deadline_enforced (which forfeits pay
-- immediately at the deadline) — this only controls disappearance, not payment.
ALTER TABLE chores ADD COLUMN IF NOT EXISTS auto_remove_days INTEGER;
