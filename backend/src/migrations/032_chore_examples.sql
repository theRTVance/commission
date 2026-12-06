-- 032 — "completed examples" for repeating chores (2026-12-05): up to 3 approved proof photos per series that
-- the AI review compares against. The file is a COPY, so it outlives the chore it came from.
CREATE TABLE IF NOT EXISTS chore_examples (
  id              SERIAL PRIMARY KEY,
  series_id       UUID NOT NULL,
  image_path      TEXT NOT NULL,                       -- examples/<series_id>/<file>, under UPLOAD_DIR
  source_image_id INT,                                 -- chore_images.id it was copied from (may be gone)
  created_by      INT REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (series_id, source_image_id)
);
