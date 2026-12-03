# Cyber-Core plan entitlement policy

## Status

This document describes the data foundation introduced by migration `0042_core_plan_capability_entitlements`.
It is **not** a declaration that plan-based authorization is already enforced end to end. Until the runtime policy resolver and all execution gates are connected, existing fail-closed license and capability checks remain authoritative.

## Commercial access boundary

- A newly registered ATOMIC account receives the Free plan through the account/billing default.
- Free does not receive a Cyber-Core entitlement. Its `core_plan_entitlements.enabled` value must remain false (or have no row).
- Cyber-Core activation requires a current, unexpired paid subscription whose plan has an explicitly enabled Core entitlement.
- A canceled, expired, or otherwise ineligible subscription must not retain paid Core permissions through a cached policy snapshot.
- Administrative exceptions must be explicit, scoped, time-bounded where appropriate, and audited.

## Catalog-driven authorization

The source catalog is the Cyber-Core repository's registries, not a hand-written list in the Platform:
- agent IDs and each agent's declared skills and allowed tools come from `AgentRegistry`;
- skill IDs, owning agent, required permissions and allowed tools come from `SkillSpec`;
- tool IDs and tool manifests come from `ToolCatalogRegistry` / the registered tool manifests;
- the catalog currently declares 80 agents and 400 skills; the 70-tool inventory must be taken from the runtime registry, not inferred from domain labels.

Policy rules use subject types `agent`, `skill`, and `tool`, and access levels `none`, `read`, `execute`, and `controlled`. The level is an entitlement ceiling, not a replacement for the Security Kernel's risk, approval, resource-scope, license, and capability-grant checks. A plan must never elevate a tool beyond the tool's own declared risk or required approval.

## Storage added in migration 0042

- `core_plan_capability_rules`: per-plan rule for one catalog subject.
- `core_plan_limits`: per-plan usage and feature limits in validated JSON.
- `core_user_capability_overrides`: per-user administrator exception for a catalog subject.
- `core_user_limit_overrides`: per-user administrator exception for usage limits.

Empty policy tables grant nothing. The migration does not seed any plan, does not enable Free, and does not invent tier assignments.

## Required resolver precedence

1. Confirm current subscription, period end, and `core_plan_entitlements.enabled`.
2. If the plan is not entitled, deny all Cyber-Core activation and execution, regardless of stale grants.
3. Load the plan's capability rules and limits.
4. Apply only active, unexpired administrator overrides for that user; explicit deny must not be accidentally replaced by a broader plan allow.
5. Intersect the result with the live Cyber-Core catalog.
6. Enforce the resulting ceiling at agent selection, skill dispatch, tool dispatch, and resource/action authorization.
7. Enforce period usage, model-credit consumption, storage/retention, concurrency, and security-feature limits at their respective service boundaries.
8. On plan changes, refresh/revoke the local policy snapshot; never trust an expired or stale snapshot to extend access.
9. Audit policy edits, overrides, denials, limit exhaustion, and plan transitions.

## Next implementation gates

- Synchronize and validate the authoritative Core catalog with the Platform without accepting arbitrary client-supplied IDs as trusted catalog entries.
- Add admin CRUD for plan rules, plan limits, and per-user overrides with `billing:manage`, audit records, expiry, and conflict-safe updates.
- Add an authenticated effective-policy endpoint bound to the active subscription and installation.
- Add a signed/verified policy snapshot or authenticated refresh mechanism to the local Core connection.
- Enforce policy in every execution path, not only in UI or catalog listing.
- Add subscription-change invalidation and usage ledgers for period-based limits.
- Validate PostgreSQL and SQLite migrations and end-to-end behavior before enabling paid plans.

No plan's agent/skill/tool matrix should be populated until the exact catalog and its risk metadata have been extracted and reviewed.

## Implemented in the current main-branch changes

- Migration `0042_core_plan_capability_entitlements` adds plan capability rules, plan limits, per-user capability overrides, and per-user limit overrides. SQLite and PostgreSQL definitions are included.
- `GET/PUT /api/admin/core/plan-policies/:planId` lets administrators read and replace plan rules and validated limit profiles. Writes require `billing:manage` and are audited.
- `GET/PUT /api/admin/core/user-policies/:userId` lets administrators read and replace user-specific exceptions. Writes require `billing:manage`, require a reason, support optional expiry, and are audited.
- `GET /api/core/policy?installationId=<uuid>` returns the effective plan rules plus active user overrides, but only for an authenticated owner of an active installation with a current Core-entitled subscription.
- Local Core now fetches this policy during capability refresh. Agent, skill, and tool policy rules are checked as an additional ceiling on explicit per-installation capability grants. A missing/invalid policy snapshot denies execution. A Free/inactive entitlement clears cached grants and is treated as an entitlement denial, not a network outage.

## Still not complete

- The Platform now stores a versioned snapshot of the Core runtime catalog from source commit `4331c07dca80906b674f581d3399fc4f9b913652`: 80 agents, 400 skills, 70 tools, 394 explicit skill-to-tool mappings, and 6 review-required skills. PostgreSQL migration `0044_core_catalog_registry.sql` and SQLite migration `0044_core_catalog_registry` seed it.
- `GET /api/admin/core/catalog` exposes the snapshot. Plan policies and per-user overrides reject unknown IDs, review-required skills, and unclassified tool risks. Capability grants require a catalog-valid agent → skill → tool relationship and matching tool risk; active-external and mutating tools require `controlled_write` plus approval.
- This is a versioned snapshot, not a live automatic cross-repository feed. A reviewed snapshot/migration is required when the Core registries change.
- Durable Core request/execution reservations and concurrency enforcement are now connected to the local agent dispatch boundary. `POST /api/core/usage/reservations` reserves one request and one execution, checks the current plan and per-period quotas inside a user-serialized transaction, and enforces `maxConcurrentExecutions`; `POST /api/core/usage/reservations/:id/settle` closes the reservation idempotently. Reservations older than four hours stop occupying a concurrency slot, while remaining in the period totals. `GET /api/core/usage?installationId=...` returns current usage and remaining quotas.
- Cyber-Core's `CatalogTaskAgent` now reserves usage before dispatch and settles on completion/failure. If the Platform session, usage API, or required limits are unavailable/unconfigured, dispatch fails closed.
- Core-originated NanoGPT chat requests (conversation title prefix `AXYRON-CORE `) require a current paid Core entitlement. Spendable credits come exclusively from the user's shared `credit_ledger` wallet and are reserved through the existing inference credit-reservation flow; `creditsPerPeriod` is not a second credit balance and is not used to cap inference. `modelCostUsdPerPeriod` remains a separate provider-cost ceiling, with `NANOGPT_MAX_COST_USD_PER_REQUEST` as the conservative per-request ceiling. The current chat route performs a read-before-submit preflight against succeeded and in-flight GPU jobs, but does not atomically reserve the period USD ceiling; simultaneous requests can therefore pass the same remaining budget. This concurrency gap remains open and must be closed before treating the period cost limit as race-safe.
- Storage-byte enforcement, log-retention deletion, and advanced-security feature gates are not yet connected to their owning services.
- The catalog snapshot is now validated when creating new grants; previously created grants are not automatically rewritten. Core's local runtime additionally compares each grant's risk against the current local tool-risk catalog and fails closed on a mismatch.
- Free tier assignment is now implemented for email/password registration, Google/GitHub OAuth account creation, and successful password/OAuth logins. Migration `0043_free_plan_default_assignment` seeds the non-billable Free catalog row and backfills users without an active paid subscription.
- Free has an explicit disabled `core_plan_entitlements` row; migration removes any Free plan capability rules. The Core entitlement resolver independently excludes the Free plan, and the admin entitlement and plan-policy endpoints reject attempts to enable Core for it.
- Paid checkout and verified payment settlement ignore the Free subscription when checking for an existing paid subscription. On paid activation, the Free subscription is expired. Administrator assignment of an active paid plan applies the same transition.
- No tests or typechecks were run in this work segment.
- Main-branch commits are configured by the project owner to deploy automatically through Railway. This workflow is intentionally left enabled; no manual deployment is required or initiated here.
- A runtime code review found and corrected a structural defect in `core/platform/capabilities.py`: plan-policy methods had been placed on the grant dataclass instead of `PlatformCapabilitySet`, and grant matching methods were consequently unavailable on the grant type. The correction is committed in Cyber-Core `96be05a8fdc5ba310ad0517ac66314fde124ce99` and `4331c07dca80906b674f581d3399fc4f9b913652`. Static inspection confirms the methods now reside on their intended classes; runtime validation remains pending.


## Free-tier implementation notes

- Stable Free plan ID: `00000000-0000-4000-8000-000000000011`.
- Free subscription IDs are deterministic per account (`free:<userId>`) to make account provisioning idempotent.
- Free is visible in the published catalog but is not contractable through checkout. It has zero included credits and cannot grant Cyber-Core.
- PostgreSQL migration: `packages/db/migrations/sql/0043_free_plan_default_assignment.sql`.
- SQLite migration: `0043_free_plan_default_assignment` in `packages/db/src/migrator.ts`.
- The password registration and login paths and OAuth account completion assign or restore Free within their account/session transaction.
- When a paid subscription is confirmed, the Free subscription is expired in the same settlement transaction. Admin assignment of an active paid subscription does the same.
- No tests, typechecks, or manual deployment actions were run in this work segment. The repository's Railway automatic deployment workflow remains the configured delivery path.

- Core now checks the plan's agent and skill rules before catalog skill dispatch, then checks the exact agent/skill/tool/action/resource grant and tool risk at the executor boundary. Missing policy or a risk mismatch fails closed.

- Stale active/past_due paid subscriptions are marked expired before Free restoration; Free is restored on successful login and immediately after user/admin cancellation. QvaPay and Trust Wallet new-subscription paths exclude Free/expired rows, and verified payment activation expires the Free row.
- Production admin bootstrap scripts also ensure Free assignment. The user Billing UI displays Free without offering renewal or cancellation actions.

- Per-user numeric quota overrides are clamped to the plan ceiling, and advanced-security override features are intersected with the plan's allowed feature list; user overrides cannot widen the purchased plan.
- PostgreSQL migration `0045_core_usage_reservations.sql` and SQLite migration `0045_core_usage_reservations` store durable usage reservations. Usage rows retain their history when an installation is removed.


### Wallet credits and paid model usage

- The user's `credit_ledger` balance is the single spendable wallet balance for paid model usage. Chat inference already checks `ledger().getBalance(userId)` and creates a durable credit reservation through the existing inference ledger before provider execution; settlement records actual consumption/refunds through that same ledger.
- `creditsPerPeriod` is not a separate Core allowance and must not be used to cap inference independently of the wallet. Core inference no longer applies that duplicate per-period credit ceiling. The actual wallet balance and reservation ledger decide whether a paid model request can proceed.
- `modelCostUsdPerPeriod` remains a separate provider-cost safety ceiling, not a second user credit balance.
- Plan checkout currently uses the configured external payment flows (QvaPay/Trust Wallet). Paying for a subscription directly from the user's existing wallet balance is a distinct billing workflow and remains to be implemented; it must debit the same ledger atomically and grant the plan only after the debit is committed. Do not simulate this by changing the displayed balance or by granting subscription credits early.

## Wallet-funded subscription purchases

Subscription purchases may be funded from the same spendable user wallet used for paid model inference. The wallet remains the existing `credit_ledger`; it is not duplicated as a Core-specific credit allowance.

Wallet checkout records a dedicated positive-amount `purchase_plan` ledger entry whose effect on available balance is negative. It is not an administrative adjustment. The debit and subscription activation occur in one transaction, with a user lock in PostgreSQL and an immediate transaction in SQLite. A successful purchase also grants the plan's configured included credits into the same wallet, after the debit and activation are included in that transaction. The operation is idempotent and rolls back as a unit on failure.

USD cents are converted using only `CREDITS_PRICE_CENTS_PER_CREDIT`, with upward rounding to avoid undercharging. If that setting is missing or invalid, wallet checkout is unavailable. QvaPay and Trust Wallet remain alternative payment rails. Source implementation is not equivalent to production verification; no test suite or runtime verification has been run for this addition.

## Wallet checkout ledger integrity follow-up

A subsequent ledger audit found and corrected two compatibility gaps before this flow can be considered ready:

- PostgreSQL's public balance reader now subtracts `purchase_plan` entries, matching the transaction-local balance calculation. This prevents the displayed wallet balance from being overstated after a plan purchase.
- SQLite's append-only ledger integrity trigger now explicitly allows the new ledger type. Forward migration `0046_wallet_plan_debit_ledger` replaces the existing trigger on databases that already applied migration 0005; the fresh-install trigger definition is updated too.
- Wallet checkout rechecks the plan's price, currency, interval and included-credit amount after acquiring the plan lock. If those values changed between catalog read and transaction, it rejects the purchase instead of charging a stale amount.
- Expired paid subscription rows are marked expired in the checkout transaction. Pending Trust Wallet invoices with missing expiry metadata block wallet checkout, matching SQLite's fail-closed behavior.

Still unverified: concurrent promotional-offer redemption across every payment rail and live production behavior. No tests, typechecks, builds, CI or manual database migration were run.
