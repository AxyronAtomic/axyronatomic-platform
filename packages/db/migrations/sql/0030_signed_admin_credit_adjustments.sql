-- Allow signed amounts only for explicit admin adjustments; preserve non-negative amounts for all other ledger types.
DO $$
DECLARE constraint_row record;
BEGIN
  FOR constraint_row IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'credit_ledger'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%amount >= 0%'
  LOOP
    EXECUTE format('ALTER TABLE credit_ledger DROP CONSTRAINT %I', constraint_row.conname);
  END LOOP;
END $$;

ALTER TABLE credit_ledger
  ADD CONSTRAINT credit_ledger_amount_sign_check
  CHECK (amount >= 0 OR type = 'adjust_admin');
