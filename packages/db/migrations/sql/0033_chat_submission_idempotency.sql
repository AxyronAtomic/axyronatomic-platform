-- Scope one chat submission key to one authenticated user. Existing jobs remain nullable.
ALTER TABLE gpu_jobs ADD COLUMN IF NOT EXISTS idempotency_key text;
ALTER TABLE gpu_jobs ADD COLUMN IF NOT EXISTS request_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS gpu_jobs_user_idempotency_unique
  ON gpu_jobs(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
