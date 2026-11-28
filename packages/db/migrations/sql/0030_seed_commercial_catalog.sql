-- Seed the approved commercial catalog when the production database has no plan rows.
-- Keep included_credits at 0 until the provider-cost calibration is explicitly implemented.
INSERT INTO plans (id, name, price_cents, currency, interval, included_credits, active, created_at)
SELECT '00000000-0000-4000-8000-000000000001', 'Starter', 1900, 'USD', 'month', 0, TRUE, now()
WHERE NOT EXISTS (SELECT 1 FROM plans WHERE lower(name) = 'starter' AND interval = 'month');

INSERT INTO plans (id, name, price_cents, currency, interval, included_credits, active, created_at)
SELECT '00000000-0000-4000-8000-000000000002', 'Starter', 19000, 'USD', 'year', 0, TRUE, now()
WHERE NOT EXISTS (SELECT 1 FROM plans WHERE lower(name) = 'starter' AND interval = 'year');

INSERT INTO plans (id, name, price_cents, currency, interval, included_credits, active, created_at)
SELECT '00000000-0000-4000-8000-000000000003', 'Professional', 4900, 'USD', 'month', 0, TRUE, now()
WHERE NOT EXISTS (SELECT 1 FROM plans WHERE lower(name) = 'professional' AND interval = 'month');

INSERT INTO plans (id, name, price_cents, currency, interval, included_credits, active, created_at)
SELECT '00000000-0000-4000-8000-000000000004', 'Professional', 49000, 'USD', 'year', 0, TRUE, now()
WHERE NOT EXISTS (SELECT 1 FROM plans WHERE lower(name) = 'professional' AND interval = 'year');

INSERT INTO plans (id, name, price_cents, currency, interval, included_credits, active, created_at)
SELECT '00000000-0000-4000-8000-000000000005', 'Advanced', 9900, 'USD', 'month', 0, TRUE, now()
WHERE NOT EXISTS (SELECT 1 FROM plans WHERE lower(name) = 'advanced' AND interval = 'month');

INSERT INTO plans (id, name, price_cents, currency, interval, included_credits, active, created_at)
SELECT '00000000-0000-4000-8000-000000000006', 'Advanced', 99000, 'USD', 'year', 0, TRUE, now()
WHERE NOT EXISTS (SELECT 1 FROM plans WHERE lower(name) = 'advanced' AND interval = 'year');

INSERT INTO plans (id, name, price_cents, currency, interval, included_credits, active, created_at)
SELECT '00000000-0000-4000-8000-000000000007', 'Business', 29900, 'USD', 'month', 0, TRUE, now()
WHERE NOT EXISTS (SELECT 1 FROM plans WHERE lower(name) = 'business' AND interval = 'month');

INSERT INTO plans (id, name, price_cents, currency, interval, included_credits, active, created_at)
SELECT '00000000-0000-4000-8000-000000000008', 'Business', 299000, 'USD', 'year', 0, TRUE, now()
WHERE NOT EXISTS (SELECT 1 FROM plans WHERE lower(name) = 'business' AND interval = 'year');

INSERT INTO plans (id, name, price_cents, currency, interval, included_credits, active, created_at)
SELECT '00000000-0000-4000-8000-000000000009', 'Business Plus', 69900, 'USD', 'month', 0, TRUE, now()
WHERE NOT EXISTS (SELECT 1 FROM plans WHERE lower(name) = 'business plus' AND interval = 'month');

INSERT INTO plans (id, name, price_cents, currency, interval, included_credits, active, created_at)
SELECT '00000000-0000-4000-8000-000000000010', 'Business Plus', 699000, 'USD', 'year', 0, TRUE, now()
WHERE NOT EXISTS (SELECT 1 FROM plans WHERE lower(name) = 'business plus' AND interval = 'year');

UPDATE plans SET price_cents = 1900, currency = 'USD', included_credits = 0, active = TRUE
WHERE lower(name) = 'starter' AND interval = 'month';
UPDATE plans SET price_cents = 19000, currency = 'USD', included_credits = 0, active = TRUE
WHERE lower(name) = 'starter' AND interval = 'year';
UPDATE plans SET price_cents = 4900, currency = 'USD', included_credits = 0, active = TRUE
WHERE lower(name) = 'professional' AND interval = 'month';
UPDATE plans SET price_cents = 49000, currency = 'USD', included_credits = 0, active = TRUE
WHERE lower(name) = 'professional' AND interval = 'year';
UPDATE plans SET price_cents = 9900, currency = 'USD', included_credits = 0, active = TRUE
WHERE lower(name) = 'advanced' AND interval = 'month';
UPDATE plans SET price_cents = 99000, currency = 'USD', included_credits = 0, active = TRUE
WHERE lower(name) = 'advanced' AND interval = 'year';
UPDATE plans SET price_cents = 29900, currency = 'USD', included_credits = 0, active = TRUE
WHERE lower(name) = 'business' AND interval = 'month';
UPDATE plans SET price_cents = 299000, currency = 'USD', included_credits = 0, active = TRUE
WHERE lower(name) = 'business' AND interval = 'year';
UPDATE plans SET price_cents = 69900, currency = 'USD', included_credits = 0, active = TRUE
WHERE lower(name) = 'business plus' AND interval = 'month';
UPDATE plans SET price_cents = 699000, currency = 'USD', included_credits = 0, active = TRUE
WHERE lower(name) = 'business plus' AND interval = 'year';
