-- AXYRON ATOMIC core schema (PostgreSQL, versioned). Safe to re-run: IF NOT EXISTS + schema_migrations.
-- Applied only against explicitly configured isolated/test PostgreSQL; never production by this runner.
CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY, email text NOT NULL UNIQUE, password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','blocked')),
  email_verified_at timestamptz, terms_accepted_at timestamptz NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE TABLE IF NOT EXISTS auth_tokens (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), kind text NOT NULL CHECK (kind IN ('email_verify','password_reset')),
  token_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL, used_at timestamptz, created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (id text PRIMARY KEY, email text NOT NULL, ip text NOT NULL, ok boolean NOT NULL, created_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS login_attempts_email_created_idx ON login_attempts(email, created_at);

CREATE TABLE IF NOT EXISTS plans (
  id text PRIMARY KEY, name text NOT NULL, price_cents integer NOT NULL CHECK (price_cents >= 0), currency text NOT NULL DEFAULT 'USD',
  interval text NOT NULL DEFAULT 'month', included_credits integer NOT NULL DEFAULT 0 CHECK (included_credits >= 0), active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), plan_id text NOT NULL REFERENCES plans(id),
  status text NOT NULL CHECK (status IN ('active','past_due','canceled','expired')), current_period_end timestamptz NOT NULL, created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS subscriptions_user_idx ON subscriptions(user_id);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), type text NOT NULL, source text NOT NULL,
  amount integer NOT NULL CHECK (amount >= 0), balance_after integer, ref_type text, ref_id text, idempotency_key text, meta_json jsonb, created_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS credit_ledger_idem ON credit_ledger(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS credit_ledger_user_created_idx ON credit_ledger(user_id, created_at);

CREATE TABLE IF NOT EXISTS invoices (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), kind text NOT NULL CHECK (kind IN ('subscription','credits')),
  amount_cents integer NOT NULL CHECK (amount_cents > 0), currency text NOT NULL DEFAULT 'USD',
  status text NOT NULL CHECK (status IN ('pending','paid','failed','canceled','expired')), provider text NOT NULL DEFAULT 'qvapay',
  provider_invoice_id text, provider_status text, webhook_event_id text, idempotency_key text UNIQUE, meta_json jsonb, created_at timestamptz NOT NULL, paid_at timestamptz
);
CREATE INDEX IF NOT EXISTS invoices_user_created_idx ON invoices(user_id, created_at);
CREATE INDEX IF NOT EXISTS invoices_provider_invoice_idx ON invoices(provider, provider_invoice_id);

CREATE TABLE IF NOT EXISTS gpu_jobs (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), status text NOT NULL, provider text, provider_job_id text,
  estimated_cost_credits integer NOT NULL CHECK (estimated_cost_credits >= 0), reserved_credits integer NOT NULL CHECK (reserved_credits >= 0), consumed_credits integer,
  request_json jsonb NOT NULL, result_json jsonb, error text, last_provider_status text,
  queued_at timestamptz, running_at timestamptz, settled_at timestamptz, canceled_at timestamptz,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS gpu_jobs_user_created_idx ON gpu_jobs(user_id, created_at);
CREATE INDEX IF NOT EXISTS gpu_jobs_status_idx ON gpu_jobs(status);

CREATE TABLE IF NOT EXISTS conversations (id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), title text NOT NULL, created_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS conversations_user_created_idx ON conversations(user_id, created_at);
CREATE TABLE IF NOT EXISTS messages (
  id text PRIMARY KEY, conversation_id text NOT NULL REFERENCES conversations(id), role text NOT NULL CHECK (role IN ('user','assistant','system')),
  content text NOT NULL, gpu_job_id text, created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_conv_created_idx ON messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS audit_log (id text PRIMARY KEY, actor_user_id text, action text NOT NULL, target_type text, target_id text, meta_json jsonb, created_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS audit_log_created_idx ON audit_log(created_at);
