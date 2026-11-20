-- PostgreSQL draft (NOT executed, NOT validated against real PostgreSQL). Authorized DB/config required before use.
-- Target semantics must match SQLite dev + Phase 6 idempotency model:
--   lease_expires_at = processing owner lease; record_expires_at = retention/cleanup.
-- Required in real adapter: transactional claim (INSERT/UPDATE conditional or SELECT FOR UPDATE SKIP LOCKED),
-- owner fencing token checks on complete/fail, idempotency distributed-safe, versioned migrations, FK/audit as applicable.
CREATE TABLE IF NOT EXISTS protocol_idempotency (
  id text PRIMARY KEY,
  worker_session_id text NOT NULL,
  request_id text NOT NULL,
  nonce text NOT NULL,
  message_type text NOT NULL,
  payload_hash text NOT NULL,
  response_status integer NOT NULL,
  response_json jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('processing','completed','failed')),
  owner_token text,
  lease_expires_at timestamptz,
  record_expires_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz,
  expires_at timestamptz, -- legacy compatibility alias for retention
  UNIQUE(worker_session_id, request_id),
  UNIQUE(worker_session_id, nonce)
);
CREATE INDEX IF NOT EXISTS protocol_idem_processing_lease_idx ON protocol_idempotency(status, lease_expires_at) WHERE status='processing';
CREATE INDEX IF NOT EXISTS protocol_idem_retention_idx ON protocol_idempotency(status, record_expires_at);
