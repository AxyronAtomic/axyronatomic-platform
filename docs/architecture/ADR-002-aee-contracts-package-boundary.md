# ADR-002: Standalone AEE Contracts Package Boundary

**Date:** 2026-11-11  
**Status:** Accepted — maintainer approval recorded 2026-11-11  
**Decision owner:** AXYRON ATOMIC maintainer  
**Depends on:** ADR-001 — AEE Persistence and Execution Boundary

## Context

ADR-001 establishes asynchronous AEE repository ports with SQLite and PostgreSQL adapters. The current workspace has two relevant packages:

- `@axyron/aee` currently depends on `@axyron/db`.
- `@axyron/db` currently has no dependency on `@axyron/aee`.

If concrete adapters in `@axyron/db` implement interfaces owned by `@axyron/aee`, adding the reverse dependency would create a package cycle. Moving interfaces into the DB package would invert the domain dependency and couple AEE contracts to persistence infrastructure.

The repository uses npm workspaces `apps/*` and `packages/*`, and package names use the `@axyron/*` scope.

## Decision

Create a standalone, dependency-neutral workspace package named **`@axyron/aee-contracts`**.

It will contain the public AEE persistence value types, repository interfaces, unit-of-work contract, and stable persistence error types where needed. It will not contain domain services, database implementations, SQL, migrations, connection management, or runtime selection.

## Target dependency graph

```text
                  @axyron/aee-contracts
                    (types / ports)
                     ^           ^
                     |           |
              @axyron/aee    @axyron/db
             (domain logic) (SQLite + PostgreSQL)
                     ^           ^
                     |           |
                @axyron/api composition root
                  (wiring / selection)
```

The diagram expresses allowed dependency direction, not a requirement that all current imports be removed in one change.

## Normative dependency rules

1. `@axyron/aee-contracts` must have no runtime dependencies on AEE, DB, Drizzle, SQLite, PostgreSQL, API, or application packages.
2. `@axyron/aee` may depend on `@axyron/aee-contracts`.
3. `@axyron/db` may depend on `@axyron/aee-contracts` to implement adapter ports.
4. `@axyron/db` must never depend on `@axyron/aee`.
5. The API or another composition root may depend on AEE and DB and inject the selected adapter.
6. Concrete adapters must not be imported by domain services.
7. Temporary legacy dependencies may remain during staged migration; they must be tracked and removed only after no remaining AEE code imports DB internals.
8. The contracts package must not introduce a runtime fallback or select a database driver.

## Current-state implications

Static inspection on 2026-11-11 found:

- `packages/aee/package.json` declares `@axyron/db` as a dependency.
- `packages/db/package.json` does not declare `@axyron/aee`.
- `apps/api/package.json` already depends on both `@axyron/aee` and `@axyron/db`, so it is a natural composition root.
- `apps/api/src/routes/aee.ts` calls synchronous AEE functions and passes `getDb()` directly.
- `apps/api/src/lib/state.ts` exposes a SQLite `getDb()` accessor and a separate PostgreSQL runtime accessor.
- `@axyron/aee` source files currently accept DB types and use synchronous Drizzle/SQLite operations.

Consequently, creating the contracts package alone does not deliver PostgreSQL AEE support. Service refactoring, adapter implementation, API async conversion, runtime wiring, and parity tests remain separate work.

## Migration sequence

1. Add the workspace package with type-only contracts and no runtime dependencies.
2. Add compile-time dependency-direction checks or an equivalent architecture test.
3. Implement the SQLite adapter against the contracts and prove it with shared contract tests.
4. Refactor AEE services behind the interfaces in small, independently reviewable slices.
5. Update API composition to inject the adapter and await service operations.
6. Implement PostgreSQL adapter against the exact same contract suite.
7. Add explicit runtime selection that fails closed; do not silently fall back.
8. Remove the direct AEE-to-DB dependency only after all AEE runtime imports from DB have been eliminated and tests prove parity.

Each step requires a separate code review and test evidence. This ADR does not authorize all steps as one batch.

## Consequences

Positive:
- No circular package dependency is needed.
- Domain contracts are reusable by both persistence adapters.
- SQLite and PostgreSQL are tested against the same behavioral boundary.
- API wiring owns adapter selection rather than domain code.

Costs and constraints:
- One additional private workspace package and dependency edge.
- A staged refactor is required because current AEE services are synchronous and DB-coupled.
- Types must remain stable and driver-neutral; no Drizzle table or driver row types may leak into contracts.
- The package scaffold has now been implemented on the approved research branch. Adapter implementation and all service/API refactoring remain separately gated by review and authorization.

## Explicit non-goals

This decision does not:
- implement the package or modify manifests/lockfiles;
- change database schemas or run migrations;
- change CI workflows;
- query, modify, or migrate any database;
- deploy or restart services;
- authorize sandbox execution, model training, publication, or promotion;
- select permanent hosting or authorize migration away from the current VPS.

## Acceptance record

The maintainer explicitly approved the standalone `@axyron/aee-contracts` package direction in the conversation on 2026-11-11. This ADR records that architectural choice. Implementation remains gated by separate authorization and review.


## Implementation status (2026-11-11)

The initial isolated package scaffold was authorized and added on `research/karpathy-repos-integration`:

- `packages/aee-contracts/package.json` and `tsconfig.json`.
- Type-only public contracts for repositories, pagination, unit of work, and persistence error shapes.
- A package-local architecture test that rejects runtime dependencies on AEE, DB, Drizzle, SQLite, and PostgreSQL.
- A package-lock workspace record. The root `packages/*` workspace glob already covers the new package.

The package contains no concrete adapter or application runtime. The lockfile record was assembled from versions already present in the lockfile; npm was not run to regenerate or validate it. Typecheck and tests have not been executed. This status is implementation evidence from repository files, not a claim of runtime verification.
