# ADR-001: AEE Persistence and Execution Boundary

- **Status:** Accepted — maintainer approval recorded 2026-11-11
- **Date:** 2026-11-11
- **Owners:** AXYRON ATOMIC maintainers
- **Scope:** AEE API, persistence, memory, research, evaluation, policy decisions, and future sandbox execution
- **Related documents:**
  - `docs/architecture/aee-capability-contracts.md`
  - `docs/research/aee-persistence-and-test-readiness.md`
  - `docs/roadmaps/karpathy-research-integration-roadmap.md`

## Context

The platform has both SQLite and PostgreSQL infrastructure, but feature coverage is not uniform:

- SQLite has a Drizzle schema and synchronous AEE services.
- PostgreSQL runtime initialization creates a pool and applies versioned SQL migrations.
- Authentication has a PostgreSQL branch in `apps/api/src/middleware/auth.ts`.
- The credits/compute ledger has a PostgreSQL adapter selected by `packages/db/src/runtime-select.ts`, with dedicated PostgreSQL integration tests.
- The AEE API in `apps/api/src/routes/aee.ts` obtains `getDb()` and invokes synchronous Drizzle AEE services. The state helper's `getDb()` resolves SQLite state and does not return the PostgreSQL pool.
- AEE Drizzle entities are currently declared with `sqliteTable`; PostgreSQL has parallel SQL migration definitions, not a demonstrated AEE repository implementation.
- The current CI workflow provisions PostgreSQL and runs integration tests, but its push branch filter does not include `research/*`.

Therefore, it would be inaccurate to say the whole platform lacks PostgreSQL support. The narrower and verified gap is that **the AEE feature path has not demonstrated PostgreSQL persistence parity**.

The existing AEE tables should be reused where appropriate. New tables are not justified until the repository boundary and data contracts are decided.

## Decision proposed

Adopt a **portable asynchronous repository boundary for AEE**, with PostgreSQL as the intended shared/production persistence target and SQLite retained for local development and fast isolated tests.

This ADR is a proposal, not an approved implementation authorization. No code or schema changes are authorized by recording this proposal.

### Decision details

1. AEE domain services must depend on typed repository interfaces, not directly on Drizzle SQLite tables or a concrete driver.
2. Repository operations that touch persistence must be asynchronous and must expose transaction boundaries explicitly.
3. Implement SQLite and PostgreSQL adapters behind the same AEE repository contracts. Do not silently fall back from PostgreSQL to SQLite.
4. The API must select the adapter from the initialized runtime. If the selected database is unavailable or unsupported, fail closed with a clear startup/request error.
5. PostgreSQL is the intended multi-instance/shared-state backend. SQLite is a local/dev/test adapter and is not treated as a distributed coordination database.
6. Preserve the existing PostgreSQL authentication and ledger paths; do not replace them with a second implementation.
7. Existing AEE tables remain the initial persistence baseline. Schema additions are allowed only where a documented gap cannot be represented safely in existing entities.
8. All migrations must be additive and versioned. No destructive migration, data rewrite, or production migration is part of this ADR.
9. No AEE operation may execute code, access arbitrary network resources, train, publish, promote, or deploy merely because a record exists in the database.
10. Sandbox execution is a separate security boundary and is not implemented by this persistence decision.

## Repository contracts

The initial port surface should be deliberately small:

| Port | Minimum operations | Existing storage baseline |
|---|---|---|
| Core state | get, initialize-if-absent, update guarded mode/status | `aee_core_state` |
| Runs and events | append run, append event, list recent | `aee_engine_runs`, `aee_events` |
| Policy decisions | append decision, list by subject/run | `aee_policy_decisions` |
| Memory | create version, get current/version, list/filter | `aee_memory_items` |
| Research | create/update lifecycle, get/list | `aee_research_items` |
| Evaluation | record run, get/list evidence | `aee_evaluations` |
| Evolution | record version/proposal, request promotion, list | existing evolution/proposal tables |
| Recovery | create/list/update recovery record | `aee_recovery_records` |

Do not introduce a generic repository framework or ORM abstraction layer beyond these actual use cases.

## Memory consistency requirements

The current memory versioning model needs an explicit concurrency guarantee.

- Enforce uniqueness for `(namespace, kind, key, version)` in both database adapters.
- Version creation must occur inside a transaction or use an atomic allocation strategy.
- On a uniqueness conflict, retry by reading the latest version; do not silently overwrite.
- `content_hash` must be calculated from a documented canonical serialization, not arbitrary JSON string formatting.
- Preserve the prior version and parent relationship; no in-place mutation of historical content.
- Add tests with concurrent writers using separate database connections.
- Define whether two simultaneous identical writes create separate versions or are deduplicated. Proposed default: deduplicate only when an explicit idempotency key is supplied; otherwise preserve both writes with ordered versions.

Any schema change for the uniqueness rule must first inspect existing data for duplicate version tuples. Do not assume the table is empty and do not apply a uniqueness migration until a safe remediation plan exists.

## PostgreSQL transaction and migration requirements

- Use one checked-out client for each transaction; all statements in the transaction must use that client.
- Keep per-entity locks/constraints in the database for concurrent workers; application-level read-then-write checks alone are insufficient.
- Keep migration advisory locking and per-migration transactions.
- Review the migration URL safety guard: `assertIsolatedTestUrl` is used by the isolated test pool helper, but the inspected `migratePostgresPool` path does not itself invoke it. Clarify and test the intended guard boundary before adding any automatic migration path.
- Test migration ordering, idempotency, interruption/retry, and rollback using disposable databases.
- Never run integration tests against a developer, staging, or production database. CI must provision its own ephemeral database.

## Authorization and execution boundary

Persistence of an approval record is not itself authorization to execute.

Every future action that can have side effects must have a separate, verifiable grant with:
- principal and authenticated actor;
- explicit action and resource scope;
- environment and maximum resource/time budget;
- issue time, expiry, revocation state, and unique grant ID;
- replay protection/idempotency where applicable;
- policy decision and audit reference;
- explicit approval for high-impact operations.

Separate grants are required for sandbox execution, external network access, model training, artifact publication, production promotion, and deployment. A general admin role must not imply all these grants.

## CI requirements

Before implementation is considered mergeable:

1. Add `research/*` to push CI, or provide an equivalent required check for this branch family.
2. Run AEE repository contract tests against SQLite.
3. Run the same contract suite against disposable PostgreSQL.
4. Add concurrency tests for memory version allocation.
5. Add negative tests for unsupported runtime selection and database unavailability.
6. Ensure PostgreSQL integration tests fail in CI when the expected isolated test database is missing; do not silently skip.
7. Keep native model pipeline tests separate from DB adapter tests so failures are attributable.

## Alternatives considered

### A. Keep AEE SQLite-only

**Pros:** smallest change; aligns with the current synchronous AEE service implementation.

**Cons:** does not meet shared multi-instance persistence needs; makes PostgreSQL-enabled platform behavior incomplete; would require an explicit product limitation.

**Disposition:** acceptable only as a temporary local-development boundary, not the intended shared deployment architecture.

### B. Portable async AEE repositories (proposed)

**Pros:** reuses the existing dual-database direction; gives AEE one contract across local and shared environments; makes adapter parity testable.

**Cons:** requires service/API refactoring and a maintained PostgreSQL adapter; adds test matrix and transaction design work.

**Disposition:** recommended.

### C. Force all AEE operations through raw PostgreSQL immediately

**Pros:** could reduce time to a single shared backend.

**Cons:** risks coupling domain logic to SQL, bypassing the existing service contracts, and leaving local tests inconsistent.

**Disposition:** rejected in favor of typed ports and adapters.

## Rollout plan (no implementation performed)

1. Maintainer reviews and accepts/rejects this ADR.
2. Inventory every AEE service call and define typed async repository interfaces.
3. Add adapter contract tests and memory concurrency tests before changing the API.
4. Implement SQLite adapter and prove behavior is unchanged.
5. Implement PostgreSQL adapter and prove parity on disposable CI PostgreSQL.
6. Switch API dependency wiring based on the initialized DB runtime; prohibit silent fallback.
7. Add the research branch CI trigger and required checks.
8. Only after persistence parity, extend research/evaluation schemas where justified.
9. Design and validate the sandbox separately, including adversarial isolation tests.
10. Reassess deployment portability and external infrastructure requirements before any migration away from the current VPS.

## Acceptance criteria

- AEE API works against SQLite and PostgreSQL using the same service-level contract suite.
- No AEE code imports or queries driver-specific schema tables outside adapter modules.
- Memory version allocation remains unique under concurrent writers.
- PostgreSQL errors never cause silent SQLite fallback.
- CI verifies migrations and adapter parity against disposable PostgreSQL.
- Every side-effecting action requires a scoped, expiring, revocable grant.
- No sandbox or production capability is marked implemented based only on schemas, mocks, or dry-run records.

## Consequences

This decision keeps AXYRON ATOMIC portable beyond the current VPS, but it does not prescribe a permanent host or cloud provider. The current VPS remains a temporary environment; this ADR authorizes no migration, deployment, training, or spending.

The ADR must remain **Proposed** until the project maintainer explicitly accepts it.
