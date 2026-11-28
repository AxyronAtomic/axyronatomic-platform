-- Activate the approved commercial subscription catalog without inventing credit allowances.
-- Credit allowances remain 0 until provider-cost calibration is completed.
UPDATE plans
SET price_cents = 1900, currency = 'USD', interval = 'month', included_credits = 0, active = TRUE
WHERE lower(name) = 'starter' AND interval = 'month';

UPDATE plans
SET price_cents = 19000, currency = 'USD', interval = 'year', included_credits = 0, active = TRUE
WHERE lower(name) = 'starter' AND interval = 'year';

UPDATE plans
SET price_cents = 4900, currency = 'USD', interval = 'month', included_credits = 0, active = TRUE
WHERE lower(name) = 'professional' AND interval = 'month';

UPDATE plans
SET price_cents = 49000, currency = 'USD', interval = 'year', included_credits = 0, active = TRUE
WHERE lower(name) = 'professional' AND interval = 'year';

UPDATE plans
SET price_cents = 9900, currency = 'USD', interval = 'month', included_credits = 0, active = TRUE
WHERE lower(name) = 'advanced' AND interval = 'month';

UPDATE plans
SET price_cents = 99000, currency = 'USD', interval = 'year', included_credits = 0, active = TRUE
WHERE lower(name) = 'advanced' AND interval = 'year';

UPDATE plans
SET price_cents = 29900, currency = 'USD', interval = 'month', included_credits = 0, active = TRUE
WHERE lower(name) = 'business' AND interval = 'month';

UPDATE plans
SET price_cents = 299000, currency = 'USD', interval = 'year', included_credits = 0, active = TRUE
WHERE lower(name) = 'business' AND interval = 'year';

UPDATE plans
SET price_cents = 69900, currency = 'USD', interval = 'month', included_credits = 0, active = TRUE
WHERE lower(name) = 'business plus' AND interval = 'month';

UPDATE plans
SET price_cents = 699000, currency = 'USD', interval = 'year', included_credits = 0, active = TRUE
WHERE lower(name) = 'business plus' AND interval = 'year';
