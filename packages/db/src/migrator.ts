import type Database from "better-sqlite3";

function tableExists(sqlite: Database.Database, name: string) {
  return Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function addColumn(sqlite: Database.Database, table: string, column: string, definition: string) {
  if (!tableExists(sqlite, table)) return;
  const columns = sqlite.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>;
  if (!columns.some(c => c.name === column)) sqlite.exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${definition}`);
}

const migrations: Array<{ id: string; up: (sqlite: Database.Database) => void }> = [
  { id: "0001_base", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  email_verified_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS user_sessions_user_idx ON user_sessions(user_id);
`) },
  { id: "0002_auth", up: sqlite => sqlite.exec(`
CREATE INDEX IF NOT EXISTS users_email_idx ON users(email);
`) },
  { id: "0003_aee", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS aee_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  result_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_jobs_status_idx ON aee_jobs(status);
`) },
  { id: "0004_gpu_jobs", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS gpu_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  provider_job_id TEXT,
  status TEXT NOT NULL,
  model TEXT,
  request_json TEXT NOT NULL,
  response_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS gpu_jobs_status_idx ON gpu_jobs(status);
`) },
  { id: "0005_billing", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_invoice_id TEXT,
  status TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS invoices_user_idx ON invoices(user_id);
`) },
  { id: "0006_catalog", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS model_catalog (
  id TEXT PRIMARY KEY,
  provider_model_id TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  context_window INTEGER,
  input_price_per_million_micros INTEGER,
  output_price_per_million_micros INTEGER,
  cache_read_price_per_million_micros INTEGER,
  cache_write_price_per_million_micros INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS model_catalog_enabled_idx ON model_catalog(enabled);
`) },
  { id: "0007_chat", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_user_idx ON conversations(user_id);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages(conversation_id,created_at);
`) },
  { id: "0008_core", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS core_licenses (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  license_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`) },
  { id: "0009_admin_audit", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  meta_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_log_created_idx ON audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_target_idx ON audit_log(target_type,target_id,created_at DESC);
`) },
  { id: "0010_rate_limit", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
`) },
  { id: "0011_aee_events", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS aee_events (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_events_created_idx ON aee_events(created_at DESC);
`) },
  { id: "0012_inference", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS inference_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  status TEXT NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost_cents INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS inference_jobs_user_idx ON inference_jobs(user_id);
CREATE INDEX IF NOT EXISTS inference_jobs_created_idx ON inference_jobs(created_at DESC);
`) },
  { id: "0013_gpu_bridge", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS gpu_workers (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  status TEXT NOT NULL,
  metadata_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`) },
  { id: "0014_user_settings", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
);
`) },
  { id: "0015_sessions_indexes", up: sqlite => sqlite.exec(`
CREATE INDEX IF NOT EXISTS user_sessions_expires_idx ON user_sessions(expires_at);
`) },
  { id: "0016_billing_events", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS billing_events (
  id TEXT PRIMARY KEY,
  invoice_id TEXT REFERENCES invoices(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS billing_events_invoice_idx ON billing_events(invoice_id,created_at DESC);
`) },
  { id: "0017_core_usage", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS core_usage (
  id TEXT PRIMARY KEY,
  license_id TEXT REFERENCES core_licenses(id) ON DELETE SET NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  units INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS core_usage_user_idx ON core_usage(user_id,created_at DESC);
`) },
  { id: "0018_admin_controls", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS admin_controls (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`) },
  { id: "0019_webhooks", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(provider,external_id)
);
CREATE INDEX IF NOT EXISTS webhook_events_status_idx ON webhook_events(status);
`) },
  { id: "0020_admin_sessions", up: sqlite => sqlite.exec(`
CREATE INDEX IF NOT EXISTS user_sessions_user_expires_idx ON user_sessions(user_id,expires_at);
`) },
  { id: "0021_model_pricing", up: sqlite => sqlite.exec(`
ALTER TABLE model_catalog ADD COLUMN IF NOT EXISTS billing_unit TEXT;
`) },
  { id: "0022_inference_ledger", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  amount INTEGER NOT NULL,
  balance_after INTEGER,
  source TEXT NOT NULL,
  source_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS credit_ledger_user_created_idx ON credit_ledger(user_id,created_at DESC);
`) },
  { id: "0023_user_last_login", up: sqlite => sqlite.exec(`
CREATE INDEX IF NOT EXISTS user_sessions_user_created_idx ON user_sessions(user_id,created_at DESC);
`) },
  { id: "0024_admin_ops", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS admin_ops (
  id TEXT PRIMARY KEY,
  admin_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  payload_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_ops_created_idx ON admin_ops(created_at DESC);
`) },
  { id: "0025_admin_email_verification", up: sqlite => sqlite.exec(`
CREATE INDEX IF NOT EXISTS user_email_verified_idx ON users(email_verified_at);
`) },
  { id: "0026_admin_permissions", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS admin_permissions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,permission)
);
CREATE INDEX IF NOT EXISTS admin_permissions_permission_idx ON admin_permissions(permission);
`) },
  { id: "0027_admin_alerts", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS admin_alerts (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  severity TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`) },
  { id: "0028_support_tickets", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS support_tickets_user_idx ON support_tickets(user_id,updated_at DESC);
CREATE TABLE IF NOT EXISTS support_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  is_internal INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS support_messages_ticket_idx ON support_messages(ticket_id,created_at);
`) },
  { id: "0029_admin_dashboard", up: sqlite => sqlite.exec(`
CREATE INDEX IF NOT EXISTS inference_jobs_status_created_idx ON inference_jobs(status,created_at DESC);
`) },
  { id: "0030_seed_commercial_catalog", up: sqlite => sqlite.exec(`
INSERT OR IGNORE INTO model_catalog(id,provider_model_id,display_name,context_window,input_price_per_million_micros,output_price_per_million_micros,cache_read_price_per_million_micros,cache_write_price_per_million_micros,enabled,created_at,updated_at)
SELECT 'nano:' || provider_model_id,provider_model_id,display_name,context_window,input_price_per_million_micros,output_price_per_million_micros,cache_read_price_per_million_micros,cache_write_price_per_million_micros,enabled,created_at,updated_at
FROM model_catalog
WHERE provider_model_id IS NOT NULL AND provider_model_id <> '';
`) },
  { id: "0030_signed_admin_credit_adjustments", up: sqlite => sqlite.exec(`
CREATE TABLE IF NOT EXISTS admin_credit_adjustments (
  id TEXT PRIMARY KEY,
  admin_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_credit_adjustments_user_created_idx ON admin_credit_adjustments(user_id,created_at DESC);
`) },
  { id: "0031_deactivate_uncalibrated_commercial_plans", up: sqlite => sqlite.exec(`
UPDATE model_catalog
SET enabled=0, updated_at=CAST(strftime('%s','now') AS INTEGER)*1000
WHERE provider_model_id IS NOT NULL
  AND provider_model_id <> ''
  AND (
    input_price_per_million_micros IS NULL OR input_price_per_million_micros < 0
    OR output_price_per_million_micros IS NULL OR output_price_per_million_micros < 0
    OR cache_read_price_per_million_micros IS NULL OR cache_read_price_per_million_micros < 0
    OR cache_write_price_per_million_micros IS NULL OR cache_write_price_per_million_micros < 0
  );
`) },
  { id: "0032_chat_submission_idempotency", up: sqlite => {
    addColumn(sqlite, "gpu_jobs", "idempotency_key", "idempotency_key TEXT");
    addColumn(sqlite, "gpu_jobs", "request_hash", "request_hash TEXT");
    sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS gpu_jobs_user_idempotency_unique ON gpu_jobs(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL");
  } },
  { id: "0033_chat_conversation_idempotency", up: sqlite => {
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
];

export function migrateSchema(sqlite: Database.Database) {
  sqlite.pragma("foreign_keys = ON");
  sqlite.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const has = sqlite.prepare("SELECT 1 FROM schema_migrations WHERE id=?");
  const mark = sqlite.prepare("INSERT INTO schema_migrations(id, applied_at) VALUES (?, ?)");
  for (const migration of migrations) {
    if (has.get(migration.id)) continue;
    sqlite.transaction(() => {
      migration.up(sqlite);
      mark.run(migration.id, Date.now());
    })();
  }
}

export function appliedMigrations(sqlite: Database.Database) {
  return (sqlite.prepare("SELECT id FROM schema_migrations ORDER BY id").all() as Array<{ id: string }>).map(r => r.id);
}
