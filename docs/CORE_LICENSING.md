# AXYRON-CORE licensing foundation

This change adds the first server-side licensing boundary for customer-owned AXYRON-CORE installations. CORE remains installed and executed on the customer's machine; this API only manages account entitlement and registered devices.

## Data model

- `core_plan_entitlements`: explicit opt-in mapping from an existing ATOMIC subscription plan to CORE, including maximum active devices and configured offline-grace duration.
- `core_installations`: customer-owned device registrations, scoped by account, with platform, CORE version, last-seen time, and revocation state.

No existing subscription plan is implicitly entitled to CORE. Entitlements are disabled until an administrator explicitly enables them.

## Authenticated customer API

All routes require the existing ATOMIC account bearer session.

- `GET /api/core/license`: returns active/inactive entitlement, subscription expiry, device limit, configured grace duration, and registered installations.
- `POST /api/core/installations`: registers or refreshes an installation. Request fields: `deviceId` (UUID generated and persisted by the client), `deviceName`, `platform` (`windows`, `linux`, `macos`), `coreVersion` (semver).
- `DELETE /api/core/installations/:id`: revokes an installation owned by the authenticated account.

Registration is denied unless the account has an active, unexpired subscription whose plan is explicitly entitled to CORE. Active-device limits are enforced transactionally. A customer can revoke an old device and then register a replacement.

## Administrator API

Requires the existing `billing:manage` permission.

- `GET /api/admin/core/plan-entitlements`
- `PUT /api/admin/core/plan-entitlements/:planId`

Request body:

```json
{
  "enabled": true,
  "maxDevices": 2,
  "offlineGraceHours": 72
}
```

All entitlement changes are written to the existing audit log with the administrator actor.

## Important release boundary

This is the entitlement and device-registry foundation, not the final offline license protocol. It does **not** yet issue cryptographically signed offline license leases, implement the CORE-side client adapter, publish installers, or enforce the configured grace period on the local runtime. Do not advertise offline activation as complete until a signed lease format, key rotation/revocation strategy, and CORE client verification are implemented and tested.

The PostgreSQL migration is `0026_core_licensing.sql`; the matching SQLite migration is `0026_core_licensing`.
