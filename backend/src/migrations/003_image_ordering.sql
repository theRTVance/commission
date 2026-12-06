-- Choreboard Migration 003 — Image sort_order for proof-markup promotion
-- Allows marked-up proof images promoted to reference to appear first (thumbnail).
-- Existing images default to sort_order=100 (appear after promoted ones).

ALTER TABLE chore_images ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 100;
