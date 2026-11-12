-- Evidence identity/provenance hardening (upgrade from 0011).
-- Separates declared vs verified identity, binds creator to authenticated
-- session, records verifiable attestation/provenance, and makes verification
-- actor/session explicit. Existing rows remain local/untrusted.

-- 0011 made evidence/verification records immutable; upgrades must backfill
-- renamed/new columns on existing rows, so temporarily drop those triggers.
DROP TRIGGER IF EXISTS trg_aee_evidence_immutable ON aee_evidence_records;
DROP TRIGGER IF EXISTS trg_aee_evidence_verifications_immutable ON aee_evidence_verifications;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='aee_evidence_records' AND column_name='provenance_json') THEN
    ALTER TABLE aee_evidence_records RENAME COLUMN provenance_json TO declared_provenance_json;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='aee_evidence_records' AND column_name='executor_identity') THEN
    ALTER TABLE aee_evidence_records RENAME COLUMN executor_identity TO declared_executor_identity;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='aee_evidence_records' AND column_name='generated_by') THEN
    ALTER TABLE aee_evidence_records RENAME COLUMN generated_by TO created_by_actor_id;
  END IF;
END $$;

ALTER TABLE aee_evidence_records ALTER COLUMN declared_executor_identity DROP NOT NULL;
ALTER TABLE aee_evidence_records ADD COLUMN IF NOT EXISTS created_by_session_id text;
UPDATE aee_evidence_records SET created_by_session_id = 'legacy-unverified-session' WHERE created_by_session_id IS NULL;
ALTER TABLE aee_evidence_records ALTER COLUMN created_by_session_id SET NOT NULL;

ALTER TABLE aee_evidence_records ADD COLUMN IF NOT EXISTS declared_generated_by text;
ALTER TABLE aee_evidence_records ADD COLUMN IF NOT EXISTS verified_executor_identity text;
ALTER TABLE aee_evidence_records ADD COLUMN IF NOT EXISTS verified_provenance_json text;
UPDATE aee_evidence_records SET verified_provenance_json = '{}' WHERE verified_provenance_json IS NULL;
ALTER TABLE aee_evidence_records ALTER COLUMN verified_provenance_json SET NOT NULL;

ALTER TABLE aee_evidence_records ADD COLUMN IF NOT EXISTS attestation_json text;
ALTER TABLE aee_evidence_records ADD COLUMN IF NOT EXISTS trust_level text;
UPDATE aee_evidence_records SET trust_level = 'local_untrusted' WHERE trust_level IS NULL;
ALTER TABLE aee_evidence_records ALTER COLUMN trust_level SET NOT NULL;
ALTER TABLE aee_evidence_records ADD COLUMN IF NOT EXISTS attestation_hash text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'aee_evidence_records_trust_level_check') THEN
    ALTER TABLE aee_evidence_records
      ADD CONSTRAINT aee_evidence_records_trust_level_check
      CHECK (trust_level IN ('local_untrusted', 'attested_unverified', 'attested_verified'));
  END IF;
END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='aee_evidence_verifications' AND column_name='verifier_identity') THEN
    ALTER TABLE aee_evidence_verifications RENAME COLUMN verifier_identity TO verifier_actor_id;
  END IF;
END $$;

ALTER TABLE aee_evidence_verifications ADD COLUMN IF NOT EXISTS verifier_session_id text;
UPDATE aee_evidence_verifications SET verifier_session_id = 'legacy-unverified-session' WHERE verifier_session_id IS NULL;
ALTER TABLE aee_evidence_verifications ALTER COLUMN verifier_session_id SET NOT NULL;

-- recreate unique index with new column name if needed
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'aee_evidence_verifications_evidence_id_verifier_identity_targe_key') THEN
    ALTER INDEX aee_evidence_verifications_evidence_id_verifier_identity_targe_key
      RENAME TO aee_evidence_verification_unique;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS aee_evidence_verification_unique
  ON aee_evidence_verifications(evidence_id, verifier_actor_id, target_artifact_id, target_commit_sha);

CREATE INDEX IF NOT EXISTS aee_evidence_trust_idx
  ON aee_evidence_records(trust_level, evidence_class, created_at_ms DESC);
CREATE UNIQUE INDEX IF NOT EXISTS aee_evidence_attestation_hash_unique
  ON aee_evidence_records(attestation_hash) WHERE attestation_hash IS NOT NULL;


-- Recreate immutability triggers (idempotent with 0011 semantics).
CREATE OR REPLACE FUNCTION aee_reject_immutable_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'aee_immutable_record';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_aee_evidence_immutable ON aee_evidence_records;
CREATE TRIGGER trg_aee_evidence_immutable
  BEFORE UPDATE OR DELETE ON aee_evidence_records
  FOR EACH ROW EXECUTE FUNCTION aee_reject_immutable_mutation();
DROP TRIGGER IF EXISTS trg_aee_evidence_verifications_immutable ON aee_evidence_verifications;
CREATE TRIGGER trg_aee_evidence_verifications_immutable
  BEFORE UPDATE OR DELETE ON aee_evidence_verifications
  FOR EACH ROW EXECUTE FUNCTION aee_reject_immutable_mutation();
