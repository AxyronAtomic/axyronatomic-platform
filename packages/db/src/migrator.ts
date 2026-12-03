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
  OR NEW.type NOT IN ('grant_subscription','grant_purchase','reserve','consume','release','refund','adjust_admin')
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
