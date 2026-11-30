-- Extend the support outbox to deliver customer-facing support events durably.
ALTER TABLE support_notification_outbox
  ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'admins',
  ADD COLUMN IF NOT EXISTS recipient_user_id text REFERENCES users(id) ON DELETE CASCADE;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'support_notification_outbox'::regclass
      AND conname = 'support_notification_outbox_audience_check'
  ) THEN
    ALTER TABLE support_notification_outbox
      ADD CONSTRAINT support_notification_outbox_audience_check
      CHECK (
        (audience = 'admins' AND recipient_user_id IS NULL)
        OR (audience = 'user' AND recipient_user_id IS NOT NULL)
      );
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS support_notification_outbox_recipient_idx
  ON support_notification_outbox(recipient_user_id, created_at)
  WHERE audience = 'user';
