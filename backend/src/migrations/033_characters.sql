-- Character Studio (2026-12-12): characters become editable records instead of code.
-- docs/superpowers/specs/2026-12-12-character-studio-design.md
CREATE TABLE IF NOT EXISTS characters (
  id          TEXT PRIMARY KEY,                 -- slug, never changes (e.g. timber_lakes)
  name        TEXT NOT NULL,
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,    -- global on/off for the whole install
  builtin     BOOLEAN NOT NULL DEFAULT FALSE,   -- shipped with the app (can be reset to its default)
  sort_order  INT NOT NULL DEFAULT 100,
  config      JSONB NOT NULL,                   -- everything tweakable (voice, prompts, rules, functions)
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Every save keeps the previous version so an edit can be undone.
CREATE TABLE IF NOT EXISTS character_revisions (
  id           SERIAL PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  config       JSONB NOT NULL,
  saved_by     INT REFERENCES users(id) ON DELETE SET NULL,
  saved_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_character_revisions_char ON character_revisions(character_id, saved_at DESC);

-- Who hears whom. NO row = enabled, so new users and new characters work straight away.
CREATE TABLE IF NOT EXISTS character_user_access (
  character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  user_id      INT  NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  enabled      BOOLEAN NOT NULL,
  PRIMARY KEY (character_id, user_id)
);

-- Install-wide character settings (spoken-name swaps, blocked names, kid-safety word lists).
INSERT INTO app_settings (key, value) VALUES ('character_global', '{}')
ON CONFLICT (key) DO NOTHING;
