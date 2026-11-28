-- AXYRON-CORE commercial entitlement and per-customer installation registry.
CREATE TABLE IF NOT EXISTS core_plan_entitlements (
  plan_id text PRIMARY KEY REFERENCES plans(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  max_devices integer NOT NULL DEFAULT 1 CHECK (max_devices BETWEEN 1 AND 100),
  offline_grace_hours integer NOT NULL DEFAULT 72 CHECK (offline_grace_hours BETWEEN 0 AND 720),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS core_installations (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subscription_id text NOT NULL REFERENCES subscriptions(id),
  device_id text NOT NULL,
  device_name text NOT NULL,
  platform text NOT NULL CHECK (platform IN ('windows','linux','macos')),
  core_version text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE(user_id, device_id)
);
CREATE INDEX IF NOT EXISTS core_installations_user_status_idx ON core_installations(user_id,status);
CREATE INDEX IF NOT EXISTS core_installations_subscription_idx ON core_installations(subscription_id,status);
