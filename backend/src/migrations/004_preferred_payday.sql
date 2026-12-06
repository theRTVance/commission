-- Migration 004: Per-user preferred payday
-- Children can override the global PAYDAY_DOW with their own preferred day.
-- NULL means "use global default from config".

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS preferred_payday INT CHECK (preferred_payday BETWEEN 0 AND 6);
