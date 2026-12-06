-- 'character_comment' (Catcha's comments on Timber's chores) was written by the app but never
-- allowed by the CHECK constraint, so every insert failed silently ("[catcha comment] ...
-- violates check constraint") from the day the feature shipped. 2026-11-08.
ALTER TABLE chore_notes DROP CONSTRAINT IF EXISTS chore_notes_note_type_check;
ALTER TABLE chore_notes ADD CONSTRAINT chore_notes_note_type_check
  CHECK (note_type = ANY (ARRAY['task','rejection','adjustment','comment','delete_reason','ai_review','character_comment']));
