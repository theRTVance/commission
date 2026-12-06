-- 027_sync_stamps.sql  (2026-11-05)
-- Per-user "something changed" signal for GET /api/sync/stamps (job A3).
-- Triggers (not route hooks) so EVERY writer is covered: routes, cron jobs, manual SQL.
-- Each change does pg_notify('sync_stamp', '<user_id>'); the server bumps an in-memory stamp.

CREATE OR REPLACE FUNCTION sync_notify_chore() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_notify('sync_stamp', NEW.assigned_user_id::text);
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM pg_notify('sync_stamp', OLD.assigned_user_id::text);
    RETURN OLD;
  END IF;
  -- UPDATE: ignore rows that only changed nag bookkeeping (the nag job writes every minute)
  IF (to_jsonb(NEW) - ARRAY['last_nag_sent_at','nag_count','updated_at','overdue_notification_count'])
     = (to_jsonb(OLD) - ARRAY['last_nag_sent_at','nag_count','updated_at','overdue_notification_count']) THEN
    RETURN NEW;
  END IF;
  PERFORM pg_notify('sync_stamp', NEW.assigned_user_id::text);
  IF OLD.assigned_user_id IS DISTINCT FROM NEW.assigned_user_id THEN
    PERFORM pg_notify('sync_stamp', OLD.assigned_user_id::text);   -- reassignment affects both
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sync_notify_user_row() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM pg_notify('sync_stamp', OLD.user_id::text);
    RETURN OLD;
  END IF;
  PERFORM pg_notify('sync_stamp', NEW.user_id::text);
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_chores ON chores;
CREATE TRIGGER trg_sync_chores AFTER INSERT OR UPDATE OR DELETE ON chores
  FOR EACH ROW EXECUTE FUNCTION sync_notify_chore();

DROP TRIGGER IF EXISTS trg_sync_bank_tx ON bank_transactions;
CREATE TRIGGER trg_sync_bank_tx AFTER INSERT OR UPDATE OR DELETE ON bank_transactions
  FOR EACH ROW EXECUTE FUNCTION sync_notify_user_row();

DROP TRIGGER IF EXISTS trg_sync_bank_bal ON bank_balances;
CREATE TRIGGER trg_sync_bank_bal AFTER INSERT OR UPDATE OR DELETE ON bank_balances
  FOR EACH ROW EXECUTE FUNCTION sync_notify_user_row();
