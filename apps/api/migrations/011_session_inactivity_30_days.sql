-- Extend still-valid sessions to the new sliding 30-day inactivity window.
UPDATE user_sessions
SET expires_at = expires_at + interval '23 days'
WHERE revoked_at IS NULL AND expires_at > now();
