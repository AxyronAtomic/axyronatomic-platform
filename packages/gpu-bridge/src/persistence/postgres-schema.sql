-- PostgreSQL draft (NOT executed, NOT validated against real PostgreSQL). Authorized DB required.
-- Use UUID/JSONB/timestamptz and transactional claim: INSERT ... ON CONFLICT / SELECT FOR UPDATE SKIP LOCKED.
CREATE TABLE IF NOT EXISTS protocol_idempotency (
  id text PRIMARY KEY,
  worker_session_id text NOT NULL,
  request_id text NOT NULL,
  nonce text NOT NULL,
  message_type text NOT NULL,
  payload_hash text NOT NULL,
  response_status integer NOT NULL,
  response_json jsonb NOT NULL,
  status text NOT NULL,
  lease_expires_at timestamptz,
  created_at timestamptz NOT NULL,
  expires_at timestamptz,
  UNIQUE(worker_session_id, request_id),
  UNIQUE(worker_session_id, nonce)
);
