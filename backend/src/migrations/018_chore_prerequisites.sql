-- 018: Chore prerequisites (linked chores)
-- A chore can require other chores to be approved/paid before it can pay out.
-- Stored at the TEMPLATE level (root chore). Instances inherit via their parent_chore_id.
-- For per-instance overrides ("just this one"), chore_id can be the instance ID.

CREATE TABLE IF NOT EXISTS chore_prerequisites (
  chore_id          INT NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
  required_chore_id INT NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
  PRIMARY KEY (chore_id, required_chore_id),
  CHECK (chore_id <> required_chore_id)
);

CREATE INDEX IF NOT EXISTS idx_chore_prereqs_chore    ON chore_prerequisites(chore_id);
CREATE INDEX IF NOT EXISTS idx_chore_prereqs_required ON chore_prerequisites(required_chore_id);
