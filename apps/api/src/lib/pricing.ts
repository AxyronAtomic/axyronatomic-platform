/**
 * Single source of truth for commercial plan pricing.
 *
 * The backend resolves the normal price, the active promotional price and the
 * final price. Frontends only render these values; they never compute or send
 * an authoritative price. The same resolved value is used by the public
 * catalog, the dashboard and checkout/invoice creation.
 */

export type OfferRow = {
  id: string;
  plan_id?: string;
  planId?: string;
  label?: string | null;
  promo_price_cents?: number | string;
  promoPriceCents?: number;
  starts_at?: Date | string | number;
  startsAt?: Date | string | number;
  ends_at?: Date | string | number;
  endsAt?: Date | string | number;
  active?: boolean | number;
  code?: string | null;
  max_redemptions?: number | string | null;
  maxRedemptions?: number | null;
};

export type PlanRow = {
  id: string;
  name?: string;
  description?: string | null;
  price_cents?: number | string;
  priceCents?: number;
  currency?: string;
  interval?: string;
  included_credits?: number | string;
  includedCredits?: number;
  active?: boolean | number;
  contractable?: boolean | number;
  sort_order?: number | string;
  sortOrder?: number;
  product_key?: string | null;
  productKey?: string | null;
  features_json?: unknown;
  featuresJson?: unknown;
};

export type ResolvedPrice = {
  normalCents: number;
  finalCents: number;
  discountCents: number;
  currency: string;
  interval: string;
  promo: boolean;
  offerId: string | null;
  offerLabel: string | null;
  offerStartsAt: string | null;
  offerEndsAt: string | null;
};

export function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function truthy(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "t" || value === "true";
}

function timeMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return Date.parse(String(value ?? ""));
}

function isoOrNull(value: unknown): string | null {
  const ms = timeMs(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function planPriceCents(plan: PlanRow): number {
  return num(plan.price_cents ?? plan.priceCents);
}

export function planIncludedCredits(plan: PlanRow): number {
  return num(plan.included_credits ?? plan.includedCredits);
}

export function planInterval(plan: PlanRow): string {
  return String(plan.interval ?? "month").toLowerCase();
}

export function planCurrency(plan: PlanRow): string {
  return String(plan.currency ?? "USD").toUpperCase();
}

export function isPlanPublished(plan: PlanRow): boolean {
  return truthy(plan.active);
}

/**
 * A plan is sellable only when every safety precondition holds. This mirrors
 * the pre-existing guards: it must be published, explicitly contractable, have
 * a measured positive credit allowance, and cannot be annual until monthly
 * credit grants exist.
 */
export function isPlanContractable(plan: PlanRow): boolean {
  return (
    isPlanPublished(plan) &&
    truthy(plan.contractable) &&
    planIncludedCredits(plan) > 0 &&
    planInterval(plan) !== "year"
  );
}

export function parseFeatures(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === "string").slice(0, 50);
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === "string").slice(0, 50);
    } catch {
      return value.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 50);
    }
  }
  return [];
}

export function offerPlanId(offer: OfferRow): string {
  return String(offer.plan_id ?? offer.planId ?? "");
}

export function offerPromoCents(offer: OfferRow): number {
  return num(offer.promo_price_cents ?? offer.promoPriceCents);
}

export function offerMaxRedemptions(offer: OfferRow): number | null {
  const value = offer.max_redemptions ?? offer.maxRedemptions;
  if (value == null) return null;
  const n = num(value);
  return n > 0 ? n : null;
}

export function isOfferActive(offer: OfferRow, now: number): boolean {
  if (!truthy(offer.active)) return false;
  const starts = timeMs(offer.starts_at ?? offer.startsAt);
  const ends = timeMs(offer.ends_at ?? offer.endsAt);
  if (!Number.isFinite(starts) || !Number.isFinite(ends)) return false;
  return now >= starts && now <= ends;
}

/**
 * Pick the best applicable offer. Code-less offers apply automatically; coded
 * offers only apply when the caller supplies a matching code. Exhausted
 * (redemption-limited) offers are excluded so the normal price is charged.
 */
export function selectApplicableOffer(
  offers: OfferRow[],
  planId: string,
  normalCents: number,
  now: number,
  opts: { code?: string | null; exhaustedOfferIds?: Set<string> } = {},
): OfferRow | null {
  const code = opts.code?.trim().toLowerCase() || null;
  const exhausted = opts.exhaustedOfferIds ?? new Set<string>();
  const candidates = offers.filter((offer) => {
    if (offerPlanId(offer) !== planId) return false;
    if (!isOfferActive(offer, now)) return false;
    if (exhausted.has(String(offer.id))) return false;
    const offerCode = offer.code?.trim().toLowerCase() || null;
    if (offerCode && offerCode !== code) return false;
    const promo = offerPromoCents(offer);
    return promo > 0 && promo < normalCents;
  });
  if (!candidates.length) return null;
  candidates.sort((a, b) => offerPromoCents(a) - offerPromoCents(b) || String(a.id).localeCompare(String(b.id)));
  return candidates[0];
}

export function resolvePlanPrice(
  plan: PlanRow,
  offers: OfferRow[],
  now: number = Date.now(),
  opts: { code?: string | null; exhaustedOfferIds?: Set<string> } = {},
): ResolvedPrice {
  const normalCents = planPriceCents(plan);
  const offer = isPlanContractable(plan)
    ? selectApplicableOffer(offers, String(plan.id), normalCents, now, opts)
    : null;
  const finalCents = offer ? offerPromoCents(offer) : normalCents;
  return {
    normalCents,
    finalCents,
    discountCents: Math.max(0, normalCents - finalCents),
    currency: planCurrency(plan),
    interval: planInterval(plan),
    promo: Boolean(offer),
    offerId: offer ? String(offer.id) : null,
    offerLabel: offer ? (offer.label ?? null) : null,
    offerStartsAt: offer ? isoOrNull(offer.starts_at ?? offer.startsAt) : null,
    offerEndsAt: offer ? isoOrNull(offer.ends_at ?? offer.endsAt) : null,
  };
}
