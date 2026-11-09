-- GPU Bridge / training control-plane tables (PostgreSQL). Compatible with SQLite migrator semantics.
CREATE TABLE IF NOT EXISTS worker_sessions (
  id text PRIMARY KEY, provider text NOT NULL, label text NOT NULL, status text NOT NULL DEFAULT 'pending', readiness text NOT NULL DEFAULT 'simulated',
  token_hash text, token_expires_at timestamptz, token_revoked_at timestamptz, token_rotated_at timestamptz, auth_mode text DEFAULT 'worker_token_v1',
  hardware_json jsonb, capabilities_json jsonb, last_heartbeat_at timestamptz, last_metrics_json jsonb,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS training_experiments (
  id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'draft', model_config_json jsonb NOT NULL,
  notes text, created_by text REFERENCES users(id), created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS training_jobs (
  id text PRIMARY KEY, experiment_id text NOT NULL REFERENCES training_experiments(id),
  worker_session_id text REFERENCES worker_sessions(id), status text NOT NULL, config_json jsonb NOT NULL,
  metrics_json jsonb, last_checkpoint_id text, error text, created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS training_checkpoints (
  id text PRIMARY KEY, job_id text NOT NULL REFERENCES training_jobs(id), step integer, uri text, sha256 text,
  bytes bigint, verified boolean NOT NULL DEFAULT false, transferred boolean NOT NULL DEFAULT false, meta_json jsonb, created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS job_authorizations (
  id text PRIMARY KEY, job_id text NOT NULL REFERENCES training_jobs(id), worker_session_id text NOT NULL REFERENCES worker_sessions(id),
  actions_json jsonb NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz, created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS job_auth_worker_job_idx ON job_authorizations(worker_session_id, job_id);
CREATE TABLE IF NOT EXISTS protocol_idempotency (
  id text PRIMARY KEY, worker_session_id text NOT NULL REFERENCES worker_sessions(id),
  request_id text NOT NULL, nonce text NOT NULL, message_type text NOT NULL, payload_hash text NOT NULL,
  response_status integer NOT NULL, response_json jsonb NOT NULL, status text NOT NULL DEFAULT 'processing',
  owner_token text, lease_expires_at timestamptz, record_expires_at timestamptz, last_error text,
  created_at timestamptz NOT NULL, updated_at timestamptz, expires_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS protocol_idem_req_uniq ON protocol_idempotency(worker_session_id, request_id);
CREATE UNIQUE INDEX IF NOT EXISTS protocol_idem_nonce_uniq ON protocol_idempotency(worker_session_id, nonce);
CREATE INDEX IF NOT EXISTS protocol_idem_lease_idx ON protocol_idempotency(worker_session_id, lease_expires_at);
