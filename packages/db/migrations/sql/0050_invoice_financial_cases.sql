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
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoice_financial_cases_type_status_idx
  ON invoice_financial_cases(case_type,status,updated_at DESC);
