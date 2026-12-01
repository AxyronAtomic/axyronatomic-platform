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

The current catalog data defines 400 skills but does not yet carry an explicit per-skill tool list in its source manifest. The runtime now has the required enforcement boundary, but a production grant can only authorize the exact skill/tool pair that is issued by Platform. Existing broad domain defaults must not be treated as production authorization.
