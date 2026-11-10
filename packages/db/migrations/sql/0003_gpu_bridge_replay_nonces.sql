-- Durable GPU Bridge replay nonce registry.
-- Nonces are retained beyond the protocol timestamp-skew window to reject retries
-- across API processes and restarts. Expired rows are pruned on consume.
CREATE TABLE IF NOT EXISTS protocol_replay_nonces (
  id text PRIMARY KEY,
  worker_session_id text NOT NULL REFERENCES worker_sessions(id),
  nonce text NOT NULL,
  request_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS protocol_replay_nonce_uniq
  ON protocol_replay_nonces(worker_session_id, nonce);
CREATE INDEX IF NOT EXISTS protocol_replay_nonce_expiry_idx
  ON protocol_replay_nonces(expires_at);
