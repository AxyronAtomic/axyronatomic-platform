import type Database from "better-sqlite3";

function hasColumn(sqlite: Database.Database, table: string, col: string) {
  const rows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some(r => r.name === col);
}
function addColumn(sqlite: Database.Database, table: string, col: string, ddl: string) {
  if (!hasColumn(sqlite, table, col)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

const CORE_DDL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, display_name TEXT, password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user', status TEXT NOT NULL DEFAULT 'active',
  email_verified_at INTEGER, terms_accepted_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL, revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS auth_tokens (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL,
  used_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (
  id TEXT PRIMARY KEY, email TEXT NOT NULL, ip TEXT NOT NULL, ok INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, price_cents INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'USD',
  interval TEXT NOT NULL DEFAULT 'month', included_credits INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), plan_id TEXT NOT NULL REFERENCES plans(id),
  status TEXT NOT NULL, current_period_end INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), type TEXT NOT NULL, source TEXT NOT NULL,
  amount INTEGER NOT NULL, balance_after INTEGER, ref_type TEXT, ref_id TEXT, idempotency_key TEXT, meta_json TEXT, created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS credit_ledger_idem ON credit_ledger(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL, amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD', status TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'qvapay',
  provider_invoice_id TEXT, idempotency_key TEXT UNIQUE, meta_json TEXT, created_at INTEGER NOT NULL, paid_at INTEGER
);
CREATE TABLE IF NOT EXISTS gpu_jobs (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), status TEXT NOT NULL, provider TEXT,
  estimated_cost_credits INTEGER NOT NULL, reserved_credits INTEGER NOT NULL, consumed_credits INTEGER,
  request_json TEXT NOT NULL, result_json TEXT, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id), role TEXT NOT NULL,
  content TEXT NOT NULL, gpu_job_id TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY, actor_user_id TEXT, action TEXT NOT NULL, target_type TEXT, target_id TEXT, meta_json TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS worker_sessions (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, label TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', readiness TEXT NOT NULL DEFAULT 'simulated',
  token_hash TEXT, token_expires_at INTEGER, token_revoked_at INTEGER, token_rotated_at INTEGER, auth_mode TEXT DEFAULT 'worker_token_v1',
  hardware_json TEXT, capabilities_json TEXT, last_heartbeat_at INTEGER, last_metrics_json TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS training_experiments (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', model_config_json TEXT NOT NULL,
  notes TEXT, created_by TEXT REFERENCES users(id), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS training_jobs (
  id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL REFERENCES training_experiments(id),
  worker_session_id TEXT REFERENCES worker_sessions(id), status TEXT NOT NULL, config_json TEXT NOT NULL,
  metrics_json TEXT, last_checkpoint_id TEXT, error TEXT, created_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS training_checkpoints (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES training_jobs(id), step INTEGER, uri TEXT, sha256 TEXT,
  bytes INTEGER, verified INTEGER NOT NULL DEFAULT 0, transferred INTEGER NOT NULL DEFAULT 0, meta_json TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS job_authorizations (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES training_jobs(id), worker_session_id TEXT NOT NULL REFERENCES worker_sessions(id),
  actions_json TEXT NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS protocol_idempotency (
  id TEXT PRIMARY KEY, worker_session_id TEXT NOT NULL REFERENCES worker_sessions(id),
  request_id TEXT NOT NULL, nonce TEXT NOT NULL, message_type TEXT NOT NULL, payload_hash TEXT NOT NULL,
  response_status INTEGER NOT NULL, response_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'processing',
  owner_token TEXT, lease_expires_at INTEGER, record_expires_at INTEGER, last_error TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER, expires_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS protocol_idem_req_uniq ON protocol_idempotency(worker_session_id, request_id);
CREATE UNIQUE INDEX IF NOT EXISTS protocol_idem_nonce_uniq ON protocol_idempotency(worker_session_id, nonce);
`;

function additiveColumns(sqlite: Database.Database) {
  addColumn(sqlite, "users", "display_name", "display_name TEXT");
  addColumn(sqlite, "worker_sessions", "readiness", "readiness TEXT NOT NULL DEFAULT 'simulated'");
  addColumn(sqlite, "worker_sessions", "token_expires_at", "token_expires_at INTEGER");
  addColumn(sqlite, "worker_sessions", "token_revoked_at", "token_revoked_at INTEGER");
  addColumn(sqlite, "worker_sessions", "token_rotated_at", "token_rotated_at INTEGER");
  addColumn(sqlite, "worker_sessions", "auth_mode", "auth_mode TEXT DEFAULT 'worker_token_v1'");
  addColumn(sqlite, "protocol_idempotency", "payload_hash", "payload_hash TEXT");
  addColumn(sqlite, "protocol_idempotency", "response_status", "response_status INTEGER");
  addColumn(sqlite, "protocol_idempotency", "response_json", "response_json TEXT");
  addColumn(sqlite, "protocol_idempotency", "status", "status TEXT DEFAULT 'completed'");
  addColumn(sqlite, "protocol_idempotency", "message_type", "message_type TEXT");
  addColumn(sqlite, "protocol_idempotency", "expires_at", "expires_at INTEGER");
  addColumn(sqlite, "protocol_idempotency", "owner_token", "owner_token TEXT");
  addColumn(sqlite, "protocol_idempotency", "lease_expires_at", "lease_expires_at INTEGER");
  addColumn(sqlite, "protocol_idempotency", "record_expires_at", "record_expires_at INTEGER");
  addColumn(sqlite, "protocol_idempotency", "last_error", "last_error TEXT");
  addColumn(sqlite, "protocol_idempotency", "updated_at", "updated_at INTEGER");
  addColumn(sqlite, "gpu_jobs", "provider_job_id", "provider_job_id TEXT");
  addColumn(sqlite, "gpu_jobs", "last_provider_status", "last_provider_status TEXT");
  addColumn(sqlite, "gpu_jobs", "queued_at", "queued_at INTEGER");
  addColumn(sqlite, "gpu_jobs", "running_at", "running_at INTEGER");
  addColumn(sqlite, "gpu_jobs", "settled_at", "settled_at INTEGER");
  addColumn(sqlite, "gpu_jobs", "canceled_at", "canceled_at INTEGER");
  addColumn(sqlite, "invoices", "webhook_event_id", "webhook_event_id TEXT");
  addColumn(sqlite, "invoices", "provider_status", "provider_status TEXT");
}

const AEE_DDL = `
CREATE TABLE IF NOT EXISTS aee_core_state (
  id TEXT PRIMARY KEY, mode TEXT NOT NULL DEFAULT 'guarded', status TEXT NOT NULL DEFAULT 'idle',
  version TEXT NOT NULL, policy_profile TEXT NOT NULL, last_decision_at INTEGER, meta_json TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS aee_engine_runs (
  id TEXT PRIMARY KEY, engine TEXT NOT NULL, action TEXT NOT NULL, status TEXT NOT NULL,
  requested_by TEXT REFERENCES users(id), input_json TEXT, output_json TEXT, error TEXT,
  policy_result TEXT, linked_gpu_bridge_job_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS aee_policy_decisions (
  id TEXT PRIMARY KEY, subject_type TEXT NOT NULL, subject_id TEXT NOT NULL, gate TEXT NOT NULL,
  result TEXT NOT NULL, reason TEXT NOT NULL, immutable INTEGER NOT NULL DEFAULT 1, meta_json TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS aee_events (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'info', actor TEXT,
  entity_type TEXT, entity_id TEXT, payload_json TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS aee_memory_items (
  id TEXT PRIMARY KEY, namespace TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
  parent_id TEXT, content_hash TEXT NOT NULL, payload_json TEXT NOT NULL, tags_json TEXT, source TEXT,
  created_by TEXT REFERENCES users(id), created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_memory_lookup_idx ON aee_memory_items(namespace, kind, key, version);
CREATE TABLE IF NOT EXISTS aee_evaluations (id TEXT PRIMARY KEY, subject_type TEXT NOT NULL, subject_id TEXT NOT NULL, suite TEXT NOT NULL, status TEXT NOT NULL, score INTEGER, verdict TEXT NOT NULL, metrics_json TEXT, evidence_json TEXT, created_by TEXT REFERENCES users(id), created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS aee_research_items (id TEXT PRIMARY KEY, source_type TEXT NOT NULL, title TEXT NOT NULL, uri TEXT, status TEXT NOT NULL, summary TEXT, payload_json TEXT, governance_json TEXT, created_by TEXT REFERENCES users(id), created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS aee_optimization_proposals (id TEXT PRIMARY KEY, target_type TEXT NOT NULL, target_id TEXT, status TEXT NOT NULL, proposal_json TEXT NOT NULL, risk TEXT NOT NULL, created_by TEXT REFERENCES users(id), created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS aee_training_proposals (id TEXT PRIMARY KEY, experiment_ref TEXT, gpu_bridge_experiment_id TEXT, gpu_bridge_job_id TEXT, status TEXT NOT NULL, config_json TEXT NOT NULL, approval_state TEXT NOT NULL, created_by TEXT REFERENCES users(id), created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS aee_evolution_versions (id TEXT PRIMARY KEY, lineage TEXT NOT NULL, version TEXT NOT NULL, parent_version_id TEXT, status TEXT NOT NULL, artifact_hash TEXT, manifest_json TEXT, gates_json TEXT, created_by TEXT REFERENCES users(id), created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS aee_promotion_requests (id TEXT PRIMARY KEY, version_id TEXT NOT NULL, target_environment TEXT NOT NULL, status TEXT NOT NULL, decision TEXT NOT NULL, reasons_json TEXT, requested_by TEXT REFERENCES users(id), created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS aee_recovery_records (id TEXT PRIMARY KEY, source_type TEXT NOT NULL, source_id TEXT NOT NULL, status TEXT NOT NULL, diagnosis_json TEXT, action_plan_json TEXT, executed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
`;

const INDEXES_DDL = `
CREATE INDEX IF NOT EXISTS idx_credit_ledger_user_created ON credit_ledger(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_ref_type ON credit_ledger(ref_id, type);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_user_type ON credit_ledger(user_id, type);
CREATE INDEX IF NOT EXISTS idx_gpu_jobs_user_status ON gpu_jobs(user_id, status);
CREATE INDEX IF NOT EXISTS idx_gpu_jobs_status_created ON gpu_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_user ON auth_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_invoices_user ON invoices(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at);
`;

const INTEGRITY_DDL = `
CREATE TRIGGER IF NOT EXISTS trg_credit_ledger_insert_guard
BEFORE INSERT ON credit_ledger
WHEN NEW.amount < 0
  OR NEW.amount != CAST(NEW.amount AS INTEGER)
  OR NEW.type NOT IN ('grant_subscription','grant_purchase','reserve','consume','release','refund','adjust_admin','purchase_plan')
  OR NEW.source NOT IN ('subscription','purchase','admin','system')
  OR (NEW.balance_after IS NOT NULL AND (NEW.balance_after < 0 OR NEW.balance_after != CAST(NEW.balance_after AS INTEGER)))
BEGIN SELECT RAISE(ABORT, 'credit_ledger_integrity_violation'); END;
CREATE TRIGGER IF NOT EXISTS trg_credit_ledger_no_update
BEFORE UPDATE ON credit_ledger
BEGIN SELECT RAISE(ABORT, 'credit_ledger_is_append_only'); END;
CREATE TRIGGER IF NOT EXISTS trg_credit_ledger_no_delete
BEFORE DELETE ON credit_ledger
BEGIN SELECT RAISE(ABORT, 'credit_ledger_is_append_only'); END;
CREATE TRIGGER IF NOT EXISTS trg_gpu_jobs_insert_guard
BEFORE INSERT ON gpu_jobs
WHEN NEW.status NOT IN ('reserved','queued','running','succeeded','failed','canceled')
  OR NEW.estimated_cost_credits < 0
  OR NEW.reserved_credits < 0
  OR (NEW.consumed_credits IS NOT NULL AND NEW.consumed_credits < 0)
BEGIN SELECT RAISE(ABORT, 'gpu_jobs_integrity_violation'); END;
CREATE TRIGGER IF NOT EXISTS trg_gpu_jobs_update_guard
BEFORE UPDATE ON gpu_jobs
WHEN NEW.status NOT IN ('reserved','queued','running','succeeded','failed','canceled')
  OR NEW.estimated_cost_credits < 0
  OR NEW.reserved_credits < 0
  OR (NEW.consumed_credits IS NOT NULL AND NEW.consumed_credits < 0)
BEGIN SELECT RAISE(ABORT, 'gpu_jobs_integrity_violation'); END;
`;

export interface SqliteMigration {
  id: string;
  up: (sqlite: Database.Database) => void;
}

export const sqliteMigrations: SqliteMigration[] = [
  { id: "0001_core", up: sqlite => sqlite.exec(CORE_DDL) },
  { id: "0002_additive_columns", up: additiveColumns },
  { id: "0003_aee", up: migrateAee },
  { id: "0004_indexes", up: sqlite => sqlite.exec(INDEXES_DDL) },
  { id: "0005_integrity", up: sqlite => sqlite.exec(INTEGRITY_DDL) },
  { id: "0006_object_storage_transfers", up: sqlite => sqlite.exec(`CREATE TABLE IF NOT EXISTS gpu_transfer_sessions (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  object_key TEXT NOT NULL,
  upload_id TEXT NOT NULL,
  total_bytes INTEGER NOT NULL CHECK (total_bytes > 0),
  expected_sha256 TEXT NOT NULL CHECK (length(expected_sha256) = 64),
  part_size_bytes INTEGER NOT NULL CHECK (part_size_bytes >= 5242880),
  parts_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('uploading', 'completed', 'aborted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS gpu_transfer_sessions_expiry_idx
  ON gpu_transfer_sessions (worker_id, job_id, expires_at, id)
  WHERE status = 'uploading';`) },
  { id: "0007_gpu_bridge_replay_nonces", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS protocol_replay_nonces (
  id TEXT PRIMARY KEY,
  worker_session_id TEXT NOT NULL REFERENCES worker_sessions(id),
  nonce TEXT NOT NULL,
  request_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS protocol_replay_nonce_uniq
  ON protocol_replay_nonces(worker_session_id, nonce);
CREATE INDEX IF NOT EXISTS protocol_replay_nonce_expiry_idx
  ON protocol_replay_nonces(expires_at);
`) },
  { id: "0008_invoice_provider_unique", up: sqlite => sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS invoices_provider_invoice_unique ON invoices(provider_invoice_id) WHERE provider_invoice_id IS NOT NULL") },
  { id: "0009_aee_persistence_integrity", up: sqlite => sqlite.exec(`
CREATE UNIQUE INDEX IF NOT EXISTS aee_memory_version_uniq
  ON aee_memory_items(namespace, kind, key, version);
CREATE INDEX IF NOT EXISTS aee_engine_runs_paging_idx
  ON aee_engine_runs(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_events_paging_idx
  ON aee_events(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_policy_decisions_paging_idx
  ON aee_policy_decisions(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_research_items_paging_idx
  ON aee_research_items(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_evaluations_paging_idx
  ON aee_evaluations(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_evolution_versions_paging_idx
  ON aee_evolution_versions(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_promotion_requests_paging_idx
  ON aee_promotion_requests(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_recovery_records_paging_idx
  ON aee_recovery_records(created_at DESC, id DESC);
`) },
  { id: "0011_aee_governance", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS aee_auth_grants (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  permission TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  reason TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  max_uses INTEGER NOT NULL CHECK (max_uses > 0 AND max_uses <= 100),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0 AND used_count <= max_uses),
  valid_from_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  revoked_at_ms INTEGER,
  revoked_by TEXT,
  revoked_reason TEXT,
  created_at_ms INTEGER NOT NULL,
  UNIQUE (granted_by, idempotency_key)
);
CREATE INDEX IF NOT EXISTS aee_auth_grants_lookup_idx
  ON aee_auth_grants(actor_id, permission, resource_type, resource_id, expires_at_ms);

CREATE TABLE IF NOT EXISTS aee_auth_requests (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  engine TEXT NOT NULL,
  action TEXT NOT NULL,
  permission TEXT NOT NULL,
  risk TEXT NOT NULL CHECK (risk IN ('read','local_write','sensitive','real_effect')),
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  nonce TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','denied','consumed','expired')),
  decision TEXT NOT NULL CHECK (decision IN ('allow','block','approval_required')),
  reason TEXT NOT NULL,
  approvals_required INTEGER NOT NULL CHECK (approvals_required >= 0 AND approvals_required <= 2),
  approvals_received INTEGER NOT NULL DEFAULT 0 CHECK (approvals_received >= 0 AND approvals_received <= 2),
  grant_id TEXT,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  decided_at_ms INTEGER,
  consumed_at_ms INTEGER,
  meta_json TEXT,
  UNIQUE (actor_id, nonce),
  UNIQUE (actor_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS aee_auth_requests_actor_idx
  ON aee_auth_requests(actor_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS aee_auth_approvals (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES aee_auth_requests(id),
  approver_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject')),
  nonce TEXT NOT NULL,
  comment TEXT,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  UNIQUE (request_id, approver_id),
  UNIQUE (approver_id, nonce)
);
CREATE INDEX IF NOT EXISTS aee_auth_approvals_request_idx ON aee_auth_approvals(request_id);

CREATE TABLE IF NOT EXISTS aee_auth_decisions (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('allow','block','approval_required')),
  reason TEXT NOT NULL,
  policy_json TEXT NOT NULL,
  previous_hash TEXT,
  entry_hash TEXT NOT NULL UNIQUE,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_auth_decisions_created_idx
  ON aee_auth_decisions(created_at_ms DESC, id DESC);

CREATE TABLE IF NOT EXISTS aee_replay_nonces (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  nonce TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  UNIQUE (actor_id, scope, nonce)
);
CREATE INDEX IF NOT EXISTS aee_replay_nonces_expiry_idx ON aee_replay_nonces(expires_at_ms);

CREATE TABLE IF NOT EXISTS aee_evidence_records (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL,
  artifact_type TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  artifact_hash TEXT NOT NULL,
  file_hashes_json TEXT NOT NULL,
  declared_provenance_json TEXT NOT NULL,
  declared_executor_identity TEXT,
  verified_executor_identity TEXT,
  verified_provenance_json TEXT NOT NULL,
  environment_json TEXT NOT NULL,
  command TEXT NOT NULL,
  raw_result_json TEXT NOT NULL,
  evidence_class TEXT NOT NULL CHECK (evidence_class IN ('unit','integration','production')),
  created_by_actor_id TEXT NOT NULL,
  created_by_session_id TEXT NOT NULL,
  declared_generated_by TEXT,
  attestation_json TEXT,
  trust_level TEXT NOT NULL CHECK (trust_level IN ('local_untrusted','attested_unverified','attested_verified')),
  attestation_hash TEXT,
  metadata_json TEXT,
  evidence_hash TEXT NOT NULL UNIQUE,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_evidence_artifact_idx
  ON aee_evidence_records(artifact_id, commit_sha, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS aee_evidence_trust_idx
  ON aee_evidence_records(trust_level, evidence_class, created_at_ms DESC);
CREATE UNIQUE INDEX IF NOT EXISTS aee_evidence_attestation_hash_unique
  ON aee_evidence_records(attestation_hash) WHERE attestation_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS aee_evidence_verifications (
  id TEXT PRIMARY KEY,
  evidence_id TEXT NOT NULL REFERENCES aee_evidence_records(id),
  verifier_actor_id TEXT NOT NULL,
  verifier_session_id TEXT NOT NULL,
  verifier_version TEXT NOT NULL,
  target_artifact_id TEXT NOT NULL,
  target_commit_sha TEXT NOT NULL,
  expected_evidence_hash TEXT NOT NULL,
  actual_evidence_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('verified','rejected')),
  checks_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  UNIQUE (evidence_id, verifier_actor_id, target_artifact_id, target_commit_sha)
);
CREATE INDEX IF NOT EXISTS aee_evidence_verification_lookup_idx
  ON aee_evidence_verifications(evidence_id, target_artifact_id, target_commit_sha, status);

CREATE TABLE IF NOT EXISTS aee_cycles (
  id TEXT PRIMARY KEY,
  correlation_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','paused','completed','canceled','failed')),
  created_by TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  budget_json TEXT NOT NULL,
  timeout_at_ms INTEGER NOT NULL,
  pause_requested INTEGER NOT NULL DEFAULT 0,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  last_error TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE (created_by, idempotency_key)
);
CREATE INDEX IF NOT EXISTS aee_cycles_state_idx ON aee_cycles(state, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS aee_cycle_transitions (
  id TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL REFERENCES aee_cycles(id),
  step_key TEXT NOT NULL,
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  phase TEXT NOT NULL,
  engine TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT NOT NULL,
  output_json TEXT,
  previous_hash TEXT,
  entry_hash TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  UNIQUE (cycle_id, step_key)
);
CREATE INDEX IF NOT EXISTS aee_cycle_transitions_cycle_idx
  ON aee_cycle_transitions(cycle_id, created_at_ms DESC);

CREATE TRIGGER IF NOT EXISTS trg_aee_auth_decisions_no_update
BEFORE UPDATE ON aee_auth_decisions
BEGIN SELECT RAISE(ABORT, 'aee_immutable_record'); END;
CREATE TRIGGER IF NOT EXISTS trg_aee_auth_decisions_no_delete
BEFORE DELETE ON aee_auth_decisions
BEGIN SELECT RAISE(ABORT, 'aee_immutable_record'); END;
CREATE TRIGGER IF NOT EXISTS trg_aee_evidence_no_update
BEFORE UPDATE ON aee_evidence_records
BEGIN SELECT RAISE(ABORT, 'aee_immutable_record'); END;
CREATE TRIGGER IF NOT EXISTS trg_aee_evidence_no_delete
BEFORE DELETE ON aee_evidence_records
BEGIN SELECT RAISE(ABORT, 'aee_immutable_record'); END;
CREATE TRIGGER IF NOT EXISTS trg_aee_evidence_verifications_no_update
BEFORE UPDATE ON aee_evidence_verifications
BEGIN SELECT RAISE(ABORT, 'aee_immutable_record'); END;
CREATE TRIGGER IF NOT EXISTS trg_aee_evidence_verifications_no_delete
BEFORE DELETE ON aee_evidence_verifications
BEGIN SELECT RAISE(ABORT, 'aee_immutable_record'); END;
CREATE TRIGGER IF NOT EXISTS trg_aee_cycle_transitions_no_update
BEFORE UPDATE ON aee_cycle_transitions
BEGIN SELECT RAISE(ABORT, 'aee_immutable_record'); END;
CREATE TRIGGER IF NOT EXISTS trg_aee_cycle_transitions_no_delete
BEFORE DELETE ON aee_cycle_transitions
BEGIN SELECT RAISE(ABORT, 'aee_immutable_record'); END;
`) },
  { id: "0012_aee_evidence_provenance", up: sqlite => {
    const cols = (name: string) => new Set((sqlite.prepare(`PRAGMA table_info(${name})`).all() as Array<{name:string}>).map(r => r.name));
    const ev = cols("aee_evidence_records");
    const rename = (table: string, from: string, to: string) => {
      const c = cols(table);
      if (c.has(from) && !c.has(to)) sqlite.exec(`ALTER TABLE ${table} RENAME COLUMN ${from} TO ${to}`);
    };
    rename("aee_evidence_records", "provenance_json", "declared_provenance_json");
    rename("aee_evidence_records", "executor_identity", "declared_executor_identity");
    rename("aee_evidence_records", "generated_by", "created_by_actor_id");
    const add = (table: string, col: string, ddl: string) => { if (!cols(table).has(col)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`); };
    add("aee_evidence_records", "created_by_session_id", "created_by_session_id TEXT");
    sqlite.exec(`DROP TRIGGER IF EXISTS trg_aee_evidence_no_update`);
    sqlite.exec(`DROP TRIGGER IF EXISTS trg_aee_evidence_no_delete`);
    sqlite.exec(`DROP TRIGGER IF EXISTS trg_aee_evidence_verifications_no_update`);
    sqlite.exec(`DROP TRIGGER IF EXISTS trg_aee_evidence_verifications_no_delete`);
    sqlite.exec(`UPDATE aee_evidence_records SET created_by_session_id='legacy-unverified-session' WHERE created_by_session_id IS NULL`);
    add("aee_evidence_records", "declared_generated_by", "declared_generated_by TEXT");
    add("aee_evidence_records", "verified_executor_identity", "verified_executor_identity TEXT");
    add("aee_evidence_records", "verified_provenance_json", "verified_provenance_json TEXT");
    sqlite.exec(`UPDATE aee_evidence_records SET verified_provenance_json='{}' WHERE verified_provenance_json IS NULL`);
    add("aee_evidence_records", "attestation_json", "attestation_json TEXT");
    add("aee_evidence_records", "trust_level", "trust_level TEXT");
    sqlite.exec(`UPDATE aee_evidence_records SET trust_level='local_untrusted' WHERE trust_level IS NULL`);
    add("aee_evidence_records", "attestation_hash", "attestation_hash TEXT");
    rename("aee_evidence_verifications", "verifier_identity", "verifier_actor_id");
    add("aee_evidence_verifications", "verifier_session_id", "verifier_session_id TEXT");
    sqlite.exec(`UPDATE aee_evidence_verifications SET verifier_session_id='legacy-unverified-session' WHERE verifier_session_id IS NULL`);
    sqlite.exec(`CREATE TRIGGER IF NOT EXISTS trg_aee_evidence_no_update BEFORE UPDATE ON aee_evidence_records BEGIN SELECT RAISE(ABORT, 'aee_immutable_record'); END`);
    sqlite.exec(`CREATE TRIGGER IF NOT EXISTS trg_aee_evidence_no_delete BEFORE DELETE ON aee_evidence_records BEGIN SELECT RAISE(ABORT, 'aee_immutable_record'); END`);
    sqlite.exec(`CREATE TRIGGER IF NOT EXISTS trg_aee_evidence_verifications_no_update BEFORE UPDATE ON aee_evidence_verifications BEGIN SELECT RAISE(ABORT, 'aee_immutable_record'); END`);
    sqlite.exec(`CREATE TRIGGER IF NOT EXISTS trg_aee_evidence_verifications_no_delete BEFORE DELETE ON aee_evidence_verifications BEGIN SELECT RAISE(ABORT, 'aee_immutable_record'); END`);
    sqlite.exec(`CREATE INDEX IF NOT EXISTS aee_evidence_trust_idx ON aee_evidence_records(trust_level, evidence_class, created_at_ms DESC)`);
    sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS aee_evidence_attestation_hash_unique ON aee_evidence_records(attestation_hash) WHERE attestation_hash IS NOT NULL`);
  } },
  { id: "0013_aee_workers_queue", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS aee_workers (
  id TEXT PRIMARY KEY,
  team TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('registered','enabled','suspended','retired')),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS aee_worker_tasks (
  id TEXT PRIMARY KEY,
  task_type TEXT NOT NULL,
  team TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued','leased','completed','dead_letter')),
  task_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL CHECK (max_attempts > 0),
  worker_id TEXT REFERENCES aee_workers(id),
  assigned_at_ms INTEGER,
  lease_expires_at_ms INTEGER,
  fencing_token INTEGER,
  result_json TEXT,
  last_error TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  CHECK (
    (status = 'leased' AND worker_id IS NOT NULL AND lease_expires_at_ms IS NOT NULL AND fencing_token IS NOT NULL)
    OR (status != 'leased' AND worker_id IS NULL AND lease_expires_at_ms IS NULL AND fencing_token IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS aee_worker_tasks_queue_idx ON aee_worker_tasks(status, created_at_ms, id);
CREATE INDEX IF NOT EXISTS aee_worker_tasks_lease_idx ON aee_worker_tasks(status, lease_expires_at_ms);
CREATE TABLE IF NOT EXISTS aee_worker_runtime_sequence (
  id TEXT PRIMARY KEY CHECK (id = 'global'),
  fencing_token INTEGER NOT NULL CHECK (fencing_token >= 0)
);
INSERT OR IGNORE INTO aee_worker_runtime_sequence(id, fencing_token) VALUES ('global', 0);
`) },
  { id: "0020_aee_orchestration", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS aee_objectives (
  id TEXT PRIMARY KEY,
  correlation_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  kind TEXT NOT NULL,
  priority INTEGER NOT NULL CHECK (priority >= 0 AND priority <= 100),
  status TEXT NOT NULL CHECK (status IN ('planned','running','paused','blocked','completed','failed','canceled')),
  max_cycles INTEGER NOT NULL CHECK (max_cycles > 0),
  cycles_executed INTEGER NOT NULL DEFAULT 0 CHECK (cycles_executed >= 0),
  deadline_at_ms INTEGER,
  metadata_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE(actor_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS aee_objectives_status_idx ON aee_objectives(status, updated_at_ms DESC);
CREATE TABLE IF NOT EXISTS aee_objective_tasks (
  id TEXT PRIMARY KEY,
  objective_id TEXT NOT NULL REFERENCES aee_objectives(id) ON DELETE CASCADE,
  task_key TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','queued','running','completed','failed','blocked','canceled')),
  required_capabilities_json TEXT NOT NULL,
  risk TEXT NOT NULL CHECK (risk IN ('read_only','proposal','controlled_write')),
  priority INTEGER NOT NULL,
  depends_on_json TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  verification_json TEXT NOT NULL,
  preferred_worker_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  worker_id TEXT,
  result_json TEXT,
  result_hash TEXT,
  error TEXT,
  queue_task_id TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE(objective_id, task_key)
);
CREATE INDEX IF NOT EXISTS aee_objective_tasks_objective_idx ON aee_objective_tasks(objective_id, status, priority DESC, id);
CREATE TABLE IF NOT EXISTS aee_objective_events (
  id TEXT PRIMARY KEY,
  objective_id TEXT NOT NULL REFERENCES aee_objectives(id) ON DELETE CASCADE,
  task_id TEXT,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info','warn','error')),
  actor TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_objective_events_objective_idx ON aee_objective_events(objective_id, created_at_ms DESC, id DESC);
CREATE TABLE IF NOT EXISTS aee_objective_decisions (
  id TEXT PRIMARY KEY,
  objective_id TEXT NOT NULL REFERENCES aee_objectives(id) ON DELETE CASCADE,
  task_id TEXT,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_objective_decisions_objective_idx ON aee_objective_decisions(objective_id, created_at_ms DESC, id DESC);
`) },

  { id: "0021_login_attempts_rate_limit_idx", up: sqlite => sqlite.exec("CREATE INDEX IF NOT EXISTS login_attempts_email_ok_created_idx ON login_attempts(email, ok, created_at)") },
  { id: "0022_gpu_job_worker_binding", up: sqlite => {
    const cols = sqlite.prepare("PRAGMA table_info(gpu_jobs)").all() as Array<{ name: string }>;
    if (!cols.some(c => c.name === "worker_session_id")) sqlite.exec("ALTER TABLE gpu_jobs ADD COLUMN worker_session_id TEXT REFERENCES worker_sessions(id)");
    sqlite.exec("CREATE INDEX IF NOT EXISTS gpu_jobs_worker_status_idx ON gpu_jobs(worker_session_id, status, updated_at)");
  } },
  { id: "0023_gpu_job_worker_attempts", up: sqlite => {
    const cols = sqlite.prepare("PRAGMA table_info(gpu_jobs)").all() as Array<{ name: string }>;
    if (!cols.some(c => c.name === "worker_attempts")) sqlite.exec("ALTER TABLE gpu_jobs ADD COLUMN worker_attempts INTEGER NOT NULL DEFAULT 0 CHECK (worker_attempts >= 0)");
  } },
  { id: "0024_gpu_job_worker_claim_token", up: sqlite => {
    const cols = sqlite.prepare("PRAGMA table_info(gpu_jobs)").all() as Array<{ name: string }>;
    if (!cols.some(c => c.name === "worker_claim_token")) sqlite.exec("ALTER TABLE gpu_jobs ADD COLUMN worker_claim_token TEXT");
    sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS gpu_jobs_worker_claim_token_uniq ON gpu_jobs(worker_claim_token) WHERE worker_claim_token IS NOT NULL");
  } },
  { id: "0025_gpu_transfer_lifecycle_fencing", up: sqlite => {
    addColumn(sqlite, "gpu_transfer_sessions", "operation", "operation TEXT");
    addColumn(sqlite, "gpu_transfer_sessions", "operation_owner", "operation_owner TEXT");
    addColumn(sqlite, "gpu_transfer_sessions", "operation_expires_at", "operation_expires_at TEXT");
    sqlite.exec("CREATE INDEX IF NOT EXISTS gpu_transfer_sessions_operation_idx ON gpu_transfer_sessions(operation, operation_expires_at) WHERE operation IS NOT NULL");
  } },
  { id: "0026_core_licensing", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS core_plan_entitlements (
  plan_id TEXT PRIMARY KEY REFERENCES plans(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  max_devices INTEGER NOT NULL DEFAULT 1 CHECK (max_devices BETWEEN 1 AND 100),
  offline_grace_hours INTEGER NOT NULL DEFAULT 72 CHECK (offline_grace_hours BETWEEN 0 AND 720),
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS core_installations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('windows','linux','macos')),
  core_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER,
  UNIQUE(user_id, device_id)
);
CREATE INDEX IF NOT EXISTS core_installations_user_status_idx ON core_installations(user_id,status);
CREATE INDEX IF NOT EXISTS core_installations_subscription_idx ON core_installations(subscription_id,status);
`) },  { id: "0027_core_oauth", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS core_auth_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS core_auth_codes_expiry_idx ON core_auth_codes(expires_at);
CREATE INDEX IF NOT EXISTS core_auth_codes_user_idx ON core_auth_codes(user_id, created_at DESC);
`) },
  { id: "0028_crypto_payment_receipts", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS crypto_payment_receipts (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL UNIQUE REFERENCES invoices(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  network TEXT NOT NULL CHECK (network IN ('tron','ethereum','bsc')),
  asset TEXT NOT NULL CHECK (asset IN ('USDT','USDC')),
  tx_hash TEXT NOT NULL,
  token_contract TEXT NOT NULL,
  recipient TEXT NOT NULL,
  amount_raw TEXT NOT NULL,
  amount_usd_cents INTEGER NOT NULL CHECK (amount_usd_cents > 0),
  status TEXT NOT NULL CHECK (status IN ('pending','confirmed','rejected')),
  confirmations INTEGER NOT NULL DEFAULT 0 CHECK (confirmations >= 0),
  block_number INTEGER,
  verified_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(network, tx_hash)
);
CREATE INDEX IF NOT EXISTS crypto_payment_receipts_user_created_idx
  ON crypto_payment_receipts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS crypto_payment_receipts_status_idx
  ON crypto_payment_receipts(status, updated_at);
`) },

  { id: "0029_support_tickets", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL CHECK (length(subject) BETWEEN 5 AND 160),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','resolved')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS support_tickets_user_updated_idx ON support_tickets(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS support_tickets_status_updated_idx ON support_tickets(status, updated_at DESC);
CREATE TABLE IF NOT EXISTS support_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 2 AND 5000),
  is_internal INTEGER NOT NULL DEFAULT 0 CHECK (is_internal IN (0,1)),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS support_messages_ticket_created_idx ON support_messages(ticket_id, created_at ASC);
`) },
  { id: "0030_signed_admin_credit_adjustments", up: sqlite => sqlite.exec(`
DROP TRIGGER IF EXISTS trg_credit_ledger_insert_guard;
CREATE TRIGGER trg_credit_ledger_insert_guard
BEFORE INSERT ON credit_ledger
WHEN (NEW.amount < 0 AND NEW.type <> 'adjust_admin')
  OR NEW.amount != CAST(NEW.amount AS INTEGER)
  OR NEW.type NOT IN ('grant_subscription','grant_purchase','reserve','consume','release','refund','adjust_admin')
  OR NEW.source NOT IN ('subscription','purchase','admin','system')
  OR (NEW.balance_after IS NOT NULL AND (NEW.balance_after < 0 OR NEW.balance_after != CAST(NEW.balance_after AS INTEGER)))
BEGIN SELECT RAISE(ABORT, 'credit_ledger_integrity_violation'); END;
`) },
  { id: "0031_chat_submission_idempotency", up: sqlite => {
    addColumn(sqlite, "gpu_jobs", "idempotency_key", "idempotency_key TEXT");
    addColumn(sqlite, "gpu_jobs", "request_hash", "request_hash TEXT");
    sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS gpu_jobs_user_idempotency_unique ON gpu_jobs(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL");
  } },
  { id: "0032_chat_conversation_idempotency", up: sqlite => {
    addColumn(sqlite, "conversations", "idempotency_key", "idempotency_key TEXT");
    addColumn(sqlite, "conversations", "request_hash", "request_hash TEXT");
    sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS conversations_user_idempotency_unique ON conversations(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL");
  } },
  { id: "0033_admin_incidents", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS admin_incidents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 5 AND 200),
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high','critical')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','resolved')),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 10000),
  source TEXT NOT NULL DEFAULT 'admin',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS admin_incidents_status_updated_idx ON admin_incidents(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS admin_incidents_created_idx ON admin_incidents(created_at DESC);
`) },
  { id: "0036_admin_settings", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS admin_settings (
  id TEXT PRIMARY KEY,
  maintenance_enabled INTEGER NOT NULL DEFAULT 0 CHECK (maintenance_enabled IN (0,1)),
  maintenance_message TEXT NOT NULL DEFAULT 'El servicio está temporalmente en mantenimiento. Inténtalo de nuevo más tarde.',
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO admin_settings(id, updated_at) VALUES ('global', strftime('%s','now') * 1000);
`) },
  { id: "0035_user_notifications", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS user_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  href TEXT,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS user_notifications_user_created_idx
  ON user_notifications(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS user_notifications_unread_idx
  ON user_notifications(user_id,read_at);
`) },
  { id: "0034_admin_ip_blocks", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS admin_ip_blocks (
  id TEXT PRIMARY KEY,
  ip TEXT NOT NULL UNIQUE,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_ip_blocks_created_idx ON admin_ip_blocks(created_at DESC);
`) },
  { id: "0037_admin_model_overrides", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS admin_model_overrides (
  model_id TEXT PRIMARY KEY
    CHECK (length(model_id) BETWEEN 1 AND 180 AND model_id <> 'auto-model'),
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  reason TEXT CHECK (reason IS NULL OR length(reason) <= 500),
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
);
`) },
  { id: "0038_aee_worker_available_at", up: sqlite => sqlite.exec(`
ALTER TABLE aee_worker_tasks ADD COLUMN available_at_ms INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS aee_worker_tasks_available_idx
  ON aee_worker_tasks(status, available_at_ms, created_at_ms, id);
`) },
  { id: "0039_aee_worker_task_events", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS aee_worker_task_events (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_user_id TEXT,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  meta_json TEXT,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_worker_task_events_task_idx
  ON aee_worker_task_events(task_id, created_at_ms);
`) },
  { id: "0040_commercial_catalog_offers", up: sqlite => {
    addColumn(sqlite, "plans", "description", "description TEXT");
    addColumn(sqlite, "plans", "contractable", "contractable INTEGER NOT NULL DEFAULT 0");
    addColumn(sqlite, "plans", "sort_order", "sort_order INTEGER NOT NULL DEFAULT 0");
    addColumn(sqlite, "plans", "product_key", "product_key TEXT");
    addColumn(sqlite, "plans", "features_json", "features_json TEXT");
    sqlite.exec("UPDATE plans SET product_key = lower(name) WHERE product_key IS NULL");
    // Sellability stays fail-closed: unpublished, credit-less or annual plans are never contractable.
    sqlite.exec(`UPDATE plans SET contractable = CASE
      WHEN active = 1 AND included_credits > 0 AND lower(interval) <> 'year' THEN 1 ELSE 0 END
      WHERE contractable = 0`);
    sqlite.exec(`CREATE TABLE IF NOT EXISTS plan_offers (
      id TEXT PRIMARY KEY,
      plan_id TEXT NOT NULL REFERENCES plans(id),
      label TEXT NOT NULL,
      promo_price_cents INTEGER NOT NULL CHECK (promo_price_cents > 0),
      original_price_cents INTEGER NOT NULL CHECK (original_price_cents > 0),
      discount_type TEXT NOT NULL DEFAULT 'fixed' CHECK (discount_type IN ('percent','fixed')),
      discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
      starts_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
      code TEXT,
      max_redemptions INTEGER CHECK (max_redemptions IS NULL OR max_redemptions > 0),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
    sqlite.exec("CREATE INDEX IF NOT EXISTS plan_offers_plan_active_idx ON plan_offers(plan_id, active, starts_at, ends_at)");
  } },
  { id: "0041_core_capability_grants", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS core_capability_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  installation_id TEXT NOT NULL REFERENCES core_installations(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  tool_id TEXT NOT NULL,
  action TEXT NOT NULL,
  resource TEXT NOT NULL,
  risk_level TEXT NOT NULL DEFAULT 'read_only' CHECK (risk_level IN ('read_only','proposal','controlled_write')),
  approval_required INTEGER NOT NULL DEFAULT 0 CHECK (approval_required IN (0,1)),
  limits_json TEXT NOT NULL DEFAULT '{}',
  expires_at INTEGER,
  revoked_at INTEGER,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS core_capability_grants_installation_idx
  ON core_capability_grants(installation_id, revoked_at, expires_at);
CREATE INDEX IF NOT EXISTS core_capability_grants_user_idx
  ON core_capability_grants(user_id, revoked_at, expires_at);
CREATE INDEX IF NOT EXISTS core_capability_grants_agent_skill_tool_idx
  ON core_capability_grants(agent_id, skill_id, tool_id, action);
CREATE TABLE IF NOT EXISTS core_capability_events (
  id TEXT PRIMARY KEY,
  grant_id TEXT REFERENCES core_capability_grants(id) ON DELETE SET NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  installation_id TEXT REFERENCES core_installations(id) ON DELETE SET NULL,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('granted','revoked','expired','consumed')),
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS core_capability_events_installation_idx
  ON core_capability_events(installation_id, created_at DESC);
`) },
  { id: "0042_core_plan_capability_entitlements", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS core_plan_capability_rules (
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('agent','tool','skill')),
  subject_id TEXT NOT NULL,
  access_level TEXT NOT NULL CHECK (access_level IN ('none','read','execute','controlled')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(plan_id, subject_type, subject_id)
);
CREATE INDEX IF NOT EXISTS core_plan_capability_rules_subject_idx
  ON core_plan_capability_rules(subject_type, subject_id, enabled);
CREATE TABLE IF NOT EXISTS core_plan_limits (
  plan_id TEXT PRIMARY KEY REFERENCES plans(id) ON DELETE CASCADE,
  limits_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS core_user_capability_overrides (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('agent','tool','skill')),
  subject_id TEXT NOT NULL,
  access_level TEXT NOT NULL CHECK (access_level IN ('none','read','execute','controlled')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  expires_at INTEGER,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, subject_type, subject_id)
);
CREATE INDEX IF NOT EXISTS core_user_capability_overrides_expiry_idx
  ON core_user_capability_overrides(user_id, expires_at);
CREATE TABLE IF NOT EXISTS core_user_limit_overrides (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  limits_json TEXT NOT NULL,
  expires_at INTEGER,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_at INTEGER NOT NULL
);
  `) },
{ id: "0043_free_plan_default_assignment", up: sqlite => sqlite.exec(`
INSERT OR IGNORE INTO plans (
  id,name,description,price_cents,currency,interval,included_credits,
  active,contractable,sort_order,product_key,features_json,created_at
) VALUES (
  '00000000-0000-4000-8000-000000000011',
  'Free',
  'Plan gratuito de cuenta. No incluye acceso a Cyber-Core.',
  0,'USD','month',0,1,0,0,'free','{"cyberCore":false}',strftime('%s','now')*1000
);
INSERT INTO core_plan_entitlements(plan_id,enabled,max_devices,offline_grace_hours,updated_at)
VALUES ('00000000-0000-4000-8000-000000000011', 0, 1, 0, strftime('%s','now')*1000)
ON CONFLICT(plan_id) DO UPDATE SET enabled=0, max_devices=1, offline_grace_hours=0, updated_at=excluded.updated_at;
DELETE FROM core_plan_capability_rules WHERE plan_id='00000000-0000-4000-8000-000000000011';
UPDATE subscriptions
SET status='expired'
WHERE status IN ('active','past_due')
  AND current_period_end<=strftime('%s','now')*1000
  AND plan_id<>'00000000-0000-4000-8000-000000000011';
INSERT OR IGNORE INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at)
SELECT
  'free:' || u.id,
  u.id,
  '00000000-0000-4000-8000-000000000011',
  'active',
  4102444800000,
  strftime('%s','now')*1000
FROM users u
WHERE NOT EXISTS (
  SELECT 1
  FROM subscriptions s
  JOIN plans p ON p.id=s.plan_id
  WHERE s.user_id=u.id
    AND s.status IN ('active','past_due')
    AND s.current_period_end>strftime('%s','now')*1000
    AND p.id<>'00000000-0000-4000-8000-000000000011'
);
`) },
  { id: "0045_core_usage_reservations", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS core_usage_reservations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  installation_id TEXT NOT NULL,
  period_key TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  request_units INTEGER NOT NULL DEFAULT 1 CHECK (request_units >= 0),
  execution_units INTEGER NOT NULL DEFAULT 1 CHECK (execution_units >= 0),
  status TEXT NOT NULL CHECK (status IN ('reserved','completed','failed','canceled')),
  idempotency_key TEXT NOT NULL,
  outcome TEXT,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  UNIQUE(user_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS core_usage_period_idx
  ON core_usage_reservations(user_id,period_key,status);
CREATE INDEX IF NOT EXISTS core_usage_active_idx
  ON core_usage_reservations(user_id,installation_id,status,created_at);
`) },
  { id: "0044_core_catalog_registry", up: sqlite => {
    sqlite.exec(`
CREATE TABLE IF NOT EXISTS core_catalog_subjects (
  subject_type TEXT NOT NULL CHECK (subject_type IN ('agent','skill','tool')),
  subject_id TEXT NOT NULL,
  name TEXT NOT NULL,
  parent_agent_id TEXT,
  domain TEXT,
  risk_level TEXT,
  allowed_tools_json TEXT NOT NULL DEFAULT '[]',
  review_required INTEGER NOT NULL DEFAULT 0 CHECK (review_required IN (0,1)),
  source_version TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(subject_type,subject_id)
);
CREATE INDEX IF NOT EXISTS core_catalog_subjects_parent_idx ON core_catalog_subjects(parent_agent_id,subject_type);
`);
    const insert = sqlite.prepare(`INSERT OR REPLACE INTO core_catalog_subjects
      (subject_type,subject_id,name,parent_agent_id,domain,risk_level,allowed_tools_json,review_required,source_version,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`);
    const rows = [["agent","agent.asset_discovery_agent","Asset Discovery Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.network_security_agent","Network Security Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.vulnerability_assessment_agent","Vulnerability Assessment Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.web_application_security_agent","Web Application Security Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"http_security_tester\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.api_security_agent","API Security Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"http_security_tester\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.cloud_security_agent","Cloud Security Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cloud_manager\",\"cve_lookup\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.soc_analyst_agent","SOC Analyst Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"incident_manager\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.threat_intelligence_agent","Threat Intelligence Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"ioc_analyzer\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.threat_hunting_agent","Threat Hunting Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"process_manager\",\"reasoning_engine\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.incident_response_agent","Incident Response Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"incident_manager\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"reasoning_engine\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.malware_analysis_agent","Malware Analysis Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"ioc_analyzer\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\",\"yara_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.digital_forensics_agent","Digital Forensics Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.red_team_agent","Red Team Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"sandbox_executor\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.blue_team_agent","Blue Team Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.penetration_testing_agent","Penetration Testing Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"sandbox_executor\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.identity_security_agent","Identity Security Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.endpoint_security_agent","Endpoint Security Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"process_manager\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.container_security_agent","Container Security Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"docker_manager\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.devsecops_agent","DevSecOps Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"dependency_analyzer\",\"evidence_store\",\"log_analyzer\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.mcp_security_agent","MCP Security Agent",null,"cybersecurity",null,"[\"asset_discovery\",\"audit_logger\",\"cve_lookup\",\"evidence_store\",\"log_analyzer\",\"permission_manager\",\"policy_engine\",\"port_scanner\",\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.software_architect_agent","Software Architect Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"git_manager\",\"reasoning_engine\",\"shell_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.backend_engineering_agent","Backend Engineering Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"git_manager\",\"log_analyzer\",\"profiler\",\"shell_executor\",\"sql_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.frontend_engineering_agent","Frontend Engineering Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"git_manager\",\"profiler\",\"shell_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.full_stack_agent","Full Stack Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"debugger\",\"git_manager\",\"shell_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.python_engineering_agent","Python Engineering Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"dependency_analyzer\",\"git_manager\",\"profiler\",\"shell_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.javascript_and_typescript_agent","JavaScript and TypeScript Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"evidence_store\",\"git_manager\",\"reasoning_engine\",\"shell_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.database_engineering_agent","Database Engineering Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"evidence_store\",\"git_manager\",\"shell_executor\",\"sql_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.api_engineering_agent","API Engineering Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"evidence_store\",\"git_manager\",\"knowledge_graph\",\"reasoning_engine\",\"shell_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.software_testing_agent","Software Testing Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"git_manager\",\"shell_executor\",\"static_analyzer\",\"test_generator\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.debugging_agent","Debugging Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"debugger\",\"git_manager\",\"shell_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.code_review_agent","Code Review Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"git_manager\",\"log_analyzer\",\"shell_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.refactoring_agent","Refactoring Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"evidence_store\",\"git_manager\",\"shell_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.performance_engineering_agent","Performance Engineering Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"git_manager\",\"profiler\",\"shell_executor\",\"static_analyzer\",\"test_generator\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.software_reliability_agent","Software Reliability Agent",null,"software_engineering",null,"[\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"evidence_store\",\"git_manager\",\"planner_engine\",\"reasoning_engine\",\"shell_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.documentation_engineering_agent","Documentation Engineering Agent",null,"software_engineering",null,"[\"audit_logger\",\"code_analyzer\",\"code_reader\",\"code_search\",\"code_writer\",\"git_manager\",\"reasoning_engine\",\"shell_executor\",\"static_analyzer\",\"test_runner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.web_research_agent","Web Research Agent",null,"web",null,"[\"audit_logger\",\"evidence_store\",\"file_manager\",\"html_parser\",\"http_client\",\"log_analyzer\",\"reasoning_engine\",\"test_generator\",\"url_analyzer\",\"web_scraper\",\"web_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.web_automation_agent","Web Automation Agent",null,"web",null,"[\"audit_logger\",\"file_manager\",\"html_parser\",\"http_client\",\"log_analyzer\",\"task_scheduler\",\"url_analyzer\",\"web_scraper\",\"web_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.web_scraping_agent","Web Scraping Agent",null,"web",null,"[\"audit_logger\",\"evidence_store\",\"file_manager\",\"html_parser\",\"http_client\",\"log_analyzer\",\"reasoning_engine\",\"url_analyzer\",\"web_browser\",\"web_scraper\",\"web_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.seo_agent","SEO Agent",null,"web",null,"[\"audit_logger\",\"evidence_store\",\"file_manager\",\"html_parser\",\"http_client\",\"log_analyzer\",\"profiler\",\"reasoning_engine\",\"url_analyzer\",\"web_scraper\",\"web_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.ui_ux_agent","UI/UX Agent",null,"web",null,"[\"audit_logger\",\"code_analyzer\",\"file_manager\",\"html_parser\",\"http_client\",\"log_analyzer\",\"reasoning_engine\",\"url_analyzer\",\"web_scraper\",\"web_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.web_performance_agent","Web Performance Agent",null,"web",null,"[\"audit_logger\",\"file_manager\",\"html_parser\",\"http_client\",\"log_analyzer\",\"profiler\",\"url_analyzer\",\"web_scraper\",\"web_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.e_commerce_agent","E-commerce Agent",null,"web",null,"[\"asset_discovery\",\"audit_logger\",\"code_analyzer\",\"file_manager\",\"html_parser\",\"http_client\",\"log_analyzer\",\"reasoning_engine\",\"url_analyzer\",\"web_scraper\",\"web_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.web_infrastructure_agent","Web Infrastructure Agent",null,"web",null,"[\"audit_logger\",\"code_analyzer\",\"debugger\",\"dns_lookup\",\"evidence_store\",\"file_manager\",\"html_parser\",\"http_client\",\"log_analyzer\",\"reasoning_engine\",\"url_analyzer\",\"web_scraper\",\"web_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.content_intelligence_agent","Content Intelligence Agent",null,"web",null,"[\"audit_logger\",\"file_manager\",\"html_parser\",\"http_client\",\"knowledge_graph\",\"log_analyzer\",\"reasoning_engine\",\"url_analyzer\",\"vector_search\",\"web_scraper\",\"web_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.web_accessibility_agent","Web Accessibility Agent",null,"web",null,"[\"audit_logger\",\"code_analyzer\",\"evidence_store\",\"file_manager\",\"html_parser\",\"http_client\",\"log_analyzer\",\"reasoning_engine\",\"url_analyzer\",\"web_scraper\",\"web_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.devops_agent","DevOps Agent",null,"infrastructure",null,"[\"code_writer\",\"dependency_analyzer\",\"deployment_manager\",\"docker_manager\",\"file_manager\",\"kubernetes_manager\",\"log_collector\",\"monitoring_client\",\"process_manager\",\"shell_executor\",\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.cloud_infrastructure_agent","Cloud Infrastructure Agent",null,"infrastructure",null,"[\"cloud_manager\",\"deployment_manager\",\"docker_manager\",\"file_manager\",\"kubernetes_manager\",\"log_collector\",\"monitoring_client\",\"process_manager\",\"shell_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.kubernetes_agent","Kubernetes Agent",null,"infrastructure",null,"[\"deployment_manager\",\"docker_manager\",\"file_manager\",\"kubernetes_manager\",\"log_collector\",\"monitoring_client\",\"process_manager\",\"shell_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.linux_systems_agent","Linux Systems Agent",null,"infrastructure",null,"[\"debugger\",\"deployment_manager\",\"docker_manager\",\"file_manager\",\"kubernetes_manager\",\"log_collector\",\"monitoring_client\",\"process_manager\",\"profiler\",\"shell_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.windows_systems_agent","Windows Systems Agent",null,"infrastructure",null,"[\"audit_logger\",\"debugger\",\"deployment_manager\",\"docker_manager\",\"file_manager\",\"kubernetes_manager\",\"log_collector\",\"monitoring_client\",\"process_manager\",\"reasoning_engine\",\"shell_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.ci_cd_agent","CI/CD Agent",null,"infrastructure",null,"[\"dependency_analyzer\",\"deployment_manager\",\"docker_manager\",\"evidence_store\",\"file_manager\",\"kubernetes_manager\",\"log_collector\",\"monitoring_client\",\"process_manager\",\"shell_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.observability_agent","Observability Agent",null,"infrastructure",null,"[\"deployment_manager\",\"docker_manager\",\"file_manager\",\"kubernetes_manager\",\"log_analyzer\",\"log_collector\",\"monitoring_client\",\"process_manager\",\"shell_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.database_operations_agent","Database Operations Agent",null,"infrastructure",null,"[\"deployment_manager\",\"docker_manager\",\"file_manager\",\"kubernetes_manager\",\"log_collector\",\"monitoring_client\",\"process_manager\",\"shell_executor\",\"sql_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.network_infrastructure_agent","Network Infrastructure Agent",null,"infrastructure",null,"[\"audit_logger\",\"cloud_manager\",\"debugger\",\"deployment_manager\",\"docker_manager\",\"file_manager\",\"kubernetes_manager\",\"log_collector\",\"monitoring_client\",\"process_manager\",\"reasoning_engine\",\"shell_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.disaster_recovery_agent","Disaster Recovery Agent",null,"infrastructure",null,"[\"deployment_manager\",\"docker_manager\",\"file_manager\",\"kubernetes_manager\",\"log_collector\",\"monitoring_client\",\"process_manager\",\"reasoning_engine\",\"shell_executor\",\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.ai_architect_agent","AI Architect Agent",null,"ai_agents",null,"[\"agent_orchestrator\",\"cloud_manager\",\"llm_inference\",\"memory_manager\",\"model_evaluator\",\"model_registry\",\"planner_engine\",\"reasoning_engine\",\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.llm_engineering_agent","LLM Engineering Agent",null,"ai_agents",null,"[\"agent_orchestrator\",\"llm_inference\",\"memory_manager\",\"model_evaluator\",\"model_registry\",\"planner_engine\",\"reasoning_engine\",\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.multi_agent_orchestration_agent","Multi-Agent Orchestration Agent",null,"ai_agents",null,"[\"agent_orchestrator\",\"llm_inference\",\"memory_manager\",\"model_evaluator\",\"model_registry\",\"planner_engine\",\"reasoning_engine\",\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.ai_security_agent","AI Security Agent",null,"ai_agents",null,"[\"agent_orchestrator\",\"code_analyzer\",\"evidence_store\",\"http_security_tester\",\"llm_inference\",\"memory_manager\",\"model_evaluator\",\"model_registry\",\"permission_manager\",\"planner_engine\",\"reasoning_engine\",\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.rag_engineering_agent","RAG Engineering Agent",null,"ai_agents",null,"[\"agent_orchestrator\",\"data_transformer\",\"document_parser\",\"embedding_generator\",\"llm_inference\",\"memory_manager\",\"model_evaluator\",\"model_registry\",\"planner_engine\",\"reasoning_engine\",\"task_scheduler\",\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.machine_learning_agent","Machine Learning Agent",null,"ai_agents",null,"[\"agent_orchestrator\",\"data_transformer\",\"deployment_manager\",\"llm_inference\",\"memory_manager\",\"model_evaluator\",\"model_registry\",\"planner_engine\",\"reasoning_engine\",\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.model_fine_tuning_agent","Model Fine-Tuning Agent",null,"ai_agents",null,"[\"agent_orchestrator\",\"data_transformer\",\"debugger\",\"llm_inference\",\"memory_manager\",\"model_evaluator\",\"model_registry\",\"planner_engine\",\"reasoning_engine\",\"task_scheduler\",\"test_generator\",\"training_config_validator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.ai_evaluation_agent","AI Evaluation Agent",null,"ai_agents",null,"[\"agent_orchestrator\",\"llm_inference\",\"memory_manager\",\"model_evaluator\",\"model_registry\",\"planner_engine\",\"profiler\",\"reasoning_engine\",\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.ai_memory_agent","AI Memory Agent",null,"ai_agents",null,"[\"agent_orchestrator\",\"evidence_store\",\"llm_inference\",\"memory_manager\",\"model_evaluator\",\"model_registry\",\"planner_engine\",\"reasoning_engine\",\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.ai_inference_agent","AI Inference Agent",null,"ai_agents",null,"[\"agent_orchestrator\",\"llm_inference\",\"memory_manager\",\"model_evaluator\",\"model_registry\",\"monitoring_client\",\"planner_engine\",\"reasoning_engine\",\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.logical_reasoning_agent","Logical Reasoning Agent",null,"reasoning",null,"[\"agent_orchestrator\",\"audit_logger\",\"data_validator\",\"evidence_store\",\"knowledge_graph\",\"log_analyzer\",\"memory_manager\",\"planner_engine\",\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.critical_thinking_agent","Critical Thinking Agent",null,"reasoning",null,"[\"agent_orchestrator\",\"audit_logger\",\"data_validator\",\"evidence_store\",\"knowledge_graph\",\"memory_manager\",\"planner_engine\",\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.strategic_planning_agent","Strategic Planning Agent",null,"reasoning",null,"[\"agent_orchestrator\",\"audit_logger\",\"data_validator\",\"evidence_store\",\"knowledge_graph\",\"memory_manager\",\"planner_engine\",\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.decision_intelligence_agent","Decision Intelligence Agent",null,"reasoning",null,"[\"agent_orchestrator\",\"audit_logger\",\"data_validator\",\"evidence_store\",\"knowledge_graph\",\"memory_manager\",\"planner_engine\",\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.mathematical_reasoning_agent","Mathematical Reasoning Agent",null,"reasoning",null,"[\"agent_orchestrator\",\"audit_logger\",\"data_validator\",\"evidence_store\",\"knowledge_graph\",\"memory_manager\",\"planner_engine\",\"reasoning_engine\",\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.research_intelligence_agent","Research Intelligence Agent",null,"reasoning",null,"[\"agent_orchestrator\",\"audit_logger\",\"data_validator\",\"evidence_store\",\"knowledge_graph\",\"memory_manager\",\"planner_engine\",\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.problem_solving_agent","Problem Solving Agent",null,"reasoning",null,"[\"agent_orchestrator\",\"audit_logger\",\"data_validator\",\"evidence_store\",\"knowledge_graph\",\"memory_manager\",\"planner_engine\",\"reasoning_engine\",\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.knowledge_graph_agent","Knowledge Graph Agent",null,"reasoning",null,"[\"agent_orchestrator\",\"audit_logger\",\"data_validator\",\"evidence_store\",\"knowledge_graph\",\"memory_manager\",\"planner_engine\",\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.predictive_intelligence_agent","Predictive Intelligence Agent",null,"reasoning",null,"[\"agent_orchestrator\",\"analytics_engine\",\"audit_logger\",\"data_validator\",\"evidence_store\",\"knowledge_graph\",\"memory_manager\",\"model_evaluator\",\"planner_engine\",\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.autonomous_planning_agent","Autonomous Planning Agent",null,"reasoning",null,"[\"agent_orchestrator\",\"audit_logger\",\"data_validator\",\"dependency_analyzer\",\"evidence_store\",\"knowledge_graph\",\"memory_manager\",\"monitoring_client\",\"planner_engine\",\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.data_engineering_agent","Data Engineering Agent",null,"data_automation",null,"[\"data_transformer\",\"data_validator\",\"database_manager\",\"dependency_analyzer\",\"embedding_generator\",\"evidence_store\",\"knowledge_graph\",\"sql_executor\",\"task_scheduler\",\"vector_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.data_science_agent","Data Science Agent",null,"data_automation",null,"[\"analytics_engine\",\"data_transformer\",\"data_validator\",\"database_manager\",\"embedding_generator\",\"knowledge_graph\",\"reasoning_engine\",\"sql_executor\",\"task_scheduler\",\"vector_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.business_intelligence_agent","Business Intelligence Agent",null,"data_automation",null,"[\"data_transformer\",\"data_validator\",\"database_manager\",\"embedding_generator\",\"knowledge_graph\",\"monitoring_client\",\"profiler\",\"sql_executor\",\"task_scheduler\",\"vector_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.workflow_automation_agent","Workflow Automation Agent",null,"data_automation",null,"[\"data_transformer\",\"data_validator\",\"database_manager\",\"embedding_generator\",\"knowledge_graph\",\"monitoring_client\",\"sql_executor\",\"task_scheduler\",\"vector_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["agent","agent.digital_operations_agent","Digital Operations Agent",null,"data_automation",null,"[\"data_transformer\",\"data_validator\",\"database_manager\",\"embedding_generator\",\"git_manager\",\"knowledge_graph\",\"sql_executor\",\"task_scheduler\",\"vector_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.asset_discovery.network_asset_discovery","Network Asset Discovery","agent.asset_discovery_agent","cybersecurity",null,"[\"asset_discovery\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.asset_discovery.domain_enumeration","Domain Enumeration","agent.asset_discovery_agent","cybersecurity",null,"[\"asset_discovery\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.asset_discovery.subdomain_discovery","Subdomain Discovery","agent.asset_discovery_agent","cybersecurity",null,"[\"asset_discovery\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.asset_discovery.ip_address_intelligence","IP Address Intelligence","agent.asset_discovery_agent","cybersecurity",null,"[\"asset_discovery\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.asset_discovery.attack_surface_mapping","Attack Surface Mapping","agent.asset_discovery_agent","cybersecurity",null,"[\"asset_discovery\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.network_security.network_topology_analysis","Network Topology Analysis","agent.network_security_agent","cybersecurity",null,"[\"port_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.network_security.port_scanning","Port Scanning","agent.network_security_agent","cybersecurity",null,"[\"port_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.network_security.service_fingerprinting","Service Fingerprinting","agent.network_security_agent","cybersecurity",null,"[\"port_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.network_security.network_segmentation_audit","Network Segmentation Audit","agent.network_security_agent","cybersecurity",null,"[\"port_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.network_security.network_exposure_detection","Network Exposure Detection","agent.network_security_agent","cybersecurity",null,"[\"port_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.vulnerability_assessment.cve_identification","CVE Identification","agent.vulnerability_assessment_agent","cybersecurity",null,"[\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.vulnerability_assessment.cvss_risk_assessment","CVSS Risk Assessment","agent.vulnerability_assessment_agent","cybersecurity",null,"[\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.vulnerability_assessment.vulnerability_correlation","Vulnerability Correlation","agent.vulnerability_assessment_agent","cybersecurity",null,"[\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.vulnerability_assessment.patch_prioritization","Patch Prioritization","agent.vulnerability_assessment_agent","cybersecurity",null,"[\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.vulnerability_assessment.remediation_validation","Remediation Validation","agent.vulnerability_assessment_agent","cybersecurity",null,"[\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_application_security.owasp_top_10_assessment","OWASP Top 10 Assessment","agent.web_application_security_agent","cybersecurity",null,"[\"http_security_tester\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_application_security.injection_detection","Injection Detection","agent.web_application_security_agent","cybersecurity",null,"[\"http_security_tester\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_application_security.authentication_testing","Authentication Testing","agent.web_application_security_agent","cybersecurity",null,"[\"http_security_tester\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_application_security.session_security_analysis","Session Security Analysis","agent.web_application_security_agent","cybersecurity",null,"[\"http_security_tester\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_application_security.web_security_configuration_audit","Web Security Configuration Audit","agent.web_application_security_agent","cybersecurity",null,"[\"http_security_tester\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.api_security.api_endpoint_discovery","API Endpoint Discovery","agent.api_security_agent","cybersecurity",null,"[\"http_security_tester\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.api_security.broken_access_control_detection","Broken Access Control Detection","agent.api_security_agent","cybersecurity",null,"[\"http_security_tester\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.api_security.api_authentication_testing","API Authentication Testing","agent.api_security_agent","cybersecurity",null,"[\"http_security_tester\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.api_security.rate_limiting_assessment","Rate Limiting Assessment","agent.api_security_agent","cybersecurity",null,"[\"http_security_tester\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.api_security.api_schema_security_validation","API Schema Security Validation","agent.api_security_agent","cybersecurity",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.cloud_security.cloud_misconfiguration_detection","Cloud Misconfiguration Detection","agent.cloud_security_agent","cybersecurity",null,"[\"cloud_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.cloud_security.iam_policy_analysis","IAM Policy Analysis","agent.cloud_security_agent","cybersecurity",null,"[\"policy_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.cloud_security.storage_exposure_detection","Storage Exposure Detection","agent.cloud_security_agent","cybersecurity",null,"[\"cloud_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.cloud_security.cloud_network_security","Cloud Network Security","agent.cloud_security_agent","cybersecurity",null,"[\"port_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.cloud_security.cloud_compliance_assessment","Cloud Compliance Assessment","agent.cloud_security_agent","cybersecurity",null,"[\"cloud_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.soc_analyst.security_alert_triage","Security Alert Triage","agent.soc_analyst_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.soc_analyst.event_correlation","Event Correlation","agent.soc_analyst_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.soc_analyst.incident_prioritization","Incident Prioritization","agent.soc_analyst_agent","cybersecurity",null,"[\"incident_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.soc_analyst.security_event_investigation","Security Event Investigation","agent.soc_analyst_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.soc_analyst.alert_false_positive_reduction","Alert False-Positive Reduction","agent.soc_analyst_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.threat_intelligence.ioc_extraction","IOC Extraction","agent.threat_intelligence_agent","cybersecurity",null,"[\"ioc_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.threat_intelligence.threat_actor_profiling","Threat Actor Profiling","agent.threat_intelligence_agent","cybersecurity",null,"[\"ioc_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.threat_intelligence.campaign_analysis","Campaign Analysis","agent.threat_intelligence_agent","cybersecurity",null,"[\"ioc_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.threat_intelligence.ttp_mapping","TTP Mapping","agent.threat_intelligence_agent","cybersecurity",null,"[\"ioc_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.threat_intelligence.threat_intelligence_enrichment","Threat Intelligence Enrichment","agent.threat_intelligence_agent","cybersecurity",null,"[\"ioc_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.threat_hunting.hypothesis_driven_hunting","Hypothesis-Driven Hunting","agent.threat_hunting_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.threat_hunting.behavioral_anomaly_detection","Behavioral Anomaly Detection","agent.threat_hunting_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.threat_hunting.lateral_movement_detection","Lateral Movement Detection","agent.threat_hunting_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.threat_hunting.persistence_hunting","Persistence Hunting","agent.threat_hunting_agent","cybersecurity",null,"[\"process_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.threat_hunting.threat_pattern_correlation","Threat Pattern Correlation","agent.threat_hunting_agent","cybersecurity",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.incident_response.incident_classification","Incident Classification","agent.incident_response_agent","cybersecurity",null,"[\"incident_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.incident_response.containment_planning","Containment Planning","agent.incident_response_agent","cybersecurity",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.incident_response.evidence_preservation","Evidence Preservation","agent.incident_response_agent","cybersecurity",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.incident_response.incident_timeline_reconstruction","Incident Timeline Reconstruction","agent.incident_response_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.incident_response.recovery_coordination","Recovery Coordination","agent.incident_response_agent","cybersecurity",null,"[\"incident_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.malware_analysis.static_malware_analysis","Static Malware Analysis","agent.malware_analysis_agent","cybersecurity",null,"[\"yara_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.malware_analysis.dynamic_malware_analysis","Dynamic Malware Analysis","agent.malware_analysis_agent","cybersecurity",null,"[\"yara_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.malware_analysis.behavioral_analysis","Behavioral Analysis","agent.malware_analysis_agent","cybersecurity",null,"[\"yara_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.malware_analysis.malware_family_classification","Malware Family Classification","agent.malware_analysis_agent","cybersecurity",null,"[\"yara_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.malware_analysis.indicator_extraction","Indicator Extraction","agent.malware_analysis_agent","cybersecurity",null,"[\"ioc_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.digital_forensics.disk_forensics","Disk Forensics","agent.digital_forensics_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.digital_forensics.memory_forensics","Memory Forensics","agent.digital_forensics_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.digital_forensics.log_forensics","Log Forensics","agent.digital_forensics_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.digital_forensics.file_metadata_analysis","File Metadata Analysis","agent.digital_forensics_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.digital_forensics.evidence_chain_of_custody","Evidence Chain of Custody","agent.digital_forensics_agent","cybersecurity",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.red_team.authorized_attack_simulation","Authorized Attack Simulation","agent.red_team_agent","cybersecurity",null,"[\"sandbox_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.red_team.attack_path_analysis","Attack Path Analysis","agent.red_team_agent","cybersecurity",null,"[\"sandbox_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.red_team.adversary_emulation","Adversary Emulation","agent.red_team_agent","cybersecurity",null,"[\"sandbox_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.red_team.security_control_validation","Security Control Validation","agent.red_team_agent","cybersecurity",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.red_team.red_team_reporting","Red Team Reporting","agent.red_team_agent","cybersecurity",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.blue_team.defensive_control_assessment","Defensive Control Assessment","agent.blue_team_agent","cybersecurity",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.blue_team.detection_engineering","Detection Engineering","agent.blue_team_agent","cybersecurity",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.blue_team.defensive_architecture_review","Defensive Architecture Review","agent.blue_team_agent","cybersecurity",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.blue_team.security_monitoring_optimization","Security Monitoring Optimization","agent.blue_team_agent","cybersecurity",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.blue_team.defensive_validation","Defensive Validation","agent.blue_team_agent","cybersecurity",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.penetration_testing.scope_validation","Scope Validation","agent.penetration_testing_agent","cybersecurity",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.penetration_testing.security_test_planning","Security Test Planning","agent.penetration_testing_agent","cybersecurity",null,"[\"sandbox_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.penetration_testing.controlled_exploit_validation","Controlled Exploit Validation","agent.penetration_testing_agent","cybersecurity",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.penetration_testing.proof_of_concept_development","Proof-of-Concept Development","agent.penetration_testing_agent","cybersecurity",null,"[\"sandbox_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.penetration_testing.penetration_test_reporting","Penetration Test Reporting","agent.penetration_testing_agent","cybersecurity",null,"[\"sandbox_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.identity_security.identity_lifecycle_analysis","Identity Lifecycle Analysis","agent.identity_security_agent","cybersecurity",null,"[\"policy_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.identity_security.privilege_escalation_detection","Privilege Escalation Detection","agent.identity_security_agent","cybersecurity",null,"[\"policy_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.identity_security.access_control_auditing","Access Control Auditing","agent.identity_security_agent","cybersecurity",null,"[\"policy_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.identity_security.authentication_risk_analysis","Authentication Risk Analysis","agent.identity_security_agent","cybersecurity",null,"[\"policy_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.identity_security.identity_governance","Identity Governance","agent.identity_security_agent","cybersecurity",null,"[\"policy_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.endpoint_security.endpoint_threat_detection","Endpoint Threat Detection","agent.endpoint_security_agent","cybersecurity",null,"[\"process_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.endpoint_security.process_behavior_analysis","Process Behavior Analysis","agent.endpoint_security_agent","cybersecurity",null,"[\"process_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.endpoint_security.endpoint_configuration_audit","Endpoint Configuration Audit","agent.endpoint_security_agent","cybersecurity",null,"[\"process_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.endpoint_security.persistence_detection","Persistence Detection","agent.endpoint_security_agent","cybersecurity",null,"[\"process_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.endpoint_security.endpoint_isolation_planning","Endpoint Isolation Planning","agent.endpoint_security_agent","cybersecurity",null,"[\"process_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.container_security.container_image_scanning","Container Image Scanning","agent.container_security_agent","cybersecurity",null,"[\"docker_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.container_security.runtime_container_monitoring","Runtime Container Monitoring","agent.container_security_agent","cybersecurity",null,"[\"docker_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.container_security.container_privilege_analysis","Container Privilege Analysis","agent.container_security_agent","cybersecurity",null,"[\"policy_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.container_security.kubernetes_security_assessment","Kubernetes Security Assessment","agent.container_security_agent","cybersecurity",null,"[\"docker_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.container_security.container_supply_chain_analysis","Container Supply Chain Analysis","agent.container_security_agent","cybersecurity",null,"[\"docker_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.devsecops.secure_ci_cd_assessment","Secure CI/CD Assessment","agent.devsecops_agent","cybersecurity",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.devsecops.dependency_vulnerability_analysis","Dependency Vulnerability Analysis","agent.devsecops_agent","cybersecurity",null,"[\"vulnerability_scanner\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.devsecops.secret_detection","Secret Detection","agent.devsecops_agent","cybersecurity",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.devsecops.infrastructure_as_code_security","Infrastructure-as-Code Security","agent.devsecops_agent","cybersecurity",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.devsecops.security_pipeline_enforcement","Security Pipeline Enforcement","agent.devsecops_agent","cybersecurity",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.mcp_security.mcp_server_auditing","MCP Server Auditing","agent.mcp_security_agent","cybersecurity",null,"[\"permission_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.mcp_security.tool_permission_validation","Tool Permission Validation","agent.mcp_security_agent","cybersecurity",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.mcp_security.mcp_identity_verification","MCP Identity Verification","agent.mcp_security_agent","cybersecurity",null,"[\"policy_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.mcp_security.tool_invocation_security","Tool Invocation Security","agent.mcp_security_agent","cybersecurity",null,"[\"permission_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.mcp_security.agent_to_tool_trust_assessment","Agent-to-Tool Trust Assessment","agent.mcp_security_agent","cybersecurity",null,"[\"permission_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_architect.architecture_design","Architecture Design","agent.software_architect_agent","software_engineering",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_architect.design_pattern_selection","Design Pattern Selection","agent.software_architect_agent","software_engineering",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_architect.component_boundary_analysis","Component Boundary Analysis","agent.software_architect_agent","software_engineering",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_architect.system_scalability_design","System Scalability Design","agent.software_architect_agent","software_engineering",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_architect.architecture_decision_records","Architecture Decision Records","agent.software_architect_agent","software_engineering",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.backend_engineering.api_development","API Development","agent.backend_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.backend_engineering.business_logic_implementation","Business Logic Implementation","agent.backend_engineering_agent","software_engineering",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.backend_engineering.database_integration","Database Integration","agent.backend_engineering_agent","software_engineering",null,"[\"sql_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.backend_engineering.backend_performance_optimization","Backend Performance Optimization","agent.backend_engineering_agent","software_engineering",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.backend_engineering.backend_error_handling","Backend Error Handling","agent.backend_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.frontend_engineering.component_development","Component Development","agent.frontend_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.frontend_engineering.state_management","State Management","agent.frontend_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.frontend_engineering.responsive_interface_engineering","Responsive Interface Engineering","agent.frontend_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.frontend_engineering.frontend_performance_optimization","Frontend Performance Optimization","agent.frontend_engineering_agent","software_engineering",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.frontend_engineering.accessibility_implementation","Accessibility Implementation","agent.frontend_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.full_stack.end_to_end_feature_development","End-to-End Feature Development","agent.full_stack_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.full_stack.frontend_backend_integration","Frontend-Backend Integration","agent.full_stack_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.full_stack.data_flow_engineering","Data Flow Engineering","agent.full_stack_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.full_stack.full_stack_debugging","Full Stack Debugging","agent.full_stack_agent","software_engineering",null,"[\"debugger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.full_stack.feature_delivery","Feature Delivery","agent.full_stack_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.python_engineering.python_application_development","Python Application Development","agent.python_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.python_engineering.async_programming","Async Programming","agent.python_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.python_engineering.python_package_engineering","Python Package Engineering","agent.python_engineering_agent","software_engineering",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.python_engineering.type_safety","Type Safety","agent.python_engineering_agent","software_engineering",null,"[\"static_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.python_engineering.python_performance_optimization","Python Performance Optimization","agent.python_engineering_agent","software_engineering",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.javascript_and_typescript.typescript_architecture","TypeScript Architecture","agent.javascript_and_typescript_agent","software_engineering",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.javascript_and_typescript.javascript_runtime_analysis","JavaScript Runtime Analysis","agent.javascript_and_typescript_agent","software_engineering",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.javascript_and_typescript.module_engineering","Module Engineering","agent.javascript_and_typescript_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.javascript_and_typescript.async_execution","Async Execution","agent.javascript_and_typescript_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.javascript_and_typescript.type_system_validation","Type System Validation","agent.javascript_and_typescript_agent","software_engineering",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.database_engineering.database_schema_design","Database Schema Design","agent.database_engineering_agent","software_engineering",null,"[\"sql_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.database_engineering.query_optimization","Query Optimization","agent.database_engineering_agent","software_engineering",null,"[\"sql_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.database_engineering.transaction_management","Transaction Management","agent.database_engineering_agent","software_engineering",null,"[\"sql_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.database_engineering.database_migration","Database Migration","agent.database_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.database_engineering.data_integrity_validation","Data Integrity Validation","agent.database_engineering_agent","software_engineering",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.api_engineering.rest_api_design","REST API Design","agent.api_engineering_agent","software_engineering",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.api_engineering.graphql_engineering","GraphQL Engineering","agent.api_engineering_agent","software_engineering",null,"[\"knowledge_graph\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.api_engineering.api_versioning","API Versioning","agent.api_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.api_engineering.contract_validation","Contract Validation","agent.api_engineering_agent","software_engineering",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.api_engineering.api_documentation","API Documentation","agent.api_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_testing.unit_test_generation","Unit Test Generation","agent.software_testing_agent","software_engineering",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_testing.integration_testing","Integration Testing","agent.software_testing_agent","software_engineering",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_testing.end_to_end_testing","End-to-End Testing","agent.software_testing_agent","software_engineering",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_testing.regression_testing","Regression Testing","agent.software_testing_agent","software_engineering",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_testing.test_coverage_analysis","Test Coverage Analysis","agent.software_testing_agent","software_engineering",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.debugging.root_cause_analysis","Root Cause Analysis","agent.debugging_agent","software_engineering",null,"[\"debugger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.debugging.stack_trace_analysis","Stack Trace Analysis","agent.debugging_agent","software_engineering",null,"[\"debugger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.debugging.runtime_error_diagnosis","Runtime Error Diagnosis","agent.debugging_agent","software_engineering",null,"[\"debugger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.debugging.memory_leak_detection","Memory Leak Detection","agent.debugging_agent","software_engineering",null,"[\"debugger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.debugging.bug_reproduction","Bug Reproduction","agent.debugging_agent","software_engineering",null,"[\"debugger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.code_review.static_code_review","Static Code Review","agent.code_review_agent","software_engineering",null,"[\"code_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.code_review.logic_error_detection","Logic Error Detection","agent.code_review_agent","software_engineering",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.code_review.maintainability_assessment","Maintainability Assessment","agent.code_review_agent","software_engineering",null,"[\"code_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.code_review.security_code_review","Security Code Review","agent.code_review_agent","software_engineering",null,"[\"code_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.code_review.code_quality_scoring","Code Quality Scoring","agent.code_review_agent","software_engineering",null,"[\"code_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.refactoring.code_simplification","Code Simplification","agent.refactoring_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.refactoring.legacy_code_modernization","Legacy Code Modernization","agent.refactoring_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.refactoring.duplicate_code_elimination","Duplicate Code Elimination","agent.refactoring_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.refactoring.module_decomposition","Module Decomposition","agent.refactoring_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.refactoring.refactoring_validation","Refactoring Validation","agent.refactoring_agent","software_engineering",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.performance_engineering.cpu_profiling","CPU Profiling","agent.performance_engineering_agent","software_engineering",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.performance_engineering.memory_profiling","Memory Profiling","agent.performance_engineering_agent","software_engineering",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.performance_engineering.latency_optimization","Latency Optimization","agent.performance_engineering_agent","software_engineering",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.performance_engineering.throughput_optimization","Throughput Optimization","agent.performance_engineering_agent","software_engineering",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.performance_engineering.load_testing_analysis","Load Testing Analysis","agent.performance_engineering_agent","software_engineering",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_reliability.fault_tolerance_design","Fault Tolerance Design","agent.software_reliability_agent","software_engineering",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_reliability.retry_strategy_engineering","Retry Strategy Engineering","agent.software_reliability_agent","software_engineering",null,"[\"planner_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_reliability.circuit_breaker_design","Circuit Breaker Design","agent.software_reliability_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_reliability.recovery_validation","Recovery Validation","agent.software_reliability_agent","software_engineering",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.software_reliability.reliability_assessment","Reliability Assessment","agent.software_reliability_agent","software_engineering",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.documentation_engineering.technical_documentation","Technical Documentation","agent.documentation_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.documentation_engineering.api_reference_generation","API Reference Generation","agent.documentation_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.documentation_engineering.architecture_documentation","Architecture Documentation","agent.documentation_engineering_agent","software_engineering",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.documentation_engineering.code_documentation","Code Documentation","agent.documentation_engineering_agent","software_engineering",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.documentation_engineering.documentation_consistency_audit","Documentation Consistency Audit","agent.documentation_engineering_agent","software_engineering",null,"[\"audit_logger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_research.multi_source_research","Multi-Source Research","agent.web_research_agent","web",null,"[\"web_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_research.source_verification","Source Verification","agent.web_research_agent","web",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_research.information_extraction","Information Extraction","agent.web_research_agent","web",null,"[\"html_parser\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_research.research_synthesis","Research Synthesis","agent.web_research_agent","web",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_research.evidence_based_reporting","Evidence-Based Reporting","agent.web_research_agent","web",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_automation.browser_automation","Browser Automation","agent.web_automation_agent","web",null,"[\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_automation.form_automation","Form Automation","agent.web_automation_agent","web",null,"[\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_automation.workflow_automation","Workflow Automation","agent.web_automation_agent","web",null,"[\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_automation.browser_state_management","Browser State Management","agent.web_automation_agent","web",null,"[\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_automation.automation_error_recovery","Automation Error Recovery","agent.web_automation_agent","web",null,"[\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_scraping.html_extraction","HTML Extraction","agent.web_scraping_agent","web",null,"[\"html_parser\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_scraping.dom_analysis","DOM Analysis","agent.web_scraping_agent","web",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_scraping.structured_data_extraction","Structured Data Extraction","agent.web_scraping_agent","web",null,"[\"html_parser\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_scraping.pagination_handling","Pagination Handling","agent.web_scraping_agent","web",null,"[\"web_browser\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_scraping.scraping_quality_validation","Scraping Quality Validation","agent.web_scraping_agent","web",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.seo.technical_seo_audit","Technical SEO Audit","agent.seo_agent","web",null,"[\"audit_logger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.seo.keyword_research","Keyword Research","agent.seo_agent","web",null,"[\"web_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.seo.metadata_optimization","Metadata Optimization","agent.seo_agent","web",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.seo.structured_data_validation","Structured Data Validation","agent.seo_agent","web",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.seo.search_performance_analysis","Search Performance Analysis","agent.seo_agent","web",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ui_ux.user_journey_analysis","User Journey Analysis","agent.ui_ux_agent","web",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ui_ux.interface_usability_evaluation","Interface Usability Evaluation","agent.ui_ux_agent","web",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ui_ux.interaction_design","Interaction Design","agent.ui_ux_agent","web",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ui_ux.design_system_analysis","Design System Analysis","agent.ui_ux_agent","web",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ui_ux.accessibility_review","Accessibility Review","agent.ui_ux_agent","web",null,"[\"code_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_performance.core_web_vitals_analysis","Core Web Vitals Analysis","agent.web_performance_agent","web",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_performance.asset_optimization","Asset Optimization","agent.web_performance_agent","web",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_performance.rendering_optimization","Rendering Optimization","agent.web_performance_agent","web",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_performance.caching_strategy_analysis","Caching Strategy Analysis","agent.web_performance_agent","web",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_performance.network_performance_analysis","Network Performance Analysis","agent.web_performance_agent","web",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.e_commerce.product_catalog_engineering","Product Catalog Engineering","agent.e_commerce_agent","web",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.e_commerce.checkout_flow_analysis","Checkout Flow Analysis","agent.e_commerce_agent","web",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.e_commerce.payment_integration_review","Payment Integration Review","agent.e_commerce_agent","web",null,"[\"code_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.e_commerce.inventory_workflow_analysis","Inventory Workflow Analysis","agent.e_commerce_agent","web",null,"[\"asset_discovery\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.e_commerce.e_commerce_security_review","E-commerce Security Review","agent.e_commerce_agent","web",null,"[\"code_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_infrastructure.dns_configuration_analysis","DNS Configuration Analysis","agent.web_infrastructure_agent","web",null,"[\"dns_lookup\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_infrastructure.tls_certificate_validation","TLS Certificate Validation","agent.web_infrastructure_agent","web",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_infrastructure.reverse_proxy_configuration","Reverse Proxy Configuration","agent.web_infrastructure_agent","web",null,"[\"code_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_infrastructure.cdn_architecture","CDN Architecture","agent.web_infrastructure_agent","web",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_infrastructure.web_server_diagnostics","Web Server Diagnostics","agent.web_infrastructure_agent","web",null,"[\"debugger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.content_intelligence.content_classification","Content Classification","agent.content_intelligence_agent","web",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.content_intelligence.entity_extraction","Entity Extraction","agent.content_intelligence_agent","web",null,"[\"knowledge_graph\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.content_intelligence.content_quality_analysis","Content Quality Analysis","agent.content_intelligence_agent","web",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.content_intelligence.semantic_content_search","Semantic Content Search","agent.content_intelligence_agent","web",null,"[\"vector_search\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.content_intelligence.knowledge_organization","Knowledge Organization","agent.content_intelligence_agent","web",null,"[\"knowledge_graph\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_accessibility.wcag_assessment","WCAG Assessment","agent.web_accessibility_agent","web",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_accessibility.keyboard_navigation_audit","Keyboard Navigation Audit","agent.web_accessibility_agent","web",null,"[\"audit_logger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_accessibility.screen_reader_compatibility","Screen Reader Compatibility","agent.web_accessibility_agent","web",null,"[\"code_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_accessibility.semantic_html_validation","Semantic HTML Validation","agent.web_accessibility_agent","web",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.web_accessibility.accessibility_remediation","Accessibility Remediation","agent.web_accessibility_agent","web",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.devops.deployment_automation","Deployment Automation","agent.devops_agent","infrastructure",null,"[\"deployment_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.devops.environment_configuration","Environment Configuration","agent.devops_agent","infrastructure",null,"[\"code_writer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.devops.build_pipeline_engineering","Build Pipeline Engineering","agent.devops_agent","infrastructure",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.devops.release_management","Release Management","agent.devops_agent","infrastructure",null,"[\"deployment_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.devops.deployment_verification","Deployment Verification","agent.devops_agent","infrastructure",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.cloud_infrastructure.infrastructure_provisioning","Infrastructure Provisioning","agent.cloud_infrastructure_agent","infrastructure",null,"[\"cloud_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.cloud_infrastructure.cloud_resource_management","Cloud Resource Management","agent.cloud_infrastructure_agent","infrastructure",null,"[\"cloud_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.cloud_infrastructure.infrastructure_cost_analysis","Infrastructure Cost Analysis","agent.cloud_infrastructure_agent","infrastructure",null,"[\"cloud_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.cloud_infrastructure.high_availability_design","High Availability Design","agent.cloud_infrastructure_agent","infrastructure",null,"[\"cloud_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.cloud_infrastructure.infrastructure_security","Infrastructure Security","agent.cloud_infrastructure_agent","infrastructure",null,"[\"cloud_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.kubernetes.cluster_diagnostics","Cluster Diagnostics","agent.kubernetes_agent","infrastructure",null,"[\"docker_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.kubernetes.workload_management","Workload Management","agent.kubernetes_agent","infrastructure",null,"[\"docker_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.kubernetes.service_networking","Service Networking","agent.kubernetes_agent","infrastructure",null,"[\"docker_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.kubernetes.kubernetes_policy_enforcement","Kubernetes Policy Enforcement","agent.kubernetes_agent","infrastructure",null,"[\"docker_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.kubernetes.cluster_reliability","Cluster Reliability","agent.kubernetes_agent","infrastructure",null,"[\"docker_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.linux_systems.process_management","Process Management","agent.linux_systems_agent","infrastructure",null,"[\"process_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.linux_systems.linux_performance_analysis","Linux Performance Analysis","agent.linux_systems_agent","infrastructure",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.linux_systems.filesystem_diagnostics","Filesystem Diagnostics","agent.linux_systems_agent","infrastructure",null,"[\"debugger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.linux_systems.system_service_management","System Service Management","agent.linux_systems_agent","infrastructure",null,"[\"shell_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.linux_systems.linux_hardening","Linux Hardening","agent.linux_systems_agent","infrastructure",null,"[\"shell_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.windows_systems.windows_event_analysis","Windows Event Analysis","agent.windows_systems_agent","infrastructure",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.windows_systems.powershell_automation","PowerShell Automation","agent.windows_systems_agent","infrastructure",null,"[\"shell_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.windows_systems.windows_service_diagnostics","Windows Service Diagnostics","agent.windows_systems_agent","infrastructure",null,"[\"debugger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.windows_systems.active_directory_auditing","Active Directory Auditing","agent.windows_systems_agent","infrastructure",null,"[\"audit_logger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.windows_systems.windows_hardening","Windows Hardening","agent.windows_systems_agent","infrastructure",null,"[\"shell_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ci_cd.workflow_design","Workflow Design","agent.ci_cd_agent","infrastructure",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ci_cd.build_validation","Build Validation","agent.ci_cd_agent","infrastructure",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ci_cd.automated_quality_gates","Automated Quality Gates","agent.ci_cd_agent","infrastructure",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ci_cd.artifact_management","Artifact Management","agent.ci_cd_agent","infrastructure",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ci_cd.pipeline_security","Pipeline Security","agent.ci_cd_agent","infrastructure",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.observability.metrics_analysis","Metrics Analysis","agent.observability_agent","infrastructure",null,"[\"monitoring_client\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.observability.log_aggregation","Log Aggregation","agent.observability_agent","infrastructure",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.observability.distributed_tracing","Distributed Tracing","agent.observability_agent","infrastructure",null,"[\"monitoring_client\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.observability.anomaly_detection","Anomaly Detection","agent.observability_agent","infrastructure",null,"[\"monitoring_client\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.observability.observability_dashboard_design","Observability Dashboard Design","agent.observability_agent","infrastructure",null,"[\"monitoring_client\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.database_operations.database_backup","Database Backup","agent.database_operations_agent","infrastructure",null,"[\"sql_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.database_operations.database_recovery","Database Recovery","agent.database_operations_agent","infrastructure",null,"[\"sql_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.database_operations.replication_monitoring","Replication Monitoring","agent.database_operations_agent","infrastructure",null,"[\"monitoring_client\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.database_operations.database_availability","Database Availability","agent.database_operations_agent","infrastructure",null,"[\"sql_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.database_operations.database_operational_auditing","Database Operational Auditing","agent.database_operations_agent","infrastructure",null,"[\"sql_executor\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.network_infrastructure.routing_analysis","Routing Analysis","agent.network_infrastructure_agent","infrastructure",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.network_infrastructure.firewall_configuration_audit","Firewall Configuration Audit","agent.network_infrastructure_agent","infrastructure",null,"[\"audit_logger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.network_infrastructure.load_balancer_configuration","Load Balancer Configuration","agent.network_infrastructure_agent","infrastructure",null,"[\"cloud_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.network_infrastructure.network_reliability","Network Reliability","agent.network_infrastructure_agent","infrastructure",null,"[\"monitoring_client\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.network_infrastructure.network_troubleshooting","Network Troubleshooting","agent.network_infrastructure_agent","infrastructure",null,"[\"debugger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.disaster_recovery.recovery_planning","Recovery Planning","agent.disaster_recovery_agent","infrastructure",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.disaster_recovery.backup_verification","Backup Verification","agent.disaster_recovery_agent","infrastructure",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.disaster_recovery.failover_testing","Failover Testing","agent.disaster_recovery_agent","infrastructure",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.disaster_recovery.recovery_time_analysis","Recovery Time Analysis","agent.disaster_recovery_agent","infrastructure",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.disaster_recovery.business_continuity_assessment","Business Continuity Assessment","agent.disaster_recovery_agent","infrastructure",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_architect.ai_system_architecture","AI System Architecture","agent.ai_architect_agent","ai_agents",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_architect.model_selection","Model Selection","agent.ai_architect_agent","ai_agents",null,"[\"model_registry\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_architect.inference_architecture","Inference Architecture","agent.ai_architect_agent","ai_agents",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_architect.ai_resource_optimization","AI Resource Optimization","agent.ai_architect_agent","ai_agents",null,"[\"cloud_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_architect.ai_system_evaluation","AI System Evaluation","agent.ai_architect_agent","ai_agents",null,"[\"model_evaluator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.llm_engineering.prompt_engineering","Prompt Engineering","agent.llm_engineering_agent","ai_agents",null,"[\"llm_inference\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.llm_engineering.context_window_optimization","Context Window Optimization","agent.llm_engineering_agent","ai_agents",null,"[\"llm_inference\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.llm_engineering.structured_output_engineering","Structured Output Engineering","agent.llm_engineering_agent","ai_agents",null,"[\"llm_inference\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.llm_engineering.model_evaluation","Model Evaluation","agent.llm_engineering_agent","ai_agents",null,"[\"llm_inference\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.llm_engineering.llm_integration","LLM Integration","agent.llm_engineering_agent","ai_agents",null,"[\"llm_inference\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.multi_orchestration.agent_coordination","Agent Coordination","agent.multi_agent_orchestration_agent","ai_agents",null,"[\"agent_orchestrator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.multi_orchestration.task_delegation","Task Delegation","agent.multi_agent_orchestration_agent","ai_agents",null,"[\"agent_orchestrator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.multi_orchestration.agent_lifecycle_management","Agent Lifecycle Management","agent.multi_agent_orchestration_agent","ai_agents",null,"[\"agent_orchestrator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.multi_orchestration.inter_agent_communication","Inter-Agent Communication","agent.multi_agent_orchestration_agent","ai_agents",null,"[\"agent_orchestrator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.multi_orchestration.multi_agent_conflict_resolution","Multi-Agent Conflict Resolution","agent.multi_agent_orchestration_agent","ai_agents",null,"[\"agent_orchestrator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_security.prompt_injection_detection","Prompt Injection Detection","agent.ai_security_agent","ai_agents",null,"[\"http_security_tester\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_security.model_output_validation","Model Output Validation","agent.ai_security_agent","ai_agents",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_security.ai_data_leakage_prevention","AI Data Leakage Prevention","agent.ai_security_agent","ai_agents",null,"[\"code_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_security.model_abuse_detection","Model Abuse Detection","agent.ai_security_agent","ai_agents",null,"[\"model_evaluator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_security.ai_permission_enforcement","AI Permission Enforcement","agent.ai_security_agent","ai_agents",null,"[\"permission_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.rag_engineering.document_ingestion","Document Ingestion","agent.rag_engineering_agent","ai_agents",null,"[\"document_parser\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.rag_engineering.chunking_optimization","Chunking Optimization","agent.rag_engineering_agent","ai_agents",null,"[\"data_transformer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.rag_engineering.embedding_retrieval","Embedding Retrieval","agent.rag_engineering_agent","ai_agents",null,"[\"embedding_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.rag_engineering.context_re_ranking","Context Re-ranking","agent.rag_engineering_agent","ai_agents",null,"[\"memory_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.rag_engineering.retrieval_evaluation","Retrieval Evaluation","agent.rag_engineering_agent","ai_agents",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.machine_learning.dataset_preparation","Dataset Preparation","agent.machine_learning_agent","ai_agents",null,"[\"data_transformer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.machine_learning.model_training","Model Training","agent.machine_learning_agent","ai_agents",null,"[]",1,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.machine_learning.model_evaluation","Model Evaluation","agent.machine_learning_agent","ai_agents",null,"[\"model_evaluator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.machine_learning.hyperparameter_optimization","Hyperparameter Optimization","agent.machine_learning_agent","ai_agents",null,"[]",1,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.machine_learning.model_deployment","Model Deployment","agent.machine_learning_agent","ai_agents",null,"[\"deployment_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.model_fine_tuning.fine_tuning_dataset_engineering","Fine-Tuning Dataset Engineering","agent.model_fine_tuning_agent","ai_agents",null,"[\"data_transformer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.model_fine_tuning.training_configuration","Training Configuration","agent.model_fine_tuning_agent","ai_agents",null,"[\"training_config_validator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.model_fine_tuning.training_diagnostics","Training Diagnostics","agent.model_fine_tuning_agent","ai_agents",null,"[\"debugger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.model_fine_tuning.checkpoint_evaluation","Checkpoint Evaluation","agent.model_fine_tuning_agent","ai_agents",null,"[\"model_evaluator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.model_fine_tuning.model_regression_testing","Model Regression Testing","agent.model_fine_tuning_agent","ai_agents",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_evaluation.benchmark_engineering","Benchmark Engineering","agent.ai_evaluation_agent","ai_agents",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_evaluation.hallucination_assessment","Hallucination Assessment","agent.ai_evaluation_agent","ai_agents",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_evaluation.reasoning_evaluation","Reasoning Evaluation","agent.ai_evaluation_agent","ai_agents",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_evaluation.tool_use_evaluation","Tool-Use Evaluation","agent.ai_evaluation_agent","ai_agents",null,"[\"model_evaluator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_evaluation.model_quality_reporting","Model Quality Reporting","agent.ai_evaluation_agent","ai_agents",null,"[\"model_evaluator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_memory.context_management","Context Management","agent.ai_memory_agent","ai_agents",null,"[\"memory_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_memory.long_term_memory_retrieval","Long-Term Memory Retrieval","agent.ai_memory_agent","ai_agents",null,"[\"memory_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_memory.memory_consolidation","Memory Consolidation","agent.ai_memory_agent","ai_agents",null,"[\"memory_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_memory.memory_consistency_validation","Memory Consistency Validation","agent.ai_memory_agent","ai_agents",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_memory.memory_lifecycle_management","Memory Lifecycle Management","agent.ai_memory_agent","ai_agents",null,"[\"memory_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_inference.inference_runtime_management","Inference Runtime Management","agent.ai_inference_agent","ai_agents",null,"[\"llm_inference\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_inference.gpu_resource_scheduling","GPU Resource Scheduling","agent.ai_inference_agent","ai_agents",null,"[\"llm_inference\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_inference.model_serving","Model Serving","agent.ai_inference_agent","ai_agents",null,"[\"llm_inference\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_inference.inference_latency_optimization","Inference Latency Optimization","agent.ai_inference_agent","ai_agents",null,"[\"llm_inference\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.ai_inference.runtime_health_monitoring","Runtime Health Monitoring","agent.ai_inference_agent","ai_agents",null,"[\"monitoring_client\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.logical_reasoning.deductive_reasoning","Deductive Reasoning","agent.logical_reasoning_agent","reasoning",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.logical_reasoning.inductive_reasoning","Inductive Reasoning","agent.logical_reasoning_agent","reasoning",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.logical_reasoning.abductive_reasoning","Abductive Reasoning","agent.logical_reasoning_agent","reasoning",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.logical_reasoning.logical_consistency_checking","Logical Consistency Checking","agent.logical_reasoning_agent","reasoning",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.logical_reasoning.contradiction_detection","Contradiction Detection","agent.logical_reasoning_agent","reasoning",null,"[\"log_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.critical_thinking.assumption_detection","Assumption Detection","agent.critical_thinking_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.critical_thinking.argument_evaluation","Argument Evaluation","agent.critical_thinking_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.critical_thinking.evidence_assessment","Evidence Assessment","agent.critical_thinking_agent","reasoning",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.critical_thinking.counterargument_generation","Counterargument Generation","agent.critical_thinking_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.critical_thinking.bias_detection","Bias Detection","agent.critical_thinking_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.strategic_planning.goal_decomposition","Goal Decomposition","agent.strategic_planning_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.strategic_planning.strategic_option_analysis","Strategic Option Analysis","agent.strategic_planning_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.strategic_planning.resource_prioritization","Resource Prioritization","agent.strategic_planning_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.strategic_planning.risk_adjusted_planning","Risk-Adjusted Planning","agent.strategic_planning_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.strategic_planning.execution_roadmap_generation","Execution Roadmap Generation","agent.strategic_planning_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.decision_intelligence.multi_criteria_decision_analysis","Multi-Criteria Decision Analysis","agent.decision_intelligence_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.decision_intelligence.decision_tree_construction","Decision Tree Construction","agent.decision_intelligence_agent","reasoning",null,"[\"planner_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.decision_intelligence.uncertainty_evaluation","Uncertainty Evaluation","agent.decision_intelligence_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.decision_intelligence.trade_off_analysis","Trade-Off Analysis","agent.decision_intelligence_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.decision_intelligence.decision_auditing","Decision Auditing","agent.decision_intelligence_agent","reasoning",null,"[\"audit_logger\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.mathematical_reasoning.symbolic_reasoning","Symbolic Reasoning","agent.mathematical_reasoning_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.mathematical_reasoning.numerical_analysis","Numerical Analysis","agent.mathematical_reasoning_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.mathematical_reasoning.statistical_calculations","Statistical Calculations","agent.mathematical_reasoning_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.mathematical_reasoning.mathematical_verification","Mathematical Verification","agent.mathematical_reasoning_agent","reasoning",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.mathematical_reasoning.optimization_problems","Optimization Problems","agent.mathematical_reasoning_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.research_intelligence.research_question_formulation","Research Question Formulation","agent.research_intelligence_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.research_intelligence.literature_analysis","Literature Analysis","agent.research_intelligence_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.research_intelligence.hypothesis_generation","Hypothesis Generation","agent.research_intelligence_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.research_intelligence.evidence_synthesis","Evidence Synthesis","agent.research_intelligence_agent","reasoning",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.research_intelligence.research_gap_identification","Research Gap Identification","agent.research_intelligence_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.problem_solving.problem_decomposition","Problem Decomposition","agent.problem_solving_agent","reasoning",null,"[\"planner_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.problem_solving.constraint_analysis","Constraint Analysis","agent.problem_solving_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.problem_solving.solution_generation","Solution Generation","agent.problem_solving_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.problem_solving.solution_verification","Solution Verification","agent.problem_solving_agent","reasoning",null,"[\"test_generator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.problem_solving.root_cause_reasoning","Root Cause Reasoning","agent.problem_solving_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.knowledge_graph.entity_resolution","Entity Resolution","agent.knowledge_graph_agent","reasoning",null,"[\"knowledge_graph\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.knowledge_graph.relationship_extraction","Relationship Extraction","agent.knowledge_graph_agent","reasoning",null,"[\"knowledge_graph\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.knowledge_graph.knowledge_graph_construction","Knowledge Graph Construction","agent.knowledge_graph_agent","reasoning",null,"[\"knowledge_graph\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.knowledge_graph.semantic_reasoning","Semantic Reasoning","agent.knowledge_graph_agent","reasoning",null,"[\"knowledge_graph\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.knowledge_graph.knowledge_graph_validation","Knowledge Graph Validation","agent.knowledge_graph_agent","reasoning",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.predictive_intelligence.trend_analysis","Trend Analysis","agent.predictive_intelligence_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.predictive_intelligence.forecasting","Forecasting","agent.predictive_intelligence_agent","reasoning",null,"[\"analytics_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.predictive_intelligence.scenario_simulation","Scenario Simulation","agent.predictive_intelligence_agent","reasoning",null,"[\"analytics_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.predictive_intelligence.probability_estimation","Probability Estimation","agent.predictive_intelligence_agent","reasoning",null,"[\"analytics_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.predictive_intelligence.predictive_model_evaluation","Predictive Model Evaluation","agent.predictive_intelligence_agent","reasoning",null,"[\"model_evaluator\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.autonomous_planning.goal_oriented_planning","Goal-Oriented Planning","agent.autonomous_planning_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.autonomous_planning.action_sequencing","Action Sequencing","agent.autonomous_planning_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.autonomous_planning.dynamic_plan_adaptation","Dynamic Plan Adaptation","agent.autonomous_planning_agent","reasoning",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.autonomous_planning.dependency_resolution","Dependency Resolution","agent.autonomous_planning_agent","reasoning",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.autonomous_planning.plan_execution_monitoring","Plan Execution Monitoring","agent.autonomous_planning_agent","reasoning",null,"[\"monitoring_client\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.data_engineering.data_pipeline_development","Data Pipeline Development","agent.data_engineering_agent","data_automation",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.data_engineering.etl_elt_engineering","ETL/ELT Engineering","agent.data_engineering_agent","data_automation",null,"[\"data_transformer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.data_engineering.data_quality_validation","Data Quality Validation","agent.data_engineering_agent","data_automation",null,"[\"evidence_store\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.data_engineering.data_transformation","Data Transformation","agent.data_engineering_agent","data_automation",null,"[\"data_transformer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.data_engineering.pipeline_monitoring","Pipeline Monitoring","agent.data_engineering_agent","data_automation",null,"[\"dependency_analyzer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.data_science.exploratory_data_analysis","Exploratory Data Analysis","agent.data_science_agent","data_automation",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.data_science.feature_engineering","Feature Engineering","agent.data_science_agent","data_automation",null,"[\"data_transformer\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.data_science.statistical_modeling","Statistical Modeling","agent.data_science_agent","data_automation",null,"[\"analytics_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.data_science.data_visualization","Data Visualization","agent.data_science_agent","data_automation",null,"[]",1,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.data_science.experiment_analysis","Experiment Analysis","agent.data_science_agent","data_automation",null,"[\"reasoning_engine\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.business_intelligence.kpi_engineering","KPI Engineering","agent.business_intelligence_agent","data_automation",null,"[]",1,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.business_intelligence.dashboard_generation","Dashboard Generation","agent.business_intelligence_agent","data_automation",null,"[]",1,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.business_intelligence.business_metrics_analysis","Business Metrics Analysis","agent.business_intelligence_agent","data_automation",null,"[\"monitoring_client\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.business_intelligence.operational_reporting","Operational Reporting","agent.business_intelligence_agent","data_automation",null,"[]",1,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.business_intelligence.performance_intelligence","Performance Intelligence","agent.business_intelligence_agent","data_automation",null,"[\"profiler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.workflow_automation.workflow_design","Workflow Design","agent.workflow_automation_agent","data_automation",null,"[\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.workflow_automation.event_driven_automation","Event-Driven Automation","agent.workflow_automation_agent","data_automation",null,"[\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.workflow_automation.task_scheduling","Task Scheduling","agent.workflow_automation_agent","data_automation",null,"[\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.workflow_automation.workflow_state_management","Workflow State Management","agent.workflow_automation_agent","data_automation",null,"[\"task_scheduler\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.workflow_automation.automation_monitoring","Automation Monitoring","agent.workflow_automation_agent","data_automation",null,"[\"monitoring_client\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.digital_operations.operational_process_analysis","Operational Process Analysis","agent.digital_operations_agent","data_automation",null,"[\"git_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.digital_operations.service_coordination","Service Coordination","agent.digital_operations_agent","data_automation",null,"[\"git_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.digital_operations.resource_allocation","Resource Allocation","agent.digital_operations_agent","data_automation",null,"[\"git_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.digital_operations.operational_risk_detection","Operational Risk Detection","agent.digital_operations_agent","data_automation",null,"[\"git_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["skill","skill.digital_operations.operational_optimization","Operational Optimization","agent.digital_operations_agent","data_automation",null,"[\"git_manager\"]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","web_search","Web Search",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","web_browser","Web Browser",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","http_client","HTTP Client",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","web_scraper","Web Scraper",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","html_parser","HTML Parser",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","dom_inspector","DOM Inspector",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","dns_lookup","DNS Lookup",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","whois_lookup","WHOIS Lookup",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","tls_inspector","TLS Inspector",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","url_analyzer","URL Analyzer",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","asset_discovery","Asset Discovery",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","port_scanner","Port Scanner",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","service_detector","Service Detector",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","vulnerability_scanner","Vulnerability Scanner",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","cve_lookup","CVE Lookup",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","cvss_calculator","CVSS Calculator",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","nmap_adapter","Nmap Adapter",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","http_security_tester","HTTP Security Tester",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","ssl_security_checker","SSL Security Checker",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","ioc_analyzer","IOC Analyzer",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","log_analyzer","Log Analyzer",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","yara_scanner","YARA Scanner",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","code_reader","Code Reader",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","code_writer","Code Writer",null,null,"mutating","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","code_search","Code Search",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","code_analyzer","Code Analyzer",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","static_analyzer","Static Analyzer",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","test_runner","Test Runner",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","test_generator","Test Generator",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","debugger","Debugger",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","profiler","Profiler",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","dependency_analyzer","Dependency Analyzer",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","package_manager","Package Manager",null,null,"mutating","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","git_manager","Git Manager",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","shell_executor","Shell Executor",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","file_manager","File Manager",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","process_manager","Process Manager",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","docker_manager","Docker Manager",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","kubernetes_manager","Kubernetes Manager",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","cloud_manager","Cloud Manager",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","deployment_manager","Deployment Manager",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","ci_cd_manager","CI/CD Manager",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","monitoring_client","Monitoring Client",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","log_collector","Log Collector",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","sql_executor","SQL Executor",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","database_manager","Database Manager",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","vector_search","Vector Search",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","embedding_generator","Embedding Generator",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","document_parser","Document Parser",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","data_transformer","Data Transformer",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","knowledge_graph","Knowledge Graph",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","data_validator","Data Validator",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","training_config_validator","Training Config Validator",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","analytics_engine","Analytics Engine",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","llm_inference","LLM Inference",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","model_registry","Model Registry",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","model_evaluator","Model Evaluator",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","reasoning_engine","Reasoning Engine",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","planner_engine","Planner Engine",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","memory_manager","Memory Manager",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","agent_orchestrator","Agent Orchestrator",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","task_scheduler","Task Scheduler",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","policy_engine","Policy Engine",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","permission_manager","Permission Manager",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","secret_vault","Secret Vault",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","audit_logger","Audit Logger",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","evidence_store","Evidence Store",null,null,"mutating","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","approval_manager","Approval Manager",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","sandbox_executor","Sandbox Executor",null,null,"active_external","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"],["tool","incident_manager","Incident Manager",null,null,"read_only","[]",0,"4331c07dca80906b674f581d3399fc4f9b913652"]];
    const now = Date.now();
    for (const row of rows) insert.run(...row, now);
  } },


  { id: "0046_wallet_plan_debit_ledger", up: sqlite => sqlite.exec(`
DROP TRIGGER IF EXISTS trg_credit_ledger_insert_guard;
CREATE TRIGGER trg_credit_ledger_insert_guard
BEFORE INSERT ON credit_ledger
WHEN (NEW.amount < 0 AND NEW.type <> 'adjust_admin')
  OR NEW.amount != CAST(NEW.amount AS INTEGER)
  OR NEW.type NOT IN ('grant_subscription','grant_purchase','reserve','consume','release','refund','adjust_admin','purchase_plan')
  OR NEW.source NOT IN ('subscription','purchase','admin','system')
  OR (NEW.balance_after IS NOT NULL AND (NEW.balance_after < 0 OR NEW.balance_after != CAST(NEW.balance_after AS INTEGER)))
BEGIN SELECT RAISE(ABORT, 'credit_ledger_integrity_violation'); END;
`) },

  { id: "0047_qvapay_webhook_event_receipts", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS provider_webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  event_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL CHECK (length(payload_hash)=64),
  invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
  event_status TEXT NOT NULL CHECK (event_status IN ('pending','paid','cancelled')),
  outcome TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  UNIQUE(provider,event_key)
);
CREATE INDEX IF NOT EXISTS provider_webhook_events_invoice_idx
  ON provider_webhook_events(invoice_id,received_at DESC);
`) },

  { id: "0048_qvapay_reconciliation_state", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS qvapay_reconciliation_state (
  invoice_id TEXT PRIMARY KEY REFERENCES invoices(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','reconciled','attention')),
  provider_status TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at INTEGER NOT NULL,
  last_checked_at INTEGER,
  reconciled_at INTEGER,
  lease_owner TEXT,
  lease_expires_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS qvapay_reconciliation_due_idx
  ON qvapay_reconciliation_state(status,next_attempt_at,lease_expires_at);
`) },

  { id: "0049_support_refund_requests", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS support_refund_requests (
  ticket_id TEXT PRIMARY KEY REFERENCES support_tickets(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','refund_pending_credit_review','refunded')),
  request_reason TEXT NOT NULL CHECK (length(request_reason) BETWEEN 10 AND 2000),
  decision_reason TEXT,
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at INTEGER,
  external_refund_reference TEXT,
  refunded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  refunded_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS support_refund_requests_active_invoice_idx
  ON support_refund_requests(invoice_id) WHERE status IN ('pending','approved','refund_pending_credit_review');
CREATE INDEX IF NOT EXISTS support_refund_requests_status_created_idx
  ON support_refund_requests(status,created_at DESC);
`) },

  { id: "0050_subscription_period_revocations", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS subscription_period_revocations (
  invoice_id TEXT PRIMARY KEY REFERENCES invoices(id) ON DELETE RESTRICT,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 500),
  external_refund_reference TEXT NOT NULL CHECK (length(trim(external_refund_reference)) BETWEEN 6 AND 200),
  revoked_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  CHECK (period_end > period_start)
);
CREATE INDEX IF NOT EXISTS subscription_period_revocations_lookup_idx
  ON subscription_period_revocations(subscription_id,period_start,period_end);
`) },


  { id: "0051_invoice_financial_cases", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS invoice_financial_cases (
  invoice_id TEXT PRIMARY KEY REFERENCES invoices(id) ON DELETE RESTRICT,
  case_type TEXT NOT NULL CHECK (case_type IN ('refund','chargeback')),
  status TEXT NOT NULL CHECK (status IN ('approved','pending_credit_review','recorded_externally','chargeback_open','chargeback_lost','chargeback_won','rejected')),
  external_reference TEXT NOT NULL CHECK (length(trim(external_reference)) BETWEEN 6 AND 200),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 1000),
  support_ticket_id TEXT REFERENCES support_tickets(id) ON DELETE RESTRICT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  ledger_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS invoice_financial_cases_type_status_idx
  ON invoice_financial_cases(case_type,status,updated_at DESC);
INSERT INTO invoice_financial_cases
  (invoice_id,case_type,status,external_reference,reason,support_ticket_id,created_by,updated_by,ledger_id,created_at,updated_at)
SELECT i.id,'refund',
       CASE WHEN json_extract(i.meta_json,'$.refund.status')='pending_credit_review'
            THEN 'pending_credit_review' ELSE 'recorded_externally' END,
       json_extract(i.meta_json,'$.refund.reference'),
       json_extract(i.meta_json,'$.refund.reason'),
       (SELECT r.ticket_id FROM support_refund_requests r
        WHERE r.invoice_id=i.id
          AND r.external_refund_reference=json_extract(i.meta_json,'$.refund.reference')
        ORDER BY r.updated_at DESC LIMIT 1),
       (SELECT u.id FROM users u WHERE u.id=json_extract(i.meta_json,'$.refund.createdBy') LIMIT 1),
       (SELECT u.id FROM users u WHERE u.id=json_extract(i.meta_json,'$.refund.finalizedBy') LIMIT 1),
       json_extract(i.meta_json,'$.refund.ledgerId'),
       COALESCE(i.paid_at,i.created_at),COALESCE(i.paid_at,i.created_at)
FROM invoices i
WHERE json_valid(i.meta_json)
  AND json_type(i.meta_json,'$.refund')='object'
  AND json_extract(i.meta_json,'$.refund.status') IN ('pending_credit_review','recorded_externally')
  AND length(trim(COALESCE(json_extract(i.meta_json,'$.refund.reference'),''))) BETWEEN 6 AND 200
  AND length(trim(COALESCE(json_extract(i.meta_json,'$.refund.reason'),''))) BETWEEN 3 AND 1000
ON CONFLICT(invoice_id) DO NOTHING;
`) },


  { id: "0052_invoice_financial_case_events", up: sqlite => sqlite.exec(`
ALTER TABLE invoice_financial_cases ADD COLUMN evidence_reference TEXT;
CREATE TABLE IF NOT EXISTS invoice_financial_case_events (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoice_financial_cases(invoice_id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('opened','evidence_updated','chargeback_won','chargeback_lost','credit_review_completed')),
  external_reference TEXT NOT NULL CHECK (length(trim(external_reference)) BETWEEN 6 AND 200),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 1000),
  evidence_reference TEXT CHECK (evidence_reference IS NULL OR length(trim(evidence_reference)) BETWEEN 6 AND 500),
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  metadata_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS invoice_financial_case_events_invoice_created_idx
  ON invoice_financial_case_events(invoice_id,created_at DESC);
`) },

  { id: "0053_core_license_leases", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS core_license_leases (
  id TEXT PRIMARY KEY,
  jti TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash)=64),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  installation_id TEXT NOT NULL REFERENCES core_installations(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE RESTRICT,
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  key_id TEXT NOT NULL CHECK (length(key_id) BETWEEN 1 AND 64),
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  offline_until INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  revoke_reason TEXT,
  created_at INTEGER NOT NULL,
  CHECK (expires_at > issued_at),
  CHECK (offline_until >= expires_at),
  CHECK ((revoked_at IS NULL AND revoked_by IS NULL AND revoke_reason IS NULL)
      OR (revoked_at IS NOT NULL AND revoke_reason IS NOT NULL AND length(trim(revoke_reason)) BETWEEN 3 AND 500))
);
CREATE INDEX IF NOT EXISTS core_license_leases_installation_idx
  ON core_license_leases(installation_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS core_license_leases_user_idx
  ON core_license_leases(user_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS core_license_leases_active_expiry_idx
  ON core_license_leases(expires_at) WHERE revoked_at IS NULL;
`) },

  { id: "0054_core_installation_revocation_source", up: sqlite => sqlite.exec(`
ALTER TABLE core_installations
  ADD COLUMN revocation_source TEXT NOT NULL DEFAULT 'none'
  CHECK (revocation_source IN ('none','owner','admin','unknown'));
UPDATE core_installations
SET revocation_source='unknown'
WHERE status='revoked' AND revocation_source='none';
`) },
  { id: "0055_core_service_refresh_tokens", up: sqlite => sqlite.exec(`
ALTER TABLE sessions ADD COLUMN session_type TEXT NOT NULL DEFAULT 'user'
  CHECK (session_type IN ('user','core_service'));
ALTER TABLE sessions ADD COLUMN core_installation_id TEXT REFERENCES core_installations(id) ON DELETE CASCADE;
CREATE TABLE IF NOT EXISTS core_service_refresh_tokens (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  installation_id TEXT REFERENCES core_installations(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash)=64),
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  revoked_at INTEGER,
  replaced_by TEXT REFERENCES core_service_refresh_tokens(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS core_service_refresh_family_idx
  ON core_service_refresh_tokens(family_id);
CREATE INDEX IF NOT EXISTS core_service_refresh_user_idx
  ON core_service_refresh_tokens(user_id, created_at DESC);
`) },

  { id: "0056_core_refresh_replay_recovery", up: sqlite => sqlite.exec(`
ALTER TABLE core_service_refresh_tokens ADD COLUMN rotation_request_id TEXT;
ALTER TABLE core_service_refresh_tokens ADD COLUMN rotation_response_ciphertext TEXT;
`) },
  { id: "0057_model_engine_storage", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS model_engine_credentials (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL, label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 80),
  ciphertext TEXT NOT NULL, nonce TEXT NOT NULL, auth_tag TEXT NOT NULL, key_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  last_validated_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, revoked_at INTEGER,
  UNIQUE (user_id, provider_id, id)
);
CREATE INDEX IF NOT EXISTS model_engine_credentials_owner_idx
  ON model_engine_credentials(user_id, provider_id, status, created_at DESC);
CREATE TABLE IF NOT EXISTS model_engine_quota_buckets (
  id TEXT PRIMARY KEY, scope_type TEXT NOT NULL CHECK (scope_type IN ('global','user')), scope_id TEXT NOT NULL,
  provider_id TEXT NOT NULL, window_start INTEGER NOT NULL, window_end INTEGER NOT NULL,
  max_requests INTEGER NOT NULL CHECK (max_requests >= 0), used_requests INTEGER NOT NULL DEFAULT 0 CHECK (used_requests >= 0),
  reserved_requests INTEGER NOT NULL DEFAULT 0 CHECK (reserved_requests >= 0),
  max_input_tokens INTEGER NOT NULL CHECK (max_input_tokens >= 0), used_input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (used_input_tokens >= 0),
  reserved_input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (reserved_input_tokens >= 0),
  max_output_tokens INTEGER NOT NULL CHECK (max_output_tokens >= 0), used_output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (used_output_tokens >= 0),
  reserved_output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (reserved_output_tokens >= 0), updated_at INTEGER NOT NULL,
  CHECK (window_end > window_start), CHECK (used_requests + reserved_requests <= max_requests),
  CHECK (used_input_tokens + reserved_input_tokens <= max_input_tokens),
  CHECK (used_output_tokens + reserved_output_tokens <= max_output_tokens),
  UNIQUE (scope_type, scope_id, provider_id, window_start)
);
CREATE INDEX IF NOT EXISTS model_engine_quota_window_idx ON model_engine_quota_buckets(provider_id, window_start, window_end);
CREATE TABLE IF NOT EXISTS model_engine_quota_reservations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL, model_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved','settled','released','outcome_unknown')),
  requested_input_tokens INTEGER NOT NULL CHECK (requested_input_tokens >= 0),
  requested_output_tokens INTEGER NOT NULL CHECK (requested_output_tokens > 0),
  actual_input_tokens INTEGER CHECK (actual_input_tokens IS NULL OR actual_input_tokens >= 0),
  actual_output_tokens INTEGER CHECK (actual_output_tokens IS NULL OR actual_output_tokens >= 0),
  expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS model_engine_quota_reservations_expiry_idx ON model_engine_quota_reservations(status, expires_at);
CREATE INDEX IF NOT EXISTS model_engine_quota_reservations_user_idx ON model_engine_quota_reservations(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS model_engine_quota_reservation_buckets (
  reservation_id TEXT NOT NULL REFERENCES model_engine_quota_reservations(id) ON DELETE CASCADE,
  bucket_id TEXT NOT NULL REFERENCES model_engine_quota_buckets(id) ON DELETE RESTRICT,
  reserved_requests INTEGER NOT NULL CHECK (reserved_requests >= 0),
  reserved_input_tokens INTEGER NOT NULL CHECK (reserved_input_tokens >= 0),
  reserved_output_tokens INTEGER NOT NULL CHECK (reserved_output_tokens >= 0),
  PRIMARY KEY (reservation_id, bucket_id)
);
`) },
  { id: "0058_compute_enrollment", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS compute_enrollment_challenges (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nonce TEXT NOT NULL CHECK (length(nonce)=43 AND nonce NOT GLOB '*[^A-Za-z0-9_-]*'),
  issued_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  consumed_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  CHECK (expires_at_ms > issued_at_ms),
  CHECK (expires_at_ms - issued_at_ms <= 300000)
);
CREATE INDEX IF NOT EXISTS compute_enrollment_challenges_owner_expiry_idx
  ON compute_enrollment_challenges(owner_user_id,expires_at_ms);
CREATE TABLE IF NOT EXISTS compute_nodes (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_fingerprint_sha256 TEXT NOT NULL UNIQUE CHECK (length(device_fingerprint_sha256)=64 AND device_fingerprint_sha256 NOT GLOB '*[^a-f0-9]*'),
  public_key_pem TEXT NOT NULL CHECK (length(public_key_pem) BETWEEN 1 AND 2048),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','suspended','revoked')),
  consent_policy_version TEXT NOT NULL CHECK (length(trim(consent_policy_version)) BETWEEN 1 AND 64),
  consented_at_ms INTEGER NOT NULL,
  last_heartbeat_at_ms INTEGER,
  revoked_at_ms INTEGER,
  revoke_reason TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  CHECK ((status <> 'revoked' AND revoked_at_ms IS NULL) OR (status = 'revoked' AND revoked_at_ms IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS compute_nodes_owner_status_idx
  ON compute_nodes(owner_user_id,status,created_at_ms DESC);
CREATE TABLE IF NOT EXISTS compute_node_events (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES compute_nodes(id) ON DELETE RESTRICT,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('enrolled','approved','suspended','revoked','heartbeat')),
  reason TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS compute_node_events_node_created_idx
  ON compute_node_events(node_id,created_at_ms DESC);
`) },
  { id: "0059_compute_node_runtime", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS compute_node_credentials (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES compute_nodes(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash)=64 AND token_hash NOT GLOB '*[^a-f0-9]*'),
  token_prefix TEXT NOT NULL CHECK (length(token_prefix)=12 AND substr(token_prefix,1,4)='axc_' AND substr(token_prefix,5) NOT GLOB '*[^A-Za-z0-9_-]*'),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  expires_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  last_used_at_ms INTEGER,
  revoked_at_ms INTEGER,
  revoke_reason TEXT,
  CHECK ((status = 'active' AND revoked_at_ms IS NULL) OR (status = 'revoked' AND revoked_at_ms IS NOT NULL)),
  CHECK (expires_at_ms > created_at_ms)
);
CREATE INDEX IF NOT EXISTS compute_node_credentials_node_status_idx
  ON compute_node_credentials(node_id, status, created_at_ms DESC);
CREATE UNIQUE INDEX IF NOT EXISTS compute_node_credentials_active_node_idx
  ON compute_node_credentials(node_id) WHERE status = 'active';
CREATE TABLE IF NOT EXISTS compute_node_credential_events (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES compute_nodes(id) ON DELETE CASCADE,
  credential_id TEXT REFERENCES compute_node_credentials(id) ON DELETE SET NULL,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('issued','rotated','revoked')),
  reason TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS compute_node_credential_events_node_created_idx
  ON compute_node_credential_events(node_id, created_at_ms DESC);
CREATE TABLE IF NOT EXISTS compute_node_capabilities (
  node_id TEXT PRIMARY KEY REFERENCES compute_nodes(id) ON DELETE CASCADE,
  agent_version TEXT NOT NULL CHECK (length(trim(agent_version)) BETWEEN 1 AND 64),
  os TEXT NOT NULL CHECK (length(trim(os)) BETWEEN 1 AND 64),
  arch TEXT NOT NULL CHECK (length(trim(arch)) BETWEEN 1 AND 32),
  cpu_cores INTEGER NOT NULL CHECK (cpu_cores >= 0 AND cpu_cores <= 1024),
  ram_mb INTEGER NOT NULL CHECK (ram_mb >= 0 AND ram_mb <= 16777216),
  gpu_count INTEGER NOT NULL CHECK (gpu_count >= 0 AND gpu_count <= 64),
  vram_total_mb INTEGER NOT NULL CHECK (vram_total_mb >= 0 AND vram_total_mb <= 16777216),
  runtimes_json TEXT NOT NULL DEFAULT '[]',
  report_json TEXT NOT NULL,
  observed_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS compute_node_heartbeats (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES compute_nodes(id) ON DELETE CASCADE,
  agent_version TEXT NOT NULL CHECK (length(trim(agent_version)) BETWEEN 1 AND 64),
  available_vram_mb INTEGER NOT NULL CHECK (available_vram_mb >= 0 AND available_vram_mb <= 16777216),
  active_jobs INTEGER NOT NULL CHECK (active_jobs >= 0 AND active_jobs <= 1024),
  load_pct INTEGER NOT NULL CHECK (load_pct >= 0 AND load_pct <= 100),
  state TEXT NOT NULL CHECK (state IN ('idle','busy','degraded')),
  observed_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS compute_node_heartbeats_node_observed_idx
  ON compute_node_heartbeats(node_id, observed_at_ms DESC);
`) },
  { id: "0060_compute_model_registry", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS compute_models (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 2 AND 64 AND id NOT GLOB '*[^a-z0-9._-]*' AND substr(id,1,1) GLOB '[a-z0-9]'),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  version TEXT NOT NULL CHECK (length(version) BETWEEN 1 AND 64 AND version NOT GLOB '*[^A-Za-z0-9._+-]*' AND substr(version,1,1) GLOB '[A-Za-z0-9]'),
  license TEXT NOT NULL CHECK (length(trim(license)) BETWEEN 1 AND 64),
  license_url TEXT CHECK (license_url IS NULL OR (substr(license_url,1,8)='https://' AND length(license_url) <= 500)),
  license_verified INTEGER NOT NULL DEFAULT 0 CHECK (license_verified IN (0,1)),
  license_evidence TEXT CHECK (license_evidence IS NULL OR length(license_evidence) <= 2000),
  artifact_sha256 TEXT CHECK (artifact_sha256 IS NULL OR (length(artifact_sha256)=64 AND artifact_sha256 NOT GLOB '*[^a-f0-9]*')),
  size_bytes INTEGER CHECK (size_bytes IS NULL OR (size_bytes > 0 AND size_bytes <= 1099511627776)),
  context_length INTEGER CHECK (context_length IS NULL OR (context_length > 0 AND context_length <= 10000000)),
  min_vram_mb INTEGER CHECK (min_vram_mb IS NULL OR (min_vram_mb > 0 AND min_vram_mb <= 1000000)),
  runtime TEXT CHECK (runtime IS NULL OR runtime IN ('llama.cpp','vllm')),
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review','approved','disabled')),
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  approved_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  approved_at_ms INTEGER,
  disabled_reason TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  CHECK (
    status <> 'approved' OR (
      license_verified = 1
      AND license_evidence IS NOT NULL
      AND length(trim(license_evidence)) >= 3
      AND artifact_sha256 IS NOT NULL
      AND size_bytes IS NOT NULL
      AND context_length IS NOT NULL
      AND min_vram_mb IS NOT NULL
      AND runtime IS NOT NULL
      AND approved_by_user_id IS NOT NULL
      AND approved_at_ms IS NOT NULL
    )
  )
);
CREATE INDEX IF NOT EXISTS compute_models_status_updated_idx
  ON compute_models(status, updated_at_ms DESC);
CREATE TABLE IF NOT EXISTS compute_model_events (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES compute_models(id) ON DELETE CASCADE,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('registered','updated','approved','disabled')),
  reason TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS compute_model_events_model_created_idx
  ON compute_model_events(model_id, created_at_ms DESC);
`) },
  { id: "0061_compute_jobs", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS compute_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  model_id TEXT NOT NULL REFERENCES compute_models(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued','leased','running','succeeded','failed','cancelled','expired','outcome_unknown'
  )),
  priority INTEGER NOT NULL DEFAULT 0 CHECK (priority BETWEEN -100 AND 100),
  request_json TEXT NOT NULL,
  request_bytes INTEGER NOT NULL CHECK (request_bytes > 0 AND request_bytes <= 65536),
  idempotency_key TEXT CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 128),
  assigned_node_id TEXT REFERENCES compute_nodes(id) ON DELETE SET NULL,
  assigned_credential_id TEXT REFERENCES compute_node_credentials(id) ON DELETE SET NULL,
  lease_token_hash TEXT CHECK (lease_token_hash IS NULL OR (length(lease_token_hash)=64 AND lease_token_hash NOT GLOB '*[^a-f0-9]*')),
  fencing_token INTEGER NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
  lease_expires_at_ms INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 100),
  max_attempts INTEGER NOT NULL DEFAULT 1 CHECK (max_attempts BETWEEN 1 AND 10),
  error_code TEXT CHECK (error_code IS NULL OR length(error_code) <= 64),
  error_message TEXT CHECK (error_message IS NULL OR length(error_message) <= 500),
  result_json TEXT,
  result_bytes INTEGER CHECK (result_bytes IS NULL OR (result_bytes > 0 AND result_bytes <= 1048576)),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  leased_at_ms INTEGER,
  started_at_ms INTEGER,
  completed_at_ms INTEGER,
  CHECK (
    status NOT IN ('leased','running') OR (
      assigned_node_id IS NOT NULL
      AND assigned_credential_id IS NOT NULL
      AND lease_token_hash IS NOT NULL
      AND lease_expires_at_ms IS NOT NULL
      AND attempts > 0
    )
  ),
  CHECK (
    status NOT IN ('succeeded','failed','cancelled','expired','outcome_unknown')
    OR completed_at_ms IS NOT NULL
  ),
  CHECK (status <> 'succeeded' OR result_json IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS compute_jobs_user_idempotency_idx
  ON compute_jobs(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS compute_jobs_queue_idx
  ON compute_jobs(status, priority DESC, created_at_ms ASC) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS compute_jobs_lease_idx
  ON compute_jobs(status, lease_expires_at_ms) WHERE status IN ('leased','running');
CREATE INDEX IF NOT EXISTS compute_jobs_node_status_idx
  ON compute_jobs(assigned_node_id, status, updated_at_ms DESC);
CREATE INDEX IF NOT EXISTS compute_jobs_user_created_idx
  ON compute_jobs(user_id, created_at_ms DESC);
CREATE TABLE IF NOT EXISTS compute_job_events (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES compute_jobs(id) ON DELETE CASCADE,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  node_id TEXT REFERENCES compute_nodes(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'queued','leased','running','succeeded','failed','cancelled','expired','requeued','outcome_unknown'
  )),
  reason TEXT CHECK (reason IS NULL OR length(reason) <= 500),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS compute_job_events_job_created_idx
  ON compute_job_events(job_id, created_at_ms DESC);
`) },
  { id: "0062_compute_artifacts", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS compute_artifacts (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES compute_models(id) ON DELETE CASCADE,
  artifact_sha256 TEXT NOT NULL CHECK (length(artifact_sha256)=64 AND artifact_sha256 NOT GLOB '*[^a-f0-9]*'),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 1099511627776),
  storage_key TEXT NOT NULL CHECK (length(storage_key) BETWEEN 1 AND 512),
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN (
    'pending_review','verified','rejected','revoked'
  )),
  verified_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  verified_at_ms INTEGER,
  rejection_reason TEXT CHECK (rejection_reason IS NULL OR length(rejection_reason) <= 500),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  CHECK (
    status <> 'verified'
    OR (verified_by_user_id IS NOT NULL AND verified_at_ms IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS compute_artifacts_model_sha_idx
  ON compute_artifacts(model_id, artifact_sha256);
CREATE INDEX IF NOT EXISTS compute_artifacts_model_status_idx
  ON compute_artifacts(model_id, status, updated_at_ms DESC);
CREATE INDEX IF NOT EXISTS compute_artifacts_status_idx
  ON compute_artifacts(status, updated_at_ms DESC);
`) },
  { id: "0063_compute_free_quota", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS compute_free_quota_buckets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  window_kind TEXT NOT NULL CHECK (window_kind IN ('daily','monthly')),
  window_start_ms INTEGER NOT NULL,
  window_end_ms INTEGER NOT NULL,
  max_jobs INTEGER NOT NULL CHECK (max_jobs > 0),
  used_jobs INTEGER NOT NULL DEFAULT 0 CHECK (used_jobs >= 0),
  reserved_jobs INTEGER NOT NULL DEFAULT 0 CHECK (reserved_jobs >= 0),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE (user_id, window_kind, window_start_ms),
  CHECK (window_end_ms > window_start_ms),
  CHECK (used_jobs + reserved_jobs <= max_jobs)
);
CREATE INDEX IF NOT EXISTS compute_free_quota_buckets_user_window_idx
  ON compute_free_quota_buckets(user_id, window_kind, window_start_ms DESC);
CREATE INDEX IF NOT EXISTS compute_free_quota_buckets_window_idx
  ON compute_free_quota_buckets(window_kind, window_start_ms DESC);
CREATE TABLE IF NOT EXISTS compute_free_quota_reservations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL UNIQUE REFERENCES compute_jobs(id) ON DELETE CASCADE,
  idempotency_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('reserved','settled','released','outcome_unknown')),
  expires_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS compute_free_quota_reservations_user_status_idx
  ON compute_free_quota_reservations(user_id, status, expires_at_ms);
CREATE INDEX IF NOT EXISTS compute_free_quota_reservations_status_idx
  ON compute_free_quota_reservations(status, expires_at_ms);
CREATE TABLE IF NOT EXISTS compute_free_quota_reservation_buckets (
  reservation_id TEXT NOT NULL REFERENCES compute_free_quota_reservations(id) ON DELETE CASCADE,
  bucket_id TEXT NOT NULL REFERENCES compute_free_quota_buckets(id) ON DELETE RESTRICT,
  PRIMARY KEY (reservation_id, bucket_id)
);
CREATE INDEX IF NOT EXISTS compute_free_quota_reservation_buckets_bucket_idx
  ON compute_free_quota_reservation_buckets(bucket_id);
`) },
  { id: "0064_compute_credits", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS compute_credit_accounts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS compute_credit_rewards (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE REFERENCES compute_jobs(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  node_id TEXT NOT NULL REFERENCES compute_nodes(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK (amount > 0 AND amount <= 1000000),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','credited','rejected','reversed')),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  idempotency_key TEXT CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 128),
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  credited_at_ms INTEGER,
  rejected_at_ms INTEGER,
  reversed_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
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
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('reward','reversal','spend','adjustment')),
  amount INTEGER NOT NULL CHECK (amount <> 0 AND amount BETWEEN -1000000 AND 1000000),
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  reward_id TEXT REFERENCES compute_credit_rewards(id) ON DELETE RESTRICT,
  job_id TEXT REFERENCES compute_jobs(id) ON DELETE RESTRICT,
  node_id TEXT REFERENCES compute_nodes(id) ON DELETE SET NULL,
  idempotency_key TEXT UNIQUE,
  reason TEXT CHECK (reason IS NULL OR length(reason) <= 500),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at_ms INTEGER NOT NULL,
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
`) },
  { id: "0065_model_engine_credential_security", up: sqlite => {
    addColumn(sqlite, "model_engine_credentials", "idempotency_key", "idempotency_key TEXT");
    addColumn(sqlite, "model_engine_credentials", "request_hash", "request_hash TEXT");
    addColumn(sqlite, "model_engine_credentials", "secret_fingerprint", "secret_fingerprint TEXT");
    addColumn(sqlite, "model_engine_credentials", "account_label", "account_label TEXT");
    sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS model_engine_credentials_idempotency_unique ON model_engine_credentials(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL");
    sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS model_engine_credentials_active_provider_unique ON model_engine_credentials(user_id, provider_id) WHERE status = 'active'");
  } },
  { id: "0066_model_engine_requests", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS model_engine_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  access_mode TEXT NOT NULL CHECK (access_mode IN ('free_shared','byok','premium')),
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved','submitted','succeeded','failed','outcome_unknown')),
  credential_id TEXT,
  quota_reservation_id TEXT,
  provider_request_id TEXT,
  usage_json TEXT,
  conversation_id TEXT,
  assistant_message_id TEXT,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS model_engine_requests_user_created_idx
  ON model_engine_requests(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS model_engine_requests_status_created_idx
  ON model_engine_requests(status, created_at);
`) },
];

export function migrateAee(sqlite: Database.Database) {
  sqlite.exec(AEE_DDL);
}

export function getAppliedSqliteMigrations(sqlite: Database.Database): string[] {
  const exists = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get();
  if (!exists) return [];

  return (sqlite.prepare("SELECT id FROM schema_migrations ORDER BY id").all() as Array<{ id: string }>).map(r => r.id);
}

export function migrateSchema(sqlite: Database.Database) {
  sqlite.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const has = sqlite.prepare("SELECT 1 FROM schema_migrations WHERE id=?");
  const mark = sqlite.prepare("INSERT INTO schema_migrations(id, applied_at) VALUES (?, ?)");
  for (const migration of sqliteMigrations) {
    sqlite.transaction(() => {
      if (has.get(migration.id)) return;
      migration.up(sqlite);
      mark.run(migration.id, Date.now());
    }).immediate();
  }
}
