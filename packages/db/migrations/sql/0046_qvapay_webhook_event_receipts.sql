CREATE TABLE IF NOT EXISTS provider_webhook_events (
  id bigserial PRIMARY KEY,
  provider text NOT NULL,
  event_key text NOT NULL,
  payload_hash char(64) NOT NULL,
  invoice_id text REFERENCES invoices(id) ON DELETE SET NULL,
  event_status text NOT NULL CHECK (event_status IN ('pending','paid','cancelled')),
  outcome text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider,event_key)
);
CREATE INDEX IF NOT EXISTS provider_webhook_events_invoice_idx ON provider_webhook_events(invoice_id,received_at DESC);
