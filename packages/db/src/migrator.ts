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
  { id: "0006_object_storage_transfers", up: sqlite => sqlite.exec("CREATE TABLE IF NOT EXISTS gpu_transfer_sessions (\n  id TEXT PRIMARY KEY,\n  worker_id TEXT NOT NULL,\n  job_id TEXT NOT NULL,\n  object_key TEXT NOT NULL,\n  upload_id TEXT NOT NULL,\n  total_bytes INTEGER NOT NULL CHECK (total_bytes > 0),\n  expected_sha256 TEXT NOT NULL CHECK (length(expected_sha256) = 64),\n  part_size_bytes INTEGER NOT NULL CHECK (part_size_bytes >= 5242880),\n  parts_json TEXT NOT NULL DEFAULT '[]',\n  status TEXT NOT NULL CHECK (status IN ('uploading', 'completed', 'aborted')),\n  created_at TEXT NOT NULL,\n  updated_at TEXT NOT NULL,\n  expires_at TEXT NOT NULL\n);\nCREATE INDEX IF NOT EXISTS gpu_transfer_sessions_expiry_idx\n  ON gpu_transfer_sessions (worker_id, job_id, expires_at, id)\n  WHERE status = 'uploading';") },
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
