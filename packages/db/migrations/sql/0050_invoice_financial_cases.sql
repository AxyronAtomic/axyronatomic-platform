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

-- Backfill refunds already recorded before this table existed so a later
-- chargeback cannot create a second financial case for the same invoice.
INSERT INTO invoice_financial_cases
  (invoice_id,case_type,status,external_reference,reason,support_ticket_id,created_by,updated_by,ledger_id,created_at,updated_at)
SELECT i.id,'refund',
       CASE WHEN i.meta_json->'refund'->>'status'='pending_credit_review'
            THEN 'pending_credit_review' ELSE 'recorded_externally' END,
       i.meta_json->'refund'->>'reference',
       i.meta_json->'refund'->>'reason',
       (SELECT r.ticket_id FROM support_refund_requests r
        WHERE r.invoice_id=i.id
          AND r.external_refund_reference=i.meta_json->'refund'->>'reference'
        ORDER BY r.updated_at DESC LIMIT 1),
       (SELECT u.id FROM users u WHERE u.id=i.meta_json->'refund'->>'createdBy' LIMIT 1),
       (SELECT u.id FROM users u WHERE u.id=i.meta_json->'refund'->>'finalizedBy' LIMIT 1),
       NULLIF(i.meta_json->'refund'->>'ledgerId',''),
       COALESCE(i.paid_at,i.created_at),COALESCE(i.paid_at,i.created_at)
FROM invoices i
WHERE jsonb_typeof(i.meta_json->'refund')='object'
  AND i.meta_json->'refund'->>'status' IN ('pending_credit_review','recorded_externally')
  AND length(trim(COALESCE(i.meta_json->'refund'->>'reference',''))) BETWEEN 6 AND 200
  AND length(trim(COALESCE(i.meta_json->'refund'->>'reason',''))) BETWEEN 3 AND 1000
ON CONFLICT (invoice_id) DO NOTHING;
