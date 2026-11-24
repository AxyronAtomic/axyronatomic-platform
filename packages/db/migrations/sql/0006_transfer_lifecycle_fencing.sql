-- Transfer lifecycle fencing for cross-store completion/cleanup recovery.
ALTER TABLE gpu_transfer_sessions
  ADD COLUMN IF NOT EXISTS operation_owner text,
  ADD COLUMN IF NOT EXISTS operation_expires_at timestamptz;

ALTER TABLE gpu_transfer_sessions DROP CONSTRAINT IF EXISTS gpu_transfer_sessions_status_check;
ALTER TABLE gpu_transfer_sessions
  ADD CONSTRAINT gpu_transfer_sessions_status_check
  CHECK (status IN ('uploading', 'completing', 'aborting', 'completed', 'aborted'));

CREATE INDEX IF NOT EXISTS gpu_transfer_sessions_operation_idx
  ON gpu_transfer_sessions (status, operation_expires_at)
  WHERE status IN ('completing', 'aborting');
