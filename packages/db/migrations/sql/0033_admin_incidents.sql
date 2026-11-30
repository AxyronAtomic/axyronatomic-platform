CREATE TABLE IF NOT EXISTS admin_incidents (
  id text PRIMARY KEY,
  title text NOT NULL CHECK (char_length(title) BETWEEN 5 AND 200),
  severity text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high','critical')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','resolved')),
  description text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 10000),
  source text NOT NULL DEFAULT 'admin',
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

CREATE INDEX IF NOT EXISTS admin_incidents_status_updated_idx
  ON admin_incidents(status, updated_at DESC);

CREATE INDEX IF NOT EXISTS admin_incidents_created_idx
  ON admin_incidents(created_at DESC);
