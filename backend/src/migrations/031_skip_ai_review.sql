-- 031 — per-chore "no AI review" (2026-12-05): proof photos of these chores are never sent to the AI.
-- A series-wide setting (School, Shower, Tubby). The trigger makes every new row of a series inherit it,
-- so no spawn or sibling-weekday INSERT has to remember to copy it.
ALTER TABLE chores ADD COLUMN IF NOT EXISTS skip_ai_review BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION chores_inherit_skip_ai() RETURNS trigger AS $$
BEGIN
  IF NOT NEW.skip_ai_review AND EXISTS (SELECT 1 FROM chores WHERE series_id = NEW.series_id AND skip_ai_review) THEN
    NEW.skip_ai_review := TRUE;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS chores_inherit_skip_ai ON chores;
CREATE TRIGGER chores_inherit_skip_ai BEFORE INSERT ON chores
  FOR EACH ROW EXECUTE FUNCTION chores_inherit_skip_ai();
