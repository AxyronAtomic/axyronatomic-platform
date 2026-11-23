
-- Inference jobs may be claimed by an authenticated worker session.
ALTER TABLE gpu_jobs ADD COLUMN IF NOT EXISTS worker_session_id text REFERENCES worker_sessions(id);
CREATE INDEX IF NOT EXISTS gpu_jobs_worker_status_idx ON gpu_jobs(worker_session_id, status, updated_at);
