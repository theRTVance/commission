-- Migration 008: time windows for chores
BEGIN;

-- Add optional submission time window
ALTER TABLE chores ADD COLUMN IF NOT EXISTS window_start TIME;
ALTER TABLE chores ADD COLUMN IF NOT EXISTS window_end   TIME;

-- Fix status constraint — 'scheduled' was used in spawn code but missing from constraint
-- Also add 'deleted' for future soft-delete support
ALTER TABLE chores DROP CONSTRAINT IF EXISTS chores_status_check;
ALTER TABLE chores ADD CONSTRAINT chores_status_check
  CHECK (status IN (
    'assigned', 'scheduled', 'submitted', 'rejected',
    'payment_adjusted', 'approved', 'paid', 'deleted'
  ));

COMMIT;
