-- Persist bounded inference worker retry attempts.
ALTER TABLE gpu_jobs ADD COLUMN IF NOT EXISTS worker_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE gpu_jobs ADD CONSTRAINT gpu_jobs_worker_attempts_nonnegative CHECK (worker_attempts >= 0);
