-- Durable metadata for resumable object transfers. Object bytes stay in S3-compatible storage.
CREATE TABLE IF NOT EXISTS gpu_transfer_sessions (
  id text PRIMARY KEY,
  worker_id text NOT NULL,
  job_id text NOT NULL,
  object_key text NOT NULL,
  upload_id text NOT NULL,
  total_bytes bigint NOT NULL CHECK (total_bytes > 0),
  expected_sha256 char(64) NOT NULL CHECK (expected_sha256 ~ '^[a-f0-9]{64}$'),
  part_size_bytes bigint NOT NULL CHECK (part_size_bytes >= 5242880),
  parts_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(parts_json) = 'array'),
  status text NOT NULL CHECK (status IN ('uploading', 'completed', 'aborted')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS gpu_transfer_sessions_expiry_idx
  ON gpu_transfer_sessions (worker_id, job_id, expires_at, id)
  WHERE status = 'uploading';
