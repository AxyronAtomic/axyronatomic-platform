-- Do not expose or sell the commercial catalog while every plan still grants zero credits.
-- Existing subscriptions are left untouched; only new purchases/renewals are guarded by the API.
UPDATE plans
SET active = FALSE
WHERE lower(name) IN ('starter', 'professional', 'advanced', 'business', 'business plus')
  AND included_credits = 0;
