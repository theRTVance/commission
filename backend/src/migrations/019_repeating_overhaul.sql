-- 019: Repeating chores + linked chores overhaul
-- Adds `require_proof` toggle and `system_log` table for cron observability.

-- Toggle: when false, child sees "Mark Done" button instead of camera flow.
-- Default true preserves existing behavior for all existing chores.
ALTER TABLE chores
  ADD COLUMN IF NOT EXISTS require_proof BOOLEAN NOT NULL DEFAULT true;

-- System log: every cron run, every spawn/despawn/conversion, every error.
-- Lets us see exactly what the daily jobs did, without grepping journalctl.
CREATE TABLE IF NOT EXISTS system_log (
  id        BIGSERIAL PRIMARY KEY,
  run_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  job_name  TEXT NOT NULL,             -- 'spawner' | 'cleanup' | 'linked-sweep' | 'logic-check' | etc
  level     TEXT NOT NULL DEFAULT 'info',  -- 'info' | 'warn' | 'error'
  message   TEXT NOT NULL,
  chore_id  INTEGER NULL REFERENCES chores(id) ON DELETE SET NULL,
  payload   JSONB NULL
);

CREATE INDEX IF NOT EXISTS idx_system_log_run_at ON system_log(run_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_log_job_name ON system_log(job_name, run_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_log_level ON system_log(level, run_at DESC) WHERE level <> 'info';
