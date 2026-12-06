-- Persistent TTS generation queue.
-- Survives backend restarts so items queued for Chatterbox aren't lost when
-- choreboard-backend is restarted. One row per (text) waiting to be generated.
-- Row is inserted by callChatterbox() before handing the work to the in-memory
-- worker, and DELETEd after the audio file is successfully written to disk.
-- On backend startup, all rows are reloaded into the worker queue.

CREATE TABLE IF NOT EXISTS tts_queue (
  id          BIGSERIAL PRIMARY KEY,
  text        TEXT NOT NULL,
  model       TEXT NOT NULL DEFAULT 'standard',
  attempts    INT  NOT NULL DEFAULT 0,
  last_error  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (text, model)
);

CREATE INDEX IF NOT EXISTS idx_tts_queue_created_at ON tts_queue (created_at);
