-- Persisted per-model administrative overrides for the NanoGPT catalog.
-- Absence of a row means "enabled" (catalog default); only explicit rows can change that.
-- The automatic selection model ("auto-model") can never be overridden.
CREATE TABLE IF NOT EXISTS admin_model_overrides (
  model_id text PRIMARY KEY
    CHECK (char_length(model_id) BETWEEN 1 AND 180 AND model_id <> 'auto-model'),
  enabled boolean NOT NULL,
  reason text CHECK (reason IS NULL OR char_length(reason) <= 500),
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
