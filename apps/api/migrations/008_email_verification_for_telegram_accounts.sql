ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_email TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_pending_email_lower_unique
  ON users(lower(pending_email)) WHERE pending_email IS NOT NULL;
