# ADR-004: AEE human approval and execution-time authorization

- **Status:** Proposed; contract and service implementation are not authorized by this record alone.
- **Date:** 2026-11-11
- **Scope:** Human approval for high-impact AEE actions, independent from policy evaluation and side-effect execution.
- **Related:** ADR-001, `packages/aee-contracts/src/repositories.ts`, `packages/aee/src/policies/gates.ts`, `packages/aee/src/core/atomic-core-contracts.ts`.

## Problem

The current AEE can record a run with status `approval_required`, but the repository contracts do not define a complete approval request/decision lifecycle. The coordinator records a local simulated run and does not execute real side effects. An `approval_required` status is therefore a policy outcome, not a human approval workflow or an execution grant.

ADR-001 separately requires scoped, expiring, revocable grants for side-effecting capabilities. This ADR defines the missing human-decision boundary; it does not implement sandbox, network, training, publication, promotion, or deployment capabilities.

## Decision principles

1. **Approval is not execution.** Approving a request only records a human decision. It never starts the requested action.
2. **Separate requester and approver.** The authenticated approver must be a different principal from the requester. Service accounts and null actors cannot approve.
3. **Bind approval to an immutable action snapshot.** Approval is bound to a canonical payload hash and explicit action/resource/environment scope. Any payload or scope change invalidates it.
4. **Re-evaluate policy at execution time.** A previously approved request must be checked against current policy, current core mode, current resource limits, and current capability grants immediately before any side effect.
5. **Fail closed.** Missing identity, invalid hash, expired approval, revoked approval, changed payload, unavailable persistence, stale policy, or ambiguous execution state blocks execution.
6. **Append-only evidence.** Requests, decisions, revocations, and execution claims are immutable events. Corrections are new records, not edits to prior decisions.
7. **Single-use and replay-resistant.** An approval can authorize at most one execution claim. Use an idempotency key and a unique execution claim to prevent replay.
8. **No broad admin bypass.** Admin role alone is not a grant for real training, GPU spending, external network access, artifact publication, production promotion, or deployment.

## Contract proposal

The implementation should use explicit records rather than overloading `PromotionRequestRecord`. Promotion is one use case; action approval has different scope, identity, hash, expiry, and replay requirements.

### Approval request

Minimum immutable fields:

| Field | Purpose |
|---|---|
| `id` | Unique request ID |
| `action` | Exact normalized action identifier |
| `resourceType`, `resourceId` | Explicit target scope |
| `environment` | Isolated/dev/staging/production target |
| `requesterId` | Authenticated principal who requested the action |
| `payloadHash` | SHA-256 of canonical action payload and scope |
| `policyProfile`, `policyVersion` | Policy context used when requesting |
| `requestedBudget` | Explicit resource/time limits, if applicable |
| `status` | Pending/approved/rejected/expired/revoked/consumed |
| `createdAt`, `expiresAt` | Bounded request lifetime |

The canonical hash input must include the action, resource scope, environment, normalized payload, and requested budget. Canonical serialization must be deterministic, reject unsupported values (undefined, functions, symbols, non-finite numbers, cyclic objects), and have documented Unicode/key-order rules. Do not hash an arbitrary `JSON.stringify` result without first defining canonicalization.

### Decision record

A decision is a separate append-only record:

| Field | Purpose |
|---|---|
| `id`, `requestId` | Decision identity and request link |
| `approverId` | Authenticated human approver |
| `decision` | Approve or reject |
| `reason` | Required human rationale |
| `payloadHash` | Exact hash reviewed by the approver |
| `decidedAt` | Decision timestamp |
| `policyVersion` | Policy context displayed to the approver |

Enforce at most one terminal decision per request. A rejection is terminal; a new attempt requires a new request. An approval must be rejected if the requester and approver are the same principal.

### Revocation and execution claim

Revocation and execution claims should be separate immutable records:

- Revocation: request ID, revoking actor, reason, timestamp.
- Execution claim: request ID, action hash, idempotency key, execution ID, claimed actor/service identity, claim timestamp, and final/uncertain outcome reference.

A unique constraint must prevent multiple successful claims for one approval request and prevent reuse of an idempotency key for a different action hash. The repository API must offer an atomic claim operation inside a transaction; read-then-write application logic is not sufficient.

## Required lifecycle

1. An authenticated requester submits an action request.
2. The policy engine evaluates the request. A blocked action cannot be approved around. Only `approval_required` actions may create an approval request.
3. The service normalizes and canonicalizes the exact action, scope, payload, environment, and budget, computes the hash, and appends a pending request.
4. An authenticated, independent approver reviews the complete immutable request and either approves or rejects it with a reason.
5. Immediately before execution, the service reloads the request and decision, verifies actor separation, expiry and revocation, recomputes the payload hash, and compares the exact action/scope/environment/budget.
6. The service re-evaluates all current policy gates and validates the separate capability grant required for that action.
7. The service atomically claims the approval using a unique idempotency key. A second claim must fail.
8. Only a separately implemented and independently authorized executor may perform the side effect. The approval service itself never executes it.
9. Append execution outcome evidence. If the executor outcome is uncertain after a crash, fail closed and require reconciliation; do not automatically replay the side effect.

## Storage and concurrency requirements

- Add typed approval request, decision, revocation, and execution-claim repositories to the AEE contract only after this proposal is accepted.
- Keep all request/decision/claim transitions inside explicit unit-of-work transactions.
- Add database uniqueness constraints for request terminal decisions, one-time execution claims, and idempotency keys.
- Implement SQLite first for isolated contract tests; PostgreSQL parity is required before shared/multi-instance production use.
- Do not add schema migrations until existing database layouts and migration conventions are reviewed. Migrations must be additive and versioned.
- Do not use timestamps alone as concurrency controls.
- Preserve append-only decision and audit history; do not update a request row in place to rewrite who approved it.

## Security and test matrix

Required negative tests include:

- requester attempts to approve their own request;
- unauthenticated, null, or service actor attempts to approve;
- blocked policy outcome attempts to create or consume an approval;
- payload, action, resource, environment, or budget changes after approval;
- approval expires or is revoked before execution;
- policy version/profile changes or a current policy gate now blocks the action;
- missing/invalid capability grant;
- duplicate decision, duplicate claim, and replayed idempotency key;
- concurrent execution claims from independent database connections;
- persistence unavailable or transaction interrupted;
- executor crash after claim with uncertain side-effect outcome.

Positive tests must prove that a valid independent approval can be claimed once, while still proving that the approval service itself never invokes an executor.

## Non-goals and safety boundary

This ADR does not authorize or implement real execution. In particular, it does not authorize paid GPU use, training, arbitrary shell commands, external network access, artifact publication, model promotion, deployment, VPS changes, or weights release. Those require separate capability contracts, isolated executor design, budget approval, adversarial security testing, and explicit operator authorization.

## Acceptance gates

- The project maintainer accepts this ADR.
- Contract and repository tests pass on SQLite and disposable PostgreSQL.
- Actor separation, immutable payload binding, expiry, revocation, policy revalidation, and atomic single-use claims are demonstrated.
- Audit evidence is append-only and does not expose secrets or sensitive payload contents.
- No side-effect executor is attached until its own security boundary and grants are separately reviewed.
