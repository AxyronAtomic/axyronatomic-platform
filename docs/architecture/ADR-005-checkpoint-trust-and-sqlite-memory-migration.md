# ADR-005: Checkpoint trust, object-storage recovery, and SQLite memory migration gate

- **Status:** Proposed audit findings; no provider, database, or runtime behavior changed by this document.
- **Date:** 2026-11-11
- **Scope:** GPU Bridge checkpoint integrity/recovery and AEE SQLite memory versioning.
- **Related:** ADR-001, ADR-004, `packages/gpu-bridge/src/checkpoints/storage.ts`, `packages/gpu-bridge/src/checkpoints/integrity.ts`, `packages/gpu-bridge/src/storage/s3-compatible.ts`, `packages/db/src/aee/sqlite/unit-of-work.ts`, `packages/db/src/migrator.ts`.

## 1. Executive findings

Static inspection found two material readiness gaps:

1. **Checkpoint hashes currently prove byte consistency against a manifest, not manifest authenticity.** The checkpoint object and its adjacent JSON manifest are stored in the same object-storage trust domain. If an actor can replace both, they can replace the bytes and recompute the manifest hash. The current SHA-256 verification detects accidental corruption and object/manifest mismatch, but it is not a signature, trusted-root, or immutability guarantee.
2. **SQLite AEE memory version creation is fail-closed in a normally migrated database.** The repository requires a full unique index on `(namespace, kind, key, version)`, but the current SQLite migrator creates only a non-unique lookup index. The adapter tests create the unique index manually inside the test, so they do not prove that the normal migration path enables memory writes. Without a separately created unique index, `createNextVersion` returns an `unavailable` persistence error.

Neither finding is proof of data corruption. Both are blockers to claiming production-ready checkpoint trust or working AEE memory persistence.

## 2. Checkpoint integrity: what is and is not guaranteed

### Existing protections observed

- Object keys reject absolute paths, traversal segments, backslashes, empty segments, and control characters.
- Upload validates job/checkpoint identifiers, byte count, step, chunk sizing, and multipart count.
- Multipart chunks are SHA-256 checked; completion size and digest are compared with the locally computed values.
- Incomplete multipart uploads are aborted best-effort.
- The completed object is read back and checked for size and SHA-256.
- A JSON manifest is written and read back byte-for-byte.
- Manifest parsing validates core fields and multipart part coverage.
- Restore verifies the object against the supplied manifest before returning bytes.
- The S3-compatible adapter uses TLS except for localhost, signed requests, checksums, bounded request timeouts, and rejects redirects.

These controls provide useful transfer integrity and corruption detection.

### Trust boundary limitation

The adjacent manifest is not independently trusted. `readTrainingCheckpointManifest` retrieves it from the same object store as the checkpoint and verifies the checkpoint against the digest contained in that manifest. There is no signature, independently protected database record, append-only audit anchor, or enforced object version/retention reference in this path.

Therefore the current flow does **not** establish:
- who created or authorized a checkpoint;
- whether the manifest was replaced by an actor with write access to the bucket;
- whether the object is the exact version originally committed by the worker;
- whether the checkpoint belongs to the currently authorized job/worker;
- whether an older valid checkpoint was replayed as the latest checkpoint.

### Required future trust model

Before checkpoint recovery is treated as production-grade:

1. Persist a trusted checkpoint record in the authoritative job database, including job ID, worker/session identity, checkpoint ID, step, object key, byte count, SHA-256, creation time, and provider version ID where supported.
2. Append an immutable audit event for checkpoint acceptance. The database record/audit chain must not be writable by the worker credential.
3. Verify the worker's current job authorization, allowed checkpoint action, job state, and checkpoint step monotonicity before accepting a new record.
4. On recovery, compare the object and manifest to the independently stored trusted record. The adjacent manifest is a discovery hint, not the trust root.
5. Use object versioning or retention/object-lock where the selected provider supports it; record and retrieve the exact version. Define a portable alternative where it does not.
6. Define rollback/replay policy explicitly: which older checkpoints are eligible, who can select them, and how recovery records the choice.
7. Separate credentials: workers may write only to their job-scoped object prefix; they must not overwrite trusted database records or another worker's checkpoints.
8. Add adversarial tests for replacement of both object and manifest, stale-version replay, cross-job key reuse, unauthorized worker, non-monotonic step, and concurrent checkpoint acceptance.

A signature can supplement this design, but a signing key stored beside the object is not an independent trust anchor. Key custody, rotation, and verification must be specified.

## 3. Large-checkpoint scalability limitation

The current upload API accepts the entire checkpoint as one `Uint8Array`. Multipart upload slices this already-materialized buffer; it does not stream from disk or a file handle. Verification then reads the completed object back into memory, and the S3-compatible multipart adapter may also download the completed object to compute a digest when provider metadata omits SHA-256.

This design is reasonable for small tests and bounded checkpoints, but it is not evidence of scalability for large model checkpoints. Before large-scale training, add a streaming/file-backed interface with incremental SHA-256, bounded-memory multipart transfer, resumable part state, and provider conformance tests. State memory overhead separately from model/optimizer memory.

## 4. S3-compatible provider validation gap

The changed checkpoint tests use `MockCloudObjectStorage`; no S3-compatible provider test file is included in this PR's changed-file set. Static inspection of the S3 adapter is not equivalent to exercising a real S3-compatible service.

Required validation before production use:
- disposable MinIO or another explicitly supported provider integration environment;
- SigV4 path-style and virtual-host-style request tests;
- multipart upload/list-parts/checksum/completion/abort tests;
- providers that omit SHA-256 metadata after multipart completion;
- HTTP 200 XML completion-error response;
- missing object, truncated object, wrong metadata, and interrupted upload;
- timeout, redirect rejection, endpoint and bucket configuration validation;
- no credential values in logs or error messages;
- large-object bounded-memory measurement.

No live provider account, credentials, bucket, or storage spend is authorized by this ADR.

## 5. SQLite memory unique-index migration gap

### Observed mismatch

- `createSqliteAeeUnitOfWorkFactory` checks for a non-partial unique index whose columns are exactly `namespace,kind,key,version`.
- `memory.createNextVersion` fails closed when that index is absent.
- The normal SQLite schema migration currently creates `aee_memory_lookup_idx` as a non-unique index over the same columns.
- The adapter test named around memory version allocation manually executes `CREATE UNIQUE INDEX aee_memory_version_unique ...` before testing concurrent writes.
- Consequently, the test proves the repository behavior **after a manually supplied unique index**, not that `migrateSchema` provisions the invariant.

### Safe remediation plan

Do not blindly add a unique index to an existing database. First provide a read-only preflight that reports duplicate groups and their affected row IDs without changing data.

Then:
1. If duplicates exist, stop and produce a reviewed, explicit remediation plan. Never delete, merge, renumber, or rewrite memory records automatically.
2. If no duplicates exist, add an additive/versioned migration that creates the unique index.
3. Make migration failure explicit and actionable; do not silently skip the constraint.
4. Add a migration integration test that starts from the pre-change schema and verifies the unique index is present after the normal migration sequence.
5. Add a migration test with duplicate rows proving the migration fails without mutating or deleting those rows.
6. Keep the repository's runtime index check as defense in depth.
7. Verify the same uniqueness and concurrency semantics in the future PostgreSQL adapter.

No migration is added by this ADR because existing database contents have not been inspected and this repository path must not assume an empty database.

## 6. Other SQLite transaction observations

- The adapter uses a dedicated connection, `BEGIN IMMEDIATE`, a per-factory queue, and an in-process database-path queue shared across symlink aliases.
- Busy/locked contention is retried asynchronously with a bounded five-second wait.
- Repositories are guarded against use after the unit-of-work callback resolves.
- Callback rejection rolls back; close drains queued work.
- These are code-level properties only; the associated tests have not been executed in this review.
- The unit-of-work contract explicitly forbids external side effects inside transaction callbacks. The adapter cannot technically prevent a caller from awaiting network/filesystem work in a callback; callers and service reviews must enforce the boundary.
- The adapter's transaction options parameter is currently ignored. SQLite `BEGIN IMMEDIATE` provides a serializing writer transaction, but the implementation should either document that both declared isolation options map to this behavior or reject unsupported options rather than silently implying distinct isolation modes.

## 7. Acceptance gates

Checkpoint recovery is not production-ready until independent trust anchoring, worker/job authorization, replay policy, streaming transfer, and provider integration tests are implemented and verified.

SQLite AEE memory is not functionally verified on the normal migration path until the unique-index migration/preflight gap is resolved and migration tests prove it.

All tests and provider checks above remain pending. This ADR changes documentation only and authorizes no database migration, object-store mutation, training, GPU use, deployment, or spending.


## 8. Additional memory record integrity checks

The current SQLite `createNextVersion` path allocates the next integer version under its transaction, but the adapter does not validate that the supplied `parentId` equals the current latest record's ID (or is null when no previous version exists). It also accepts `contentHash` as an arbitrary string rather than validating a documented digest format. The repository contract should make the parent/concurrency semantics explicit.

Before enabling memory writes:
- Require the caller to provide an expected previous version (including explicit null for the first version), or define and test a deliberate server-side compare-and-swap policy.
- Derive the parent ID from the latest record inside the transaction, or reject any supplied parent ID that does not match it.
- Validate the content hash against the selected algorithm and canonical serialization version; do not accept an arbitrary string as a verified digest.
- Test first-version parent null, correct parent linkage, stale parent/version, arbitrary hash, malformed hash, and concurrent writers using independent connections.

These checks are separate from the unique-index migration. A unique index guarantees uniqueness of version tuples; it does not guarantee correct parent lineage or trustworthy content hashes.
