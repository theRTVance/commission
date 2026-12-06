-- Chore series identity (2026-08-09)
--
-- PROBLEM THIS SOLVES
-- A "multi-day weekly" chore (e.g. School Mon-Fri) was never one entity. It was
-- N independent root rows (parent_chore_id IS NULL, one per weekday) that shared
-- only a task_name STRING. Nothing in the schema said they belonged together.
--
-- So every feature that needs "the chore" as a concept re-derived the family by
-- string-matching, and each derivation used different predicates. There were
-- eight of them, and they disagreed:
--
--   chores.js weeklyFamilyDayMap  user+name+weekly+parent IS NULL+not deleted
--   chores.js dup-guard           creator+user+name+type+days+5s window
--   chores.js PATCH scope=all     name+user
--   chores.js prereq targets      name+user+type+parent IS NULL
--   chores.js payment cascade     name+user+type (+status varies)
--   payments.js spawn dedup       user+name+date+status<>'paid'
--   spawnerOverhaul.js dedup      user+name+date (INCLUDING deleted)
--   ChoreCreator.jsx picker       name+user+type
--
-- Every "repeating chore" bug in this app's history is two of those disagreeing:
-- prereqs linking to one weekday only, payouts zeroing on off-days, edits
-- spawning 4 extra events, deleted chores resurrecting, pickers showing a chore
-- three times. Patching them individually just moves the disagreement.
--
-- series_id makes the family explicit. Every row that is "the same recurring
-- chore" carries the same series_id: all sibling weekday chains, and every
-- instance spawned from any of them. Family lookup becomes `WHERE series_id=$1`
-- everywhere, so there is exactly one answer to "which rows are this chore".
--
-- INVARIANTS (enforce these in code, not just here):
--   - series_id is assigned once at creation and NEVER changes.
--   - A spawned instance inherits its template's series_id verbatim.
--   - A new sibling weekday chain inherits the series_id of the chore it was
--     added to — it does not mint a new one.
--   - Rows with repeat_type='none' still get a series_id (their own), so callers
--     never have to special-case NULL.

ALTER TABLE chores ADD COLUMN IF NOT EXISTS series_id UUID;

-- ── Backfill ────────────────────────────────────────────────────────────────
-- Done in dependency order so each step can be reasoned about independently.
-- Re-runnable: every step is guarded by `series_id IS NULL`.

-- Step 1: every existing ROOT (parent_chore_id IS NULL) gets a fresh series_id.
-- This includes deleted/paid roots — history rows must stay attached to their
-- family, and a deleted root can still have live children (a child's Clean
-- Stairs #1580 is deleted with live child #1596; dropping it would orphan them).
UPDATE chores
   SET series_id = gen_random_uuid()
 WHERE parent_chore_id IS NULL
   AND series_id IS NULL;

-- Step 2: instances inherit from their root. parent_chore_id chains are at most
-- a few links deep but are NOT guaranteed to be one level (spawnNextInstance
-- historically set parent to the previous INSTANCE, not the root — see the
-- Feedo Doggo chain 1272→1273→1274→...). Walk to the true root recursively.
WITH RECURSIVE chain AS (
  SELECT id, parent_chore_id, id AS root_id
    FROM chores
   WHERE parent_chore_id IS NULL
  UNION ALL
  SELECT c.id, c.parent_chore_id, chain.root_id
    FROM chores c
    JOIN chain ON c.parent_chore_id = chain.id
)
UPDATE chores c
   SET series_id = r.series_id
  FROM chain
  JOIN chores r ON r.id = chain.root_id
 WHERE c.id = chain.id
   AND c.series_id IS NULL
   AND r.series_id IS NOT NULL;

-- Step 3: merge the sibling weekday roots of a multi-day weekly chore into ONE
-- series. Step 1 gave each weekday root its own id because the schema had no
-- way to know they were related; this is the one place we must fall back to the
-- old string heuristic (name + assignee + repeat_type), and we do it exactly
-- once, here, instead of in eight query sites forever. Lowest root id wins.
WITH canonical AS (
  SELECT task_name, assigned_user_id, repeat_type,
         MIN(id) AS keep_id
    FROM chores
   WHERE parent_chore_id IS NULL
     AND repeat_type = 'weekly'
   GROUP BY task_name, assigned_user_id, repeat_type
  HAVING COUNT(*) > 1
),
remap AS (
  SELECT c.series_id AS from_series, k.series_id AS to_series
    FROM chores c
    JOIN canonical ca
      ON c.task_name = ca.task_name
     AND c.assigned_user_id = ca.assigned_user_id
     AND c.repeat_type = ca.repeat_type
    JOIN chores k ON k.id = ca.keep_id
   WHERE c.parent_chore_id IS NULL
     AND c.id <> ca.keep_id
)
UPDATE chores c
   SET series_id = remap.to_series
  FROM remap
 WHERE c.series_id = remap.from_series;

-- Step 4: anything still NULL (orphans whose parent row was hard-deleted) gets
-- its own series rather than being left NULL — keeps the NOT NULL guarantee
-- below honest and stops callers from needing a NULL branch.
UPDATE chores
   SET series_id = gen_random_uuid()
 WHERE series_id IS NULL;

ALTER TABLE chores ALTER COLUMN series_id SET DEFAULT gen_random_uuid();

-- Safe to enforce now that every row is populated. Guarded so re-running the
-- migration on an already-migrated DB doesn't error.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_name = 'chores' AND column_name = 'series_id'
                AND is_nullable = 'YES')
     AND NOT EXISTS (SELECT 1 FROM chores WHERE series_id IS NULL)
  THEN
    ALTER TABLE chores ALTER COLUMN series_id SET NOT NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_chores_series_id ON chores (series_id);
-- Family-scoped date lookups (payout prereq checks, spawner dedup) hit this.
CREATE INDEX IF NOT EXISTS idx_chores_series_due ON chores (series_id, due_date);
