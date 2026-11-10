# Phase 10 — GPU Bridge execution and evidence register

**Target branch:** `phase/10-gpu-bridge`  
**Required integration target:** `master` (never `main`)  
**Baseline inspected:** `d28e3bb188f585d468709d51e50c12595029a250`  
**Review date:** 2026-11-10  
**Execution mode:** local-only preparation; no GPU, Colab, provider, deployment, paid resource, or training started.

## 1. Branch and dependency gate

At review time, `phase/10-gpu-bridge` points to the same commit as `master`. Phases 6, 7, and 8 branches also point to that commit. Phase 9 does **not**: `phase/09-cloud-portability` is one commit ahead of master (`8aee939a428606578a9c3a3c9cbf781cd7161191`) with changes in `README.md` and `docs/PHASE9_CLOUD_PORTABILITY_AUDIT.md`. Therefore the user-stated prerequisite “phases 6–9 integrated into master” is not currently true in Git history. Do not silently claim or assume Phase 9 is integrated.

The phase 11 branch is 16 commits ahead of master; phase 13 and phase 14 are each 3 commits ahead. Those differences are outside this phase and must not be pulled into this branch as incidental changes.

## 2. Existing GPU Bridge evidence

The master baseline already contains the GPU Bridge package, worker/admin API routes, database schema, Colab notebook scaffold, canonical request hashing/idempotency, worker/job authorization helpers, checkpoint SHA-256 helpers, storage interfaces/adapters, and disconnect-state helper. Existing documentation reports local/mock tests from earlier increments. Those reports are historical repository evidence, not a fresh test run in this execution.

## 3. Findings requiring implementation or proof

| Area | Current evidence | Remaining acceptance condition |
|---|---|---|
| Job lifecycle | Job states and API routes exist | One enforced transition graph; invalid transitions rejected in every route |
| Worker authentication | Worker sessions and token hash/expiry/revocation fields exist | Token rotation with one-time semantics, old-token invalidation, race tests |
| Authorization | Per-job action authorization helper exists | Every worker endpoint uses it; no cross-worker or unassigned-job access |
| Heartbeat/poll | Protocol and simulated polling transport exist | Authenticated runtime handlers, lease renewal and stale-worker handling |
| Assignment | Job/worker association exists | Atomic claim under concurrent workers; no double assignment |
| Reports | Worker report protocol exists | Strict schema, monotonic sequence/version, ownership and transition checks |
| Cancellation | Protocol action exists | Idempotent cancellation, race-safe terminal state, worker acknowledgement/timeout |
| Checkpoints | SHA-256 and manifest helpers exist | Server computes/verifies bytes; never trust worker-supplied `verified`; immutable/versioned manifest |
| Disconnect recovery | `nextStateOnDisconnect` helper exists | Persisted lease expiry, fencing token, safe reassignment from verified checkpoint |
| Transfer/resume | Part planning and storage interfaces exist | Authenticated multipart upload/download, per-part checksums, finalize/abort/resume tests |
| Artifact integrity | SHA-256 helpers exist | End-to-end verification before accepting, resuming, or assigning a checkpoint |
| HTTPS control plane | HTTPS/redirect guards documented | Production runtime TLS termination/config contract and negative tests; no public deployment yet |
| Provider portability | Colab notebook scaffold exists | Provider-neutral worker contract and documented adapter boundary; no live provider session |

## 4. Security invariants

1. Every mutating message has a unique request ID/idempotency key bound to canonical payload hash, worker session, nonce, and action.
2. Replay protection is durable and shared by all control-plane instances before any multi-instance claim.
3. Worker credentials are stored hashed; rotation/revocation invalidates prior credentials immediately.
4. A worker can only operate on jobs explicitly assigned and authorized to its current session, for the permitted action set and authorization lifetime.
5. Assignment and lease ownership are atomic; fencing tokens prevent stale workers from reporting, checkpointing, completing, or failing a reassigned job.
6. The server computes SHA-256 from received artifact bytes. Worker-provided hashes and flags are claims, not proof.
7. A checkpoint is resumable only after manifest, size, digest, job identity, sequence, and storage object have been verified.
8. Terminal job states cannot be reopened by late worker messages.
9. Control-plane endpoints fail closed without authenticated TLS deployment configuration; no credentials in URLs or logs.
10. No real GPU, Colab, training, paid provider, production storage, or deployment action is permitted without separate explicit authorization.

## 5. Required local test matrix

- Protocol schema, freshness, nonce and replay rejection.
- Same request/same payload idempotent replay; same key/different payload conflict.
- Expired, revoked, rotated, malformed and unknown worker credentials.
- Cross-worker, wrong-job, wrong-action and expired job-authorization rejection.
- Concurrent claim by N workers results in exactly one owner.
- Stale lease/fencing token cannot mutate a reassigned job.
- Heartbeat expiry and disconnect recovery with and without a verified checkpoint.
- Cancellation racing with completion/checkpoint/report.
- Checkpoint tampering, truncation, wrong job, wrong manifest and duplicate upload.
- Multipart interruption, retry, resume, finalize and abort.
- HTTPS downgrade/redirect and insecure endpoint rejection.
- All existing GPU Bridge, API, DB, typecheck and build suites remain green.

## 6. Status and honest progress

This file is an audit/evidence register, not an implementation-complete declaration. Existing scaffolds and helpers are present, but this review did not execute the repository test suite or validate any live service. Phase 10 remains **IN_PROGRESS / BLOCKED on dependency reconciliation and fresh local validation**. No production gate is passed by this document.

### Progress rubric
- Implementation present: measured by code paths, not documentation claims.
- Local tests: count only tests freshly executed against this branch.
- Real-service validation: count only authorized external integration evidence.
- Production readiness: requires all dependency gates and owner approval.

**Current evidence from this review:** branch comparison completed; source-level audit partial; fresh tests not run; real-service validation 0%; deployment 0%; training 0%.
