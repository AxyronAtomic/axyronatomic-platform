CREATE TABLE IF NOT EXISTS aee_worker_outbox (
  id text PRIMARY KEY,
  team text NOT NULL,
  topic text NOT NULL,
  payload_json jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','leased','delivered','dead_letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL CHECK (max_attempts > 0),
  available_at_ms bigint NOT NULL,
  lease_owner text,
  lease_expires_at_ms bigint,
  fencing_token bigint,
  last_error text,
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  CHECK ((status='leased' AND lease_owner IS NOT NULL AND lease_expires_at_ms IS NOT NULL AND fencing_token IS NOT NULL)
    OR (status<>'leased' AND lease_owner IS NULL AND lease_expires_at_ms IS NULL AND fencing_token IS NULL))
);
CREATE INDEX IF NOT EXISTS aee_worker_outbox_ready_idx ON aee_worker_outbox(status, available_at_ms, created_at_ms);
CREATE TABLE IF NOT EXISTS aee_worker_outbox_sequence (
  id text PRIMARY KEY CHECK (id='global'),
  fencing_token bigint NOT NULL CHECK (fencing_token >= 0)
);
INSERT INTO aee_worker_outbox_sequence(id,fencing_token) VALUES ('global',0) ON CONFLICT(id) DO NOTHING;
