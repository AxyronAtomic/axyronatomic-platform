# Phase 08 — Object Storage

## Scope and constraints
Portable object storage for checkpoint/artifact payloads. No provider account, paid resource, real credential, real checkpoint, deployment, or VPS mutation is required by this phase.

## Contracts and adapters
- `ObjectStore` in `src/storage/objects.ts`: put/get/head contract.
- `ObjectStorageProvider` in `src/storage/contracts.ts`: multipart lifecycle and manifest contract.
- `S3CompatibleObjectStorage`: AWS Signature Version 4 request adapter; explicit endpoint, bucket and credentials; TLS required except loopback; path-style default.
- `LocalFsObjectStore`: local development/test adapter only.
- `InMemoryObjectStore`: deterministic test adapter.
- `createObjectStore`: explicit driver selection; no silent fallback.

## Transfer state, resumption and receipts
`ResumableObjectTransfers` uses `TransferSessionRepository` as a persistence port. `PostgresTransferSessionRepository` now provides durable PostgreSQL session metadata storage; migration `packages/db/migrations/sql/0005_object_storage_transfers.sql` provisions its table and the SQLite migrator has a matching additive migration for local/dev parity. Construct it with the application's PostgreSQL pool, for example `new PostgresTransferSessionRepository(pool)`. The adapter atomically merges concurrent part records in one SQL statement and scopes reads/updates/cleanup by worker + job. The service authorizes every action, validates part sizes and SHA-256, resumes by re-uploading idempotent part numbers, and refuses completion until all expected parts exist. It writes a receipt only after provider multipart completion and verifies the persisted receipt against downloaded object bytes. The application must still wire this repository into the transfer service; the repository is not silently auto-selected. Lifecycle fencing now leases completion/cleanup ownership, and expiry recovery reconciles an already-committed object/receipt before aborting an expired session.

Cleanup is explicit and scoped: only expired, uploading sessions belonging to the authorized worker/job are aborted. Completed sessions are never cleaned by this operation. Provider lifecycle rules remain recommended as a secondary safety net.

## Signed URLs
`createS3PresignedUrl` creates a method-specific URL for one object key, with a bounded expiry (1 second to 7 days; default 5 minutes). It grants no bucket listing or delete operation. Applications should use short expiries and must perform worker/job authorization before issuing it. For uploads, callers must still verify the final object checksum and size server-side.

## Integrity
SHA-256 is computed over object bytes. ETags are never treated as content hashes. Multipart completion validates remote part checksums where supported; checkpoint manifests and transfer receipts are checked against downloaded bytes before restore/use.

## Portability and limitations
The adapter uses S3-compatible APIs (SigV4, ListParts, checksum headers, multipart operations). S3-compatible vendors differ in checksum support, virtual-host addressing, XML edge cases, object-lock/versioning, and presigned URL policy. A vendor-specific integration test matrix is required before declaring any provider certified. The PostgreSQL repository and schema migrations are implemented, but no live PostgreSQL instance has yet been used to validate migrations or process-restart recovery. No live object-storage provider was exercised in this no-spend phase.

## Required verification before approval
- Run `npm run typecheck -w @axyron/gpu-bridge`.
- Run `npm test -w @axyron/gpu-bridge`.
- Run migration + repository integration tests against an ephemeral PostgreSQL instance.
- Run integration tests against an ephemeral local S3-compatible service (e.g. MinIO) with synthetic bytes only.
- Verify abort/cleanup and process-restart recovery using the PostgreSQL repository wired into the transfer service.
- Review URL expiry, method binding, worker/job authorization, and secret handling.

## Application wiring
The API now constructs one application-owned `ResumableObjectTransfers` service in `apps/api/src/lib/gpu-transfer.ts`. It selects the configured object-storage provider plus the durable SQLite/PostgreSQL transfer-session repository from the active DB runtime and authorizes every transfer action against the worker's job authorization scope. Worker endpoints are exposed at `/api/gpu-bridge/worker/transfers/start`, `/part`, `/complete`, and `/cleanup`.

The `/part` endpoint accepts base64-encoded bytes and uses an explicit 8,000,000-byte JSON-body ceiling so the minimum 5 MiB multipart part size is usable through this route. Larger parts are not guaranteed to fit the JSON/base64 transport; deployments that need larger parts should use a dedicated binary/presigned transfer path rather than weakening the global API body guard.
