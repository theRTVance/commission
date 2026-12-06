-- Per-chore "late means unpaid" (2026-11-06, Android A4 reply).
-- late_unpaid:    toggle set by the parent on the chore (whole series shares it).
-- submitted_late: set at submit time when the child submits after the window end
--                 on the due day. Payout is $0 only when BOTH are true.
ALTER TABLE chores ADD COLUMN IF NOT EXISTS late_unpaid    BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE chores ADD COLUMN IF NOT EXISTS submitted_late BOOLEAN NOT NULL DEFAULT FALSE;
