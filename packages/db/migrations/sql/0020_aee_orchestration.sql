-- AEE central orchestration: objectives, plans, task dependencies, decisions and execution journal.
CREATE TABLE IF NOT EXISTS aee_objectives (
  id text PRIMARY KEY,
  correlation_id text NOT NULL,
  idempotency_key text NOT NULL,
  actor_id text NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  kind text NOT NULL,
  priority integer NOT NULL CHECK (priority >= 0 AND priority <= 100),
  status text NOT NULL CHECK (status IN ('planned','running','paused','blocked','completed','failed','canceled')),
  max_cycles integer NOT NULL CHECK (max_cycles > 0),
  cycles_executed integer NOT NULL DEFAULT 0 CHECK (cycles_executed >= 0),
  deadline_at_ms bigint,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  UNIQUE(actor_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS aee_objectives_status_idx ON aee_objectives(status, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS aee_objective_tasks (
  id text PRIMARY KEY,
  objective_id text NOT NULL REFERENCES aee_objectives(id) ON DELETE CASCADE,
  task_key text NOT NULL,
  type text NOT NULL,
  title text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','queued','running','completed','failed','blocked','canceled')),
  required_capabilities_json jsonb NOT NULL,
  risk text NOT NULL CHECK (risk IN ('read_only','proposal','controlled_write')),
  priority integer NOT NULL,
  depends_on_json jsonb NOT NULL,
  payload_json jsonb NOT NULL,
  verification_json jsonb NOT NULL,
  preferred_worker_id text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  worker_id text,
  result_json jsonb,
  result_hash text,
  error text,
  queue_task_id text,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  UNIQUE(objective_id, task_key)
);
CREATE INDEX IF NOT EXISTS aee_objective_tasks_objective_idx
  ON aee_objective_tasks(objective_id, status, priority DESC, id);

CREATE TABLE IF NOT EXISTS aee_objective_events (
  id text PRIMARY KEY,
  objective_id text NOT NULL REFERENCES aee_objectives(id) ON DELETE CASCADE,
  task_id text,
  kind text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info','warn','error')),
  actor text NOT NULL,
  payload_json jsonb NOT NULL,
  created_at_ms bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_objective_events_objective_idx
  ON aee_objective_events(objective_id, created_at_ms DESC, id DESC);

CREATE TABLE IF NOT EXISTS aee_objective_decisions (
  id text PRIMARY KEY,
  objective_id text NOT NULL REFERENCES aee_objectives(id) ON DELETE CASCADE,
  task_id text,
  kind text NOT NULL,
  actor text NOT NULL,
  reason text NOT NULL,
  payload_json jsonb NOT NULL,
  created_at_ms bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_objective_decisions_objective_idx
  ON aee_objective_decisions(objective_id, created_at_ms DESC, id DESC);
