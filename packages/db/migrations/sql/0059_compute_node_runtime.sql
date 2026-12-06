-- AXYRON Compute: worker credentials, reported hardware capabilities and heartbeats.
-- This migration does not enable job execution, scheduling or inference.

CREATE TABLE IF NOT EXISTS compute_node_credentials (
  id text PRIMARY KEY,
  node_id text NOT NULL REFERENCES compute_nodes(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  token_prefix text NOT NULL CHECK (token_prefix ~ '^axc_[A-Za-z0-9_-]{8}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  expires_at_ms bigint NOT NULL,
  created_at_ms bigint NOT NULL,
  last_used_at_ms bigint,
  revoked_at_ms bigint,
  revoke_reason text,
  CHECK ((status = 'active' AND revoked_at_ms IS NULL) OR (status = 'revoked' AND revoked_at_ms IS NOT NULL)),
  CHECK (expires_at_ms > created_at_ms)
);
CREATE INDEX IF NOT EXISTS compute_node_credentials_node_status_idx
  ON compute_node_credentials(node_id, status, created_at_ms DESC);
-- Only one active credential per node. Rotation revokes the previous row in the
-- same transaction before inserting the replacement.
CREATE UNIQUE INDEX IF NOT EXISTS compute_node_credentials_active_node_idx
  ON compute_node_credentials(node_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS compute_node_credential_events (
  id text PRIMARY KEY,
  node_id text NOT NULL REFERENCES compute_nodes(id) ON DELETE CASCADE,
  credential_id text REFERENCES compute_node_credentials(id) ON DELETE SET NULL,
  actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN ('issued','rotated','revoked')),
  reason text,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at_ms bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS compute_node_credential_events_node_created_idx
  ON compute_node_credential_events(node_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS compute_node_capabilities (
  node_id text PRIMARY KEY REFERENCES compute_nodes(id) ON DELETE CASCADE,
  agent_version text NOT NULL CHECK (length(trim(agent_version)) BETWEEN 1 AND 64),
  os text NOT NULL CHECK (length(trim(os)) BETWEEN 1 AND 64),
  arch text NOT NULL CHECK (length(trim(arch)) BETWEEN 1 AND 32),
  cpu_cores integer NOT NULL CHECK (cpu_cores >= 0 AND cpu_cores <= 1024),
  ram_mb bigint NOT NULL CHECK (ram_mb >= 0 AND ram_mb <= 16777216),
  gpu_count integer NOT NULL CHECK (gpu_count >= 0 AND gpu_count <= 64),
  vram_total_mb bigint NOT NULL CHECK (vram_total_mb >= 0 AND vram_total_mb <= 16777216),
  runtimes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  report_json jsonb NOT NULL,
  observed_at_ms bigint NOT NULL,
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS compute_node_heartbeats (
  id text PRIMARY KEY,
  node_id text NOT NULL REFERENCES compute_nodes(id) ON DELETE CASCADE,
  agent_version text NOT NULL CHECK (length(trim(agent_version)) BETWEEN 1 AND 64),
  available_vram_mb bigint NOT NULL CHECK (available_vram_mb >= 0 AND available_vram_mb <= 16777216),
  active_jobs integer NOT NULL CHECK (active_jobs >= 0 AND active_jobs <= 1024),
  load_pct integer NOT NULL CHECK (load_pct >= 0 AND load_pct <= 100),
  state text NOT NULL CHECK (state IN ('idle','busy','degraded')),
  observed_at_ms bigint NOT NULL,
  created_at_ms bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS compute_node_heartbeats_node_observed_idx
  ON compute_node_heartbeats(node_id, observed_at_ms DESC);
