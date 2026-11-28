# Commercial plan and margin policy

Status: proposal / not approved for public activation. This document does not publish plans, set credit quantities, or enable paid inference.

## User-approved price points

All prices are USD. Annual pricing is the equivalent of ten monthly payments (two months discounted).

| Segment | Plan | Monthly | Annual |
|---|---|---:|---:|
| Individual | Starter | $19 | $190 |
| Individual | Professional | $49 | $490 |
| Individual | Advanced | $99 | $990 |
| Business | Business | $299 | $2,990 |
| Business | Business Plus | $699 | $6,990 |
| Enterprise | Enterprise | Custom | Custom |

## Benefit design that does not overpromise

Use one shared product capability set until feature entitlements are implemented and tested. Differentiate tiers by a measured monthly credit allowance and, only when technically enforced, higher concurrency/priority/support commitments.

Customer-facing value proposition:
- Starter: entry tier for occasional individual use; authenticated access to the platform and a recurring credit allowance.
- Professional: regular professional use; a larger recurring credit allowance.
- Advanced: intensive individual workflows; a larger recurring credit allowance than Professional.
- Business: team/business purchasing tier only after team administration and seat controls exist; until then, describe it as a higher-volume business subscription, not team management.
- Business Plus: higher-volume business tier; do not promise dedicated capacity, SLA, or priority execution until those are provisioned and monitored.
- Enterprise: custom scope and quote; do not promise custom SLA, dedicated infrastructure, compliance certifications, or support response times without a signed service definition.

Do not advertise unlimited inference, guaranteed GPU availability, priority execution, team seats, device limits, offline CORE licensing, or support SLAs unless the corresponding entitlement and enforcement are implemented.

## Credit allowance and margin formula

Do not copy the admin form's default of 100 credits. A credit is not a cost unit until it is calibrated against actual provider usage.

For each verified workload class, record:
- provider invoice and currency;
- billable runtime/units;
- compute, storage, network, taxes and provider fees;
- successful output and actual credits consumed/refunded.

Calculate the fully loaded cost per billable credit from measured production/test workloads:
`C = (compute + storage + network + taxes + provider fees) / net billable credits`

For a target gross margin `M` and payment fee rate `F`, the maximum safe credit allowance for a plan price `P` is bounded by:
`allowance <= P * (1 - F) * (1 - M) / C`

This is an upper bound before fixed operating costs, refunds, chargebacks, support, taxes not included in C, and risk reserve. Subtract those costs before approving an allowance. Calculate separate caps for each workload class if their cost differs. Use a conservative percentile or worst-case budget, not only the average.

No credit quantity is approved until C and F are evidenced with real invoices/settlement data. If no verified workload cost exists, keep paid inference disabled and do not sell credits.

## Billing and annual-plan safety gates

The current subscription invoice path grants `included_credits` when a subscription payment is settled. Confirm the intended semantics before setting annual plan credits: if the value is granted once at annual purchase, it must represent the entire annual allowance, not a monthly allowance. Prefer monthly credit grants across an annual subscription term, with idempotent period keys, expiry/rollover policy, and cancellation/refund handling, before selling annual plans with recurring monthly allowances.

Trust Wallet payments are customer-initiated transfers, not automatic recurring debits. Do not describe them as automatic renewal. QvaPay recurring collection must also not be advertised until an actual recurring mandate/charge integration is verified.

## Release gates

1. Verify the provider's actual price schedule and obtain a real test/production invoice without starting unapproved paid work.
2. Verify inference usage metering, reservation, settlement, refunds, failed jobs, and maximum-loss caps end to end.
3. Set a credit unit price and per-plan allowance from measured cost and payment fees; document the evidence.
4. Implement and test monthly allowance grants for annual subscriptions, or clearly define one-time annual credit grants.
5. Implement and test any tier-specific feature/seat/concurrency/priority entitlements before advertising them.
6. Create plans inactive first, validate public display and checkout in a non-production/test path, then publish only after a separate release review.
7. Keep CORE entitlements disabled until CORE's local license verifier, secure lease persistence, revocation, installer activation, and E2E checks are production-ready.

## Annual discount

Annual prices are exactly ten times the monthly price. The public UI may state “2 months included” / “equivalent to 16.7% off” only if the annual credit allowance and service period are delivered consistently over the full year.
