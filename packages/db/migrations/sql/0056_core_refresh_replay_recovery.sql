-- Recover a lost successful refresh response without reusing a refresh token.
-- The response secret is AES-256-GCM encrypted with a key derived from SESSION_SECRET.
ALTER TABLE core_service_refresh_tokens
  ADD COLUMN IF NOT EXISTS rotation_request_id text;
ALTER TABLE core_service_refresh_tokens
  ADD COLUMN IF NOT EXISTS rotation_response_ciphertext text;
