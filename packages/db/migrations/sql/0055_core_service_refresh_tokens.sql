-- Scoped, rotating credentials for the native AXYRON-CORE daemon.
ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS session_type text NOT NULL DEFAULT 'user'
  CHECK (session_type IN ('user','core_service'));
ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS core_installation_id text REFERENCES core_installations(id) ON DELETE CASCADE;

CREATE TABLE IF NOT EXISTS core_service_refresh_tokens (
  id text PRIMARY KEY,
  family_id text NOT NULL,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  installation_id text REFERENCES core_installations(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (length(token_hash)=64),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  replaced_by text REFERENCES core_service_refresh_tokens(id),
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS core_service_refresh_family_idx
  ON core_service_refresh_tokens(family_id);
CREATE INDEX IF NOT EXISTS core_service_refresh_user_idx
  ON core_service_refresh_tokens(user_id, created_at DESC);
