# AEE Phase 1 audit — engine and persistence implementation findings

**Date:** 2026-11-12  
**Branch:** `master`  
**Audited revision:** `37744c9d635c0b6c2c9585402e7686bfdb889c4f`  
**Scope:** focused source-level continuation of the 30-worker initiative audit. This is not a complete security audit and does not claim runtime validation.

## 1. Engine registry versus executable behavior

Source: `packages/aee/src/engines/registry.ts`

The registry declares exactly ten engine IDs: `atomic_core`, `memory`, `learning`, `research`, `optimization`, `training`, `experiment`, `evaluation`, `evolution`, and `recovery`. All ten descriptors use `base_local`. The descriptor notes explicitly qualify the capabilities as local/proposal-only and deny claims of real infrastructure, model training, external crawling, automatic code mutation, production promotion or infrastructure recovery.

Source: `packages/aee/src/engines/phases.ts`

The phase helpers use direct Drizzle database operations. The inspected operations:
- create local evaluation records and mark evidence as `realBenchmark: false`;
- record research items with crawling, external publishing and verification disabled;
- create optimization proposals and return `applied: false`;
- create training proposals and return `executesTraining: false` / `realExecution: false`;
- register local evolution versions and promotion requests, while production promotion remains blocked;
- create recovery diagnoses/plans and return `executed: false` / `realInfraAction: false`.

**Finding:** engine descriptors and local proposal helpers are not autonomous engine executors. The ten-engine inventory must remain intact, but worker adapters must call governed capabilities rather than treating these helpers as completed real-world actions.

## 2. Memory isolation review

Source: `packages/aee/src/memory/memory.ts`

The current memory helper:
- versions entries by namespace/kind/key and records a SHA-256 content hash;
- writes an event and audit-log record with the memory entry;
- exposes list filters for namespace, kind and key;
- currently loads at most 500 recent rows before applying those filters in process.

The inspected helper itself does not enforce team/worker ownership, per-caller namespace authorization, classification, retention, or a controlled cross-team sharing policy. This is a helper-level finding only: API middleware may impose additional controls and must be audited before concluding whether an externally reachable route is exposed.

**Required worker boundary:** private worker scratch, team-scoped shared memory and governed persistent AEE memory must be separate access scopes. Worker-supplied namespace strings must not be treated as authorization. Reads and writes need authenticated identity, explicit capability checks, provenance and bounded result queries.

## 3. Existing authorization/evidence/cycle persistence boundary

Sources:
- `packages/aee/src/authorization/service.ts`
- `packages/aee/src/evidence/service.ts`
- `packages/aee/src/cycle/service.ts`
- `packages/db/src/governance/sql-store.ts`
- `packages/db/src/aee/sqlite/unit-of-work.ts`
- `packages/db/src/aee/postgres/unit-of-work.ts`
- `apps/api/src/lib/state.ts`

The inspected composition root constructs and caches the AEE unit-of-work factory separately from the GovernanceStore. The SQLite AEE factory owns a dedicated connection; the SQLite governance store wraps the supplied handle. PostgreSQL factories independently check out PoolClients. Therefore, sharing a database file or pool does not make their transactions atomic.

The existing composite contract in `packages/aee-contracts/src/composite-transaction.ts` describes the intended one-transaction boundary and the immutable replay guard. Its focused test source checks exact replay and immutable-field mismatches. No inspected source wires that contract into both persistence adapters or the cycle mutation path.

**Dispatch remains blocked:** worker dispatch must not be connected to cycle advancement until authorization consumption, cycle transition, receipt, audit and outbox are committed through one transaction owner (or an explicitly proven recoverable protocol). Do not nest the existing public transaction factories.

## 4. Concrete implementation risks to close in Phase 1

1. Complete API route and middleware tracing for memory, authorization, evidence, cycle and engine operations; verify authenticated actor derivation and route-level permission enforcement.
2. Trace every engine invocation path and distinguish Drizzle legacy helpers from contract-backed AEE repositories.
3. Complete schema/migration inventory for both SQLite and PostgreSQL before adding receipt/outbox DDL.
4. Inspect transaction lifetime, SQLite cross-factory serialization and PostgreSQL PoolClient ownership before extracting transaction-bound repository builders.
5. Complete a threat model for worker identity spoofing, prompt injection, poisoned memory, cross-team access, replay, duplicate delivery, stale leases and reviewer collusion.

## 5. Phase gate and next safe implementation slice

**Phase 1 remains open.** The above findings extend the source audit; they do not authorize worker dispatch or prove runtime behavior.

Next safe slice:
1. finish API/middleware and migration tracing;
2. record a role-to-engine capability map for all 30 roles, with least-privilege permissions and explicit prohibited actions;
3. review the composite transaction contract against both adapter implementations;
4. only then extract transaction-bound SQLite/PostgreSQL repository builders, preserving existing public factory behavior and adding adapter-level connection-identity/rollback tests.

No worker runtime, scheduler, memory-sharing service, outbox dispatcher, distributed execution, real training, GPU provisioning, deployment or publication is implemented or claimed by this audit update.

## 6. Progress snapshot

These are conservative planning estimates for the **30-worker rollout**, not test pass rates or proof of production readiness:

- Overall 30-worker rollout: **11%**.
- Phase 1 architecture/security audit: **55%** (source findings expanded; API/middleware, full migration trace and threat-model sign-off remain).
- Phase 2 contracts/architecture: **52%** (architecture and replay guard exist; worker/team/task/lease/resource contracts and persistence adapters remain incomplete).
- Durable scheduler/composite persistence: **0% integrated**.
- Worker runtime/manager/registry: **0% verified**.
- Autonomous worker roles executable: **0/30 verified**.
- Team memory and controlled messaging: **0% verified**.
- Dynamic scaling/distributed host: **0% verified**.
- New implementation validation: **not run in this audit slice**.

The overall estimate remains 11% because this update adds audit evidence only; it does not count as implementation of the blocked runtime, scheduler or worker phases.
