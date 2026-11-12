# AEE composite transaction contract — implementation note

**Date:** 2026-11-12  
**Status:** contract introduced; persistence adapters and service integration NOT implemented.

## Why this boundary exists

The current code exposes two separate transaction interfaces:
- `AeeUnitOfWorkFactory` for AEE domain repositories.
- `GovernanceStore` for authorization, evidence and cycle repositories.

Sharing a database runtime or pool does not prove that two callbacks share one transaction. A cycle operation that consumes authorization and then writes its transition in another transaction retains a crash window.

## Contract added

`packages/aee-contracts/src/composite-transaction.ts` introduces:
- `CompositeAeeTransaction`, combining AEE repositories, governance repositories and an operation repository in one callback.
- `AeeOperationReceiptRecord`, binding actor, cycle, action, step, idempotency key, canonical request hash, resulting cycle version and transition.
- `AeeOutboxRecord`, binding a dispatch event to an aggregate version and canonical payload hash.
- `CompositeAeeTransactionFactory`, whose contract requires one physical transaction/connection and commit-or-rollback behavior.

The contracts are exported from `packages/aee-contracts/src/index.ts`.

## Required invariants for adapters

1. A successful callback commits governance authorization consumption, cycle mutation, AEE audit/event writes, operation receipt and outbox row together.
2. A thrown callback rolls back every one of those writes.
3. Receipt uniqueness must cover actor + cycle + idempotency key; a replay with a different request hash must fail closed.
4. Outbox rows are inserted in the same transaction as the domain transition. Dispatch happens only after commit.
5. Consumers must be idempotent and use stable event/task identity. Acknowledgement is durable and cannot silently skip an earlier failed event.
6. SQLite uses one dedicated connection and a documented write-lock strategy; PostgreSQL uses one checked-out `PoolClient`. No nested factory may open another connection inside the composite callback.
7. Model execution, GPU work, network calls, filesystem mutations and worker execution remain outside the database transaction.
8. No authorization grant is widened, recreated or reused for another actor, resource, cycle, step or payload.

## Explicit non-claims

This commit does **not**:
- implement a SQLite or PostgreSQL composite adapter;
- add migrations, unique indexes, triggers, an outbox dispatcher or reconciliation worker;
- change `CycleService.advance` or authorization consumption;
- close the existing crash window;
- authorize worker runtime, scheduler execution, training, model mutation, deployment or external effects.

The new interface is a target contract, not evidence that current persistence satisfies it.

## Next implementation sequence

1. Trace the complete current SQLite/PostgreSQL governance and AEE repository implementations, including connection ownership and transaction APIs.
2. Select a single composition strategy and implement the composite adapter without nested transactions.
3. Add migration(s) for operation receipts and outbox with the required uniqueness and immutable/audit constraints.
4. Integrate cycle authorization and transition mutation through the composite boundary.
5. Add fault-injection and concurrency parity tests for SQLite and PostgreSQL, including crash-after-consume, altered-payload replay, duplicate step, competing cycle versions, rollback, outbox redelivery and restart reconciliation.
6. Only after those gates pass, design durable worker task dispatch on the outbox.

## Verification state

The contract file and package export were committed to `master`. No TypeScript typecheck or test suite was executed in this editing session. The API runtime and database adapters were not modified. No VPS tests, training, GPU provisioning or deployment were performed.
## Authorization binding hardening (2026-11-12)

`AeeOperationReceiptRecord` and `AeeOperationReplayIdentity` now include `authorizationBindingHash` as an immutable replay field. It is intended to bind the receipt to the authorization request and its effective scope (including nonce-derived binding where applicable) without persisting a raw nonce, bearer token, credential, or secret.

Exact retries must match actor, cycle, action, step, idempotency key, canonical request hash, and authorization binding hash. A missing-vs-present or changed authorization binding is a hard replay conflict.

This is a contract-level safeguard only. The composite SQLite/PostgreSQL adapters, migrations, and CycleService integration remain unimplemented; no claim of atomic authorization consumption is made.