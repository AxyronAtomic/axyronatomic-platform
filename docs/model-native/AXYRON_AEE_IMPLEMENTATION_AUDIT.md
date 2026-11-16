# AxyronAtomic-v1.0-APEX-AEE implementation audit

**Audit date:** 2026-11-12

**Audited branch:** `master`

**Audited source revision:** implementation commit `61322ed4760a70bc95d4b47c132bbf12515af23c`, published to `master` on 2026-11-12; this audit update is a follow-up documentation commit

**Scope:** repository code and tests visible in the working tree. This is not a GPU run, deployed-service audit, or production certification.

## Status definitions

- **IMPLEMENTED:** a concrete component exists and has focused automated tests for its stated local contract.
- **PARTIAL:** useful code exists, but the complete engine behavior, integration, or operational evidence is missing.
- **NOT IMPLEMENTED:** no dedicated implementation was found in the audited native evolution-engine package.
- **NOT VERIFIED:** available repository evidence is insufficient to establish the claim.

## Ten-engine inventory

| # | Engine | Status | Evidence in repository | Remaining work |
|---|---|---|---|---|
| 1 | Core Engine | PARTIAL | Canonical identity, native model configuration, experiment contracts, persistent registries, a deterministic experiment work-queue planner and the contract-backed API core exist. | No dependency graph, cross-engine policy service, lifecycle supervisor or end-to-end autonomous cycle. |
| 2 | Memory Engine | IMPLEMENTED (local) | `evolution_engine/memory.py` provides typed provenance-bound storage, immutable event history, approval/revocation, retrieval, expiry and purge. PostgreSQL contract persistence also stores versioned memory. | No distributed memory service, retrieval-quality evaluation, encrypted storage or tested backup/restore. |
| 3 | Learning Engine | IMPLEMENTED (local) | `evolution_engine/learning.py` creates approval-gated proposals only from approved, unexpired memory and rights-cleared research, revalidating sources at approval time. | No validated continual-learning/forgetting controls and no automatic execution from an approved proposal. |
| 4 | Research Engine | IMPLEMENTED (local) | `evolution_engine/research.py` records source-grounded tasks with URL/excerpt hashes, rights/authorization fields, review states and approved-only retrieval. | No automated web/corpus collection, citation-quality scoring or external source-authenticity verification. |
| 5 | Optimization Engine | IMPLEMENTED (local planner) | `evolution_engine/optimization.py` builds deterministic, bounded, cost-capped campaigns over allow-listed configuration fields, materializes unapproved experiment specs and ranks measured trials by objective per cost unit. | No search executor, Bayesian/heuristic scheduler, multi-fidelity evaluation or automatic experiment approval/execution. |
| 6 | Training Engine | PARTIAL | Native PyTorch model/trainer, checkpoints and progressive T4 workflow exist. CI includes a CPU smoke pipeline. | No autonomous resource scheduler, durable job supervisor, GPU execution evidence, campaign orchestration or verified cloud execution. |
| 7 | Experiment Engine | IMPLEMENTED (local) | Deterministic experiment specs, lifecycle contracts, SQLite persistence, revision checks and append-only event history are implemented and tested. | No autonomous experiment proposer/prioritizer, queue, scheduler integration, policy service or multi-host registry. |
| 8 | Evaluation Engine | PARTIAL | Validation-only reports and versioned metric policies support deterministic local comparisons; candidate/test split separation is enforced. | No complete benchmark suite, independent report producer, signed evidence enforcement, adversarial/safety evaluation or external reproduction. |
| 9 | Evolution Engine | PARTIAL | Native depth/context growth, lineage-aware child checkpoints, evidence-bound candidate comparison and approval-gated champion registry are implemented. | No complete observe→propose→train→evaluate→compare→promote cycle; no supported width/head/vocabulary/tokenizer evolution; no automated rollback execution. |
| 10 | Recovery Engine | PARTIAL (planner) | `evolution_engine/recovery.py` classifies persisted experiment lifecycle states and checkpoint observations into conservative recovery recommendations; focused tests cover verified, missing, corrupt and unknown checkpoints plus terminal-state protection. | No checkpoint discovery/integrity scanner, durable recovery event log, actual crash/restart integration, backup verification, rollback drills or authenticated recovery grants. The planner never executes actions. |

## Verified local controls

The audited implementation and focused tests cover these controls:

- Experiment identity is derived from a canonicalized specification; specifications reject invalid source commits, digests, seeds and split configuration.
- Entering the experiment `RUNNING` state requires an explicit execution grant.
- Experiment registry transitions use SQLite transactions and expected-revision checks; event rows reject SQL UPDATE and DELETE.
- Validation comparison rejects test-split reports, suite mismatches, missing required metrics and disallowed regressions.
- Champion promotion requires an eligible comparison, matching candidate/report/checkpoint digests, expected revision and explicit operator approval.
- Champion event history rejects SQL UPDATE and DELETE.
- Native growth preserves existing model tensors and tests initial-function preservation for supported depth/context growth.
- Growth checkpoint creation verifies parent integrity and tensor lineage, resets optimizer/scheduler state and refuses to overwrite the parent or an existing destination.
- The Hugging Face publisher is guarded by the three explicit release gates and is not enabled for automatic publication.
- AEE persistence supports SQLite and PostgreSQL; PostgreSQL uses transactions, serializable isolation, guarded core-state updates, concurrent-safe memory versioning and keyset pagination.
- Optimization campaigns are deterministic under a policy, reject unbounded fields/duplicates/cost overruns, materialize unapproved specs and remain non-executing.

These are local code/test guarantees. They do **not** prove that evidence supplied by an external process is authentic, that a GPU training campaign succeeded, or that the model is production-ready.

## Critical gaps before an autonomous cycle

1. **Evidence trust:** hashes and HMAC establish integrity or shared-secret authenticity, not independent non-repudiation. Evidence verification is not yet enforced by champion promotion, and the evaluator is not independently attested.
2. **Policy boundary:** execution and promotion booleans are API-level gates, not authenticated scoped operator identities. Production use needs an authorization service with expiry, audit identity and replay protection.
3. **Orchestration:** there is no integrated scheduler/state machine coordinating all ten engines. Do not describe the AEE as autonomous yet.
4. **Optimization execution:** the new optimization engine plans and ranks bounded campaigns but does not run a search loop or approve/execute experiments.
5. **Recovery:** no durable recovery executor, integrity scanner or tested disaster-recovery workflow exists.
6. **Operational validation:** no real T4 training, long-run soak, cloud job recovery, multi-process production deployment, or Hugging Face release has been verified.
7. **Architecture scope:** growth currently supports context and depth only. Width, attention heads, FFN dimensions, vocabulary and tokenizer changes are not supported by the growth API.

## Release and safety posture

- No training job, GPU allocation, deployment, payment, or Hugging Face upload is authorized by this audit.
- Do not publish weights/checkpoints until architecture completion, approved training/evaluation, independent evidence verification and explicit operator release approval are all satisfied.
- Keep GitHub as the source/code/workflow repository and Hugging Face as the destination for approved model artifacts.
- Publish implementation commits on `master`; synchronize `main` only by fast-forward after the owner's explicit publication authorization. Do not force-push or rewrite published history.

## Next implementation sequence

1. Define a signed evidence envelope and verifier; bind report, checkpoint, dataset, tokenizer, source commit, evaluation suite/policy, toolchain and run identity.
2. Implement a policy-enforcing Core Orchestrator that can create plans and state transitions but cannot start compute without an authenticated, scoped operator grant.
3. Implement Recovery Engine first for safe restart/rollback of interrupted orchestrator state.
4. Harden the existing Memory Engine with retrieval-quality evaluation, encrypted storage and tested backup/restore.
5. Harden the existing Research Engine with automated collection, citation-quality scoring and source-authenticity checks.
6. Connect Learning, Training, Experiment, Evaluation and Evolution through one auditable cycle.
7. Add adversarial tests, crash/restart tests, concurrent execution tests and reproducible GPU validation before production claims.

## Four unresolved production gaps

These four gaps are explicitly **not** closed by this publication:

1. **Integrated autonomous cycle — NOT IMPLEMENTED.** Research, planning, controlled execution, evaluation and learning exist as separate local primitives, but no production scheduler/state machine coordinates them end to end.
2. **Production authorization — NOT IMPLEMENTED.** Human approval booleans, API permissions and local audit records exist, but there is no production authorization service enforcing scoped, expiring, replay-protected grants with full decision audit.
3. **Independent evidence verification — NOT IMPLEMENTED.** HMAC and digest checks provide local integrity primitives, but independent provenance validation, signer authorization and mandatory verification before promotion/release are absent.
4. **GPU training and model release — NOT VERIFIED / NOT PERFORMED.** No real GPU campaign, model-weight release, deployment or production validation was executed. The 250B-parameter and 125K-context targets remain architecture goals, not demonstrated capabilities.

**Conclusion:** AXYRON ATOMIC has a tested native model/training foundation, local implementations of all ten engine primitives and working SQLite/PostgreSQL persistence. It is still **not a complete autonomous system**: the integrated governed cycle, production authorization service, enforced independent evidence verification, measured GPU campaign and release evidence remain absent.


## PostgreSQL persistence and optimization progress

A driver-neutral AEE persistence contract now has both SQLite and PostgreSQL adapters. The PostgreSQL adapter is transactional, supports serializable isolation, uses a per-memory-key advisory lock plus a unique-version index to serialize version creation, and provides keyset pagination. PostgreSQL migration `0010_aee_persistence_integrity.sql` and SQLite migration `0009_aee_persistence_integrity` add the memory-version uniqueness guarantee and paging indexes. Focused integration tests run against an isolated PostgreSQL database and cover initialization, optimistic core-state conflicts, rollback, concurrent memory versions, pagination and input validation.

The API now selects the PostgreSQL AEE adapter at runtime instead of returning `aee_postgres_adapter_not_implemented`. The `/api/aee/persistence` endpoint reports the adapter as available for both SQLite and PostgreSQL.

A local Optimization Engine now exists in `training/native/evolution_engine/optimization.py`. It creates deterministic campaigns under an explicit policy: allow-listed fields, numeric bounds, trial limits, cost caps, duplicate rejection, immutable trial specs and cost-aware ranking. Campaigns require operator approval and always report `execution_permitted=False`.

## Evidence-authentication progress after the initial audit

A first local security primitive now exists in `evolution_engine/evidence.py`: HMAC-SHA256 signed envelopes bind model identity, experiment/checkpoint digests, source commit, corpus/tokenizer digests, evaluation suite/policy, run ID, metrics, sample count and UTC creation time. Verification uses a trusted-key map supplied out-of-band and can compare expected provenance fields. Focused tests cover valid verification, unknown keys, tampering, provenance mismatch, weak keys and schema rejection.

This improves the evidence foundation but does **not** close the production evidence gap: HMAC is shared-secret authentication, not asymmetric signing/non-repudiation; trusted-key lifecycle/rotation and signer authorization are not implemented; evidence verification is not yet enforced by champion promotion; and the current evaluator is not independently attested. Keep the Engine 8 and Engine 9 status **PARTIAL**.


## Recovery planner progress

A non-executing recovery planner now exists in `training/native/evolution_engine/recovery.py`. It classifies proposed/approved/running/completed/evaluated/terminal experiments and distinguishes valid, missing, corrupt and unknown checkpoint observations. A running experiment is only considered for checkpoint resume when the caller independently confirms the worker is interrupted and reports a verified checkpoint; missing/corrupt checkpoints are quarantined for operator assessment; unknown integrity or an unconfirmed interruption never resumes. Every plan explicitly requires operator approval and has `execution_permitted=False`. This is an initial decision layer, not an operational recovery service: it does not inspect files, validate checkpoint bytes, mutate registry state, restart compute or perform rollback.


## 26. Central orchestration engine — local implementation checkpoint (2026-11-16)

Implemented in-repo (local/governed scope): objective intake and idempotent submission, deterministic rule-based decomposition with DAG validation, dependency-aware execution, dynamic worker assignment by capability/risk/load/preference, bounded safe parallelism, result verification/hash sealing, retries/dead-letter recovery/requeue, pause/resume/cancel, per-objective progress/status, decision/event journaling, and bounded autonomous cycle execution.

New/updated modules: `packages/aee-contracts/src/orchestration.ts`, `packages/aee/src/orchestration/{planner,handlers,verification,execution-engine,orchestrator,memory-store}.ts`, SQLite/Postgres orchestration stores and migration `0019_aee_orchestration`, durable queue `claimTask/requeue`, and admin API routes under `/api/aee/orchestration` (`docs/aee/AEE_CENTRAL_ORCHESTRATION_ENGINE.md`).

Validation (this session): `npm run typecheck` pass; `@axyron/aee` 165/165 tests pass including new orchestrator tests; `@axyron/api` typecheck pass. PostgreSQL runtime parity and distributed multi-host execution remain not externally validated. Default task handlers are deterministic-local (declared metadata/result checks), not model-backed or external side-effecting.

**Progress accounting (central engine scope, conservative):** objective intake/planning 70%, DAG/dependencies 80%, durable queue integration 75%, dynamic assignment 70%, safe parallel coordination 65%, progress/priorities/interruption 75%, verification 70%, execution memory/journaling 70%, failure recovery 65%, autonomous cycle management 60%, distributed/production-grade autonomy 25%. These are component estimates, not claims of full autonomous production readiness.
