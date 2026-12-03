-- Plan-derived Cyber-Core permissions and audited per-user overrides.
-- Empty rule sets grant nothing. Runtime enforcement remains fail-closed.
CREATE TABLE IF NOT EXISTS core_plan_capability_rules (
  plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN ('agent','tool','skill')),
  subject_id text NOT NULL,
  access_level text NOT NULL CHECK (access_level IN ('none','read','execute','controlled')),
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(plan_id, subject_type, subject_id)
);
CREATE INDEX IF NOT EXISTS core_plan_capability_rules_subject_idx
  ON core_plan_capability_rules(subject_type, subject_id, enabled);
CREATE TABLE IF NOT EXISTS core_plan_limits (
  plan_id text PRIMARY KEY REFERENCES plans(id) ON DELETE CASCADE,
  limits_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS core_user_capability_overrides (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN ('agent','tool','skill')),
  subject_id text NOT NULL,
  access_level text NOT NULL CHECK (access_level IN ('none','read','execute','controlled')),
  enabled boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  reason text NOT NULL,
  created_by text NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id, subject_type, subject_id)
);
CREATE INDEX IF NOT EXISTS core_user_capability_overrides_expiry_idx
  ON core_user_capability_overrides(user_id, expires_at);
CREATE TABLE IF NOT EXISTS core_user_limit_overrides (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  limits_json jsonb NOT NULL,
  expires_at timestamptz,
  reason text NOT NULL,
  created_by text NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
