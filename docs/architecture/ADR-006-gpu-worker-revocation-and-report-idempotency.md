# ADR-006: GPU worker revocation and SQLite report idempotency

- **Status:** Partially implemented; report idempotency remediation remains required before production use
- **Date:** 2026-11-11
- **Scope:** GPU Bridge worker lifecycle and authenticated report handling
- **Decision owners:** AXYRON ATOMIC maintainers

## Context

A static review of the integration branch compared the SQLite and PostgreSQL worker/report paths. The two implementations currently differ in security-sensitive lifecycle and transaction behavior.

## Finding 1 — SQLite registration can revive a revoked worker

The SQLite `registerWorkerSession` implementation updates a worker by ID without a status predicate. It sets `status='registered'` and clears `tokenRevokedAt`. Consequently, a worker revoked through the admin revoke endpoint can be registered again through the admin register endpoint, which issues a new token.

The PostgreSQL implementation is stricter: `registerPgWorkerSession` updates only rows whose status is not `revoked` and rejects when no row is updated. This makes the revocation semantics environment-dependent.

**Decision:** Revocation must be terminal for a worker-session identity. Re-enrollment must create a new worker-session ID and must not clear the revocation marker on the old identity.

**Remediation applied on this branch:**
- SQLite registration now conditionally updates only non-revoked worker rows.
- The affected-row count is checked and a stable `worker_not_found_or_revoked` error is raised when registration is denied.
- A regression assertion was added to the GPU Bridge API test to verify that re-registration fails and the database row remains revoked.
- The new regression test has not been executed; runtime verification is still pending.

**Remaining verification:** confirm heartbeat, poll, and report remain denied after revocation, and keep SQLite/PostgreSQL behavior aligned.

## Finding 2 — SQLite report effects and idempotency completion are not atomic

The SQLite `/report` path claims an idempotency lease, consumes a replay nonce, performs a checkpoint or job-status mutation in a separate controller transaction, and only then completes the idempotency record. The PostgreSQL path instead runs the authorized database effect and terminal idempotency response in one transaction.

If the SQLite lease expires or ownership changes after the side effect commits but before the idempotency record is completed, the API can return `idempotency_lease_lost` even though the side effect has already occurred. A retry may reclaim the request and repeat the effect. Repeated checkpoint reports are particularly relevant because the job transition table permits `checkpointing -> checkpointing`, so a retry can create another checkpoint row.

**Decision:** For SQLite, a report's idempotency state transition, nonce consumption, authorization check, business mutation, and terminal response must have one atomic commit boundary, or the effect must have a durable unique idempotency reference that makes re-execution harmless.

**Required remediation:**
- Refactor the SQLite report handler so the claim/fencing check and report mutation are transactionally coordinated; do not assume a separate lease check makes the effect exactly-once.
- Add a unique durable association between a worker report request and any checkpoint/status effect where appropriate.
- Add fault-injection tests for lease expiry, process interruption after effect but before response completion, concurrent duplicate requests, and recovery/retry.
- Preserve fail-closed behavior if the database cannot establish ownership or commit the idempotency record.

## Operational boundary

This ADR is a static audit decision record, not a production-readiness claim. No database migration, data mutation, worker registration, token issuance, object-store operation, training, GPU execution, deployment, or CI workflow was performed. Runtime verification remains pending and must be separately authorized.

## Acceptance criteria

- A revoked worker identity cannot be reactivated in either persistence backend; the SQLite guard is implemented on this branch, but the regression test remains unexecuted.
- A replayed report cannot create duplicate checkpoint records or repeat a non-idempotent state transition.
- SQLite and PostgreSQL expose equivalent authorization, revocation, replay, and idempotency semantics.
- Tests exercise failure windows and concurrency; passing tests must be reported separately from static review.
