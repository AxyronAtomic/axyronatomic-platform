-- Prevent one QvaPay merchant transaction UUID from being attached to multiple local invoices.
-- Existing data must be checked for duplicates before applying this migration to a populated database.
CREATE UNIQUE INDEX IF NOT EXISTS invoices_provider_invoice_unique
  ON invoices(provider_invoice_id)
  WHERE provider_invoice_id IS NOT NULL;
