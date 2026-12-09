-- AXYRON AI Model Engine: credential replay protection and BYOK secret fingerprinting.
-- Additive only: four nullable columns plus two partial unique indexes. No existing
-- column is altered, no credential row is rewritten and no secret material is stored
-- here. `secret_fingerprint` is a non-reversible digest used to detect key rotation.
--
-- Pre-deploy check (read-only): the partial unique index
-- model_engine_credentials_active_provider_unique fails if a user already has more
-- than one 'active' credential for the same provider.
--   SELECT user_id, provider_id, count(*)
--   FROM model_engine_credentials WHERE status = 'active'
--   GROUP BY user_id, provider_id HAVING count(*) > 1;
ALTER TABLE model_engine_credentials ADD COLUMN IF NOT EXISTS idempotency_key text;
ALTER TABLE model_engine_credentials ADD COLUMN IF NOT EXISTS request_hash text;
ALTER TABLE model_engine_credentials ADD COLUMN IF NOT EXISTS secret_fingerprint text;
ALTER TABLE model_engine_credentials ADD COLUMN IF NOT EXISTS account_label text;

-- One credential may be recorded per (user, idempotency key); keyless legacy rows stay valid.
CREATE UNIQUE INDEX IF NOT EXISTS model_engine_credentials_idempotency_unique
  ON model_engine_credentials(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- At most one active credential per (user, provider); revoked rows are unconstrained.
CREATE UNIQUE INDEX IF NOT EXISTS model_engine_credentials_active_provider_unique
  ON model_engine_credentials(user_id, provider_id)
  WHERE status = 'active';
