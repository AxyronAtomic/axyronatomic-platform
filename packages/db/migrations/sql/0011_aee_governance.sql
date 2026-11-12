-- AEE governance: authorization, separate evidence verification, and persistent
-- controlled-cycle state. All records are local, append-only where required.
CREATE TABLE IF NOT EXISTS aee_auth_grants (
  id text PRIMARY KEY,
  actor_id text NOT NULL,
  permission text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  granted_by text NOT NULL,
  reason text NOT NULL,
  idempotency_key text NOT NULL,
  max_uses integer NOT NULL CHECK (max_uses > 0 AND max_uses <= 100),
  used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0 AND used_count <= max_uses),
  valid_from_ms bigint NOT NULL,
  expires_at_ms bigint NOT NULL,
  revoked_at_ms bigint,
  revoked_by text,
  revoked_reason text,
  created_at_ms bigint NOT NULL,
  UNIQUE (granted_by, idempotency_key)
);
CREATE INDEX IF NOT EXISTS aee_auth_grants_lookup_idx
  ON aee_auth_grants(actor_id, permission, resource_type, resource_id, expires_at_ms);

CREATE TABLE IF NOT EXISTS aee_auth_requests (
  id text PRIMARY KEY,
  actor_id text NOT NULL,
  engine text NOT NULL,
  action text NOT NULL,
  permission text NOT NULL,
  risk text NOT NULL CHECK (risk IN ('read','local_write','sensitive','real_effect')),
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  payload_hash text NOT NULL,
  nonce text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','approved','denied','consumed','expired')),
  decision text NOT NULL CHECK (decision IN ('allow','block','approval_required')),
  reason text NOT NULL,
  approvals_required integer NOT NULL CHECK (approvals_required >= 0 AND approvals_required <= 2),
  approvals_received integer NOT NULL DEFAULT 0 CHECK (approvals_received >= 0 AND approvals_received <= 2),
  grant_id text,
  created_at_ms bigint NOT NULL,
  expires_at_ms bigint NOT NULL,
  decided_at_ms bigint,
  consumed_at_ms bigint,
  meta_json text,
  UNIQUE (actor_id, nonce),
  UNIQUE (actor_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS aee_auth_requests_actor_idx
  ON aee_auth_requests(actor_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS aee_auth_approvals (
  id text PRIMARY KEY,
  request_id text NOT NULL REFERENCES aee_auth_requests(id),
  approver_id text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approve','reject')),
  nonce text NOT NULL,
  comment text,
  created_at_ms bigint NOT NULL,
  expires_at_ms bigint NOT NULL,
  UNIQUE (request_id, approver_id),
  UNIQUE (approver_id, nonce)
);
CREATE INDEX IF NOT EXISTS aee_auth_approvals_request_idx ON aee_auth_approvals(request_id);

CREATE TABLE IF NOT EXISTS aee_auth_decisions (
  id text PRIMARY KEY,
  request_id text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('allow','block','approval_required')),
  reason text NOT NULL,
  policy_json text NOT NULL,
  previous_hash text,
  entry_hash text NOT NULL UNIQUE,
  created_at_ms bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_auth_decisions_created_idx
  ON aee_auth_decisions(created_at_ms DESC, id DESC);

CREATE TABLE IF NOT EXISTS aee_replay_nonces (
  id text PRIMARY KEY,
  actor_id text NOT NULL,
  scope text NOT NULL,
  nonce text NOT NULL,
  created_at_ms bigint NOT NULL,
  expires_at_ms bigint NOT NULL,
  UNIQUE (actor_id, scope, nonce)
);
CREATE INDEX IF NOT EXISTS aee_replay_nonces_expiry_idx ON aee_replay_nonces(expires_at_ms);

CREATE TABLE IF NOT EXISTS aee_evidence_records (
  id text PRIMARY KEY,
  artifact_id text NOT NULL,
  artifact_type text NOT NULL,
  commit_sha text NOT NULL,
  artifact_hash text NOT NULL,
  file_hashes_json text NOT NULL,
  provenance_json text NOT NULL,
  executor_identity text NOT NULL,
  environment_json text NOT NULL,
  command text NOT NULL,
  raw_result_json text NOT NULL,
  evidence_class text NOT NULL CHECK (evidence_class IN ('unit','integration','production')),
  generated_by text NOT NULL,
  metadata_json text,
  evidence_hash text NOT NULL UNIQUE,
  created_at_ms bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_evidence_artifact_idx
  ON aee_evidence_records(artifact_id, commit_sha, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS aee_evidence_verifications (
  id text PRIMARY KEY,
  evidence_id text NOT NULL REFERENCES aee_evidence_records(id),
  verifier_identity text NOT NULL,
  verifier_version text NOT NULL,
  target_artifact_id text NOT NULL,
  target_commit_sha text NOT NULL,
  expected_evidence_hash text NOT NULL,
  actual_evidence_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('verified','rejected')),
  checks_json text NOT NULL,
  reason text NOT NULL,
  created_at_ms bigint NOT NULL,
  UNIQUE (evidence_id, verifier_identity, target_artifact_id, target_commit_sha)
);
CREATE INDEX IF NOT EXISTS aee_evidence_verification_lookup_idx
  ON aee_evidence_verifications(evidence_id, target_artifact_id, target_commit_sha, status);

CREATE TABLE IF NOT EXISTS aee_cycles (
  id text PRIMARY KEY,
  correlation_id text NOT NULL UNIQUE,
  state text NOT NULL,
  status text NOT NULL CHECK (status IN ('active','paused','completed','canceled','failed')),
  created_by text NOT NULL,
  idempotency_key text NOT NULL,
  budget_json text NOT NULL,
  timeout_at_ms bigint NOT NULL,
  pause_requested integer NOT NULL DEFAULT 0,
  cancel_requested integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  last_error text,
  created_at_ms bigint NOT NULL,
  updated_at_ms bigint NOT NULL,
  UNIQUE (created_by, idempotency_key)
);
CREATE INDEX IF NOT EXISTS aee_cycles_state_idx ON aee_cycles(state, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS aee_cycle_transitions (
  id text PRIMARY KEY,
  cycle_id text NOT NULL REFERENCES aee_cycles(id),
  step_key text NOT NULL,
  from_state text NOT NULL,
  to_state text NOT NULL,
  phase text NOT NULL,
  engine text NOT NULL,
  actor text NOT NULL,
  reason text NOT NULL,
  output_json text,
  previous_hash text,
  entry_hash text NOT NULL,
  created_at_ms bigint NOT NULL,
  UNIQUE (cycle_id, step_key)
);
CREATE INDEX IF NOT EXISTS aee_cycle_transitions_cycle_idx
  ON aee_cycle_transitions(cycle_id, created_at_ms DESC);

CREATE OR REPLACE FUNCTION aee_reject_immutable_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'aee_immutable_record';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_aee_auth_decisions_immutable ON aee_auth_decisions;
CREATE TRIGGER trg_aee_auth_decisions_immutable
  BEFORE UPDATE OR DELETE ON aee_auth_decisions
  FOR EACH ROW EXECUTE FUNCTION aee_reject_immutable_mutation();

DROP TRIGGER IF EXISTS trg_aee_evidence_immutable ON aee_evidence_records;
CREATE TRIGGER trg_aee_evidence_immutable
  BEFORE UPDATE OR DELETE ON aee_evidence_records
  FOR EACH ROW EXECUTE FUNCTION aee_reject_immutable_mutation();

DROP TRIGGER IF EXISTS trg_aee_evidence_verifications_immutable ON aee_evidence_verifications;
CREATE TRIGGER trg_aee_evidence_verifications_immutable
  BEFORE UPDATE OR DELETE ON aee_evidence_verifications
  FOR EACH ROW EXECUTE FUNCTION aee_reject_immutable_mutation();

DROP TRIGGER IF EXISTS trg_aee_cycle_transitions_immutable ON aee_cycle_transitions;
CREATE TRIGGER trg_aee_cycle_transitions_immutable
  BEFORE UPDATE OR DELETE ON aee_cycle_transitions
  FOR EACH ROW EXECUTE FUNCTION aee_reject_immutable_mutation();
