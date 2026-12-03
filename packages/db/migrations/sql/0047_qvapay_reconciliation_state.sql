CREATE TABLE IF NOT EXISTS qvapay_reconciliation_state (
  invoice_id text PRIMARY KEY REFERENCES invoices(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','reconciled','attention')),
  provider_status text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_checked_at timestamptz,
  reconciled_at timestamptz,
  lease_owner text,
  lease_expires_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS qvapay_reconciliation_due_idx
  ON qvapay_reconciliation_state(status,next_attempt_at,lease_expires_at)
  WHERE status='pending';
