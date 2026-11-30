CREATE TABLE IF NOT EXISTS admin_ip_blocks (
  id text PRIMARY KEY,
  ip text NOT NULL UNIQUE,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_ip_blocks_created_idx
  ON admin_ip_blocks(created_at DESC);
