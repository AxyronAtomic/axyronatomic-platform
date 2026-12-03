-- A refund request is a support case; only an authorized administrator may decide it.
CREATE TABLE IF NOT EXISTS support_refund_requests (
  ticket_id text PRIMARY KEY REFERENCES support_tickets(id) ON DELETE CASCADE,
  invoice_id text NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','refund_pending_credit_review','refunded')),
  request_reason text NOT NULL CHECK (char_length(request_reason) BETWEEN 10 AND 2000),
  decision_reason text,
  decided_by text REFERENCES users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  external_refund_reference text,
  refunded_by text REFERENCES users(id) ON DELETE SET NULL,
  refunded_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS support_refund_requests_active_invoice_idx
  ON support_refund_requests(invoice_id) WHERE status IN ('pending','approved','refund_pending_credit_review');
CREATE INDEX IF NOT EXISTS support_refund_requests_status_created_idx
  ON support_refund_requests(status,created_at DESC);
