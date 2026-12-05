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

This is an incremental licensing implementation, not a production-ready activation system. Lease issuance requires both Railway/API environment variables `AXYRON_CORE_LICENSE_PRIVATE_KEY` (Ed25519 PKCS#8 PEM; literal \\n sequences are accepted) and `AXYRON_CORE_LICENSE_KEY_ID`. If either is absent or invalid, the endpoint fails closed with HTTP 503. The private key must remain only in the Platform signing environment; never commit it or put it in CORE. The matching public key must be distributed to CORE through a separately trusted release mechanism. The Core repository now includes a working CLI activation path: `core-activate` opens the system browser and uses OAuth authorization-code + PKCE, registers the local device, requests a signed lease, verifies it against a separately provisioned pinned Ed25519 public-key file, and stores the verified lease in encrypted local state. `serve --require-license --license-public-keys <trusted-key-file>` checks the cached lease at service startup. The activation flow is not yet wired into a finished GUI or signed end-user installer. The client repository now exposes a `CoreLicenseActivationClient.renew()` method that can request and verify a replacement lease for an already registered installation. This is a callable library operation only: no background renewal scheduler, GUI workflow, or automatic renewal before expiry has been wired and validated. Online revocation polling is also not implemented. The OAuth bearer token is returned to the activation flow and held in memory for the request sequence; the client does not persist it. The signed lease and device identity are stored in encrypted local state, but the current secret store uses a local master-key file rather than a hardware-backed OS credential manager. The pinned public-key loader exists, but a production public-key artifact has not been verified as packaged and distributed through the signed release channel. Offline grace is present in signed claims but is intentionally not accepted by the current runtime gate because it does not yet have a positive, authenticated Platform-outage signal. Key rotation/revocation automation, customer-facing device management, production key provisioning, and end-to-end tests remain outstanding. Do not enable paid CORE entitlements or advertise production offline activation until those pieces are completed and validated. The production admin API now fails closed with `core_license_release_not_ready` when the explicit release-readiness flag is absent or the configured signing key is not a valid Ed25519 private key.

The PostgreSQL migration is `0026_core_licensing.sql`; the matching SQLite migration is `0026_core_licensing`.


## Cyber-Core release verification public-key bootstrap

The production API exposes \`GET /api/core/release/public-key\` without account
authentication so a fresh local installer can bootstrap its trust anchor.
The endpoint derives and returns only the Ed25519 public key from the separate
Railway/API secret \`AXYRON_RELEASE_MANIFEST_PRIVATE_KEY\`. It never returns
the private key and never uses \`AXYRON_CORE_LICENSE_PRIVATE_KEY\`.

The Linux, macOS, and Windows Cyber-Core installers fetch this endpoint over
HTTPS, reject redirects, validate the Ed25519 PEM, and write the public key
to the local trust directory. Installation fails closed if the endpoint or
key is unavailable. The local \`verify-release\` command uses that installed
trust anchor by default.

Keep \`AXYRON_RELEASE_MANIFEST_PRIVATE_KEY\` only in the protected Platform
API service environment. It is a release-manifest signing key, not a customer
license key. It must not be copied into the Cyber-Core repository, installer,
client environment, or customer device.

After configuring the secret and deploying the API change, verify the
unauthenticated endpoint returns HTTP 200 with \`algorithm: "Ed25519"\` and a
PEM public key. Then install Cyber-Core on a clean machine and verify the
created trust-anchor file matches the endpoint public key. A 503 response
means the release key is not configured or invalid; do not publish a release
until this is resolved.


## Persistent lease registry (Platform API)

The Platform API now persists one record for each signed lease in `core_license_leases`. The record contains a random `jti`, SHA-256 token hash (never the raw token), owner, installation, subscription, plan, signing key ID, issue/expiry timestamps and revocation metadata. PostgreSQL migration `0053_core_license_leases.sql` and SQLite migration `0053_core_license_leases` create the registry.

- `POST /api/core/installations/:id/lease` signs the lease with a unique `jti` and only returns it after the registry insert succeeds.
- `GET /api/core/installations/:id/lease/status` is owner-authenticated and returns recent lease status plus `entitlementActive`, without disclosing the token or hash. It distinguishes revoked/expired leases from an inactive installation or subscription, allowing a still-eligible account to renew an expired lease without treating it as active.
- `GET /api/admin/core/leases` provides a paginated, searchable admin inventory; `POST /api/admin/core/leases/:leaseId/revoke` revokes one unexpired lease with a required reason and audit record.
- Owner-initiated and administrator installation revocation also revoke all persisted leases and capability grants for that installation.

**Runtime enforcement boundary:** server-side revocation is recorded immediately, but a cached signed token cannot learn that it was revoked without contacting the Platform API. The Core activation client now checks the exact signed JTI against the owner-authenticated status endpoint before caching a new lease and before renewal; confirmed inactive/revoked/expired status clears the local cached lease. `CorePlatformConnection.sync_license()` uses that renewal path. The synchronous local runtime gate still has no bearer token and cannot independently query Platform: the desktop/service lifecycle must invoke an authenticated sync after login and periodically while online. A disconnected device cannot receive an immediate remote revocation signal; offline revocation is not guaranteed.

## Administrative installation revocation and recovery

An installation revoked by an administrator is marked with `revocation_source='admin'`; the owner cannot silently reactivate it by repeating `POST /api/core/installations`. Legacy revoked rows created before the source column are marked `unknown` and also require administrator recovery. Owner-initiated revocations remain re-registerable by that owner.

An administrator can restore a revoked installation through `POST /api/admin/core/installations/:installationId/restore` with a required reason. The API checks the owner's current eligible Core subscription and device limit inside a transaction, records the administrator and reason in audit, and returns `requiresNewLease=true`. Restoration does not resurrect old leases or capability grants: the user must reconnect to obtain a fresh signed lease, and grants must be issued again through the capability-governance flow.

## Revocación de la sesión OAuth de AXYRON-CYBER-CORE

- `POST /api/core/oauth/revoke` requiere un bearer de sesión `core_service` válido.
- La API localiza la familia de refresh vinculada a la sesión autenticada y revoca, dentro de una transacción, todos los refresh tokens y las sesiones de esa familia. No revoca la instalación ni la suscripción del usuario.
- Las sesiones web normales no pueden usar esta ruta; si no existe una familia Core vinculada a la sesión, responde `403 core_service_session_required`.
- Tras una revocación correcta, el bearer utilizado deja de ser válido. El cliente debe borrar su credencial local y solicitar OAuth de nuevo para reconectar.
