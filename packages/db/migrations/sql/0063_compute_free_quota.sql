-- AXYRON Compute: free-plan daily and monthly job quotas.
-- This migration stores per-user quota buckets and reservations only.
-- It does not create billing, commercial credits or a second subscription model.

CREATE TABLE IF NOT EXISTS compute_free_quota_buckets (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  window_kind text NOT NULL CHECK (window_kind IN ('daily','monthly')),
  window_start_ms bigint NOT NULL,
  window_end_ms bigint NOT NULL,
  max_jobs bigint NOT NULL CHECK (max_jobs > 0),
  used_jobs bigint NOT NULL DEFAULT 0 CHECK (used_jobs >= 0),
  reserved_jobs bigint NOT NULL DEFAULT 0 CHECK (reserved_jobs >= 0),
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  UNIQUE (user_id, window_kind, window_start_ms),
  CHECK (window_end_ms > window_start_ms),
  CHECK (used_jobs + reserved_jobs <= max_jobs)
);

CREATE INDEX IF NOT EXISTS compute_free_quota_buckets_user_window_idx
  ON compute_free_quota_buckets(user_id, window_kind, window_start_ms DESC);
CREATE INDEX IF NOT EXISTS compute_free_quota_buckets_window_idx
  ON compute_free_quota_buckets(window_kind, window_start_ms DESC);

CREATE TABLE IF NOT EXISTS compute_free_quota_reservations (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id text NOT NULL UNIQUE REFERENCES compute_jobs(id) ON DELETE CASCADE,
  idempotency_key text,
  status text NOT NULL CHECK (status IN ('reserved','settled','released','outcome_unknown')),
  expires_at_ms bigint NOT NULL,
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS compute_free_quota_reservations_user_status_idx
  ON compute_free_quota_reservations(user_id, status, expires_at_ms);
CREATE INDEX IF NOT EXISTS compute_free_quota_reservations_status_idx
  ON compute_free_quota_reservations(status, expires_at_ms);

CREATE TABLE IF NOT EXISTS compute_free_quota_reservation_buckets (
  reservation_id text NOT NULL REFERENCES compute_free_quota_reservations(id) ON DELETE CASCADE,
  bucket_id text NOT NULL REFERENCES compute_free_quota_buckets(id) ON DELETE RESTRICT,
  PRIMARY KEY (reservation_id, bucket_id)
);

CREATE INDEX IF NOT EXISTS compute_free_quota_reservation_buckets_bucket_idx
  ON compute_free_quota_reservation_buckets(bucket_id);
