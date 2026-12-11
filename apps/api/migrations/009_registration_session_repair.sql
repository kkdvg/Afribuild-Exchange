-- Repair session schema on Supabase projects where earlier migrations were
-- applied manually or the migration history was recorded before this column.
ALTER TABLE user_sessions
  ADD COLUMN IF NOT EXISTS refresh_token_hash TEXT UNIQUE;
