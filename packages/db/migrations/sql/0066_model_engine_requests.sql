-- AXYRON AI Model Engine: durable request journal for free_shared, byok and premium calls.
-- One row per attempted provider call, keyed by (user_id, idempotency_key) so a retried
-- HTTP request resolves to the same row instead of consuming quota or credits twice.
-- This migration only creates a new table; no existing table or column is touched.
--
-- credential_id and quota_reservation_id are intentionally plain text without a foreign
-- key: credentials can be revoked and reservations settled/released independently of the
-- request history, and the journal must survive that. conversation_id and
-- assistant_message_id are likewise unconstrained so the journal never cascades deletes.
CREATE TABLE IF NOT EXISTS model_engine_requests (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id text NOT NULL,
  model_id text NOT NULL,
  access_mode text NOT NULL CHECK (access_mode IN ('free_shared','byok','premium')),
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('reserved','submitted','succeeded','failed','outcome_unknown')),
  credential_id text,
  quota_reservation_id text,
  provider_request_id text,
  usage_json text,
  conversation_id text,
  assistant_message_id text,
  error_code text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  completed_at bigint,
  UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS model_engine_requests_user_created_idx
  ON model_engine_requests(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS model_engine_requests_status_created_idx
  ON model_engine_requests(status, created_at);
