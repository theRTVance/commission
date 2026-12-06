-- Migration 007: add last_notif_alert_sent to track when parents were alerted about a child's disabled notifications
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_notif_alert_sent TIMESTAMPTZ;
