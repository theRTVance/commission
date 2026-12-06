-- 017_submit_phrases.sql
-- Adds submit phrase assignment columns to chores table.
-- Each chore gets a randomly-assigned Grandpa Choragous submit phrase at creation time.

ALTER TABLE chores ADD COLUMN IF NOT EXISTS submit_phrase_text TEXT;
ALTER TABLE chores ADD COLUMN IF NOT EXISTS submit_phrase_idx  INT;
