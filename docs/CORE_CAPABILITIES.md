# AXYRON-CORE capability grants

This document describes the implemented Platform/Core capability boundary.

## Runtime contract

A registered CORE installation receives only active, unexpired grants issued by AXYRON ATOMIC:

`user -> installation -> agent -> skill -> tool -> action/resource`

A grant is bound to:

- user
- CORE installation/device
- agent
- skill
- tool
- action
- resource scope
- risk level
- approval requirement
- limits
- expiration

No default grant is created.

## Platform endpoints

Customer-authenticated:

- `GET /api/core/capabilities/installations/:installationId`
  - Returns only active, unexpired grants belonging to the authenticated account and installation.

Administrator, requiring `billing:manage`:

- `GET /api/admin/core/capabilities?userId=...&installationId=...`
- `POST /api/admin/core/capabilities`
- `DELETE /api/admin/core/capabilities/:grantId`

Grant expiry is required and limited to 30 days by the API.

## Revocation

Revocation sets `revoked_at` and writes both:

- `core_capability_events`
- `audit_log`

The customer endpoint stops returning the grant immediately. CORE refreshes the snapshot and its local Platform capability gate fails closed for a missing/revoked grant.

## Enforcement

CORE's `PlatformCapabilitySet` requires an exact agent/skill/tool/action match and scoped resource match. An empty snapshot denies by default.

The catalog runtime checks this gate before constructing the `ToolInvocation`. The existing `AuthorizedToolExecutor` and Security Kernel remain mandatory after that check.

This is defense in depth; Platform grants do not replace the local Policy Engine, license guard, tool permissions, or sandbox.

## Important limitation

CORE now also carries an explicit 400-entry per-skill tool requirement manifest. The manifest is fail-closed: a catalog skill without a declaration cannot be registered. The declarations currently preserve the previous effective tool surface while the next hardening pass narrows each skill to the minimum verified tool set; the broad domain lists remain agent-level metadata and are not used as the skill authorization source.
