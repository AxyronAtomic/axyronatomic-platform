-- Fence each inference execution attempt with a unique claim token.
ALTER TABLE gpu_jobs ADD COLUMN IF NOT EXISTS worker_claim_token text;
CREATE UNIQUE INDEX IF NOT EXISTS gpu_jobs_worker_claim_token_uniq ON gpu_jobs(worker_claim_token) WHERE worker_claim_token IS NOT NULL;
