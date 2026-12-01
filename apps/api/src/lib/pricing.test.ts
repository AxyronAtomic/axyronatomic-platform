import test from "node:test";
import assert from "node:assert/strict";
import { resolvePlanPrice, selectApplicableOffer, isPlanContractable, parseFeatures } from "./pricing.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-02T12:00:00Z");

function plan(overrides: Record<string, unknown> = {}) {
  return {
    id: "plan-pro-month",
    name: "Professional",
    price_cents: 4900,
    currency: "USD",
    interval: "month",
    included_credits: 100,
    active: true,
    contractable: true,
    ...overrides,
  } as any;
}

function offer(overrides: Record<string, unknown> = {}) {
  return {
    id: "offer-1",
    plan_id: "plan-pro-month",
    label: "Oferta de lanzamiento",
    promo_price_cents: 3900,
    starts_at: NOW - DAY,
    ends_at: NOW + DAY,
    active: true,
    code: null,
    ...overrides,
  } as any;
}

test("returns the normal price when no offer applies", () => {
  const resolved = resolvePlanPrice(plan(), [], NOW);
  assert.equal(resolved.normalCents, 4900);
  assert.equal(resolved.finalCents, 4900);
  assert.equal(resolved.promo, false);
  assert.equal(resolved.offerId, null);
});

test("applies an active code-less offer during its window", () => {
  const resolved = resolvePlanPrice(plan(), [offer()], NOW);
  assert.equal(resolved.finalCents, 3900);
  assert.equal(resolved.discountCents, 1000);
  assert.equal(resolved.promo, true);
  assert.equal(resolved.offerLabel, "Oferta de lanzamiento");
});

test("ignores expired and future offers", () => {
  const expired = offer({ starts_at: NOW - 3 * DAY, ends_at: NOW - DAY });
  const future = offer({ id: "offer-future", starts_at: NOW + DAY, ends_at: NOW + 2 * DAY });
  assert.equal(resolvePlanPrice(plan(), [expired, future], NOW).finalCents, 4900);
});

test("does not auto-apply a coded offer without the code", () => {
  const coded = offer({ code: "LAUNCH39" });
  assert.equal(resolvePlanPrice(plan(), [coded], NOW).finalCents, 4900);
  assert.equal(resolvePlanPrice(plan(), [coded], NOW, { code: "launch39" }).finalCents, 3900);
});

test("does not raise the normal price when the promo is not below it", () => {
  const notADiscount = offer({ promo_price_cents: 4900 });
  assert.equal(selectApplicableOffer([notADiscount], "plan-pro-month", 4900, NOW), null);
});

test("skips exhausted redemption-limited offers", () => {
  const limited = offer({ max_redemptions: 10 });
  const resolved = resolvePlanPrice(plan(), [limited], NOW, {
    exhaustedOfferIds: new Set(["offer-1"]),
  });
  assert.equal(resolved.finalCents, 4900);
  assert.equal(resolved.promo, false);
});

test("picks the largest discount among applicable offers", () => {
  const smaller = offer({ id: "a", promo_price_cents: 4500 });
  const bigger = offer({ id: "b", promo_price_cents: 3500 });
  assert.equal(resolvePlanPrice(plan(), [smaller, bigger], NOW).finalCents, 3500);
});

test("never applies an offer to a non-contractable plan", () => {
  const unpublished = plan({ active: false });
  assert.equal(resolvePlanPrice(unpublished, [offer()], NOW).finalCents, 4900);
  assert.equal(resolvePlanPrice(plan({ included_credits: 0 }), [offer()], NOW).finalCents, 4900);
  assert.equal(resolvePlanPrice(plan({ interval: "year" }), [offer()], NOW).finalCents, 4900);
});

test("contractable requires published, credits and a sellable interval", () => {
  assert.equal(isPlanContractable(plan()), true);
  assert.equal(isPlanContractable(plan({ contractable: false })), false);
  assert.equal(isPlanContractable(plan({ active: false })), false);
  assert.equal(isPlanContractable(plan({ included_credits: 0 })), false);
  assert.equal(isPlanContractable(plan({ interval: "year" })), false);
});

test("parses features from arrays and JSON strings", () => {
  assert.deepEqual(parseFeatures(["API", "Soporte"]), ["API", "Soporte"]);
  assert.deepEqual(parseFeatures('["API"]'), ["API"]);
  assert.deepEqual(parseFeatures("API, Soporte"), ["API", "Soporte"]);
  assert.deepEqual(parseFeatures(null), []);
});
