-- AXYRON Compute: job queue, scheduler leases and fencing tokens.
-- This migration adds persistence and orchestration only; it does not add a
-- runtime adapter, artifact distribution or automatic Free/Premium fallback.

CREATE TABLE IF NOT EXISTS compute_jobs (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  model_id text NOT NULL REFERENCES compute_models(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued','leased','running','succeeded','failed','cancelled','expired','outcome_unknown'
  )),
  priority integer NOT NULL DEFAULT 0 CHECK (priority BETWEEN -100 AND 100),
  request_json jsonb NOT NULL,
  request_bytes integer NOT NULL CHECK (request_bytes > 0 AND request_bytes <= 65536),
  idempotency_key text CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 128),
  assigned_node_id text REFERENCES compute_nodes(id) ON DELETE SET NULL,
  assigned_credential_id text REFERENCES compute_node_credentials(id) ON DELETE SET NULL,
  lease_token_hash text CHECK (lease_token_hash IS NULL OR lease_token_hash ~ '^[a-f0-9]{64}$'),
  fencing_token bigint NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
  lease_expires_at_ms bigint,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 100),
  max_attempts integer NOT NULL DEFAULT 1 CHECK (max_attempts BETWEEN 1 AND 10),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 64),
  error_message text CHECK (error_message IS NULL OR length(error_message) <= 500),
  result_json jsonb,
  result_bytes integer CHECK (result_bytes IS NULL OR (result_bytes > 0 AND result_bytes <= 1048576)),
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  leased_at_ms bigint,
  started_at_ms bigint,
  completed_at_ms bigint,
  CHECK (
    status NOT IN ('leased','running') OR (
      assigned_node_id IS NOT NULL
      AND assigned_credential_id IS NOT NULL
      AND lease_token_hash IS NOT NULL
      AND lease_expires_at_ms IS NOT NULL
      AND attempts > 0
    )
  ),
  CHECK (
    status NOT IN ('succeeded','failed','cancelled','expired','outcome_unknown')
    OR completed_at_ms IS NOT NULL
  ),
  CHECK (status <> 'succeeded' OR result_json IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS compute_jobs_user_idempotency_idx
  ON compute_jobs(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS compute_jobs_queue_idx
  ON compute_jobs(status, priority DESC, created_at_ms ASC) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS compute_jobs_lease_idx
  ON compute_jobs(status, lease_expires_at_ms) WHERE status IN ('leased','running');
CREATE INDEX IF NOT EXISTS compute_jobs_node_status_idx
  ON compute_jobs(assigned_node_id, status, updated_at_ms DESC);
CREATE INDEX IF NOT EXISTS compute_jobs_user_created_idx
  ON compute_jobs(user_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS compute_job_events (
  id text PRIMARY KEY,
  job_id text NOT NULL REFERENCES compute_jobs(id) ON DELETE CASCADE,
  actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
  node_id text REFERENCES compute_nodes(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'queued','leased','running','succeeded','failed','cancelled','expired','requeued','outcome_unknown'
  )),
  reason text CHECK (reason IS NULL OR length(reason) <= 500),
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at_ms bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS compute_job_events_job_created_idx
  ON compute_job_events(job_id, created_at_ms DESC);
