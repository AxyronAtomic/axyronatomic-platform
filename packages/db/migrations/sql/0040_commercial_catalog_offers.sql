-- Commercial catalog edition: plan metadata + time-boxed offers.
-- `active` means published/visible; `contractable` is the independent sell gate.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS contractable boolean NOT NULL DEFAULT false;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS product_key text;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS features_json jsonb;

UPDATE plans SET product_key = lower(name) WHERE product_key IS NULL;
-- Never auto-activate: sellability stays fail-closed for unpublished, credit-less or annual plans.
UPDATE plans
SET contractable = (active AND included_credits > 0 AND lower(interval) <> 'year')
WHERE contractable = false;

CREATE TABLE IF NOT EXISTS plan_offers (
  id text PRIMARY KEY,
  plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  label text NOT NULL,
  promo_price_cents integer NOT NULL CHECK (promo_price_cents > 0),
  original_price_cents integer NOT NULL CHECK (original_price_cents > 0),
  discount_type text NOT NULL DEFAULT 'fixed' CHECK (discount_type IN ('percent','fixed')),
  discount_value integer NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  active boolean NOT NULL DEFAULT true,
  code text,
  max_redemptions integer CHECK (max_redemptions IS NULL OR max_redemptions > 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS plan_offers_plan_active_idx ON plan_offers(plan_id, active, starts_at, ends_at);
