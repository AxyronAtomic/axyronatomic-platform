-- Phase 7: indexes required by the PostgreSQL ledger lifecycle.
-- Safe to re-run (IF NOT EXISTS). Applied only to explicitly configured databases.
CREATE INDEX IF NOT EXISTS credit_ledger_ref_idx ON credit_ledger(ref_id, type);
CREATE INDEX IF NOT EXISTS credit_ledger_user_type_idx ON credit_ledger(user_id, type);
CREATE INDEX IF NOT EXISTS gpu_jobs_user_status_idx ON gpu_jobs(user_id, status);
