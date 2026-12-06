-- 015 — store the bbox used to produce a cropped reference image so we can
-- diagnose detection issues after the fact (e.g. controller crop always wrong).
-- bbox is JSONB [x, y, w, h] in 0..1 image fractions. NULL = full image / no crop.

ALTER TABLE chore_images ADD COLUMN IF NOT EXISTS bbox JSONB;
