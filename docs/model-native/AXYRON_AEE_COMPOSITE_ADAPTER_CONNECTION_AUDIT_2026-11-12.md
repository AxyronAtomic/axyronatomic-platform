# AEE composite adapter — connection ownership audit

**Date:** 2026-11-12  
**Scope:** source-level audit of SQLite/PostgreSQL persistence factories after introducing the composite transaction contract.  
**Status:** adapter design clarified; no runtime adapter or migration implemented.

## Verified current implementation

### Governance store
File: `packages/db/src/governance/sql-store.ts`

- SQLite `createSqliteGovernanceStore(sqlite)` wraps the supplied better-sqlite3 handle, serializes calls with an AsyncMutex, and runs BEGIN IMMEDIATE / COMMIT / ROLLBACK on that handle.
- PostgreSQL `createPostgresGovernanceStore(pool)` checks out a PoolClient inside each transaction, starts a transaction, creates repositories bound to that client, commits or rolls back, then releases the client.
- GovernanceStore does not expose the underlying connection/client or a way to construct a transaction-bound GovernanceTransaction from an existing transaction.

### AEE unit of work
Files:
- `packages/db/src/aee/sqlite/unit-of-work.ts`
- `packages/db/src/aee/postgres/unit-of-work.ts`

SQLite:
- `createSqliteAeeUnitOfWorkFactory(source)` resolves the source database path and opens its own dedicated SQLite connection.
- Each callback is serialized and starts BEGIN IMMEDIATE on that dedicated connection.
- It deliberately avoids the caller's connection so unrelated legacy work cannot accidentally join its transaction.
- This is a sound isolation boundary for the existing AEE-only UoW, but it cannot be nested with GovernanceStore on a separate connection.

PostgreSQL:
- `createPostgresAeeUnitOfWorkFactory(pool)` checks out its own PoolClient for each callback.
- Repositories are bound to that client; the factory owns BEGIN/COMMIT/ROLLBACK and releases the client.
- Calling the existing GovernanceStore inside this callback checks out another client and creates another independent transaction.

### Runtime composition
File: `apps/api/src/lib/state.ts`

- The API creates and caches an AEE UoW factory and GovernanceStore against the same runtime's SQLite handle or PostgreSQL pool.
- Same database resource does not mean same connection or transaction.
- Current public factory APIs cannot safely compose the two units of work.

## Adapter design decision

Do not implement the composite adapter by nesting the existing public factories. That would retain the atomicity gap the new contract is intended to close.

The correct refactor is to extract transaction-bound repository builders from each adapter:

1. Extract a SQLite governance transaction builder and an AEE repository builder. Keep them internal to the DB package.
2. Add a composite SQLite factory that opens one dedicated file-backed connection, applies the same WAL/foreign-key/busy retry policy, starts one BEGIN IMMEDIATE, and constructs both repository sets over that exact handle.
3. Extract PostgreSQL governance transaction and AEE repository builders.
4. Add a composite PostgreSQL factory that checks out one PoolClient, begins once, builds AEE, governance and operation/outbox repositories over that client, commits once and releases once.
5. Add transaction-lifetime guards to every exposed repository, including operation/outbox methods, so references cannot be used after callback completion.
6. Keep existing GovernanceStore and AeeUnitOfWork public factories unchanged for backward compatibility; the composite factory is a separate capability.
7. Add a canonical runtime getter that selects the composite adapter from the resolved DB mode and rejects partial or mismatched wiring.

## Transaction and concurrency requirements

- SQLite must use one dedicated connection per composite factory and the existing cross-factory database-path serialization discipline. It must not share a handle with unrelated asynchronous Drizzle operations.
- PostgreSQL must use exactly one checked-out PoolClient; no repository may call pool.connect() internally.
- PostgreSQL serializable isolation should initially be opt-in. Retry only known serialization/deadlock failures and only when the operation is safely idempotent.
- A cycle write must retain its optimistic expected-version predicate. Concurrent requests with different step keys must not both advance the same cycle version.
- A receipt uniqueness conflict is a replay only if actor, cycle, action, step, authorization scope and canonical request hash all match. A mismatched hash is a hard conflict.
- The outbox row must be committed with the domain mutation and receipt. Publishing/worker dispatch occurs after commit only.
- The callback may perform database reads/writes only. No model inference, training, GPU, network, filesystem, process launch or worker invocation inside it.

## Migration requirements before writing DDL

Finalize the migration against current SQLite/PostgreSQL schemas and migrator conventions. Required logical constraints:
- operation receipt primary key;
- unique actor + cycle + idempotency key;
- request hash and immutable authorization binding;
- nullable transition reference only for explicitly modeled terminal rejection outcomes;
- outbox primary key and unique event identity;
- aggregate type/id/version index for ordered dispatch;
- pending-delivery index;
- bounded attempts and durable published/failed state;
- append-only receipt/audit semantics, while outbox delivery metadata follows a narrowly scoped state-transition policy.

Do not add a generic unrestricted JSON command table or put secrets, raw credentials, private model data or authorization tokens into outbox payloads.

## Acceptance matrix

| Gate | SQLite | PostgreSQL |
|---|---|---|
| All repositories use one connection | Required | Required: one PoolClient |
| Callback throw rolls back all writes | Required | Required |
| Commit failure is surfaced | Required | Required |
| Repository use after callback rejected | Required | Required |
| Duplicate same request returns same receipt | Required | Required |
| Same key with changed payload rejected | Required | Required |
| Concurrent same-cycle different-step race | Required | Required |
| Crash after authorization consume cannot strand grant | Required | Required |
| Outbox redelivery is idempotent | Required | Required |
| Runtime chooses matching adapter | Required | Required |

## Why implementation is not claimed yet

Current repository builders are private and each public factory owns transaction acquisition. A safe implementation requires careful extraction/refactoring of both adapter internals, matching migrations and adapter-parity tests. A superficial wrapper around public factories would create two transactions and be misleading. This audit closes a design uncertainty but does not close the operational crash window.

## Next implementation slice

Refactor governance and AEE repository builders into transaction-bound internal functions without changing existing behavior. Add focused tests proving extracted builders use the caller-provided connection/client. Only then implement composite factories and schema migrations.
