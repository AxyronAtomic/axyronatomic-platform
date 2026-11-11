# AEE Async Repository Interface Specification

**Date:** 2026-11-11  
**Status:** Proposed technical specification — no application code changed  
**Depends on:** Accepted ADR-001 and ADR-002  
**Related:** ADR-002-aee-contracts-package-boundary.md; aee-capability-contracts.md; aee-repository-contract-test-plan.md  
**Branch:** research/karpathy-repos-integration

## 1. Purpose

Translate ADR-001 into a small, reviewable TypeScript port surface for the AEE persistence boundary. This document specifies responsibilities, method semantics, transaction behavior, and test-fixture boundaries before implementation.

It is not an implementation authorization. It does not authorize schema changes, migrations, CI changes, database access, runtime selection changes, deployment, training, or sandbox execution.

## 2. Verified current-state constraints

Static inspection of the branch confirms:

- AEE services currently accept `AppDb` and use synchronous Drizzle/SQLite operations.
- `putMemory` reads the latest version before opening its write transaction. Concurrent writers can therefore calculate the same next version.
- `aee_memory_items` currently has no declared unique index for `(namespace, kind, key, version)`.
- Core state, runs, events, policy decisions, memory, evaluations, research, evolution, promotion requests, and recovery records already have SQLite schema entities.
- The PostgreSQL runtime and ledger adapters exist, but this does not establish PostgreSQL parity for AEE repositories.
- Existing public AEE functions are synchronous. Converting service and API call sites to await repository operations is a separate, explicit implementation step.

These are static source observations; no database was queried and no test was executed.

## 3. Design principles

1. Domain services depend on AEE-owned interfaces, never on Drizzle, `better-sqlite3`, `pg.Pool`, SQL strings, or driver-specific rows.
2. Every persistence operation returns a Promise, including SQLite operations, so both adapters have one service contract.
3. Transaction scope is explicit and all repositories participating in a unit of work use the same transaction context.
4. Repository methods express domain operations, not generic CRUD over arbitrary tables.
5. Application services own domain validation, authorization decisions, ID generation, clock injection, and canonical content hashing. Repositories enforce persistence constraints and atomicity.
6. Returned records are detached typed values. No mutable database handles or lazy driver objects escape.
7. PostgreSQL selection must fail closed. It must never silently route an AEE operation to SQLite.
8. Persisted approval or policy records are evidence, not executable grants. Repository APIs must not start external side effects.

## 4. Proposed package boundary

The maintainer approved a standalone contracts package as the dependency-neutral boundary. The repository uses npm workspaces (`apps/*`, `packages/*`) and the existing package naming convention is `@axyron/*`.

Proposed package graph:

```text
@axyron/aee-contracts   (types + interfaces only; no runtime DB dependencies)
       ^                         ^
       |                         |
@axyron/aee                 @axyron/db
(domain services)       (SQLite + PostgreSQL adapters)
       ^                         ^
       |                         |
       +------ application wiring+
```

Target package:

- `packages/aee-contracts/package.json`: `@axyron/aee-contracts`, private workspace package, version aligned with the existing `0.1.0` packages.
- `packages/aee-contracts/src/index.ts`: public type/interface exports.
- `packages/aee-contracts/src/repositories.ts`: repository record and port types.
- `packages/aee-contracts/src/unit-of-work.ts`: transaction/unit-of-work contract.
- `packages/aee-contracts/src/errors.ts`: stable persistence error codes/types, only if needed by callers.
- `packages/aee/src/repositories/contracts.test.ts`: shared behavioral contract runner or fixtures.
- `packages/db/src/aee/sqlite/`: SQLite adapter implementation.
- `packages/db/src/aee/postgres/`: PostgreSQL adapter implementation.

Dependency rules:

1. `@axyron/aee-contracts` must not depend on `@axyron/aee`, `@axyron/db`, Drizzle, `better-sqlite3`, `pg`, or application packages.
2. `@axyron/aee` may depend on contracts. It may temporarily retain its existing `@axyron/db` dependency during a separately reviewed migration, but the target AEE domain services must not import database drivers or schema objects.
3. `@axyron/db` may depend on contracts to implement the ports; it must not depend on `@axyron/aee`.
4. Composition roots (API/runtime wiring) may depend on both AEE and DB to select and inject an adapter.
5. No package may import upward from a concrete adapter into the domain package.
6. The contracts package exports TypeScript types and interfaces only. Keep runtime helpers out unless a later decision justifies them.

This removes the proposed AEE-to-DB-to-AEE cycle risk. The existing `@axyron/aee` package currently depends on `@axyron/db`; that dependency must be unwound incrementally as service implementations move behind the ports. Do not remove it in the package-scaffold step.

The approved package scaffold now exists at `packages/aee-contracts/`. Its manifest, TypeScript configuration, type-only contracts, and dependency-boundary test are present on this branch. The root npm workspace glob `packages/*` already includes it; the package-lock workspace record has been added. No existing AEE service, DB adapter, API wiring, schema, migration, or CI workflow has been changed. Runtime installation, typecheck, and test execution remain unverified.

## 5. Common value conventions

Use explicit, serializable domain values:

- IDs: opaque strings; generated by an injected application-layer ID factory.
- Timestamps: UTC JavaScript `Date` values at the TypeScript boundary; adapters convert to native storage representation.
- JSON payloads: `unknown` at input, validated by the owning domain service; persisted and returned as parsed JSON values, not driver-specific JSON wrappers.
- Pagination: cursor or stable `(createdAt, id)` ordering. Do not promise stable pagination using timestamp alone.
- Optional filters: omitted means no filter; null remains a distinct stored value only where the domain explicitly allows it.
- Errors: stable domain error codes for not-found, conflict, validation, unavailable, and transaction failure. Preserve the original cause internally without exposing connection strings or secrets.

A repository must not silently truncate a requested result set. Limits are validated and bounded by the service contract.

## 6. Unit-of-work and transaction contract

Conceptual TypeScript contract:

```ts
export interface AeeUnitOfWork {
  readonly coreState: CoreStateRepository;
  readonly runs: EngineRunRepository;
  readonly events: EventRepository;
  readonly policyDecisions: PolicyDecisionRepository;
  readonly memory: MemoryRepository;
  readonly research: ResearchRepository;
  readonly evaluations: EvaluationRepository;
  readonly evolution: EvolutionRepository;
  readonly recovery: RecoveryRepository;
}

export interface AeeUnitOfWorkFactory {
  withTransaction<T>(
    work: (uow: AeeUnitOfWork) => Promise<T>,
    options?: { isolation?: "default" | "serializable" },
  ): Promise<T>;
}
```

Semantics:

- The callback receives repositories bound to one transaction/connection.
- Resolving successfully commits; throwing rejects and rolls back all writes in that unit.
- The callback must not retain repositories for use after it returns.
- Nested transactions are not part of the initial contract. If a caller needs composition, it must pass the existing unit of work rather than opening another one.
- External network, filesystem, model, training, deployment, and sandbox operations are forbidden inside the transaction callback.
- A transaction retry, if later supported, may repeat the callback. Therefore callbacks must contain database work only and must not generate externally visible side effects.
- The adapter owns connection acquisition/release and transaction lifecycle.
- SQLite and PostgreSQL must satisfy the same observable atomicity contract.

The exact isolation level is adapter-specific unless a contract test requires a stronger invariant. Memory version allocation must remain correct under concurrent writers on both adapters.

## 7. Repository interfaces

The following is the proposed minimum public surface. Names can be adjusted to repository conventions, but semantics must not be weakened.

### 7.1 Core state

```ts
export interface CoreStateRecord {
  id: string;
  mode: "disabled" | "advisory" | "guarded";
  status: "idle" | "coordinating" | "blocked" | "degraded";
  version: string;
  policyProfile: string;
  lastDecisionAt: Date | null;
  meta: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CoreStateRepository {
  get(id: string): Promise<CoreStateRecord | null>;
  initializeIfAbsent(record: CoreStateRecord): Promise<CoreStateRecord>;
  updateGuarded(input: {
    id: string;
    expectedUpdatedAt?: Date;
    patch: Pick<CoreStateRecord, "mode" | "status" | "policyProfile" | "lastDecisionAt" | "meta" | "updatedAt">;
  }): Promise<CoreStateRecord>;
}
```

- Initialization must be safe under simultaneous callers and return the one persisted row.
- Guarded update must detect an optional stale-write precondition and report conflict.
- The repository does not decide whether a requested mode/status transition is authorized; the domain/policy layer does.
- The fixed core identifier remains an application-level constant, not an adapter special case.

### 7.2 Engine runs

```ts
export interface EngineRunRecord {
  id: string;
  engine: string;
  action: string;
  status: "planned" | "blocked" | "approval_required" | "simulated_local" | "completed_local" | "failed";
  requestedBy: string | null;
  input: Record<string, unknown> | null;
  output: Record<string, unknown> | null;
  error: string | null;
  policyResult: string | null;
  linkedGpuBridgeJobId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface EngineRunRepository {
  append(record: EngineRunRecord): Promise<void>;
  get(id: string): Promise<EngineRunRecord | null>;
  list(query?: { engine?: string; status?: EngineRunRecord["status"]; limit?: number; cursor?: string }): Promise<{ items: EngineRunRecord[]; nextCursor: string | null }>;
}
```

Run creation and its policy decisions/events/audit records must be written in one unit of work by the application service.

### 7.3 Events

```ts
export interface AeeEventRecord {
  id: string;
  kind: string;
  severity: "info" | "warn" | "error";
  actor: string | null;
  entityType: string | null;
  entityId: string | null;
  payload: Record<string, unknown> | null;
  createdAt: Date;
}

export interface EventRepository {
  append(record: AeeEventRecord): Promise<void>;
  list(query?: { entityType?: string; entityId?: string; kind?: string; limit?: number; cursor?: string }): Promise<{ items: AeeEventRecord[]; nextCursor: string | null }>;
}
```

Events are append-only through this port. Corrections are new events; no update/delete method is exposed.

### 7.4 Policy decisions

```ts
export interface PolicyDecisionRecord {
  id: string;
  subjectType: string;
  subjectId: string;
  gate: string;
  result: "allow" | "block" | "approval_required";
  reason: string;
  immutable: boolean;
  meta: Record<string, unknown> | null;
  createdAt: Date;
}

export interface PolicyDecisionRepository {
  append(record: PolicyDecisionRecord): Promise<void>;
  list(query: { subjectType?: string; subjectId?: string; gate?: string; limit?: number; cursor?: string }): Promise<{ items: PolicyDecisionRecord[]; nextCursor: string | null }>;
}
```

The repository records decisions but does not evaluate policy or turn a stored `allow` into an execution grant.

### 7.5 Versioned memory

```ts
export interface MemoryRecord {
  id: string;
  namespace: string;
  kind: string;
  key: string;
  version: number;
  parentId: string | null;
  contentHash: string;
  payload: unknown;
  tags: string[];
  source: string | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface MemoryRepository {
  createNextVersion(input: Omit<MemoryRecord, "version"> & { expectedPreviousVersion?: number | null }): Promise<MemoryRecord>;
  getCurrent(query: { namespace: string; kind: string; key: string }): Promise<MemoryRecord | null>;
  getVersion(query: { namespace: string; kind: string; key: string; version: number }): Promise<MemoryRecord | null>;
  list(query?: { namespace?: string; kind?: string; keyPrefix?: string; limit?: number; cursor?: string }): Promise<{ items: MemoryRecord[]; nextCursor: string | null }>;
}
```

Normative behavior:

- `createNextVersion` atomically allocates the next integer version for the tuple `(namespace, kind, key)`.
- The adapter must enforce uniqueness for `(namespace, kind, key, version)`.
- If `expectedPreviousVersion` is supplied and no longer matches, return a conflict; do not silently overwrite or transparently retry a stale caller's intent.
- If no expected version is supplied, concurrent accepted writes must still receive distinct ordered versions.
- `parentId` defaults to the previous version's ID at the application/domain boundary; explicit parent references must be validated.
- Historical records are immutable through the repository API.
- The application layer computes the canonical SHA-256 hash before persistence. The repository verifies neither semantic content nor trustworthiness of the payload.
- Event and audit records associated with a memory write must be committed in the same unit of work.

The current `putMemory` behavior computes the previous version before opening its transaction. The new operation must move version allocation and insertion into one atomic database operation/transaction.

### 7.6 Research and evaluations

```ts
export interface ResearchRecord {
  id: string;
  sourceType: string;
  title: string;
  uri: string | null;
  status: string;
  summary: string | null;
  payload: Record<string, unknown> | null;
  governance: Record<string, unknown> | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface ResearchRepository {
  append(record: ResearchRecord): Promise<void>;
  get(id: string): Promise<ResearchRecord | null>;
  list(query?: { sourceType?: string; status?: string; limit?: number; cursor?: string }): Promise<{ items: ResearchRecord[]; nextCursor: string | null }>;
}

export interface EvaluationRecord {
  id: string;
  subjectType: string;
  subjectId: string;
  suite: string;
  status: string;
  score: number | null;
  verdict: string;
  metrics: Record<string, unknown> | null;
  evidence: Record<string, unknown> | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface EvaluationRepository {
  append(record: EvaluationRecord): Promise<void>;
  get(id: string): Promise<EvaluationRecord | null>;
  list(query: { subjectType?: string; subjectId?: string; suite?: string; limit?: number; cursor?: string }): Promise<{ items: EvaluationRecord[]; nextCursor: string | null }>;
}
```

The initial persistence contract is append-only for research and evaluation records. Any future mutable lifecycle must be separately specified with allowed transitions and audit semantics. A stored evaluation must not imply a benchmark was executed or independently verified.

### 7.7 Evolution and recovery

```ts
export interface EvolutionVersionRecord {
  id: string;
  lineage: string;
  version: string;
  parentVersionId: string | null;
  status: string;
  artifactHash: string | null;
  manifest: Record<string, unknown> | null;
  gates: Record<string, unknown> | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface PromotionRequestRecord {
  id: string;
  versionId: string;
  targetEnvironment: string;
  status: string;
  decision: string;
  reasons: unknown[] | null;
  requestedBy: string | null;
  createdAt: Date;
}

export interface EvolutionRepository {
  appendVersion(record: EvolutionVersionRecord): Promise<void>;
  appendPromotionRequest(record: PromotionRequestRecord): Promise<void>;
  getVersion(id: string): Promise<EvolutionVersionRecord | null>;
  listVersions(query?: { lineage?: string; limit?: number; cursor?: string }): Promise<{ items: EvolutionVersionRecord[]; nextCursor: string | null }>;
  listPromotionRequests(query?: { versionId?: string; status?: string; limit?: number; cursor?: string }): Promise<{ items: PromotionRequestRecord[]; nextCursor: string | null }>;
}

export interface RecoveryRecord {
  id: string;
  sourceType: string;
  sourceId: string;
  status: string;
  diagnosis: Record<string, unknown> | null;
  actionPlan: Record<string, unknown> | null;
  executed: boolean;
  createdAt: Date;
}

export interface RecoveryRepository {
  append(record: RecoveryRecord): Promise<void>;
  get(id: string): Promise<RecoveryRecord | null>;
  list(query?: { sourceType?: string; sourceId?: string; status?: string; limit?: number; cursor?: string }): Promise<{ items: RecoveryRecord[]; nextCursor: string | null }>;
}
```

These ports persist records only. They do not perform promotion, recovery actions, deployment, or rollback.

## 8. Mapping to existing storage and identified gaps

| Port | Existing SQLite entity | Important mapping/gap |
|---|---|---|
| Core state | aee_core_state | JSON metadata must be parsed/validated at boundary; one-row initialization needs concurrency-safe behavior |
| Runs | aee_engine_runs | Input/output JSON conversion; nullable requestedBy must remain nullable |
| Events | aee_events | Append-only; deterministic cursor ordering |
| Policy decisions | aee_policy_decisions | Persist enum-like values as validated strings; no execution authority |
| Memory | aee_memory_items | Add uniqueness only after duplicate-data preflight; atomic version allocation required |
| Research | aee_research_items | Existing row has createdAt but no updatedAt; initial contract therefore append-only |
| Evaluations | aee_evaluations | Score is integer in current schema; do not silently coerce fractional score without a separate decision |
| Evolution | aee_evolution_versions, aee_promotion_requests | Preserve proposal/request distinction; no promotion side effect |
| Recovery | aee_recovery_records | Existing executed flag is historical data, not permission to execute |

PostgreSQL mapping must be verified against the actual SQL migrations and constraints before adapter implementation. Do not infer parity solely from table names or the presence of migration files.

## 9. Application-service migration sequence

The later implementation should be staged so that each change is reviewable:

1. Add port types and compile-time exports without changing runtime behavior.
2. Add an explicit unit-of-work factory and SQLite adapter.
3. Add shared contract tests and prove SQLite behavior.
4. Refactor one AEE service at a time to async methods, beginning with memory only after the concurrency design is ready.
5. Refactor core state, runs/events, and policy decision writes with transaction grouping.
6. Add the remaining research/evaluation/evolution/recovery adapters and contracts.
7. Implement PostgreSQL adapter against the same contracts and disposable integration database.
8. Update API callers to await services and verify error handling.
9. Add explicit runtime wiring and fail-closed selection.
10. Only then consider additive schema constraints/migrations, after duplicate-data preflight and separate approval.

Do not combine all stages into one large change. Each stage requires a diff review and its own test evidence.

## 10. Open questions to resolve before implementation

1. Adapter ownership: should concrete AEE adapters live in `@axyron/db` or in an adapter package, given the current dependency graph?
2. Cursor encoding: opaque cursor based on `(createdAt,id)` or numeric offset? Opaque keyset cursor is preferred.
3. Research lifecycle: remain append-only initially, or define a separate revision/event model?
4. Evaluation score: preserve integer storage initially, or approve a schema/domain change for decimal scores?
5. Audit log: should audit append be a dedicated port in the same unit of work, or should existing audit writes remain owned by application services through a separate shared audit interface?

No implementation should guess these decisions. Resolve them in a focused review before creating adapters.

## 11. Exit criteria for this design phase

- Maintainer reviews the proposed interfaces and open questions.
- Package dependency direction is confirmed without cycles.
- The shared contract plan maps one-to-one to the final method semantics.
- PostgreSQL schema parity is checked against migration SQL, not inferred.
- Existing data is checked for duplicate memory version tuples before any uniqueness migration is proposed.
- Only after these checks should a separate implementation task be authorized.

## 12. Execution record

- Source inspection: static GitHub file review on 2026-11-11.
- Added the isolated `@axyron/aee-contracts` workspace package: manifest, TypeScript configuration, public exports, repository ports, unit-of-work interfaces, structural persistence error types, and a dependency-boundary test.
- Confirmed statically that the root workspace glob `packages/*` includes the package; added its workspace entry to `package-lock.json` using dependency versions already present in the lockfile.
- No existing AEE service, DB adapter, API wiring, schema, migration, CI workflow, or runtime configuration was changed.
- No npm install, typecheck, test execution, database query, migration, training, sandbox job, or deployment was run. GitHub source inspection alone cannot establish that the package compiles or that the test passes.
- Adapter implementation, service refactoring, API injection, and SQLite/PostgreSQL parity remain separate tasks requiring review.
