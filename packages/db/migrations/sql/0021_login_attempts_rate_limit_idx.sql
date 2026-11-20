-- Accelerate per-account failed-login window checks without changing retention or policy.
CREATE INDEX IF NOT EXISTS login_attempts_email_ok_created_idx
  ON login_attempts(email, ok, created_at);
