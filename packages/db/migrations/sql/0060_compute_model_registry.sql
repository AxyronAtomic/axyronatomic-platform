-- AXYRON Compute: model registry with fail-closed license and artifact gates.
-- A model cannot be marked approved unless its license, artifact hash, size,
-- context length, minimum VRAM and runtime have been explicitly verified.

CREATE TABLE IF NOT EXISTS compute_models (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9._-]{1,63}$'),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  version text NOT NULL CHECK (version ~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$'),
  license text NOT NULL CHECK (length(trim(license)) BETWEEN 1 AND 64),
  license_url text CHECK (license_url IS NULL OR (license_url ~ '^https://' AND length(license_url) <= 500)),
  license_verified integer NOT NULL DEFAULT 0 CHECK (license_verified IN (0,1)),
  license_evidence text CHECK (license_evidence IS NULL OR length(license_evidence) <= 2000),
  artifact_sha256 text CHECK (artifact_sha256 IS NULL OR artifact_sha256 ~ '^[a-f0-9]{64}$'),
  size_bytes bigint CHECK (size_bytes IS NULL OR (size_bytes > 0 AND size_bytes <= 1099511627776)),
  context_length integer CHECK (context_length IS NULL OR (context_length > 0 AND context_length <= 10000000)),
  min_vram_mb integer CHECK (min_vram_mb IS NULL OR (min_vram_mb > 0 AND min_vram_mb <= 1000000)),
  runtime text CHECK (runtime IS NULL OR runtime IN ('llama.cpp','vllm')),
  capabilities_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review','approved','disabled')),
  created_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
  approved_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
  approved_at_ms bigint,
  disabled_reason text,
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  CHECK (
    status <> 'approved' OR (
      license_verified = 1
      AND license_evidence IS NOT NULL
      AND length(trim(license_evidence)) >= 3
      AND artifact_sha256 IS NOT NULL
      AND size_bytes IS NOT NULL
      AND context_length IS NOT NULL
      AND min_vram_mb IS NOT NULL
      AND runtime IS NOT NULL
      AND approved_by_user_id IS NOT NULL
      AND approved_at_ms IS NOT NULL
    )
  )
);
CREATE INDEX IF NOT EXISTS compute_models_status_updated_idx
  ON compute_models(status, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS compute_model_events (
  id text PRIMARY KEY,
  model_id text NOT NULL REFERENCES compute_models(id) ON DELETE CASCADE,
  actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN ('registered','updated','approved','disabled')),
  reason text,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at_ms bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS compute_model_events_model_created_idx
  ON compute_model_events(model_id, created_at_ms DESC);
