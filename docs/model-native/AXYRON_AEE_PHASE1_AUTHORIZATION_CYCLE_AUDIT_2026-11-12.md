# AXYRON AEE — Phase 1 audit supplement: authorization and cycle crash windows

**Date:** 2026-11-12  
**Branch:** `master`  
**Audited baseline:** `daed4dd1eed94acc31c9aac9205514fe8bed3577`  
**Files inspected:** `packages/aee/src/cycle/service.ts`, `packages/aee/src/authorization/service.ts`, `packages/aee-contracts/src/composite-transaction.ts`, `apps/api/src/lib/state.ts`, and the SQLite/PostgreSQL AEE unit-of-work adapters.

## 1. Confirmed cycle-advance transaction sequence

The current `CycleService.advance` performs these separate operations:

1. Opens a GovernanceStore transaction to check for an existing transition and validate replay identity.
2. Opens another GovernanceStore transaction for cycle preflight (actor, state, budget, timeout and transition definition).
3. For finalization, independently asks EvidenceService to require verified evidence.
4. Calls AuthorizationService.consumeForAction, which owns a separate governance transaction.
5. Opens a later GovernanceStore transaction to append the transition and update cycle state/version.
6. On a concurrency/unique conflict, performs a read transaction to recover an already committed transition.

The source comment in the authorization section explicitly acknowledges that consuming authorization and writing the cycle transition are separate transactions and that a crash between them cannot be recovered by the existing unique transition key.

## 2. Crash and race consequences

- **Crash after authorization consume, before transition commit:** the one-time authorization may be consumed while no cycle transition exists. The caller can retry only through the narrow consumed-replay path; that does not itself prove the complete cycle operation committed.
- **Concurrent advances:** cycle version checks and unique transition keys protect the cycle mutation from some races, but authorization is consumed before the version-checked transition transaction. A losing request can therefore have consumed authorization without winning the transition.
- **Recovery path:** timeout/budget recovery is also written after authorization consumption, so it shares the split-transaction window.
- **Evidence finalization:** evidence is checked before authorization consumption, which avoids burning authorization on a failed read-only evidence precondition; however, evidence validation, authorization consumption and final transition are not one atomic commit.
- **Control operations:** pause/resume/cancel use cycle-store transactions and transition/idempotency checks; they are not shown in this source path as sharing a composite governance transaction with authorization, receipt and outbox.

These findings do not prove an exploitable external vulnerability on their own. They prove that the current transaction sequence is not a safe durable dispatch boundary for autonomous workers.

## 3. Authorization controls observed

The inspected AuthorizationService:
- normalizes action names and hashes the immutable request scope;
- denies unknown actions by default;
- denies `real_effect` actions while real effects are disabled;
- requires role permission for reads;
- requires scoped grants and configured human approvals for write/sensitive actions;
- rejects self-approval;
- stores approval nonces and decisions in the governance transaction;
- uses bounded request, approval and grant TTLs and grant-use limits.

This is a meaningful governance foundation, but it does not remove the split transaction between authorization consumption and cycle mutation.

## 4. Adapter/composition finding

`apps/api/src/lib/state.ts` caches an `AeeUnitOfWorkFactory` and a `GovernanceStore` separately. SQLite constructors receive the same runtime SQLite handle, but the AEE unit-of-work factory owns its transaction wrapper/connection behavior and the GovernanceStore owns its own transaction/mutex behavior. PostgreSQL constructors independently check out PoolClients. A common database or pool is not proof of a common transaction.

The `CompositeAeeTransactionFactory` contract correctly requires governance, cycle, AEE repositories, receipt and outbox to share one physical transaction/connection, and explicitly forbids network/GPU/model side effects inside the callback. It is still a contract, not an implemented adapter.

## 5. Required design before dispatch

The first worker-dispatch-capable operation must atomically persist:
- authorization consumption/binding;
- cycle version and transition;
- immutable operation receipt with full request and authorization binding hashes;
- durable outbox event.

The outbox publisher must run after commit, be retryable, and tolerate duplicate delivery. A worker must claim a fenced lease and cannot commit after lease expiry/reassignment. No external effect is performed inside the database transaction. If a single-transaction adapter cannot be delivered for both databases, define and prove a durable operation journal/saga with explicit compensation and reconciliation before enabling dispatch.

Do not solve this by nesting current public transaction factories; that risks SQLite deadlocks and still does not guarantee PostgreSQL connection identity.

## 6. Audit status and progress

This supplement closes part of the source-level review of authorization and cycle mutation, but API route/middleware coverage, migration inventory, full engine call graph, threat model and adapter tests are still outstanding.

Conservative planning estimates for the 30-worker initiative (not test pass rates):
- Overall rollout: **11%**.
- Phase 1 architecture/security audit: **58%** (cycle/authorization transaction paths now traced; API/middleware, full migration inventory, full call graph and threat-model sign-off remain).
- Phase 2 contracts/architecture: **52%**.
- Composite persistence adapter integrated: **0%**.
- Durable scheduler: **0%**.
- Worker runtime/manager/registry verified: **0%**.
- Autonomous roles executable: **0/30 verified**.
- Team memory/messaging verified: **0%**.
- Dynamic scaling/distributed execution verified: **0%**.

No runtime tests were run in this audit slice. No worker code, scheduler, migration, external service, training job, GPU, deployment or publication was started.
