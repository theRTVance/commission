-- Per-child default: Catcha comments on every chore created for them (any assigner).
-- 2026-11-08: on for Sam (loves Catcha).
ALTER TABLE users ADD COLUMN IF NOT EXISTS catcha_comments BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE users SET catcha_comments = TRUE WHERE name = 'Sam';
