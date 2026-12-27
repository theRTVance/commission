-- 034 — Bounty Board (2026-12-25). A bounty is an OPEN paid job with no assignee. The first child to claim it
-- gets their own normal chore (assigned -> submitted -> approved -> paid); the bounty row then stays as the record.
-- Kept in its own table on purpose: every chores query assumes an assignee, so unassigned chores would break them.
CREATE TABLE IF NOT EXISTS bounties (
  id                 SERIAL PRIMARY KEY,
  task_name          TEXT NOT NULL,
  notes              TEXT,
  amount             NUMERIC(10,2) NOT NULL CHECK (amount > 0),   -- flat pay for the whole job
  require_proof      BOOLEAN NOT NULL DEFAULT TRUE,
  days_to_finish     INT NOT NULL DEFAULT 1 CHECK (days_to_finish BETWEEN 0 AND 30),  -- due this many days after claiming
  status             TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','claimed','cancelled')),
  created_by_user_id INT NOT NULL REFERENCES users(id),
  claimed_by_user_id INT REFERENCES users(id),
  claimed_chore_id   INT REFERENCES chores(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claimed_at         TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_bounties_status ON bounties(status);
-- The chore category "Bounty": set on the chore a claim creates.
ALTER TABLE chores ADD COLUMN IF NOT EXISTS bounty_id INT REFERENCES bounties(id) ON DELETE SET NULL;
