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
- `POST /api/core/installations/:id/lease`: issues a compact Ed25519-signed lease for an active installation. The token is bound to the account, subscription, plan, installation, and device; it expires after at most 24 hours or at subscription expiry, whichever comes first.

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

All entitlement changes are written to the existing audit log with the administrator actor. In production, enabling a plan is additionally blocked unless `AXYRON_CORE_LICENSE_RELEASE_READY=true` is explicitly configured and the API can parse the Ed25519 signing key identified by `AXYRON_CORE_LICENSE_KEY_ID`. Set the readiness flag only after the signed installer/release path and matching pinned public-key distribution have been reviewed; it is an operational release attestation, not a substitute for those checks.

## Important release boundary

This is an incremental licensing implementation, not a production-ready activation system. Lease issuance requires both Railway/API environment variables `AXYRON_CORE_LICENSE_PRIVATE_KEY` (Ed25519 PKCS#8 PEM; literal \\n sequences are accepted) and `AXYRON_CORE_LICENSE_KEY_ID`. If either is absent or invalid, the endpoint fails closed with HTTP 503. The private key must remain only in the Platform signing environment; never commit it or put it in CORE. The matching public key must be distributed to CORE through a separately trusted release mechanism. The Core repository now contains a strict Ed25519 lease verifier, but the local runtime does not yet call it, persist leases or clock state securely, poll for revocation, or integrate activation with the installer/service. Offline grace is represented in signed claims but is not yet enforced by the running product. Key rotation/revocation automation, customer-facing device management, production key provisioning, and end-to-end tests remain outstanding. Do not enable paid CORE entitlements or advertise production offline activation until those pieces are completed and validated. The production admin API now fails closed with `core_license_release_not_ready` when the explicit release-readiness flag is absent or the configured signing key is not a valid Ed25519 private key.

The PostgreSQL migration is `0026_core_licensing.sql`; the matching SQLite migration is `0026_core_licensing`.
