-- Transfer lifecycle fencing for cross-store completion/cleanup recovery.
ALTER TABLE gpu_transfer_sessions
  ADD COLUMN IF NOT EXISTS operation text,
  ADD COLUMN IF NOT EXISTS operation_owner text,
  ADD COLUMN IF NOT EXISTS operation_expires_at timestamptz;

ALTER TABLE gpu_transfer_sessions DROP CONSTRAINT IF EXISTS gpu_transfer_sessions_operation_check;
ALTER TABLE gpu_transfer_sessions
  ADD CONSTRAINT gpu_transfer_sessions_operation_check
  CHECK (operation IS NULL OR operation IN ('complete', 'cleanup'));

CREATE INDEX IF NOT EXISTS gpu_transfer_sessions_operation_idx
  ON gpu_transfer_sessions (operation, operation_expires_at)
  WHERE operation IS NOT NULL;
