-- Durable, idempotent delivery queue for support administrator notifications.
CREATE TABLE IF NOT EXISTS support_notification_outbox (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (char_length(kind) BETWEEN 1 AND 80),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 500),
  href text NOT NULL CHECK (char_length(href) BETWEEN 1 AND 500),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','delivered','dead_letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_owner text,
  lease_expires_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  CHECK ((status = 'processing' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL) OR status <> 'processing')
);
CREATE INDEX IF NOT EXISTS support_notification_outbox_ready_idx
  ON support_notification_outbox(status, available_at, created_at)
  WHERE status IN ('pending','processing');
CREATE INDEX IF NOT EXISTS support_notification_outbox_lease_idx
  ON support_notification_outbox(lease_expires_at)
  WHERE status = 'processing';
