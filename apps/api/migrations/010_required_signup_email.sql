-- Signup emails are collected before account creation; verification remains a separate step.
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique
  ON users(lower(email)) WHERE email IS NOT NULL;
