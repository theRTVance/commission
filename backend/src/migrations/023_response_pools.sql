-- 023_response_pools.sql  (2026-08-15)
--
-- Grandpa Choragous's spoken review is three sentences:
--   S1 serious verdict — specific to THIS chore, still generated per submission
--   S2 absurd comparison — pooled, pre-recorded
--   S3 the pun         — pooled, pre-recorded
--
-- Before this, all three were generated fresh for every single submission, with the
-- prompt explicitly instructing "never repeat the same structure or phrases across
-- responses". That guaranteed a cache miss on the longest clip in the app, forever:
-- roughly 3 renders/day at 45-90s each that could never be reused. Pooling S2 and S3
-- makes them permanent shared assets and leaves only one short sentence to synthesise.
--
-- These columns record WHICH pooled line a chore drew, so the same chore always says
-- the same thing on replay. They are assigned lazily on first AI review (not at chore
-- creation) so that none of the 18 INSERT INTO chores statements need to change —
-- pool audio is shared and permanent, so there is nothing to pre-generate per chore.
--
-- The verdict selects the BUCKET (done / partial / not_done / cant_tell); the index
-- below selects the line within it. Buckets are kept the same length on purpose so a
-- single index is valid whichever bucket the verdict lands on.

ALTER TABLE chores ADD COLUMN IF NOT EXISTS comparison_idx INT;
ALTER TABLE chores ADD COLUMN IF NOT EXISTS pun_idx        INT;

-- Least-recently-used selection needs to know what a user has heard recently.
CREATE TABLE IF NOT EXISTS phrase_usage (
  user_id    INT  NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pool       TEXT NOT NULL,            -- 'comparison' | 'pun' | 'submit'
  idx        INT  NOT NULL,
  last_used  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  use_count  INT  NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, pool, idx)
);

CREATE INDEX IF NOT EXISTS phrase_usage_lru_idx
  ON phrase_usage (user_id, pool, last_used);
