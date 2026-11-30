CREATE TABLE IF NOT EXISTS aee_worker_task_events (
  id text PRIMARY KEY,
  task_id text NOT NULL,
  action text NOT NULL,
  actor_user_id text,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  meta_json jsonb,
  created_at_ms bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_worker_task_events_task_idx
  ON aee_worker_task_events(task_id, created_at_ms);
