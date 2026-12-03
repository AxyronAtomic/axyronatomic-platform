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
