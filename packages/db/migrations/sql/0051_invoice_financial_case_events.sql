ALTER TABLE invoice_financial_cases ADD COLUMN IF NOT EXISTS evidence_reference TEXT;
CREATE TABLE IF NOT EXISTS invoice_financial_case_events (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoice_financial_cases(invoice_id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('opened','evidence_updated','chargeback_won','chargeback_lost','credit_review_completed')),
  external_reference TEXT NOT NULL CHECK (length(trim(external_reference)) BETWEEN 6 AND 200),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 1000),
  evidence_reference TEXT CHECK (evidence_reference IS NULL OR length(trim(evidence_reference)) BETWEEN 6 AND 500),
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  metadata_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoice_financial_case_events_invoice_created_idx
  ON invoice_financial_case_events(invoice_id,created_at DESC);
