-- AXYRON Compute: internal, non-transferable Compute Credits.
-- This ledger is separate from credit_ledger and from the NanoGPT commercial
-- flow. A reward can only be created for a succeeded job, and only an
-- administrator can credit, reject or reverse it.

CREATE TABLE IF NOT EXISTS compute_credit_accounts (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  balance bigint NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at_ms bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS compute_credit_rewards (
  id text PRIMARY KEY,
  job_id text NOT NULL UNIQUE REFERENCES compute_jobs(id) ON DELETE RESTRICT,
  user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  node_id text NOT NULL REFERENCES compute_nodes(id) ON DELETE RESTRICT,
  amount bigint NOT NULL CHECK (amount > 0 AND amount <= 1000000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending','credited','rejected','reversed'
  )),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  idempotency_key text CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 128),
  created_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
  credited_at_ms bigint,
  rejected_at_ms bigint,
  reversed_at_ms bigint,
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  UNIQUE (idempotency_key),
  CHECK (status <> 'credited' OR (credited_at_ms IS NOT NULL AND reviewed_by_user_id IS NOT NULL)),
  CHECK (status <> 'rejected' OR (rejected_at_ms IS NOT NULL AND reviewed_by_user_id IS NOT NULL)),
  CHECK (status <> 'reversed' OR (reversed_at_ms IS NOT NULL AND reviewed_by_user_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS compute_credit_rewards_user_status_idx
  ON compute_credit_rewards(user_id, status, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS compute_credit_rewards_status_created_idx
  ON compute_credit_rewards(status, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS compute_credit_rewards_node_status_idx
  ON compute_credit_rewards(node_id, status, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS compute_credit_ledger (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  entry_type text NOT NULL CHECK (entry_type IN (
    'reward','reversal','spend','adjustment'
  )),
  amount bigint NOT NULL CHECK (amount <> 0 AND amount BETWEEN -1000000 AND 1000000),
  balance_after bigint NOT NULL CHECK (balance_after >= 0),
  reward_id text REFERENCES compute_credit_rewards(id) ON DELETE RESTRICT,
  job_id text REFERENCES compute_jobs(id) ON DELETE RESTRICT,
  node_id text REFERENCES compute_nodes(id) ON DELETE SET NULL,
  idempotency_key text UNIQUE,
  reason text CHECK (reason IS NULL OR length(reason) <= 500),
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
  created_at_ms bigint NOT NULL,
  CHECK (
    (entry_type = 'reward' AND amount > 0)
    OR (entry_type = 'reversal' AND amount < 0)
    OR (entry_type = 'spend' AND amount < 0)
    OR entry_type = 'adjustment'
  )
);

CREATE INDEX IF NOT EXISTS compute_credit_ledger_user_created_idx
  ON compute_credit_ledger(user_id, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS compute_credit_ledger_reward_idx
  ON compute_credit_ledger(reward_id, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS compute_credit_ledger_job_idx
  ON compute_credit_ledger(job_id, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS compute_credit_ledger_type_created_idx
  ON compute_credit_ledger(entry_type, created_at_ms DESC);