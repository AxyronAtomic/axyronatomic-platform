ALTER TABLE aee_worker_tasks ADD COLUMN IF NOT EXISTS available_at_ms BIGINT NOT NULL DEFAULT 0;
ALTER TABLE aee_worker_tasks ADD COLUMN IF NOT EXISTS total_attempts INTEGER NOT NULL DEFAULT 0;
UPDATE aee_worker_tasks SET total_attempts = attempts WHERE total_attempts = 0 AND attempts > 0;
CREATE INDEX IF NOT EXISTS aee_worker_tasks_claim_idx
  ON aee_worker_tasks (available_at_ms, created_at_ms, id) WHERE status = 'queued';
