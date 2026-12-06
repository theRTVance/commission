-- Track whether a chore was created with Claude AI assistance
ALTER TABLE chores ADD COLUMN IF NOT EXISTS ai_assisted BOOLEAN DEFAULT FALSE;
