CREATE TABLE IF NOT EXISTS compute_enrollment_challenges (
  id text PRIMARY KEY,
  owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{43}$'),
  issued_at_ms bigint NOT NULL,
  expires_at_ms bigint NOT NULL,
  consumed_at_ms bigint,
  created_at_ms bigint NOT NULL,
  CHECK (expires_at_ms > issued_at_ms),
  CHECK (expires_at_ms - issued_at_ms <= 300000)
);
CREATE INDEX IF NOT EXISTS compute_enrollment_challenges_owner_expiry_idx
  ON compute_enrollment_challenges(owner_user_id, expires_at_ms);

CREATE TABLE IF NOT EXISTS compute_nodes (
  id text PRIMARY KEY,
  owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_fingerprint_sha256 text NOT NULL UNIQUE CHECK (device_fingerprint_sha256 ~ '^[a-f0-9]{64}$'),
  public_key_pem text NOT NULL CHECK (length(public_key_pem) BETWEEN 1 AND 2048),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','suspended','revoked')),
  consent_policy_version text NOT NULL CHECK (length(trim(consent_policy_version)) BETWEEN 1 AND 64),
  consented_at_ms bigint NOT NULL,
  last_heartbeat_at_ms bigint,
  revoked_at_ms bigint,
  revoke_reason text,
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  CHECK ((status <> 'revoked' AND revoked_at_ms IS NULL) OR (status = 'revoked' AND revoked_at_ms IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS compute_nodes_owner_status_idx
  ON compute_nodes(owner_user_id,status,created_at_ms DESC);

CREATE TABLE IF NOT EXISTS compute_node_events (
  id text PRIMARY KEY,
  node_id text NOT NULL REFERENCES compute_nodes(id) ON DELETE RESTRICT,
  actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN ('enrolled','approved','suspended','revoked','heartbeat')),
  reason text,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at_ms bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS compute_node_events_node_created_idx
  ON compute_node_events(node_id,created_at_ms DESC);
