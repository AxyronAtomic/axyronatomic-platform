-- AXYRON ATOMIC core schema (PostgreSQL-ready, additive/idempotent where safe). NOT executed against production.
CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY, email text NOT NULL UNIQUE, password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')), status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','blocked')),
  email_verified_at timestamptz, terms_accepted_at timestamptz NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE TABLE IF NOT EXISTS auth_tokens (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), kind text NOT NULL CHECK (kind IN ('email_verify','password_reset')),
  token_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL, used_at timestamptz, created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (id text PRIMARY KEY, email text NOT NULL, ip text NOT NULL, ok boolean NOT NULL, created_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS plans (id text PRIMARY KEY, name text NOT NULL, price_cents integer NOT NULL, currency text NOT NULL DEFAULT 'USD', interval text NOT NULL DEFAULT 'month', included_credits integer NOT NULL DEFAULT 0, active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS subscriptions (id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), plan_id text NOT NULL REFERENCES plans(id), status text NOT NULL, current_period_end timestamptz NOT NULL, created_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS credit_ledger (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), type text NOT NULL, source text NOT NULL,
  amount integer NOT NULL CHECK (amount >= 0), balance_after integer, ref_type text, ref_id text, idempotency_key text, meta_json jsonb, created_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS credit_ledger_idem ON credit_ledger(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS invoices (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), kind text NOT NULL, amount_cents integer NOT NULL CHECK (amount_cents > 0),
  currency text NOT NULL DEFAULT 'USD', status text NOT NULL, provider text NOT NULL DEFAULT 'qvapay', provider_invoice_id text, provider_status text,
  webhook_event_id text, idempotency_key text UNIQUE, meta_json jsonb, created_at timestamptz NOT NULL, paid_at timestamptz
);
CREATE TABLE IF NOT EXISTS gpu_jobs (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), status text NOT NULL, provider text, provider_job_id text,
  estimated_cost_credits integer NOT NULL, reserved_credits integer NOT NULL, consumed_credits integer, request_json jsonb NOT NULL,
  result_json jsonb, error text, last_provider_status text, queued_at timestamptz, running_at timestamptz, settled_at timestamptz, canceled_at timestamptz,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), title text NOT NULL, created_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS messages (id text PRIMARY KEY, conversation_id text NOT NULL REFERENCES conversations(id), role text NOT NULL, content text NOT NULL, gpu_job_id text, created_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log (id text PRIMARY KEY, actor_user_id text, action text NOT NULL, target_type text, target_id text, meta_json jsonb, created_at timestamptz NOT NULL);
