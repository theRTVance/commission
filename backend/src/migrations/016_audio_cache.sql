-- Audio cache for Grandpa Choragous TTS (optional feature, requires Chatterbox)
-- text_hash: sha256("choreous|" + text) — same text always maps to same file
-- touch_count: incremented on every cache hit; used for retention decisions
--   touch_count >= AUDIO_FREQUENT_THRESHOLD → keep 90 days after last touch
--   touch_count <  AUDIO_FREQUENT_THRESHOLD → keep 14 days after last touch
-- variant: 0-9, multiple recordings of same text for repeating chores

CREATE TABLE IF NOT EXISTS audio_cache (
  text_hash    TEXT        NOT NULL,
  variant      INT         NOT NULL DEFAULT 0,
  audio_path   TEXT        NOT NULL,
  last_touched TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  touch_count  INT         NOT NULL DEFAULT 1,
  PRIMARY KEY (text_hash, variant)
);

CREATE INDEX IF NOT EXISTS audio_cache_last_touched_idx ON audio_cache (last_touched);
