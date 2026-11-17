# AXYRON ATOMIC — AEE 30-worker architecture and integration plan

**Decision date:** 2026-11-12  
**Decision status:** Approved architectural direction; implementation pending audit, design and phased delivery.  
**Audited branch:** `master`  
**Baseline source revision:** `09d793e2df6d0696bc4c966fc6085db700d8390b`  
**Scope:** Architecture, repository inspection and work backlog only. This document does not claim a worker runtime exists.

## 1. Binding architectural decision

The AEE will retain its **10 existing specialized engines** and add a separate worker-execution layer with **30 initial autonomous AI Workers distributed across 10 functional teams**.

Workers are execution identities/instances that invoke capabilities exposed by existing engines and governed services. They are **not additional engines**, must not duplicate or rename the ten engines, and must not bypass their contracts, policies, persistence or authorization boundaries.

The Core Engine is the central coordinator. The design must support task decomposition, assignment, dependencies, parallel execution, supervision, retries, independent review, controlled knowledge exchange and dynamic worker scaling. Thirty is the initial configured capacity, not a permanent ceiling. Workers need not all be running simultaneously.

This is an architectural target, not a statement that 30 workers, autonomous execution or distributed scaling are currently implemented.

## 2. Existing ten-engine baseline

The current `packages/aee/src/engines/registry.ts` declares these ten engine IDs, all with status `base_local`:

| Engine ID | Existing responsibility | Worker-layer relationship |
|---|---|---|
| `atomic_core` | Coordination, state and gates | Plans, schedules, dispatches and supervises worker tasks |
| `memory` | Local auditable memory/versioning | Provides scoped memory operations and provenance |
| `learning` | Learning proposals and evaluation/memory integration | Supports learning analysis and controlled knowledge integration |
| `research` | Governed local research records | Supports research, technical and scientific investigation |
| `optimization` | Local bounded optimization proposals | Supports architecture/code optimization proposals |
| `training` | Training proposals and GPU Bridge boundary | Supports training planning/authorized operation/monitoring |
| `experiment` | Experiment and GPU Bridge references | Supports experiment design, authorized runs and analysis |
| `evaluation` | Local evaluation/evidence records | Supports benchmarks, quality and regression evaluation |
| `evolution` | Version/lineage/promotion requests | Supports evolution planning; cannot self-promote |
| `recovery` | Local diagnosis and recovery plans | Supports recovery diagnosis and authorized recovery workflows |

**Important status qualification:** the registry labels are `base_local`; registry presence is not proof of full engine execution. The 2026-11-12 AEE implementation audit classifies Core, Training, Evaluation, Evolution and Recovery as partial; Memory, Learning, Research, Experiment and the Optimization planner have local implementations with the limitations recorded in that audit. The current persistent cycle state machine does not yet integrate an Optimization transition, and several cycle outputs explicitly state that training, weight mutation, promotion and infrastructure recovery are not real effects.

## 3. Initial worker catalogue

The following catalogue preserves all 30 proposed roles and the ten-team coverage. Assignment to engines is a design-level capability mapping, not a claim of one-to-one implementation.

| Team | Initial workers | Main engine capabilities |
|---|---|---|
| 1. Coordination and central intelligence (3) | Task Planner; Orchestrator; Supervisor | Core, with policy/evidence services |
| 2. Memory and knowledge (3) | Memory Manager; Knowledge Curator; Memory Auditor | Memory, Research, Evaluation |
| 3. Research (3) | Researcher; Technical Analyst; Scientific Researcher | Research, Memory, Evaluation |
| 4. Autonomous learning (4) | Learning Analyst; Data Curator; Learning Strategist; Knowledge Integrator | Learning, Memory, Research, Evaluation |
| 5. Model training (3) | Training Planner; Training Operator; Training Monitor | Training, Experiment, Recovery |
| 6. Experimentation (3) | Experiment Designer; Experiment Runner; Experiment Analyst | Experiment, Optimization, Evaluation, Recovery |
| 7. Evaluation (3) | Benchmark Engineer; Quality Evaluator; Regression Detector | Evaluation, Experiment, Memory |
| 8. Evolution and optimization (3) | Architecture Optimizer; Code Optimizer; Evolution Planner | Optimization, Evolution, Research, Evaluation |
| 9. Cybersecurity (3) | Security Auditor; Vulnerability Analyst; Defense Engineer | Research, Optimization, Evaluation, Core policy controls |
| 10. Recovery and audit (2) | Recovery Specialist; Independent Auditor | Recovery, Core, Evidence, Authorization, Evaluation |

The Cybersecurity team is a worker specialization, not an eleventh engine. The Independent Auditor must have a separate identity and review path from the worker/task being audited. It cannot approve its own work or acquire privileged mutation powers.

## 4. Worker platform components to design

Before implementation, specify and review:

1. **Worker Runtime:** isolated execution context, identity, capability set, lifecycle and cancellation.
2. **Worker Manager:** desired/active capacity, start/stop/drain, health and resource accounting.
3. **Worker Registry:** versioned worker definitions, team, skills, engine capabilities, model/runtime compatibility and status.
4. **Task/Message Contracts:** typed task envelopes, messages, results, errors, provenance, correlation IDs, idempotency keys and schema versions.
5. **Core Scheduler:** decomposition, dependency DAG, priorities, fairness, concurrency limits, leases, deadlines and retry policy.
6. **Policy and Authorization Adapter:** scoped permissions for every sensitive action; workers never mint or widen their own authority.
7. **Memory Adapter:** per-worker scratch memory, team-scoped shared memory and persistent AEE memory with provenance, versioning, access checks and retention.
8. **Evaluation and Audit Adapter:** independent review assignments, evidence requirements, immutable decision/event history and reproducible result references.
9. **Resource Governor:** CPU, RAM, GPU, token/context, concurrency, storage and budget limits; global and per-team ceilings.
10. **Portable Worker Host:** local and remote execution adapters without binding the architecture permanently to the current VPS or one GPU provider.

Prefer durable task state and an outbox/inbox or equivalent delivery design. Message delivery must tolerate retries and duplicates. A worker must not be considered complete merely because it emitted a success message; the scheduler must validate a persisted terminal result and required evidence.

## 5. Coordination and execution model

A proposed task lifecycle is:

`requested → planned → authorized (when required) → queued → leased → running → review_pending → completed`

Alternative terminal or recovery states must include `blocked`, `failed`, `canceled`, `expired` and `recoverable`. Exact states and transitions are subject to contract/schema audit.

- Core creates a versioned plan with task IDs, dependencies, owner/team constraints, budgets, deadlines and required evidence.
- Scheduler dispatches only tasks whose dependencies and policy preconditions are satisfied.
- Independent tasks may run concurrently; dependent tasks wait for verified upstream results.
- Leases/fencing prevent stale workers from committing after reassignment.
- Retry policy distinguishes transient failures from permanent validation/policy failures.
- Every task and message is correlated to a parent objective, cycle, worker identity and idempotency scope.
- Results are persisted before downstream tasks are unblocked.
- Independent review is required for code, security, training, learning and evolution changes according to risk.
- A failed or interrupted worker can be replaced without losing the durable task history.

## 6. Memory, communication and knowledge controls

Memory is tiered, not globally writable:

- **Worker scratch memory:** private, short-lived execution context.
- **Team memory:** scoped to team/approved collaborators.
- **AEE persistent memory:** governed, versioned and provenance-bound.
- **Project/task context:** references to immutable artifacts, decisions and evidence rather than unbounded copying.

Every shared item needs an owner/source, creation time, version, classification, permitted audience, integrity digest and review/expiry state where applicable. Knowledge Integrator may propose incorporation, but cannot silently promote unreviewed information into trusted persistent memory. Memory Auditor checks duplicates, conflicts, stale items and provenance. Secrets must never be copied into worker prompts or shared memory; secret access must use explicit short-lived capability grants and audited secret references.

## 7. Dynamic scaling and resource governance

Thirty workers are the initial logical catalogue/capacity target. The scheduler may activate only a subset. Additional instances may be created for a skill/team when queue depth, latency or service objectives justify it, and must be drained after work completes.

Scaling is bounded by configurable global, team and task limits for CPU, RAM, GPU, tokens, context, concurrency, storage, wall time and spend. Each worker instance receives a bounded lease and capability set. Scale-up must fail closed when quotas, authorization, budget or capacity reservations are unavailable. No paid GPU provisioning, external account creation or cloud deployment is authorized by this design decision.

## 8. Security and governance invariants

- Least privilege and deny-by-default worker identities.
- Worker identity is distinct from human owner/approver identity.
- No self-approval, self-promotion or self-expansion of permissions.
- No direct mutation of primary model weights by ordinary workers.
- No worker can change security policy, access secrets, delete persistent data, publish weights, deploy production or perform destructive infrastructure operations without explicit scoped authorization and required human approval.
- Training/experiment execution requires the existing authorization and resource gates.
- Evolution/promotion requires independently verified evidence and an authorized human approval path.
- Independent Auditor must be isolated from the implementation identity and must not be able to alter the evidence it reviews.
- Append-only audit events, canonical payload hashes, replay protection, concurrency controls and durable recovery are required.
- Worker-generated claims are untrusted input until independently checked; workers cannot supply their own trusted attestation.
- Prompt injection, tool misuse, data exfiltration, cross-tenant/team access and poisoned memory are explicit threat-model cases.

## 9. Repository audit findings and integration constraints (2026-11-12)

The initial repository inspection was performed before changing code for this initiative:

- `packages/aee/src/engines/registry.ts` contains the ten engine descriptors listed above; all are marked `base_local`.
- `packages/aee/src/engines/phases.ts` contains local record/proposal helpers for research, optimization, training, evaluation, evolution/promotion and recovery. These helpers do not establish 30 worker runtimes or a distributed scheduler.
- `packages/aee/src/cycle/service.ts` contains a persistent cycle state machine and authorization/evidence preflight. Its current transition table uses Core, Research, Memory, Experiment, Training, Evaluation, Learning, Evolution and Recovery; there is no Optimization transition. Its outputs explicitly mark simulated training, no weight mutation, no promotion and plan-only recovery.
- `packages/aee/src/authorization/service.ts` and `packages/aee-contracts` provide authorization and governance contracts that must be reused/extended rather than bypassed. Recent audit work identified a non-atomic boundary between consuming authorization and mutating cycle state; durable operation recovery/atomicity remains a prerequisite for reliable worker dispatch.
- The current AEE implementation audit identifies no integrated end-to-end autonomous scheduler/state machine coordinating all ten engines. It also records gaps in independent evidence trust, production authorization, recovery execution and operational validation.
- No worker runtime/manager/registry, 30-role catalogue, team-scoped message bus, durable task DAG scheduler or resource-based dynamic worker scaler was verified in the inspected paths.

This is a focused source inspection, not a complete security audit of every API, database adapter, event handler or deployment runtime. Phase 1 must complete that deeper audit before implementation begins.

## 10. Phased delivery plan

### Phase 1 — Complete architectural and security audit
- Read all AEE documentation, package contracts, migrations, adapters, API routes, authorization/evidence/policy services, event handling, tests and existing engine integrations.
- Trace actual execution paths for all ten engines; separate registry declarations, local helpers, persistent transitions and real side effects.
- Inventory task/event/message primitives already available outside `packages/aee`.
- Map each proposed worker role to reusable engine capabilities and identify missing interfaces.
- Audit transaction boundaries, concurrency, idempotency, replay, worker identity, isolation and recovery.
- Deliver architecture map, gap register, threat model, migration compatibility assessment and reviewed implementation plan.
- **Gate:** no worker implementation before the audit report and contracts are reviewed.

### Phase 2 — Worker contracts and architecture
- Define versioned worker, team, task, message, result, lease, capability and resource contracts.
- Define worker lifecycle, state machine, identity model and compatibility/version policy.
- Define task dependency DAG and idempotent dispatch/commit semantics.
- Define memory scopes and independent-audit boundaries.
- Produce ADRs and migration strategy; prove SQLite/PostgreSQL contract parity in design.

### Phase 3 — Durable Core coordination
- Extend Core with durable planning, dependency tracking, assignment, priorities and scheduling.
- Implement durable task journal, leases/fencing, outbox/inbox or equivalent, retries and crash recovery.
- Integrate authorization consumption and task/cycle mutation through a safe unit-of-work or recoverable operation protocol.
- Add bounded parallelism and cancellation.
- Do not start real compute without explicit scoped authorization.

### Phase 4 — Worker platform and first central team
- Implement Worker Runtime, Manager and Registry.
- Introduce Task Planner, Orchestrator and Supervisor first.
- Validate lifecycle, dispatch, dependencies, idempotency, cancellation, failure and restart.
- Workers initially invoke only existing local, non-destructive capabilities.

### Phase 5 — Remaining specialist teams
- Add the other nine teams and their 27 roles.
- Integrate roles through engine adapters; do not create replacement engines.
- Add cybersecurity-specific isolation and adversarial review.
- Maintain a role-to-engine capability matrix and per-role acceptance tests.

### Phase 6 — Controlled memory and collaboration
- Add worker/team/project memory scopes, provenance, versioning, review and retention.
- Add typed inter-worker messaging and controlled context sharing.
- Add knowledge curation, conflict/duplicate checks and approval-gated integration.

### Phase 7 — Evaluation and independent audit
- Add cross-worker review policies and reviewer independence checks.
- Require reproducible artifacts and evidence for high-risk results.
- Add quality, security, regression and benchmark review workflows.
- Ensure audit workers cannot approve their own work or rewrite evidence.

### Phase 8 — Dynamic scaling and distributed execution
- Add quota-aware worker activation/deactivation and scale policies.
- Add CPU/RAM/GPU/token/concurrency/storage/time/budget enforcement.
- Add portable local/remote worker hosts, health monitoring and recovery.
- Validate multi-process and multi-host behavior before any production claim.

### Phase 9 — Security, resilience and acceptance
- Threat-model and test privilege escalation, spoofed worker identity, replay, duplicate delivery, stale leases, poisoned memory, prompt injection, data leakage and reviewer collusion.
- Run concurrency, crash/restart, fault-injection, resource exhaustion and recovery tests.
- Validate SQLite/PostgreSQL consistency and migrations.
- Measure throughput, queue latency, worker utilization, cost per task and scaling behavior.
- Complete an independent security and architecture review.

## 11. Acceptance criteria

The 30-worker capability is not complete until all applicable criteria are evidenced:

1. All ten existing engines remain present and their existing contracts/tests remain compatible.
2. Exactly 30 initial role definitions exist across the ten approved teams; dynamic instances are separately counted from role definitions.
3. Every role declares skills, allowed engine capabilities, input/output schemas, resource ceilings and permission profile.
4. Core can persist a plan and dependency DAG, dispatch eligible tasks, and recover after process interruption without losing or duplicating committed effects.
5. Parallel independent tasks execute concurrently while dependent tasks remain blocked until prerequisites are durably verified.
6. Duplicate messages, retries and stale workers cannot commit duplicate or out-of-scope effects.
7. Worker and team memory scopes enforce access control and provenance; secrets are not exposed through shared memory.
8. Sensitive operations are denied without the required explicit scoped authorization and human approval.
9. Independent review is enforced for designated risk classes and reviewer independence is machine-verifiable.
10. Dynamic scaling respects every configured quota and cannot exceed approved spend or provision resources without authorization.
11. Local and distributed adapters have reproducible integration tests; production claims require real environment evidence.
12. Observability and audit trails link objective, plan, task, worker, engine invocation, authorization, artifacts, review and final result.
13. No worker can directly promote model weights, publish, deploy or change security policy.
14. Documentation, runbooks, threat model, migrations, rollback plan and operational limits are complete.

## 12. Non-goals and explicit exclusions

- Do not replace the ten engines with 30 new engines.
- Do not assume all 30 workers run continuously.
- Do not equate a worker definition, registry entry or mocked handler with an autonomous worker.
- Do not claim production autonomy from local tests or simulated execution.
- Do not enable self-modifying model weights, automatic promotion, production deployment or destructive operations.
- Do not provision paid compute, create external accounts, deploy, train or publish as part of this architectural documentation task.

## 13. Work backlog entry

Add the AEE 30-worker initiative as a high-priority, multi-phase workstream. Its first actionable item is **Phase 1 complete architectural/security audit and role-to-engine mapping**. Implementation phases remain blocked until that audit and the contract design are reviewed. Continue the existing AEE reliability/governance work in parallel; do not discard or reorder existing safety prerequisites merely to accelerate worker delivery.

## 14. Decision record

The owner has approved the direction of design: **10 existing engines + 30 initial specialized workers + 10 teams + Core coordination + controlled memory/communication + parallel execution + independent evaluation + quota-bounded dynamic expansion**. This approval authorizes architecture planning and documentation, not worker implementation, external provisioning, training, deployment or production autonomy.


## 15. Follow-up source audit — durable authorization boundary (2026-11-12)

A focused trace of `packages/aee/src/cycle/service.ts` and `packages/aee/src/authorization/service.ts` confirms the following sequence for cycle advancement:

1. Cycle state, actor, transition, budget and timeout are checked in a read-only store transaction.
2. Finalization evidence is checked before authorization consumption.
3. `AuthorizationService.consumeForAction` validates the authorization request scope (actor, engine, action, resource and canonical payload hash) and then consumes the one-time grant in its own store transaction.
4. Only after the grant is consumed does `CycleService` open a separate transaction to record the transition and update the cycle version/budget.
5. A unique-step-key replay path can return a previously committed transition after a retry, and `allowConsumedReplay` permits a matching consumed authorization to be reused after the exact scope/payload checks.

This is a useful idempotent recovery mechanism, but **it is not an atomic authorization-plus-cycle commit**. If the authorization transaction commits and the later cycle transaction fails for a non-replayable reason (database failure, process interruption before durable transition, actor/state race, or persistence error), the authorization may be consumed without a corresponding cycle transition. The current replay design handles the retry only when the same durable cycle transition was successfully committed and can be found by `(cycleId, stepKey)`; it cannot by itself prove that every failure window is recoverable.

### Required design work before worker dispatch

- Inspect whether the authorization service and cycle service share the same underlying transaction/store instance in every SQLite and PostgreSQL runtime configuration.
- Inspect transaction interfaces and adapters before deciding whether a single unit-of-work can safely cover authorization consumption, cycle transition, audit decision and outbox/task creation.
- If a single transaction is not portable, define a durable authorization-operation journal with explicit states (for example: requested, grant_consumed, domain_committed, recoverable_failure), stable operation identity, payload hash, replay policy and reconciliation worker.
- Ensure a grant cannot be replayed for a different task, cycle, step, actor, engine, resource or payload.
- Ensure worker dispatch occurs only after a durable domain commit/outbox record; never dispatch based only on a consumed authorization response.
- Add fault-injection tests at every boundary: after grant validation, after grant consumption, before cycle write, during cycle write, after cycle commit and before dispatch acknowledgement.
- Test concurrent retries and stale workers against both SQLite and PostgreSQL adapters.

**Do not implement a worker scheduler on top of the current boundary without first resolving or explicitly containing this failure mode.** This follow-up is audit/design work only; it does not alter the cycle state machine or authorization behavior.

## 16. Phase 1 worker audit checklist — evidence still required

The focused inspection so far establishes engine declarations, local phase helpers, the persistent cycle transition table and the authorization preflight sequence. The complete Phase 1 audit is still open until the following repository surfaces are traced:

- All files in `packages/aee-contracts`: transaction interfaces, record schemas, state enums, event/evidence/authorization contracts and compatibility guarantees.
- All SQLite and PostgreSQL governance-store adapters: transaction nesting behavior, isolation levels, unique constraints, event ordering and rollback semantics.
- All AEE API route handlers and middleware: caller identity, actor derivation, permission enforcement, request validation and error mapping.
- All migrations affecting cycles, transitions, authorization requests, nonces, decisions, evidence, artifacts and audit logs.
- All event/outbox/queue implementations across the monorepo that could be reused instead of introducing a competing message bus.
- Existing test fixtures and integration tests for SQLite/PostgreSQL concurrency, crash recovery, idempotency, replay and authorization.
- All ten engine service implementations, distinguishing declarations/helpers from invokable services and externally observable side effects.

The audit report must cite exact source paths and tests, mark each capability as implemented/partial/not implemented/not verified, and include a compatibility/migration plan. No worker runtime code should be added until this checklist and the Phase 1 gate are completed and reviewed.


## 17. Follow-up persistence-contract audit — separate unit-of-work boundaries (2026-11-12)

Further inspection of `packages/aee-contracts/src/unit-of-work.ts`, `packages/aee-contracts/src/governance.ts`, `packages/db/src/aee/sqlite/unit-of-work.ts`, `packages/db/src/aee/postgres/unit-of-work.ts` and `packages/db/src/governance/sql-store.ts` refines the atomicity finding:

- The AEE `AeeUnitOfWork` contract groups core state, engine runs, events, policy decisions, audit, memory, research, evaluations, evolution and recovery repositories.
- The governance contract separately defines `GovernanceStore` / `GovernanceTransaction` for actors, authorization requests/grants/approvals/decisions, evidence, cycles and cycle transitions.
- The inspected `AeeUnitOfWork` interface does **not** expose governance authorization or cycle repositories.
- The inspected `GovernanceStore` interface does **not** expose AEE engine-run/event/outbox repositories.
- SQLite AEE UoW opens a dedicated connection and transaction; PostgreSQL AEE UoW binds a transaction to a pool client. The governance store has separate SQLite/PostgreSQL transaction factories.

Therefore the repository currently has two distinct transaction abstractions. Their existence does not establish a single atomic transaction spanning authorization consumption, cycle transition, audit/event append and future worker task dispatch. A safe implementation must explicitly unify the required records under one transaction boundary, or use a durable operation journal/outbox with reconciliation and idempotent consumers. Do not assume the two existing UoWs can be nested or share a transaction merely because they target the same database.

### Concrete integration design constraints

1. Decide whether to extend a single driver-neutral governance transaction with the required cycle, audit, task, event and outbox records, or introduce a clearly owned orchestration UoW that composes repositories on the same physical transaction/connection.
2. Avoid opening a second connection/transaction from inside the first transaction callback; this can deadlock or commit only part of the operation.
3. For PostgreSQL, use one checked-out `PoolClient` for every write in the atomic operation; for SQLite, use one dedicated connection and the existing serialization/locking discipline.
4. Keep model calls, network, filesystem, GPU and worker execution outside database transactions. Commit a durable dispatch intent/outbox record first, then deliver it asynchronously.
5. Ensure the outbox consumer uses stable task IDs, leases/fencing, idempotent effect records and replay-safe acknowledgements.
6. Add parity tests proving rollback and crash recovery across both database adapters.

This finding narrows Phase 1: the audit must map transaction ownership and adapter wiring in runtime composition, not only compare interface definitions.


## 18. Follow-up audit — runtime wiring and legacy phase persistence (2026-11-12)

Inspection of `packages/aee/src/index.ts`, `packages/aee/src/engines/registry.ts`, `packages/aee/src/engines/phases.ts`, `packages/db/src/index.ts` and `packages/db/src/runtime.ts` reveals a second integration boundary beyond the separate GovernanceStore and AeeUnitOfWork contracts:

- The AEE package entrypoint exports the governance/cycle services, registry and phase helpers, but does not itself construct or inject the SQLite/PostgreSQL AEE UoW factory or GovernanceStore.
- The DB package exports both AEE UoW factories and both GovernanceStore adapters, but the inspected AEE entrypoint does not demonstrate a single runtime composition root that wires them together.
- The legacy `phases.ts` helpers accept a synchronous Drizzle `AppDb` handle and issue direct inserts. For example, evaluation/research/optimization create a domain row and then append an event as separate statements, without an explicit transaction wrapper in those helpers.
- These legacy helpers therefore must not be treated as implementations of the new UoW-backed worker task/event lifecycle. A process interruption between the domain insert and event insert can leave incomplete audit/event history unless the caller wraps both statements in a transaction.
- The Optimization Engine currently has a local proposal/list surface (`createOptimizationProposal` / `listOptimizationProposals`); its registry description explicitly says proposals are local and changes are not applied automatically. This is not a persistent optimization worker/service with governed task execution.
- `fullPhaseStatus` explicitly reports `realServiceValidated:false`, `realTraining:false`, `realDeploy:false`, `realPublish:false` and `productionPromotion:false`. Those flags correctly prevent interpreting local phase helpers as production capability.

### Required Phase 1 completion items

1. Locate and document every actual application composition root that instantiates AEE services, DB adapters and HTTP routes; trace whether SQLite and PostgreSQL select matching adapter pairs.
2. Verify whether any caller wraps legacy phase domain+event writes in a shared Drizzle transaction. If not, either add an explicit transaction boundary or deprecate those helpers in favor of UoW-backed services before workers consume them.
3. Define one canonical runtime factory that injects a matched governance store, AEE UoW and durable dispatch/outbox adapter. Reject partial or mixed-database wiring at startup.
4. Decide whether the future worker scheduler uses a dedicated orchestration UoW or a transactional outbox. Do not dispatch from the legacy phase helper path.
5. Implement Optimization Engine persistence through the canonical UoW, including proposal lifecycle, evidence links, policy decisions, audit/event records and human approval boundaries. Keep applying optimizations blocked until the separate authorization/evidence gates are satisfied.
6. Add adapter parity tests for domain row + event atomicity, runtime wiring, PostgreSQL/SQLite selection, rollback and crash recovery.

**Audit status:** this is source inspection, not a runtime integration test. The exact application composition root and all route callers remain to be traced; no worker runtime or optimization execution service was implemented in this step.


## 19. Legacy phase write atomicity — first bounded remediation (2026-11-12)

A bounded SQLite/Drizzle remediation has now been implemented in `packages/aee/src/engines/phases.ts`: each legacy phase helper that writes a domain record and its corresponding event now places those writes inside one synchronous Drizzle transaction. The promotion-request path groups its promotion row, audit-log row and event row in the same transaction. Covered paths are evaluation, research, optimization proposal, training proposal, evolution version, promotion request and recovery record.

A regression test in `packages/aee/src/phases.test.ts` creates a SQLite trigger that deliberately aborts event insertion, then asserts the optimization proposal row is also rolled back. This test is authored but has **not** been executed.

Scope and limitations:
- This fixes the domain+event partial-write window for these legacy synchronous helpers when called with the SQLite `AppDb` handle.
- It does not make the helpers PostgreSQL-compatible; the current `AppDb` legacy path is SQLite-backed and PostgreSQL runtime exposes no synchronous Drizzle handle.
- It does not unify GovernanceStore and AeeUnitOfWork transactions, create an outbox, or make authorization consumption atomic with cycle advancement.
- It does not authorize worker dispatch or optimization application.
- Runtime composition roots and route callers still require tracing.

Treat this as a narrow consistency improvement, not completion of Phase 1 or production-ready persistence.


## 20. API composition root and effective AEE route surface — verified (2026-11-12)

The earlier open question about whether the API has a composition root is now resolved. `apps/api/src/lib/state.ts` is the effective database composition root:
- `initState()` calls `initDbRuntime()` once and shares the resulting runtime.
- `getAeeUnitOfWorkFactory()` lazily creates the SQLite or PostgreSQL AEE unit-of-work factory against that runtime's SQLite handle or PostgreSQL pool.
- `getGovernanceStore()` lazily creates the corresponding SQLite or PostgreSQL GovernanceStore against the same runtime handle/pool.
- Shutdown closes the AEE factory before closing the shared runtime and resets cached references.

This confirms common underlying database resources, **not a common transaction**. Each factory/store still owns its own transaction boundary and connection acquisition. The separate-unit-of-work atomicity finding in sections 15–17 therefore remains open.

The effective API mount table is in `apps/api/src/app.ts`: it mounts `/api/aee` to `aeeContracts` and `/api/aee/governance` to `aeeGovernance`. The legacy `apps/api/src/routes/aee.ts` module is not mounted. It contains a first middleware returning HTTP 410 for every request, before its legacy handlers; those handlers are unreachable through the current app mount table. Therefore the direct Drizzle helpers in `packages/aee/src/engines/phases.ts` are not exposed through the current API surface found in this audit. Their bounded transaction fix is still useful for any internal caller, but it must not be mistaken for the current governed API's persistence implementation.

## 21. Remaining authorization-to-domain commit gap across governed API (2026-11-12)

Inspection of `apps/api/src/routes/aee-contracts.ts`, `apps/api/src/routes/aee-governance.ts`, `packages/aee/src/authorization/service.ts` and `packages/aee/src/cycle/service.ts` confirms the authorization/domain boundary is broader than cycle advancement:
- `/api/aee/core/state` consumes authorization through GovernanceStore, then mutates core state through AeeUnitOfWork.
- `/api/aee/core/actions` consumes authorization, then records/co-ordinates the action through AeeUnitOfWork.
- Cycle creation and pause/resume/cancel controls consume authorization before the separate cycle mutation transaction.
- Cycle advancement consumes authorization before its cycle transition transaction. The durable `(cycleId, stepKey)` transition supports replay only when that transition was committed; it does not repair the case where authorization was consumed and the process failed before the domain transaction committed.

The API's current routes require authentication and admin authorization; mutating contract routes additionally require `admin:write`. Do not bypass these routes or dispatch work directly from a consumed grant.

Required architectural correction before workers:
1. Introduce a single governed operation coordinator that records the immutable authorization decision/consumption and a domain operation intent under one atomic persistence boundary, or a separately durable operation journal with deterministic reconciliation.
2. Persist operation identity, actor, exact scope/payload hash, authorization request/grant, idempotency key, intended domain mutation, and lifecycle state.
3. Make the domain transition and dispatch outbox visible only after the operation's durable commit.
4. Reconcile pending/incomplete operations after restart without reusing authorization for a different payload or actor.
5. Add SQLite and PostgreSQL fault-injection tests at every boundary: after authorization consume, before journal/intent commit, after domain commit, before outbox acknowledgement, and during replay/concurrent duplicate requests.

No worker execution, external side effect, model mutation, or optimization application may be triggered by the current consumed-authorization response alone.


## 19. Cycle authorization boundary: confirmed call sequence and failure semantics (2026-11-12)

A targeted source trace of `packages/aee/src/cycle/service.ts`, `packages/aee-contracts/src/governance.ts`, `packages/aee-contracts/src/unit-of-work.ts` and the SQLite/PostgreSQL adapters confirms the following sequence in `CycleService.advance`:

1. Existing-transition replay lookup runs in a GovernanceStore transaction.
2. Cycle preflight and actor/state/budget checks run in a second GovernanceStore transaction.
3. Finalization evidence, when applicable, is verified before authorization consumption.
4. `AuthorizationService.consumeForAction` commits through its own GovernanceStore transaction.
5. The cycle transition insert and optimistic cycle update then run in a separate GovernanceStore transaction.
6. A uniqueness/concurrency conflict is reconciled by looking for the already-persisted transition. This is safe for the duplicate-commit case, not for a crash after grant consumption and before transition persistence.

The current `allowConsumedReplay` flag is therefore a retry aid, not a cross-operation atomicity guarantee. If step 4 commits and the process stops before step 5 commits, the grant may be consumed while no transition exists. The existing replay lookup cannot reconstruct a transition that was never durably written. The recovery branch also performs its cycle write after authorization consumption and must be included in the same failure analysis.

### Required design before worker dispatch

- Do not dispatch a worker, enqueue an external job, or emit a success signal on the basis of a consumed grant alone.
- Introduce a durable operation record keyed by a stable operation/idempotency key, with explicit states such as `authorization_pending`, `authorized`, `committed`, `reconciliation_required`, and terminal denial/failure states. The exact state machine must be reviewed against existing authorization semantics before implementation.
- Prefer one composite transaction boundary that can atomically update authorization request/grant usage, cycle state/transition, audit/event records, and an outbox row. Both SQLite and PostgreSQL implementations must use one underlying transaction/connection; calling the existing store transaction methods from inside another transaction is not acceptable.
- If a single transaction boundary cannot be delivered safely in the current architecture, use a durable operation journal with idempotent reconciliation. The journal must make the intermediate state queryable and recoverable after process death; it must not pretend that two independent commits are atomic.
- Dispatch only from a committed outbox record after the transaction/journal state proves that authorization and the governed operation are durably reconciled. Consumers must be idempotent and fenced against stale leases.
- Keep evidence verification and other read-only preflight outside the write transaction where safe. Do not perform model calls, network I/O, filesystem work, GPU work or worker execution while holding database transactions.

### Required failure-injection matrix

Test process failure immediately before and after authorization consumption; after grant/request update; before and after cycle transition insertion; before and after cycle version update; before and after outbox insertion; and during reconciliation. Assert that every state is either fully committed and dispatchable, or explicitly recoverable and not dispatchable. Run the same semantic suite against SQLite and PostgreSQL, including concurrent duplicate requests, stale operation retries, changed payload/idempotency conflicts, and database restart between each durable boundary.

**Status:** source-level audit only. No composite transaction, operation journal, outbox dispatcher, worker scheduler or distributed recovery was implemented or runtime-validated by this inspection.


## 20. Cycle advance source review — replay comment and recovery branch (2026-11-12)

A follow-up line-by-line review of `CycleService.advance` identified two details that must be reflected in the implementation design:

1. The inline comment beside `allowConsumedReplay: true` says the unique `(cycleId, stepKey)` transition is the durable idempotency boundary and suggests retry after authorization consumption but before the optimistic cycle write. The source only returns an idempotent result when that transition already exists. If authorization consumption commits and the process fails before transition insertion, no transition exists to replay; a retry therefore cannot rely on this unique key to recover the consumed grant. Treat the comment as an overstatement of the guarantee, not evidence of atomicity.
2. The `preflight.kind === "recover"` branch calls `recover(...)` after authorization has already been consumed. The normal transition path also rechecks timeout/budget inside its write transaction and can call `recoverInTransaction` after consumption. The durable operation design must model recovery outcomes as governed operations with their own transition/audit/outbox semantics, not as an exceptional side path.

Additional constraints for the proposed composite operation:

- Bind the idempotency key to actor, cycle, action, step key, authorization request, nonce/request hash, and canonical payload. A reused key with changed scope or payload must be rejected.
- Persist a terminal outcome for timeout/budget recovery so retry returns the same outcome without consuming another grant or executing a second recovery.
- Define whether a grant is consumed for a recovery outcome or only for a successful requested action. Preserve current policy semantics deliberately; do not silently change authorization meaning while fixing atomicity.
- Recheck cycle version and actor authorization in the same write transaction that consumes the grant and records transition/outbox. A preflight snapshot alone is insufficient under concurrent cycle mutation.
- Add concurrent tests where two different step keys race against the same cycle version, and where the same idempotency key is retried with identical and altered payloads.

**Status:** source review and design requirements only. No change to authorization semantics or CycleService behavior was made in this audit block.


## 21. Composite cycle operation — transaction boundary and durable recovery design (2026-11-12)

### Decision

Do not attempt to make two independently opened store transactions "atomic" merely because both stores point to the same SQLite file or PostgreSQL database. The current `AuthorizationService.consumeForAction` opens a read transaction to validate request scope and then delegates to `consume`, which opens another transaction. `CycleService.advance` subsequently opens a separate transaction to insert the cycle transition and update the cycle. This creates a committed-authorization / missing-transition crash window.

The preferred target is one transaction owner for the complete governed cycle mutation. Authorization validation/consumption, replay ledger, cycle version check, transition insert, cycle update, audit decision and outbox insert must use the *same transaction handle*. Do not nest store transactions or call a domain service that silently opens its own transaction from inside this unit of work.

### Required transaction-scoped contracts

Introduce a transaction-scoped authorization operation (name illustrative: `consumeForActionInTransaction(tx, input)`) that:
- Accepts the caller's already-open governance transaction; it must never open or commit a transaction itself.
- Loads the authorization request and validates actor, engine, normalized action, resource scope, canonical payload hash, approved decision, expiry, grant/request state and nonce semantics using that transaction.
- Perspires no scope check to a prior read transaction. Revalidate all mutable authorization facts at the write boundary.
- Records nonce consumption, request/grant usage, authorization decision-chain entry, and operation receipt in that same transaction.
- Treats an exact replay as a lookup of the original durable operation receipt, not as blanket permission to accept any nonce after a request is consumed.
- Rejects a reused operation/idempotency key if actor, cycle, action, step key, authorization request, nonce binding, canonical payload hash or request scope differs.

### Single transaction operation sequence

Within one transaction:
1. Lock/read the cycle and current version; verify actor is active and owns the cycle (or has the explicit administrative scope).
2. Look up the durable operation receipt by its unique idempotency scope. If present, compare every bound field and return the stored outcome; otherwise continue.
3. Validate transition legality, pause/cancel/terminal state, timeout and budget using the locked/current cycle row.
4. Validate authorization request scope and consume its one-time authorization/nonce in this same transaction. The policy for timeout/budget recovery must be explicit: either the approved action is consumed and the recovery outcome is stored, or the request is not consumed and a separately authorized recovery action is required. Do not decide this implicitly in exception handling.
5. For finalization, re-check the verified evidence record and target artifact/commit binding in the same transaction (or use an immutable, cryptographically bound verification record whose identity/hash was validated before entering the transaction and whose immutability is enforced).
6. Insert exactly one cycle transition, update cycle state/budget/version with optimistic compare-and-swap, append the governance/audit decision, insert a durable operation receipt and insert an outbox event.
7. Commit. Only after successful commit may an outbox dispatcher publish/lease work for workers.

### Operation receipt and outbox invariants

The operation receipt is the authoritative replay result and should bind at minimum:
- operation ID; cycle ID; step key; actor ID; action and transition outcome;
- authorization request ID and a non-secret nonce digest/reference (never persist raw credentials unnecessarily);
- canonical request/payload hash; expected and committed cycle versions;
- transition ID/hash; evidence verification ID/hash when applicable;
- created/committed timestamps and a stable outcome payload.

Enforce a database unique constraint on the canonical idempotency scope (at minimum cycle ID + step key) and a separate unique operation ID. The receipt and transition must commit together. A retry with the same scope and identical hash returns the recorded result. A retry with altered scope/hash returns an idempotency conflict. A consumed authorization without a receipt must not be treated as a successful replay.

The outbox row must be written in the same transaction as the receipt and transition. It needs a stable event ID, aggregate/cycle ID and version, event type/schema version, canonical payload/hash, creation time, delivery state, attempt count, lease owner/expiry and last error. Dispatch is at-least-once; consumers must deduplicate by event ID and enforce aggregate version/fencing. Never claim exactly-once delivery from a transactional outbox.

### SQLite/PostgreSQL implementation constraints

- SQLite: use one connection and one `BEGIN IMMEDIATE` transaction for all reads/writes in the operation. Avoid calling a service/store wrapper that starts a second transaction or takes an independent mutex.
- PostgreSQL: use one checked-out `PoolClient`; lock the cycle row (`SELECT ... FOR UPDATE`) or use versioned compare-and-swap, and perform every mutation through that client.
- The canonical composition root must construct one transaction-scoped unit of work that exposes authorization, cycle, audit, evidence-verification and outbox repositories over the same underlying transaction.
- Do not solve this by sharing a pool or SQLite filename; transaction identity, not database identity, is the guarantee.
- Keep existing store APIs compatible until both adapters, migration, wiring and tests are complete. No partial switch in which authorization is transaction-scoped but outbox or audit still commits independently.

### Recovery and concurrency test matrix

Add deterministic tests for: crash before transaction; crash after authorization validation but before commit; failure after nonce insert; failure after grant/request consumption; failure after transition insert; failure after cycle update; failure after receipt/outbox insert but before commit; successful commit followed by dispatcher crash; duplicate delivery; same-key exact retry; same-key altered payload; consumed request with missing receipt; two different step keys racing the same cycle version; two identical requests racing; timeout and budget recovery; actor revocation/race; expired/revoked grant; evidence verification changed/revoked before commit.

Every injected failure before commit must roll back authorization consumption, nonce, transition, cycle mutation, receipt and outbox together. After commit, retries must return the persisted receipt without consuming authorization again. Outbox delivery may repeat, but worker effects must be idempotent/fenced.

**Implementation status:** design only. No transaction-scoped service, schema migration, outbox, dispatcher or worker execution is implemented by this section. The current split-transaction behavior remains unchanged and must continue to block worker dispatch.


## 22. Composition-root and persistence adapter audit — implementation boundary (2026-11-12)

A source review of the current composition root and tests confirms the exact integration gap:

- `apps/api/src/lib/state.ts` constructs and caches an AEE unit-of-work factory through `getAeeUnitOfWorkFactory()`, and separately constructs/caches a `GovernanceStore` through `getGovernanceStore()`. They may use the same SQLite handle or PostgreSQL pool, but callers receive distinct transaction owners.
- `GovernanceStore.transaction(work)` exposes a `GovernanceTransaction` whose methods cover actors, authorization requests/grants/nonces/decisions, evidence/verification, cycles and transitions. It does not expose AEE engine-run/event repositories or an outbox.
- The AEE unit-of-work factory owns its own transaction lifecycle and repository set. No current public contract accepts an already-open `GovernanceTransaction` or proves that it shares the governance transaction's SQLite connection / PostgreSQL PoolClient.
- Therefore the safe extension is a new composite transaction factory at the database adapter layer, not a service-level wrapper around the existing two factories. The composite callback must receive one transaction context with governance repositories plus the required AEE audit/event and outbox repositories. Both SQLite and PostgreSQL adapters must implement the same contract and rollback semantics.
- The API composition root must construct exactly one composite factory per runtime and inject that capability into the cycle orchestration path. Existing read-only callers may continue using their current abstractions until migration is complete; the mutating cycle path must not mix old and new transaction owners.

### Confirmed test coverage and remaining race gap

`packages/aee/src/cycle/service.test.ts` already covers same-step concurrent retries (one durable transition and one idempotent result), plus timeout/budget recovery and evidence preconditions. That does **not** cover two distinct step keys racing against the same cycle version, nor a process failure between authorization consumption and cycle persistence. The new composite transaction must add those cases rather than replacing the existing tests.

### Implementation order

1. Define composite transaction contracts in `packages/aee-contracts` without changing existing store semantics.
2. Implement a single SQLite transaction adapter and a single PostgreSQL PoolClient adapter, including fault-injection hooks for tests only.
3. Add durable operation receipt and outbox schema/migrations, with unique constraints and immutable audit linkage.
4. Add transaction-scoped authorization validation/consumption; do not call the existing `consumeForAction` from inside the composite transaction because it opens its own transactions.
5. Migrate `CycleService.advance` to the composite operation only after both adapters and rollback/replay tests pass.
6. Wire the composite factory in `apps/api/src/lib/state.ts`; dispatch outbox records only after commit, using leases/fencing and consumer idempotency.

**Status:** composition-root, contracts, adapters and current test coverage were inspected at source level. This section narrows the implementation seam; no composite adapter, migration, receipt, outbox or dispatcher has been implemented or runtime-tested.


## 23. Progress snapshot — 2026-11-12

The following percentage is a conservative planning estimate for the **30-worker rollout**, not a claim that the AEE platform as a whole is only this complete:

- **30-worker rollout overall: approximately 10%.** Phase 1 (audit) is partially complete; Phase 2 (contracts/architecture) has an approved architecture and transaction design, but the versioned worker contracts are not yet implemented. Phases 3–9 have no accepted implementation deliverables yet.
- **Audit phase: approximately 50%.** The existing ten-engine registry, cycle state machine, authorization service, evidence contracts, governance persistence, API composition root and current concurrency/recovery tests have been inspected. Remaining work includes a complete trace of all ten engine execution paths, full API/middleware and migration review, event/queue inventory, threat model and final audit sign-off.
- **Worker runtime and 30 worker implementations: 0%.** No Worker Runtime, Manager, Registry, durable worker scheduler, outbox dispatcher or autonomous worker execution is claimed.
- **Validation: not yet established for the new work.** Source review and design documents are not runtime test evidence.

Method: the 10% overall figure is a rounded, phase-weighted estimate across the nine delivery phases; it deliberately gives no implementation credit to unbuilt runtime, workers, scheduler, memory collaboration or distributed execution. It must be revised only when concrete phase gates are met.


## 26. Central orchestration integration checkpoint — 2026-11-16

**Validated locally in this workspace.** This checkpoint does **not** claim production autonomy, distributed multi-host operation, real external effects, training/deployment/publication, or a completed 30-worker autonomous runtime.

- **30-worker rollout overall: approximately 38% (conservative, local).** Phase 2 contracts exist and the 30 approved worker contract handlers are executable through `AeeWorkerOrganization.executeContractTask` and orchestration adapters. Phases 3–5 have partial local implementation: durable objectives/tasks/events/decisions, queue-backed dispatch with leases/fencing/retries/recovery, central orchestration API, durable worker messages, supervision and observability. Phase 8 (distributed/multi-host, quota-governed scaling, autonomous worker hosts) and Phase 9 (threat model/fault-injection/security sign-off and external validation) remain largely open.
- **Worker definitions/contracts/handlers: 100% (source/test scope).** 30/30 workers in 10 teams remain present with contracts, implementations and local test coverage; not evidence of autonomous continuous operation.
- **Central orchestration integration: approximately 55% (local).** `task-routing`, `worker-handlers`, objective lifecycle, dependency-aware execution, lease/fencing-safe queue coordination, CAS-safe no-progress behavior, supervisor/reaper, durable `worker.message` journal events, metrics/health, and API routes for run/pause/resume/cancel/supervise/messages/metrics/health are implemented and tested locally.
- **Coordination and recovery: approximately 45% (local).** Multiprocess-safe queue coordination was verified with two real child processes claiming 4 tasks without duplicate leases. Recovery covers stale-lease reaping and queue-task reconciliation in-process/API supervision; there is no independent multi-host dispatcher/supervisor service yet.
- **Inter-worker communication: approximately 35% (local, durable journal model).** Team ACL checks and durable `aee_objective_events` `worker.message` records with idempotency are implemented and tested; there is no dedicated message table/bus, and idempotency lookup is bounded to recent objective events.
- **PostgreSQL validation: approximately 40% (isolated local test environment).** PostgreSQL 16 local test DB validated `0020_aee_orchestration`, PG orchestration stores/queue, durable messages, recovery and fenced concurrency. External/production PostgreSQL parity remains pending.
- **Multi-host/distributed execution and full security/operational validation: 0% claimed.** No remote worker hosts, autonomous distributed dispatch, production observability, threat-model execution, or external runtime evidence.

**Validation evidence (2026-11-16, local):** `npm run typecheck` passed in all workspaces; full `npm test` passed with isolated PostgreSQL test URL configured — 457/457 tests across 10 workspaces (`@axyron/api` 75, `@axyron/web` 1, `@axyron/aee` 169, `@axyron/aee-contracts` 22, `@axyron/atomic-layers` 10, `@axyron/db` 106, `@axyron/gpu-bridge` 54, `@axyron/gpu-orchestrator` 10, `@axyron/payments` 9, `@axyron/shared` 1). Notable additions: `packages/aee/src/orchestration/worker-integration.test.ts` (3), `packages/aee/src/orchestration/multiprocess.test.ts` (1, real child processes), `packages/db/src/aee/postgres-orchestration.integration.test.ts` (3), and `apps/api/src/aee-orchestration.test.ts` (1). 

Method: percentages are conservative, evidence-weighted estimates for this checkpoint only (source + local tests). They do not replace acceptance criteria in sections 11–12 and must be revised only with new evidence.


## 24. Composite adapter connection ownership audit — 2026-11-12

A source-level trace of `packages/db/src/governance/sql-store.ts` and both AEE UoW adapters confirms why a service wrapper cannot provide atomicity:

- SQLite GovernanceStore runs `BEGIN IMMEDIATE` on the supplied handle; SQLite AEE UoW opens its own dedicated connection to the same file and owns a separate transaction.
- PostgreSQL GovernanceStore checks out a PoolClient per transaction; PostgreSQL AEE UoW independently checks out another PoolClient.
- Both public factory APIs own transaction acquisition and do not expose transaction-bound repository builders. Calling one from the other's callback creates independent transactions.
- The new composite contract is therefore not implementable safely by nesting current public factories.

The required refactor is to extract internal repository builders that accept a caller-owned SQLite connection or PostgreSQL PoolClient, then construct a composite factory that begins/commits exactly once. Existing public factories should remain backward compatible. Add transaction-lifetime guards and prove all repositories use the same connection before migrating cycle writes.

Detailed source findings, transaction requirements, migration constraints and the adapter acceptance matrix are recorded in `docs/model-native/AXYRON_AEE_COMPOSITE_ADAPTER_CONNECTION_AUDIT_2026-11-12.md`.

**Status:** design seam clarified; no composite adapter, migration, service integration or runtime test is implemented. The authorization-to-domain crash window remains open and continues to block worker dispatch.



## 25. Immutable operation replay guard — implementation checkpoint (2026-11-12)

The composite transaction contract now includes `assertAeeOperationReplayCompatible` and the stable `AeeOperationReplayConflict` error. The guard compares all immutable replay bindings: actor, cycle, action, step key, idempotency key and canonical request hash. A reused idempotency key with any changed binding fails closed; an exact retry returns the existing receipt unchanged.

Added `packages/aee-contracts/test/composite-transaction.test.ts` with cases for exact replay, mismatch of every immutable field, and input immutability.

This is a real contract-level implementation and test source, but it is not yet called by a persistence adapter or CycleService. It does not provide database uniqueness, atomic authorization consumption, receipts/outbox persistence or crash recovery. Those remain blocked on the composite adapter.

**Progress accounting:** worker rollout estimate is now approximately **11%** (previously 10%), reflecting the implemented immutable replay guard and its focused test source within Phase 2. Audit phase remains approximately 50%; contract/architecture phase approximately 52%; worker runtime, durable scheduler and 30 worker implementations remain 0%. Tests have not been executed, so validation is not claimed.
