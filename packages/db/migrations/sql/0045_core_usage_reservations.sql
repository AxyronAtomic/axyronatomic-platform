CREATE TABLE IF NOT EXISTS core_usage_reservations (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  installation_id text NOT NULL REFERENCES core_installations(id) ON DELETE CASCADE,
  period_key text NOT NULL,
  agent_id text NOT NULL,
  skill_id text NOT NULL,
  request_units integer NOT NULL DEFAULT 1 CHECK (request_units >= 0),
  execution_units integer NOT NULL DEFAULT 1 CHECK (execution_units >= 0),
  status text NOT NULL CHECK (status IN ('reserved','completed','failed','canceled')),
  idempotency_key text NOT NULL,
  outcome text,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  UNIQUE(user_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS core_usage_period_idx
  ON core_usage_reservations(user_id,period_key,status);
CREATE INDEX IF NOT EXISTS core_usage_active_idx
  ON core_usage_reservations(user_id,installation_id,status,created_at);
