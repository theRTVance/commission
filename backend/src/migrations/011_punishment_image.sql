-- Migration 011: Add image_path to transaction_punishments
ALTER TABLE transaction_punishments ADD COLUMN IF NOT EXISTS image_path TEXT;
