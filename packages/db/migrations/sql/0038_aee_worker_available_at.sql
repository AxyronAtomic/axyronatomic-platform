ALTER TABLE aee_worker_tasks ADD COLUMN IF NOT EXISTS available_at_ms bigint NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS aee_worker_tasks_available_idx
  ON aee_worker_tasks(status, available_at_ms, created_at_ms, id);
