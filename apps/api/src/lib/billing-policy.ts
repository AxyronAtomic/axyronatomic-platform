/**
 * Annual subscriptions currently use a single settlement-time credit grant.
 * Positive annual allowances must remain blocked until monthly grants are
 * scheduled with period-level idempotency and cancellation/refund semantics.
 */
export function annualCreditGrantBlocked(interval: string, includedCredits: number): boolean {
  return interval.toLowerCase() === "year" && Number.isSafeInteger(includedCredits) && includedCredits > 0;
}
