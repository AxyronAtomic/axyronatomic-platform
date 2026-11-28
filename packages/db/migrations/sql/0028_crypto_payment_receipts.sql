CREATE TABLE IF NOT EXISTS crypto_payment_receipts (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL UNIQUE REFERENCES invoices(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  network TEXT NOT NULL CHECK (network IN ('tron','ethereum','bsc')),
  asset TEXT NOT NULL CHECK (asset IN ('USDT','USDC')),
  tx_hash TEXT NOT NULL,
  token_contract TEXT NOT NULL,
  recipient TEXT NOT NULL,
  amount_raw TEXT NOT NULL,
  amount_usd_cents INTEGER NOT NULL CHECK (amount_usd_cents > 0),
  status TEXT NOT NULL CHECK (status IN ('pending','confirmed','rejected')),
  confirmations INTEGER NOT NULL DEFAULT 0 CHECK (confirmations >= 0),
  block_number BIGINT,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(network, tx_hash)
);
CREATE INDEX IF NOT EXISTS crypto_payment_receipts_user_created_idx
  ON crypto_payment_receipts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS crypto_payment_receipts_status_idx
  ON crypto_payment_receipts(status, updated_at);
