# Plan entitlements audit

**Status:** architecture audit; no customer-facing entitlement promises are approved by this document.

## Purpose

Identify which capabilities can be safely attached to subscription tiers without inventing limits or changing the existing pay-as-you-go credit model.

## Verified current behavior

| Area | Current enforcement | Safe conclusion |
|---|---|---|
| Authentication | Authenticated session and active account are required on chat/inference routes | Account access is enforced independently of subscription tier |
| Inference spend | Chat checks the user's credit balance and reserves credits before dispatch | Credits, not subscription status, currently gate paid inference |
| Provider execution | A global ALLOW_PAID_GPU_EXECUTION flag gates provider-backed execution | This is an operational kill switch, not a per-plan entitlement |
| Model selection | Chat obtains one authorized model configuration from server configuration | No per-plan model catalog or model entitlement is currently enforced |
| Job history | Users can list up to 100 of their own jobs | This is an API response cap, not a plan quota |
| Conversations | Users can list up to 200 of their own conversations | This is an API response cap, not a plan quota |
| Subscription | Billing stores plan, status and current period end | Subscription lifecycle exists, but it is not a general feature-entitlement engine |
| CORE licensing | Separate CORE-specific entitlement checks exist | Do not reuse CORE licensing tables for ATOMIC SaaS feature flags |
| Training / worker infrastructure | Worker and training resources are separate operational subsystems | No verified customer-facing tier limits or guaranteed capacity are established |

## Important billing implications

1. Do not require an active subscription for every inference request: that would silently break legitimate credit-funded/pay-as-you-go use.
2. Do not describe the global paid-GPU flag as plan-based priority, guaranteed capacity, or a concurrency entitlement.
3. Do not convert API pagination/list caps into advertised subscription limits.
4. Do not promise access to multiple models, premium models, team seats, training jobs, dedicated GPUs, priority queues, offline CORE activation, SLA, or support levels until the corresponding enforcement and operational capacity exist.
5. The separate CORE license entitlement system remains isolated from general ATOMIC plan entitlements.

## Recommended entitlement contract

Before implementation, define a versioned, server-authoritative entitlement vocabulary. Each entitlement must have:
- a stable machine key;
- a typed value (boolean, integer limit, or allowlisted set);
- explicit semantics for absent values (deny or not applicable);
- a server-side enforcement point;
- a test proving both allowed and denied cases;
- a migration and rollback plan for existing subscriptions.

Do not add an empty generic entitlement table or expose arbitrary JSON as if it were enforced. First map each approved commercial benefit to an existing server capability and a measurable operational limit.

## Implementation sequence

1. Preserve credit-funded inference as the baseline until a separate product decision changes it.
2. Choose the first real plan-differentiated capability only after its implementation and cost can be measured. Candidate areas to evaluate are model allowlists, per-user concurrent jobs, team seats, and training-job access; none is approved by this audit.
3. Add schema/migrations for only the approved entitlement types, including PostgreSQL and SQLite paths.
4. Enforce entitlements at the API boundary, not only in the web UI.
5. Snapshot or otherwise define how entitlement changes affect existing active subscriptions.
6. Add tests for active, expired, canceled, past-due, missing-plan, and downgraded subscriptions.
7. Only then publish plan benefits and enable paid plan catalog entries.

## Release status

- No plan limits or feature promises were added.
- No subscription or customer data was changed.
- No payment or plan activation was performed.
- Annual positive-credit plans now use `includedCredits` as the monthly allowance. The payment webhook grants month 0 atomically after verified settlement, and the PostgreSQL maintenance runner grants months 1–11 with durable per-subscription/per-term/per-month idempotency. Production startup fails closed unless `AXYRON_ANNUAL_CREDIT_GRANTS_ENABLED=true`. Cancellation stops future grants because the scheduler only processes active subscriptions.
