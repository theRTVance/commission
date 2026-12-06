-- Add repeat_interval to support "every N months" chores (1–6, 12)
ALTER TABLE chores ADD COLUMN IF NOT EXISTS repeat_interval INT NOT NULL DEFAULT 1;
