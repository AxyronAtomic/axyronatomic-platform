CREATE TABLE IF NOT EXISTS aee_workers (
  id text PRIMARY KEY,
  team text NOT NULL,
  definition_json jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('registered','enabled','suspended','retired')),
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS aee_worker_tasks (
  id text PRIMARY KEY,
  task_type text NOT NULL,
  team text,
  status text NOT NULL CHECK (status IN ('queued','leased','completed','dead_letter')),
  task_json jsonb NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL CHECK (max_attempts > 0),
  worker_id text REFERENCES aee_workers(id),
  assigned_at_ms bigint,
  lease_expires_at_ms bigint,
  fencing_token bigint,
  result_json jsonb,
  last_error text,
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  CHECK ((status='leased' AND worker_id IS NOT NULL AND lease_expires_at_ms IS NOT NULL AND fencing_token IS NOT NULL)
    OR (status<>'leased' AND worker_id IS NULL AND lease_expires_at_ms IS NULL AND fencing_token IS NULL))
);
CREATE INDEX IF NOT EXISTS aee_worker_tasks_queue_idx ON aee_worker_tasks(status, created_at_ms, id);
CREATE INDEX IF NOT EXISTS aee_worker_tasks_lease_idx ON aee_worker_tasks(status, lease_expires_at_ms);
CREATE TABLE IF NOT EXISTS aee_worker_runtime_sequence (
  id text PRIMARY KEY CHECK (id='global'),
  fencing_token bigint NOT NULL CHECK (fencing_token >= 0)
);
INSERT INTO aee_worker_runtime_sequence(id, fencing_token) VALUES ('global',0) ON CONFLICT (id) DO NOTHING;
