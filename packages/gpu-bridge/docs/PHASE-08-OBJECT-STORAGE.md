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
`ResumableObjectTransfers` uses `TransferSessionRepository` as a persistence port. A production integration must implement this port transactionally in the selected durable database and enforce uniqueness/optimistic concurrency. The service binds each session to worker + job, authorizes every action, validates part sizes and SHA-256, resumes by re-uploading idempotent part numbers, and refuses completion until all expected parts exist. It writes a receipt only after provider multipart completion and verifies the persisted receipt against downloaded object bytes.

Cleanup is explicit and scoped: only expired, uploading sessions belonging to the authorized worker/job are aborted. Completed sessions are never cleaned by this operation. Provider lifecycle rules remain recommended as a secondary safety net.

## Signed URLs
`createS3PresignedUrl` creates a method-specific URL for one object key, with a bounded expiry (1 second to 7 days; default 5 minutes). It grants no bucket listing or delete operation. Applications should use short expiries and must perform worker/job authorization before issuing it. For uploads, callers must still verify the final object checksum and size server-side.

## Integrity
SHA-256 is computed over object bytes. ETags are never treated as content hashes. Multipart completion validates remote part checksums where supported; checkpoint manifests and transfer receipts are checked against downloaded bytes before restore/use.

## Portability and limitations
The adapter uses S3-compatible APIs (SigV4, ListParts, checksum headers, multipart operations). S3-compatible vendors differ in checksum support, virtual-host addressing, XML edge cases, object-lock/versioning, and presigned URL policy. A vendor-specific integration test matrix is required before declaring any provider certified. The generic session repository is a port, not a concrete DB adapter; durable persistence wiring is still required. No live provider was exercised in this no-spend phase.

## Required verification before approval
- Run `npm run typecheck -w @axyron/gpu-bridge`.
- Run `npm test -w @axyron/gpu-bridge`.
- Run integration tests against an ephemeral local S3-compatible service (e.g. MinIO) with synthetic bytes only.
- Verify abort/cleanup and process-restart recovery using a durable repository implementation.
- Review URL expiry, method binding, worker/job authorization, and secret handling.
