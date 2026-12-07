-- AXYRON Compute: verified model artifact manifests.
-- This migration records the artifact identity that a worker must execute.
-- It does not download artifacts, start runtimes or enable execution.

CREATE TABLE IF NOT EXISTS compute_artifacts (
  id text PRIMARY KEY,
  model_id text NOT NULL REFERENCES compute_models(id) ON DELETE CASCADE,
  artifact_sha256 text NOT NULL CHECK (artifact_sha256 ~ '^[a-f0-9]{64}$'),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 1099511627776),
  storage_key text NOT NULL CHECK (length(storage_key) BETWEEN 1 AND 512),
  status text NOT NULL DEFAULT 'pending_review' CHECK (status IN (
    'pending_review','verified','rejected','revoked'
  )),
  verified_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
  verified_at_ms bigint,
  rejection_reason text CHECK (rejection_reason IS NULL OR length(rejection_reason) <= 500),
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  CHECK (
    status <> 'verified'
    OR (verified_by_user_id IS NOT NULL AND verified_at_ms IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS compute_artifacts_model_sha_idx
  ON compute_artifacts(model_id, artifact_sha256);
CREATE INDEX IF NOT EXISTS compute_artifacts_model_status_idx
  ON compute_artifacts(model_id, status, updated_at_ms DESC);
CREATE INDEX IF NOT EXISTS compute_artifacts_status_idx
  ON compute_artifacts(status, updated_at_ms DESC);
