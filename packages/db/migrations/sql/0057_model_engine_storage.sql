-- AXYRON AI Model Engine: encrypted user provider credentials and durable free-tier quota accounting.
-- This migration only creates storage primitives; no provider is enabled by this schema alone.
CREATE TABLE IF NOT EXISTS model_engine_credentials (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id text NOT NULL, label text NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 80),
  ciphertext text NOT NULL, nonce text NOT NULL, auth_tag text NOT NULL, key_version text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  last_validated_at bigint, created_at bigint NOT NULL, updated_at bigint NOT NULL, revoked_at bigint,
  UNIQUE (user_id, provider_id, id)
);
CREATE INDEX IF NOT EXISTS model_engine_credentials_owner_idx
  ON model_engine_credentials(user_id, provider_id, status, created_at DESC);
CREATE TABLE IF NOT EXISTS model_engine_quota_buckets (
  id text PRIMARY KEY, scope_type text NOT NULL CHECK (scope_type IN ('global','user')), scope_id text NOT NULL,
  provider_id text NOT NULL, window_start bigint NOT NULL, window_end bigint NOT NULL,
  max_requests bigint NOT NULL CHECK (max_requests >= 0), used_requests bigint NOT NULL DEFAULT 0 CHECK (used_requests >= 0),
  reserved_requests bigint NOT NULL DEFAULT 0 CHECK (reserved_requests >= 0),
  max_input_tokens bigint NOT NULL CHECK (max_input_tokens >= 0), used_input_tokens bigint NOT NULL DEFAULT 0 CHECK (used_input_tokens >= 0),
  reserved_input_tokens bigint NOT NULL DEFAULT 0 CHECK (reserved_input_tokens >= 0),
  max_output_tokens bigint NOT NULL CHECK (max_output_tokens >= 0), used_output_tokens bigint NOT NULL DEFAULT 0 CHECK (used_output_tokens >= 0),
  reserved_output_tokens bigint NOT NULL DEFAULT 0 CHECK (reserved_output_tokens >= 0), updated_at bigint NOT NULL,
  CHECK (window_end > window_start), CHECK (used_requests + reserved_requests <= max_requests),
  CHECK (used_input_tokens + reserved_input_tokens <= max_input_tokens),
  CHECK (used_output_tokens + reserved_output_tokens <= max_output_tokens),
  UNIQUE (scope_type, scope_id, provider_id, window_start)
);
CREATE INDEX IF NOT EXISTS model_engine_quota_window_idx ON model_engine_quota_buckets(provider_id, window_start, window_end);
CREATE TABLE IF NOT EXISTS model_engine_quota_reservations (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id text NOT NULL, model_id text NOT NULL, idempotency_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('reserved','settled','released','outcome_unknown')),
  requested_input_tokens bigint NOT NULL CHECK (requested_input_tokens >= 0),
  requested_output_tokens bigint NOT NULL CHECK (requested_output_tokens > 0),
  actual_input_tokens bigint CHECK (actual_input_tokens IS NULL OR actual_input_tokens >= 0),
  actual_output_tokens bigint CHECK (actual_output_tokens IS NULL OR actual_output_tokens >= 0),
  expires_at bigint NOT NULL, created_at bigint NOT NULL, updated_at bigint NOT NULL,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS model_engine_quota_reservations_expiry_idx ON model_engine_quota_reservations(status, expires_at);
CREATE INDEX IF NOT EXISTS model_engine_quota_reservations_user_idx ON model_engine_quota_reservations(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS model_engine_quota_reservation_buckets (
  reservation_id text NOT NULL REFERENCES model_engine_quota_reservations(id) ON DELETE CASCADE,
  bucket_id text NOT NULL REFERENCES model_engine_quota_buckets(id) ON DELETE RESTRICT,
  reserved_requests bigint NOT NULL CHECK (reserved_requests >= 0),
  reserved_input_tokens bigint NOT NULL CHECK (reserved_input_tokens >= 0),
  reserved_output_tokens bigint NOT NULL CHECK (reserved_output_tokens >= 0),
  PRIMARY KEY (reservation_id, bucket_id)
);