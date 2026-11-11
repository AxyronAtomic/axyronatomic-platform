# AEE Repository Contract Test Plan

**Date:** 2026-11-11  
**Status:** Proposed test design — not executed  
**Architecture dependency:** ADR-001 remains Proposed until explicit maintainer acceptance  
**Branch:** research/karpathy-repos-integration

## 1. Purpose and boundary

Define the minimum executable contract suite needed before implementing or switching AEE persistence adapters. The same behavioral tests must run against SQLite and PostgreSQL, without embedding driver-specific SQL in the shared contract suite.

This is a test design only. It does not authorize implementation of repository interfaces or adapters, schema/migration changes, CI workflow changes, execution against any database, deployment, training, sandbox execution, or migration away from the current VPS.

## 2. Existing test coverage to preserve

Static inspection found these relevant tests:

| Existing file | Existing coverage | Treatment |
|---|---|---|
| packages/aee/src/aee.test.ts | Core state, guarded side effects, local coordination, basic versioned memory, read-only GPU Bridge boundary | Preserve; migrate behavior into shared contracts only when adapter work begins |
| packages/aee/src/phases.test.ts | Evaluation records, research records, training proposal non-execution, blocked promotion, recovery record | Preserve; supplement with repository persistence contracts |
| packages/db/src/db.test.ts | SQLite schema/migrations, migration idempotency, ledger and SQLite concurrency | Preserve; do not duplicate ledger tests |
| packages/db/src/ledger-contract.test.ts | Shared ledger contract against SQLite and PostgreSQL | Structural precedent, not an AEE implementation |
| packages/db/src/postgres-ledger.integration.test.ts | PostgreSQL ledger integration | Preserve existing ledger coverage |
| tests/integration/postgres.integration.test.ts | PostgreSQL migrations, constraints, rollback, idempotency and transfer repository | Extend only where AEE migration coverage is missing |

No AEE SQLite/PostgreSQL repository parity suite was identified in the inspected tree. This is a static inventory, not a claim that no unlisted external test exists.

## 3. Proposed test layout

Prefer the smallest layout consistent with current monorepo conventions:

- packages/aee/src/repositories/contracts/: shared contract runner and typed fixtures, only if repository ports are introduced.
- packages/aee/src/repositories/sqlite/: SQLite adapter-specific tests, if needed beyond shared contracts.
- packages/aee/src/repositories/postgres/: PostgreSQL-specific integration tests.
- Reuse tests/integration/postgres.integration.test.ts for migration-level coverage rather than creating a second migration harness.

Exact paths remain provisional. Before implementation, inspect package exports, test discovery globs, and module boundaries again.

## 4. Shared repository contract matrix

Every applicable row must run against both adapters using the same assertions and domain fixtures.

| Contract | Required cases | Invariants |
|---|---|---|
| Core state | absent state; initialize twice; read; guarded mode/status update; invalid transition | One logical core state; initialization is idempotent; invalid transitions fail closed |
| Runs and events | append run; append events; list recent; ordering/pagination; unknown run reference | Stable ordering; event/run association preserved; no silent loss |
| Policy decisions | append allow/deny decision; list by subject and run; malformed scope | Decisions are append-only through repository API; filters do not leak other subjects |
| Memory | create first version; fetch current and historical version; list/filter; parent linkage; hash stability | Version history preserved; canonical hash stable; no in-place overwrite |
| Research | create; update allowed lifecycle fields; get/list/filter; invalid lifecycle transition | Lifecycle validated; source metadata retained; no fabricated verification state |
| Evaluation | record evaluation; list by subject/suite; preserve evidence metadata; invalid score/range | Evidence and suite identity persist exactly; local evaluation never becomes a real benchmark implicitly |
| Evolution | record version/proposal; request promotion; list lineage | Proposal/request is not promotion; lineage and actor preserved |
| Recovery | create/update/list recovery record | Record does not execute infrastructure action |
| Runtime selection | SQLite selected; PostgreSQL selected; missing/unavailable DB; unsupported driver | Selected adapter is explicit; no silent fallback |
| Transactions | successful multi-write; forced failure midway | Atomic commit or complete rollback; no partial state |
| Serialization | dates, JSON objects, Unicode, null/optional fields, documented payload limits | Equivalent logical values across adapters; deterministic canonical hash |

The contract runner must depend only on public repository interfaces and typed domain values. It must not import Drizzle tables, SQLite handles, PostgreSQL clients, or adapter internals.

## 5. Memory concurrency and idempotency matrix

Use separate database connections or workers against the same disposable database. A single connection or sequential loop is insufficient.

1. Concurrent distinct writes: N writers create a version for the same namespace/kind/key; all accepted writes are retained and versions are unique and totally ordered.
2. Concurrent same idempotency key: retries resolve to the same logical write and do not create duplicate versions, if the contract supports idempotency keys.
3. Different idempotency keys: writes remain distinct even when content is identical, consistent with ADR-001's proposed default.
4. Injected transaction failure: no partially allocated version or orphaned parent link remains.
5. Historical immutability: reading an older version after later writes returns the original content, hash, and parent.
6. Canonical hash: semantically identical supported JSON values produce the documented canonical hash regardless of key insertion order; unsupported values are rejected or normalized by a documented rule.

Required outcome: no duplicate (namespace, kind, key, version) tuple, no lost accepted write, no overwritten history, and no hash drift between adapters.

Before any uniqueness migration, inspect existing rows for duplicate tuples and prepare a non-destructive remediation plan. Tests must not assume production tables are empty.

## 6. PostgreSQL integration safety

PostgreSQL contract tests must use an ephemeral database provisioned specifically for the test run.

- Require TEST_DATABASE_URL or the repository's explicitly supported isolated-test variable.
- Validate URL and database identity before creating a pool or applying migrations.
- CI must fail, not skip, when the required isolated PostgreSQL service or URL is missing.
- Local developer runs may skip only when the test is explicitly optional and clearly reports why.
- Never infer safety from a variable name alone. Verify host/database allowlist or an explicit isolated-database marker using a documented policy.
- Keep migration and test connections separate from application runtime configuration.
- Use unique test identifiers and clean up only records created by the test.
- Do not point tests at developer, staging, shared, or production databases.
- Add a negative test proving unsafe URLs are rejected before any SQL or migration executes.

The existing createIsolatedPgPool helper and migration URL guard must be reviewed together. The current static review noted that assertIsolatedTestUrl was not visibly called inside migratePostgresPool; do not assume the migrator itself is safe until call paths and negative tests prove it.

## 7. Migration tests

For disposable PostgreSQL and temporary SQLite databases:

1. Apply all migrations from an empty supported starting state.
2. Reapply migrations and verify idempotency.
3. Upgrade from the immediately preceding supported schema version with representative AEE rows.
4. Verify existing AEE rows and relationships survive.
5. Simulate interruption/failure in a disposable database and verify transaction/lock behavior.
6. Verify migration ordering and concurrent migrator serialization.
7. Verify any new uniqueness constraint only after duplicate-data preflight.
8. Verify rollback strategy is documented; do not require destructive down-migrations where the project standard is additive forward repair.

No migration is authored or run as part of this plan.

## 8. Negative and fail-closed tests

- PostgreSQL selected but unavailable: explicit error; SQLite is not silently selected.
- Unknown database driver/runtime mode: startup or dependency construction fails clearly.
- Repository operation without required actor/scope: reject.
- Duplicate memory version: database unique index plus atomic allocation prevents it; the SQLite adapter must fail closed when that index is absent.
- Invalid state transition: reject without mutation.
- Transaction failure: all writes in the unit roll back.
- Expired, revoked, or incorrectly scoped grant: deny any future side-effecting operation.
- Persisted approval record without a valid grant: must not authorize execution.
- Test database URL pointing to a forbidden environment: reject before connecting.
- Missing required PostgreSQL service in CI: fail the job rather than report a green skipped suite.

Grant tests validate policy/repository boundaries only. They do not implement or exercise a sandbox.

## 9. CI acceptance matrix

| Check | Pull request | Push to research/* | Required result |
|---|---:|---:|---|
| Formatting/typecheck | Yes | Yes | Pass |
| Existing AEE tests | Yes | Yes | Pass |
| Shared repository contracts — SQLite | Yes | Yes | Pass |
| Shared repository contracts — PostgreSQL | Yes | Yes | Pass; disposable service required |
| Memory concurrency — SQLite | Yes | Yes | Pass |
| Memory concurrency — PostgreSQL | Yes | Yes | Pass |
| Migration integration | Yes | Yes | Pass |
| Security/URL negative tests | Yes | Yes | Pass |
| Native model pipeline | Existing workflow policy | Existing workflow policy | Kept separate from DB adapter failures |

The current CI branch filter was observed not to include research/*. Adding that trigger is a separate implementation change and is not included here.

## 10. Definition of test readiness

The implementation phase may begin only after all of the following are explicit:

- ADR-001 is accepted by the maintainer, or replaced by another recorded decision.
- Public async repository interfaces and transaction semantics are reviewed.
- The contract matrix is mapped to concrete domain methods and existing tests.
- The PostgreSQL isolation guard is proven by positive and negative tests.
- The duplicate-memory-data preflight strategy is documented.
- CI execution on research/* is approved and configured.
- Adapter test fixtures do not depend on production credentials, shared services, or the current VPS.

A passing contract suite proves adapter behavior for the tested contract. It does not prove sandbox isolation, model quality, production readiness, deployment safety, or suitability for a 250B-parameter training system.

## 11. Current execution status

- Repository and existing test files were inspected statically on 2026-11-11.
- The SQLite adapter implementation and adapter-specific test file have now been added on the research branch. The tests cover commit/rollback, audit atomicity, keyset pagination, memory-index fail-closed behavior, serialized version allocation when the unique index exists, research persistence, and integer score validation.
- No test command or typecheck was run; these tests are authored, not passing evidence.
- No database was opened by the assistant, no persistent database was modified, and no schema migration was authored or run. The adapter tests create disposable temporary SQLite files only when later executed.
- No CI workflow was changed; research branch push CI remains a separate task.
- The contract test plan remains the acceptance matrix for future SQLite/PostgreSQL parity.
