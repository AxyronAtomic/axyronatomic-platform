CREATE TABLE IF NOT EXISTS admin_settings (
  id text PRIMARY KEY,
  maintenance_enabled boolean NOT NULL DEFAULT false,
  maintenance_message text NOT NULL DEFAULT 'El servicio está temporalmente en mantenimiento. Inténtalo de nuevo más tarde.',
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO admin_settings(id)
VALUES ('global')
ON CONFLICT (id) DO NOTHING;
