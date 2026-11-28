CREATE TABLE IF NOT EXISTS core_auth_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS core_auth_codes_expiry_idx ON core_auth_codes(expires_at);
CREATE INDEX IF NOT EXISTS core_auth_codes_user_idx ON core_auth_codes(user_id, created_at DESC);
