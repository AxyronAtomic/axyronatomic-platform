CREATE TABLE IF NOT EXISTS subscription_period_revocations (
  invoice_id TEXT PRIMARY KEY REFERENCES invoices(id) ON DELETE RESTRICT,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 500),
  external_refund_reference TEXT NOT NULL CHECK (length(trim(external_refund_reference)) BETWEEN 6 AND 200),
  revoked_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (period_end > period_start)
);
CREATE INDEX IF NOT EXISTS subscription_period_revocations_lookup_idx
  ON subscription_period_revocations(subscription_id,period_start,period_end);
