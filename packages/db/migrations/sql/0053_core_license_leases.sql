-- Persist signed Core leases without storing bearer/license tokens.
CREATE TABLE IF NOT EXISTS core_license_leases (
  id text PRIMARY KEY,
  jti text NOT NULL UNIQUE,
  token_hash text NOT NULL UNIQUE CHECK (length(token_hash)=64),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  installation_id text NOT NULL REFERENCES core_installations(id) ON DELETE CASCADE,
  subscription_id text NOT NULL REFERENCES subscriptions(id) ON DELETE RESTRICT,
  plan_id text NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  key_id text NOT NULL CHECK (length(key_id) BETWEEN 1 AND 64),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  offline_until timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by text REFERENCES users(id) ON DELETE SET NULL,
  revoke_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > issued_at),
  CHECK (offline_until >= expires_at),
  CHECK ((revoked_at IS NULL AND revoked_by IS NULL AND revoke_reason IS NULL)
      OR (revoked_at IS NOT NULL AND revoke_reason IS NOT NULL AND length(trim(revoke_reason)) BETWEEN 3 AND 500))
);
CREATE INDEX IF NOT EXISTS core_license_leases_installation_idx
  ON core_license_leases(installation_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS core_license_leases_user_idx
  ON core_license_leases(user_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS core_license_leases_active_expiry_idx
  ON core_license_leases(expires_at) WHERE revoked_at IS NULL;
