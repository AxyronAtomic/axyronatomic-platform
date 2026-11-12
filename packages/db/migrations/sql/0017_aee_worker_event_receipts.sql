CREATE TABLE IF NOT EXISTS aee_worker_event_receipts (
  event_id text NOT NULL REFERENCES aee_worker_outbox(id) ON DELETE RESTRICT,
  worker_id text NOT NULL REFERENCES aee_workers(id) ON DELETE RESTRICT,
  team text NOT NULL CHECK (team IN ('core_governance','security','software_engineering','reasoning','research_evaluation','training_operations')),
  topic text NOT NULL,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL CHECK (status IN ('processing','completed')),
  lease_owner text,
  lease_expires_at_ms bigint,
  fencing_token bigint NOT NULL CHECK (fencing_token > 0),
  result_json jsonb,
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  PRIMARY KEY(event_id, worker_id),
  CHECK ((status='processing' AND lease_owner IS NOT NULL AND lease_expires_at_ms IS NOT NULL)
    OR (status='completed' AND lease_owner IS NULL AND lease_expires_at_ms IS NULL))
);
CREATE TABLE IF NOT EXISTS aee_worker_receipt_sequence (
  id text PRIMARY KEY CHECK (id='global'),
  fencing_token bigint NOT NULL CHECK (fencing_token >= 0)
);
INSERT INTO aee_worker_receipt_sequence(id,fencing_token) VALUES ('global',0) ON CONFLICT(id) DO NOTHING;
CREATE INDEX IF NOT EXISTS aee_worker_receipts_status_idx ON aee_worker_event_receipts(status,lease_expires_at_ms);