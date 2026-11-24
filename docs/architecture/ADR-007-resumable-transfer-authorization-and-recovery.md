# ADR-007: Resumable GPU transfer authorization and cross-store recovery

- **Status:** Proposed; implementation and provider conformance tests required
- **Date:** 2026-11-11
- **Scope:** Resumable multipart object transfers and their PostgreSQL session repository

## Context

Static review of `ResumableObjectTransfers`, `PostgresTransferSessionRepository`, and the S3-compatible provider found that the transfer orchestration spans two independent systems: the session database and an object-storage provider. The current orchestration performs remote effects before persisting the corresponding terminal session state. Recovery therefore treats the object provider as an independent durable participant and reconciles committed bytes/receipts before cleanup.

## Finding 1 — Authorization is checked before, not fenced with, remote transfer effects

`start`, `resumePart`, `complete`, and `cleanupExpired` call the injected `TransferAuthorizer` before loading/updating the transfer session and before object-store operations. A worker/job authorization can be revoked after this check but before a remote multipart operation completes.

The PostgreSQL repository does conditionally persist part metadata only while the matching worker/job session remains uploading and unexpired. That prevents stale metadata updates, but it cannot undo a part already accepted by object storage.

**Decision:** Transfer authorization must be bound to a durable transfer operation claim/fencing token, not only a preflight boolean. Revalidation must occur at each state transition, and revoked/expired operations must not be allowed to finalize a receipt.

## Finding 2 — Completion and cleanup have cross-store race windows

`complete` currently:
1. Reads an uploading session.
2. Completes the remote multipart upload.
3. Reads back and hashes the committed object.
4. Writes and verifies a receipt object.
5. Only then changes the database session to completed.

`cleanupExpired` similarly aborts the remote multipart upload before persisting the aborted state. Concurrent completion, cleanup, or duplicate completion calls can therefore perform remote effects before one database update wins. A failed final database update can leave an object or receipt without a matching terminal session state.

The database repository's `update` is conditional on `status='uploading'`, but the external object-store effect is outside that conditional update. A SQL transaction cannot atomically commit an S3 multipart operation.

**Decision:** Model completion and cleanup as recoverable fenced operations. The implementation now persists an operation (`complete` or `cleanup`), owner token, and lease before remote calls, with conditional terminal writes. This prevents a second operation from racing an active owner; expired operation leases can be reclaimed. Cross-store execution remains at-least-once/reconcilable rather than exactly-once.

## Required remediation

- Add explicit durable operation fencing for `uploading -> complete|cleanup -> completed|aborted`, with owner and lease expiry. The underlying terminal status remains compatible with existing deployments.
- Bind each claim to transfer ID, worker ID, job ID, operation, expiry, and a unique owner token; reject stale owners on every metadata write.
- Revalidate current worker/job authorization before claiming and before final receipt issuance. Revocation must prevent new claims and finalization, while in-flight operations enter a recoverable state.
- Make part upload intents and provider receipts reconcilable after process interruption. A remote part that succeeds while metadata persistence fails must be discoverable and safe to retry.
- Make completion idempotent: verify the committed object and receipt, then finalize the DB state using the current claim token. Do not overwrite a receipt for a different transfer identity.
- Make cleanup idempotent and race-safe against completion/resume; do not abort a transfer after another owner has claimed completion.
- Validate decoded persisted part manifests (part numbers, byte counts, SHA-256 format, uniqueness, ordering, and expected total size) before provider completion.
- Add fault-injection and concurrency tests for revoke-vs-upload, part upload-vs-expiry, complete-vs-cleanup, duplicate completion, provider success followed by DB failure, and retry/reconciliation.
- Add real S3-compatible provider conformance tests before production use.
- Reclaim expired `complete`/`cleanup` operation leases atomically before recovery touches the provider. Active leases are left untouched; a reclaimed `complete` operation first checks for a valid committed object/receipt and only aborts when no committed object can be reconciled.
- Cover expired-operation recovery in both SQLite and PostgreSQL repositories and ensure the package test command discovers nested storage test suites.

## Operational boundary

This ADR records static findings plus implemented lifecycle-fencing and expired-operation recovery. The recovery path now has repository-level SQLite/PostgreSQL coverage and orchestration tests for committed-object reconciliation versus provider abort. Runtime/provider conformance has not yet been executed, so production readiness is still unverified.

## Acceptance criteria

- Revocation and expiry cannot be bypassed by a stale transfer owner.
- Concurrent completion and cleanup cannot both finalize incompatible states.
- Every remote object/receipt can be reconciled to a durable transfer session after interruption.
- Retries do not create contradictory receipts or lose successfully uploaded parts.
- SQLite and PostgreSQL transfer implementations, if both supported, have equivalent state and fencing semantics.
- Real-provider conformance and fault-injection tests pass before the feature is considered production-ready.
