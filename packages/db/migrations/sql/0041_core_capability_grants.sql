-- AXYRON-CORE explicit per-installation capability grants.
CREATE TABLE IF NOT EXISTS core_capability_grants (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  installation_id text NOT NULL REFERENCES core_installations(id) ON DELETE CASCADE,
  agent_id text NOT NULL,
  skill_id text NOT NULL,
  tool_id text NOT NULL,
  action text NOT NULL,
  resource text NOT NULL,
  risk_level text NOT NULL DEFAULT 'read_only'
    CHECK (risk_level IN ('read_only','proposal','controlled_write')),
  approval_required boolean NOT NULL DEFAULT false,
  limits_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS core_capability_grants_installation_idx
  ON core_capability_grants(installation_id, revoked_at, expires_at);
CREATE INDEX IF NOT EXISTS core_capability_grants_user_idx
  ON core_capability_grants(user_id, revoked_at, expires_at);
CREATE INDEX IF NOT EXISTS core_capability_grants_agent_skill_tool_idx
  ON core_capability_grants(agent_id, skill_id, tool_id, action);

CREATE TABLE IF NOT EXISTS core_capability_events (
  id text PRIMARY KEY,
  grant_id text REFERENCES core_capability_grants(id) ON DELETE SET NULL,
  user_id text REFERENCES users(id) ON DELETE SET NULL,
  installation_id text REFERENCES core_installations(id) ON DELETE SET NULL,
  actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN ('granted','revoked','expired','consumed')),
  meta_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS core_capability_events_installation_idx
  ON core_capability_events(installation_id, created_at DESC);
