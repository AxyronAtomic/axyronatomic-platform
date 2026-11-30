-- Make Core conversation creation replay-safe after a lost HTTP response.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS idempotency_key text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS request_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS conversations_user_idempotency_unique
  ON conversations(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
