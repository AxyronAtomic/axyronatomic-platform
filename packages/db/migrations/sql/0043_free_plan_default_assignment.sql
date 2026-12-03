-- Create the non-billable Free tier and assign it to every account without
-- a currently active paid subscription. Free never receives Cyber-Core access.
INSERT INTO plans (
  id, name, description, price_cents, currency, interval, included_credits,
  active, contractable, sort_order, product_key, features_json, created_at
)
VALUES (
  '00000000-0000-4000-8000-000000000011',
  'Free',
  'Plan gratuito de cuenta. No incluye acceso a Cyber-Core.',
  0, 'USD', 'month', 0, TRUE, FALSE, 0, 'free',
  '{"cyberCore":false}',
  now()
)
ON CONFLICT (id) DO UPDATE SET
  name=EXCLUDED.name,
  description=EXCLUDED.description,
  price_cents=0,
  currency='USD',
  interval='month',
  included_credits=0,
  active=TRUE,
  contractable=FALSE,
  sort_order=0,
  product_key='free',
  features_json='{"cyberCore":false}';

INSERT INTO core_plan_entitlements(plan_id,enabled,max_devices,offline_grace_hours,updated_at)
VALUES ('00000000-0000-4000-8000-000000000011', FALSE, 1, 0, now())
ON CONFLICT (plan_id) DO UPDATE SET enabled=FALSE, max_devices=1, offline_grace_hours=0, updated_at=now();

DELETE FROM core_plan_capability_rules
WHERE plan_id='00000000-0000-4000-8000-000000000011';

UPDATE subscriptions
SET status='expired'
WHERE status IN ('active','past_due')
  AND current_period_end<=now()
  AND plan_id<>'00000000-0000-4000-8000-000000000011';

INSERT INTO subscriptions (id,user_id,plan_id,status,current_period_end,created_at)
SELECT
  'free:' || u.id,
  u.id,
  '00000000-0000-4000-8000-000000000011',
  'active',
  TIMESTAMPTZ '2100-01-01 00:00:00+00',
  now()
FROM users u
WHERE NOT EXISTS (
  SELECT 1
  FROM subscriptions s
  JOIN plans p ON p.id=s.plan_id
  WHERE s.user_id=u.id
    AND s.status IN ('active','past_due')
    AND s.current_period_end>now()
    AND p.id<>'00000000-0000-4000-8000-000000000011'
)
ON CONFLICT (id) DO UPDATE SET
  status='active',
  current_period_end=EXCLUDED.current_period_end,
  plan_id=EXCLUDED.plan_id;
