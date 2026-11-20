> **EVIDENCIA HISTÓRICA:** este documento contiene resultados de ejecuciones anteriores y no debe interpretarse como el estado actual del modelo ni del repositorio. La plataforma conserva únicamente GPU Bridge y contratos compartidos. El runtime y los activos del modelo nativo se mantienen en el repositorio privado separado. Consultar [PROJECT_PROGRESS.md](../PROJECT_PROGRESS.md) para el avance vigente.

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


## 7. Execution update — 2026-11-10

The Phase 10 work branch was re-compared against `master` after the source changes. Current delta: **3 commits ahead, 0 behind**, affecting:

- `docs/gpu-bridge/PHASE10_EXECUTION_EVIDENCE.md` — this audit/evidence register.
- `packages/gpu-bridge/src/controller/jobs.ts` — enforced job transition graph; worker token rotation with hashed replacement, expiry, audit event, and invalidation of existing job authorizations; checkpoint records are stored as unverified/untransferred until server-side byte verification exists.
- `apps/api/src/routes/gpu-bridge.ts` — admin endpoint `POST /workers/:id/rotate-token`, returning the replacement token once.

**Important:** these source changes were committed to `phase/10-gpu-bridge` only. They have **not** been typechecked or tested in a local checkout during this execution, and have not been merged into `master`. Do not count them as verified. The transition graph is a first hardening layer; atomic multi-worker assignment, fencing, durable lease recovery, server-side artifact-byte verification, and transfer protocol remain open.

### Fresh branch comparison against master — 2026-11-10 (latest check)

| Branch | Commits ahead | Commits behind | Changed files | Change lines (GitHub diff) |
|---|---:|---:|---:|---:|
| phase/06-corrective-hardening | 5 | 0 | 2 | 57 |
| phase/07-postgresql | 0 | 0 | 0 | 0 |
| phase/08-object-storage | 10 | 0 | 9 | 641 |
| phase/09-cloud-portability | 8 | 0 | 300 | 21,411 |
| phase/10-gpu-bridge | 8 | 0 | 3 | 177 |
| phase/11-native-model | 28 | 0 | 20 | 235 |
| phase/12-commercial-inference | 14 | 0 | 8 | 130 |
| phase/13-saas-payments | 43 | 0 | 19 | 1,222 |
| phase/14-security-quality | 39 | 0 | 27 | 797 |
| phase/15-production-launch | 2 | 0 | 2 | 157 |
| main | 0 | 0 | 0 | 0 |

These are live GitHub comparisons against `master`, not completion percentages. **Phase 9 now reports an unusually large 300-file / 21,411-line delta** and must be investigated before any integration; do not treat the earlier 12-file comparison as current. Phase 6/8/9 and 11–15 contain unmerged commits; Phase 7 and `main` match `master`. No other branch was changed by this Phase 10 work. The latest Phase 10 source commit has no reported pull-request workflow runs or status checks; no passing CI is claimed.


## 8. Additional hardening — 2026-11-10

The Phase 10 branch now also contains these source-level safeguards in `packages/gpu-bridge/src/controller/jobs.ts`:

- Worker assignment requires a registered/active worker with a stored token hash and a non-expired credential.
- Assignment uses a conditional database update as the final claim check; conflicting claims fail rather than overwrite another worker.
- Job status transitions execute inside a transaction and use a compare-and-set condition on the previous status.
- Worker-originated status changes must match the job's assigned worker session.
- Checkpoint metadata validates step, URI, SHA-256 syntax, and positive byte size; worker-supplied verified/transferred flags are ignored.
- Heartbeats use a conditional update requiring a live token and non-revoked session, preventing a heartbeat racing with revocation from restoring an active worker state.

These are source changes only. They have not been typechecked or executed against a local database in this session; no fresh test pass or production readiness is claimed.

### Latest observed Git comparison

At the latest GitHub comparison, `phase/10-gpu-bridge` was **13 commits ahead, 0 behind** `master`, with 4 changed files and 222 diff lines. Current changed files: `apps/api/src/routes/gpu-bridge.ts`, `packages/gpu-bridge/src/controller/jobs.ts`, `packages/gpu-bridge/src/controller/portable.ts`, and this evidence document. Worker action authorization now also rejects stale/disconnected sessions until they heartbeat back to active. Branch counters for other phases are volatile while those branches are being updated; use the latest live comparison table in the execution report rather than treating prior snapshots as permanent.


## 9. Durable replay protection — 2026-11-10

Additional Phase 10 changes:

- Added `protocol_replay_nonces` to the Drizzle SQLite schema and a PostgreSQL migration at `packages/db/migrations/sql/0003_gpu_bridge_replay_nonces.sql`.
- The nonce registry uses a unique `(worker_session_id, nonce)` constraint and bounded retention (default 10 minutes, configurable up to 24 hours).
- Both the compatibility nonce consumer and protocol-envelope validation now consume a durable nonce record; duplicate nonce and storage failures fail closed. The nonce registry is separate from request/response idempotency so the two lifecycles do not collide.
- `pollAuthorizedJob` now rejects missing, revoked, expired, or non-active worker sessions before returning a job.

### Verification state

The latest source commit was checked for GitHub Actions workflow runs and combined commit status. The integration returned **no associated workflow runs and no status checks** for the commit; therefore this is **not a passing CI result**. No local typecheck, unit tests, database migration execution, race test, or provider/Colab run has been performed in this session. These changes remain unverified source changes.

### Latest live branch comparison against master

| Branch | Ahead | Behind | Files | Diff lines |
|---|---:|---:|---:|---:|
| phase/06-corrective-hardening | 12 | 0 | 5 | 144 |
| phase/07-postgresql | 1 | 0 | 1 | 48 |
| phase/08-object-storage | 15 | 0 | 10 | 695 |
| phase/09-cloud-portability | 8 | 0 | 14 | 379 |
| phase/10-gpu-bridge | 20 | 0 | 7 | 280 |
| phase/11-native-model | 40 | 0 | 21 | 377 |
| phase/12-commercial-inference | 21 | 0 | 10 | 239 |
| phase/13-saas-payments | 90 | 0 | 25 | 1685 |
| phase/14-security-quality | 60 | 0 | 29 | 841 |
| phase/15-production-launch | 10 | 0 | 5 | 319 |
| main | 0 | 0 | 0 | 0 |

Counts are a point-in-time GitHub comparison, not quality or completion measures. Branches 6–15 contain unmerged commits relative to `master`; `main` matches `master`. This Phase 10 work has not merged anything into `master` or `main`.


## 10. Latest Phase 10 work snapshot — 2026-11-10

### New source and test changes

- `packages/db/src/schema.ts` and `packages/db/src/migrator.ts`: declare and create the durable replay-nonce registry for SQLite.
- `packages/db/migrations/sql/0003_gpu_bridge_replay_nonces.sql`: PostgreSQL migration with worker+nonce uniqueness and expiry index.
- `packages/gpu-bridge/src/communication/idempotency.ts`: compatibility nonce consumption now writes to the durable registry, prunes expired entries, and fails closed on duplicate nonce or storage errors.
- `packages/gpu-bridge/src/controller/portable.ts`: envelope validation uses durable nonce consumption after worker/job authorization; authorization and active-session checks remain required.
- `packages/gpu-bridge/src/phase6.test.ts`: added a test asserting one-time nonce consumption and duplicate replay rejection. This test has been authored but not run here.
- `packages/gpu-bridge/src/controller/jobs.ts`: worker polling now requires an active, token-backed, non-revoked, non-expired worker.

### Updated engineering estimates

| Area | Estimated implementation |
|---|---:|
| Protocol and envelope validation | 80% |
| Job lifecycle and transition guards | 70% |
| Worker authentication/authorization | 75% |
| Token rotation/revocation | 75% |
| Heartbeat and polling | 55% |
| Durable replay/idempotency | 75% |
| Atomic assignment and concurrency | 50% |
| Reports and metrics | 55% |
| Cancellation | 45% |
| Checkpoints | 60% |
| Disconnect recovery/reassignment | 35% |
| Artifact transfer/resume | 30% |
| Server-side artifact integrity | 35% |
| HTTPS/control-plane validation | 35% |
| Provider compatibility | 55% |

Overall source implementation estimate: **64%**. Historical local-test coverage remains **55%**; newly added tests have not been executed. Real provider/Colab validation remains **0%**. These are engineering estimates, not CI results or production readiness claims.

### Latest live branch comparison against master

| Branch | Ahead | Behind | Files | Diff lines |
|---|---:|---:|---:|---:|
| phase/06-corrective-hardening | 12 | 0 | 5 | 144 |
| phase/07-postgresql | 1 | 0 | 1 | 48 |
| phase/08-object-storage | 17 | 0 | 11 | 729 |
| phase/09-cloud-portability | 8 | 0 | 14 | 379 |
| phase/10-gpu-bridge | 24 | 0 | 9 | 336 |
| phase/11-native-model | 40 | 0 | 21 | 377 |
| phase/12-commercial-inference | 21 | 0 | 10 | 239 |
| phase/13-saas-payments | 90 | 0 | 25 | 1685 |
| phase/14-security-quality | 61 | 0 | 29 | 857 |
| phase/15-production-launch | 10 | 0 | 5 | 319 |
| main | 0 | 0 | 0 | 0 |

The latest Phase 10 commit was queried for associated GitHub Actions workflow runs and combined commit status: both returned empty. CI is therefore unverified. The branch is 24 commits ahead and 0 behind `master`, with 9 changed files and 336 diff lines. No changes were made to `master` or `main`.

## 11. Independent follow-up audit — 2026-11-10 (current branch snapshot)

The live GitHub comparison was repeated against `master` after the Phase 9 merge. Current counts are:

| Branch | Ahead of master | Behind master |
|---|---:|---:|
| main | 0 | 52 |
| phase/06-corrective-hardening | 0 | 40 |
| phase/07-postgresql | 0 | 51 |
| phase/08-object-storage | 0 | 31 |
| phase/09-cloud-portability | 0 | 1 |
| phase/10-gpu-bridge | 25 | 52 |
| phase/11-native-model | 40 | 52 |
| phase/12-commercial-inference | 25 | 52 |
| phase/13-saas-payments | 90 | 52 |
| phase/14-security-quality | 61 | 52 |
| phase/15-production-launch | 10 | 52 |

This table supersedes earlier point-in-time tables in this document for the current audit snapshot. These counts show commit divergence, not implementation or test completion. In particular, the Phase 10 branch is not a simple fast-forward candidate: it has unique commits and is missing 52 commits now present in master.

### Migration finding — confirmed

The Phase 10 SQLite migrator's `CORE_DDL` includes `protocol_replay_nonces`, but that DDL is only executed by migration `0001_core`. The migration runner records applied IDs and skips them on subsequent runs. Therefore an existing database that has already recorded `0001_core` will not receive the new replay-nonce table merely because the table was added to `CORE_DDL`. The Phase 10 migrator also lacks master's `0006_object_storage_transfers` entry.

Required correction before merge:
- Start from master's current migrator, retaining `0006_object_storage_transfers`.
- Add a separate, later SQLite migration for `protocol_replay_nonces` (with safe `CREATE TABLE/INDEX IF NOT EXISTS` behavior).
- Keep the Drizzle schema and migration DDL aligned.
- Add tests for both a fresh database and an existing database with migrations `0001` through `0006` already recorded; verify no existing rows are lost and the new table/indexes exist.
- Re-run the complete DB and GPU Bridge test suites after reconciliation.

### Worker API review

The branch contains a separate worker router at `apps/api/src/routes/gpu-bridge-worker.ts`. Its worker authentication checks a bearer token against a stored token hash and checks revocation/expiry; the report path validates the envelope, checks worker-session identity, claims idempotency, and authorizes job actions. These are positive source-level controls. Existing tests exercise simulated API flows, but they do not establish real Colab/GPU execution, distributed PostgreSQL replay atomicity, or live multi-worker race safety. Those remain unverified.

### Integration gate at this snapshot

PR #41 remains open and draft, GitHub reports `mergeable=false` / `mergeable_state=dirty`, the branch has zero associated Actions runs, and the head commit has zero status checks with combined state `pending`. No CI pass is claimed. Do not merge until reconciliation and fresh CI/test evidence are available.

## 12. Follow-up code reconciliation — 2026-11-10

The following corrective changes have now been committed to `phase/10-gpu-bridge`:

- `packages/db/src/migrator.ts` is based on the current `master` migrator, preserving `0006_object_storage_transfers`, and adds additive migration `0007_gpu_bridge_replay_nonces`.
- Migration 0007 creates the SQLite replay-nonce table, its unique worker/nonce index, and an expiry index. It runs independently of the already-applied `0001_core` migration.
- `packages/gpu-bridge/src/communication/idempotency.ts` now retains master's stricter SQLite transaction requirement and owner/lease fencing for completion, failure, and abandonment, while adding Phase 10's separate durable replay-nonce registry.
- `packages/db/src/db.test.ts` now checks fresh schema creation and an upgrade from migrations 0001–0006, including preservation of an existing object-transfer row and rejection of a duplicate worker nonce.
- Existing Phase 10 tests in `packages/gpu-bridge/src/phase6.test.ts` already exercise one-time nonce consumption and replay rejection.

These are source and test additions only. They have **not** been executed in a local checkout or in GitHub Actions in this session. The latest checked head had zero check runs and zero commit statuses; no passing CI is claimed.

### Current integration blockers

- PR #41 (Phase 10 -> master) remains draft and `dirty`.
- PR #42 (master -> Phase 10 synchronization) was opened as a draft and is also `dirty`; it has not been merged.
- The branch remains diverged from master. Do not merge either PR until all conflicting files have been reconciled and the final head has successful CI, DB migration tests, GPU Bridge tests, typecheck, and build.

The live branch comparison immediately before this documentation commit reported Phase 10 at 29 commits ahead and 52 behind master. This documentation commit itself adds one further Phase 10-only commit; re-query GitHub for the authoritative post-commit count.


## 13. Worker-report replay enforcement — 2026-11-10

A follow-up route audit found that the durable nonce helper and table existed but the authenticated worker `POST /report` handler did not invoke them. This left the additional retention guarantee disconnected from the real API path once the shorter idempotency response record was removed or expired.

The Phase 10 branch now:

- Calls `consumeProtocolNonce` immediately after a fresh idempotency claim in the worker-report handler.
- Rejects nonce reuse by a different request with HTTP 409 (`replay_detected`) and abandons only the current claim.
- Allows the same request ID to reuse its nonce when reclaiming an expired processing lease; owner/lease fencing remains responsible for preventing stale owners from completing or failing the request.
- Adds unit coverage for same-request lease recovery versus cross-request nonce reuse.
- Adds an API regression test that sends a valid report, retries it idempotently, deletes the short-lived idempotency row, and verifies that a different request cannot reuse the retained nonce.
- Clears the replay-nonce table in API test setup to keep tests isolated.

**Verification remains pending.** These changes were committed to the Phase 10 branch, but no local execution or successful Actions run has yet been observed. This does not establish distributed PostgreSQL atomicity, real Colab/GPU execution, or production readiness.

## 14. PostgreSQL nonce failure semantics and atomic effect primitive — 2026-11-10

The following changes were added after the integration audit:

- consumePgProtocolNonce() now returns false only for a domain-level duplicate/replay or invalid input. PostgreSQL connection, query, and transaction failures are rolled back and re-thrown instead of being silently converted into false.
- Added executePgIdempotentEffect() as a PostgreSQL transaction primitive. It locks the idempotency row, verifies current owner and unexpired lease, executes database effects using the same transaction client, and commits the terminal response in that transaction. If ownership is stale or the lease is expired, the callback is not executed.
- Added packages/gpu-bridge/src/postgres-idempotency.test.ts with tests for cross-request nonce replay, same-request nonce retry, infrastructure-error propagation, atomic effect/terminal-record ordering, and stale-owner rejection.

**Important limitation:** the new transaction primitive is not yet wired into apps/api/src/routes/gpu-bridge-worker.ts. The actual worker routes still call getDb() and synchronous SQLite controllers. Therefore PostgreSQL runtime support for worker authentication, polling, heartbeat, and report/checkpoint mutations remains not implemented. The primitive alone does not satisfy the PostgreSQL integration requirement.

### Latest commit and verification

- Initial commit for this follow-up: e5a11caacc7685fac281ae06f30a7408dd135140.
- Latest Phase 10 commit before this evidence update: 9105c87781763f793d76460f783e5452f3b52b08.
- GitHub compare master...phase/10-gpu-bridge: 51 ahead / 52 behind, merge base d28e3bb188f585d468709d51e50c12595029a250.
- PR #41 remains open, draft, and mergeable=false.
- The latest code commit has no associated GitHub Actions workflow runs and no commit status checks.
- No local typecheck, test suite, PostgreSQL integration test, migration test, workspace build, or CI pass has been observed.

This is a partial corrective implementation, not a declaration that the Phase 10 branch is reconciled or ready to merge.

## 15. PostgreSQL worker authentication, polling and heartbeat — 2026-11-10

Implemented on `phase/10-gpu-bridge`:
- Added `packages/gpu-bridge/src/persistence/postgres-workers.ts` with PostgreSQL-backed worker-session lookup, conditional heartbeat and authorized-job polling.
- Exported the persistence module from the GPU Bridge package entrypoint.
- Updated `apps/api/src/routes/gpu-bridge-worker.ts` so worker authentication, `/poll` and `/heartbeat` select the PostgreSQL implementation when PostgreSQL is authoritative; SQLite remains the existing path in SQLite mode.
- PostgreSQL session fields are aliased to the route's existing camelCase contract.
- PostgreSQL report requests now fail closed with HTTP 503 (`postgres_worker_report_not_integrated`) instead of invoking SQLite-only idempotency/checkpoint/status code. This is an explicit safety boundary, not a completed report implementation.

Validation limits:
- Source and migration definitions were inspected against the current phase branch before implementation.
- No repository checkout or test runner is available in this session. Typecheck, unit tests, integration tests and build have NOT been executed; no passing result is claimed.
- PostgreSQL worker report/checkpoint/status atomic integration and the admin GPU Bridge routes remain outstanding. The worker API is therefore not yet fully PostgreSQL-compatible or production-ready.


## 16. PostgreSQL worker report path — 2026-11-10

Implemented on the Phase 10 branch:
- Added `packages/gpu-bridge/src/persistence/postgres-report.ts` and exported it from the package entrypoint.
- The PostgreSQL report path claims the request idempotency owner, checks the durable replay nonce, and executes worker/job authorization plus supported job/checkpoint writes through the same transaction client used to persist the terminal idempotency response.
- Job status transitions are checked against the GPU Bridge transition table; worker ownership and active authorization/action are rechecked while database rows are locked.
- Checkpoint payload shape, step, URI, SHA-256 and byte-count constraints are validated before insert. Checkpoints remain unverified/untransferred until the separate integrity/transfer workflow confirms them.
- The API report route now dispatches to this PostgreSQL implementation in PostgreSQL mode. SQLite behavior remains on the SQLite controller path.
- Added focused tests for missing/mismatched idempotency-key rejection before database access.
- Corrected the first PostgreSQL response to match the persisted replay response body.

Validation status:
- No TypeScript typecheck, unit test, PostgreSQL integration test or build was executed in this session. The package test script currently targets `src/*.test.ts`; nested persistence integration tests may not be included by that glob. Do not treat test files as passing evidence.
- A live PostgreSQL database was not available for validating SQL behavior. This path remains subject to native test execution and review.
- The admin GPU Bridge route family and full branch reconciliation against master remain outstanding. No merge, deployment, VPS operation, real GPU session or provider spend occurred.


## 17. PostgreSQL admin-route safety boundary — 2026-11-10

The administrative `/gpu-bridge` route family still uses synchronous SQLite controllers. Added an explicit PostgreSQL-mode guard returning HTTP 503 (`postgres_gpu_bridge_admin_not_integrated`) before any handler can call `getDb()`. This prevents the PostgreSQL runtime's intentionally-null SQLite handle from being accessed accidentally. Administrative worker/experiment/job operations are NOT yet implemented for PostgreSQL; the guard is a fail-closed boundary only.


## 18. PostgreSQL worker-report route consolidation and replay regression test — 2026-11-10

Follow-up review consolidated the PostgreSQL `/report` route so the API delegates to the dedicated `processPgWorkerReport()` service rather than maintaining a second copy of transaction, authorization, and lifecycle logic inside the route.

The service now owns the PostgreSQL report flow:
- Idempotency claim and request/payload binding.
- Durable nonce consumption independent of idempotency response retention.
- Worker session revalidation under row lock.
- Per-job authorization/action verification and job ownership checks under database locks.
- Validated checkpoint creation or allowed job-state transition.
- Business write and terminal idempotency response in the same PostgreSQL transaction.
- Transient infrastructure failures do not get converted into terminal idempotency failures; the lease remains eligible for retry/recovery.

Added a root-level `packages/gpu-bridge/src/postgres-report.test.ts` case using a fake PostgreSQL pool. It asserts that a first report commits its job write and terminal response, and an exact retry returns the stored response without repeating the job write. The package test command (`node --test --import tsx src/*.test.ts`) includes this root-level test file.

**Verification status:** tests have been authored but not executed in this session. The fake-pool test checks transaction ordering and replay behavior at the service boundary; it is not a substitute for a real isolated-PostgreSQL integration run. Typecheck, API suite, database migrations, full build and CI remain unverified. PostgreSQL admin-route support and complete master/Phase 10 reconciliation remain open gates.


### Additional native-PostgreSQL integration test authored

The root-level `postgres-report.test.ts` now also contains an isolated-PostgreSQL integration case (enabled only when `TEST_DATABASE_URL` or `AXYRON_TEST_DATABASE_URL` points to a PostgreSQL test database). It provisions a worker, experiment, assigned job and report authorization; submits a report; then retries the identical request and checks that the job's status and `updated_at` do not change on replay. The test uses the package's isolated-pool/migration helpers and is included by the package's `src/*.test.ts` script.

This integration case is **authored but not run**. No test database was connected in this session. Latest live GitHub check for the PR head: 78 commits ahead / 52 behind master; PR #41 remains open and draft with `mergeable=false`; the head has no associated Actions runs or commit status checks. This is not a CI pass.


## 19. Nonce replay after idempotency-record loss — 2026-11-10

A further security review identified a subtle replay condition: the nonce registry previously accepted the same `(worker, nonce, requestId)` even when the idempotency record had been deleted and a brand-new claim was created. That could permit the original business operation to run again if the shorter idempotency row disappeared while the nonce row remained.

Corrective changes:
- SQLite and PostgreSQL idempotency claims now distinguish a newly created claim (`recovered: false`) from an expired processing lease reclaimed by a new owner (`recovered: true`).
- Durable nonce consumers reject an already-seen nonce by default, including same-request reuse.
- The worker-report paths permit same-request nonce reuse only when the idempotency service confirms it reclaimed the same still-processing request after lease expiry.
- Updated unit tests assert the recovered-owner marker and nonce policy. The isolated PostgreSQL report test now also deletes the idempotency row after a successful request and verifies the retained nonce rejects re-execution with HTTP-equivalent 409 response and no second job write.

**Verification:** these tests are authored but not executed. The PostgreSQL integration case requires an isolated test database. This hardening does not change the outstanding requirements for full master reconciliation, admin PostgreSQL routes, CI, typecheck, and build.

## 15. Follow-up source audit — 2026-11-10

A source-level review of the PostgreSQL worker/report paths found and corrected two edge cases:

- **Unassigned checkpoint claim:** when a training job had no `worker_session_id`, the report transaction allowed the worker through its initial ownership check but its checkpoint update required an already-matching worker ID. The checkpoint update now atomically binds the job to the reporting worker with `COALESCE`, while its compare-and-set predicate permits only an unassigned job or the same worker. The checkpoint row and job binding remain in the same transaction as the idempotent terminal response.
- **Malformed token expiry:** PostgreSQL driver values may be returned as either `Date` or string. The worker route previously relied on JavaScript relational coercion, which does not safely compare arbitrary date strings to a `Date`. Expiry is now parsed explicitly and invalid timestamps fail closed as expired credentials.

Files changed in this update:
- `packages/gpu-bridge/src/persistence/postgres-report.ts`
- `apps/api/src/routes/gpu-bridge-worker.ts`

Commits:
- `0b36731104ed4d0d87de9a7585593f95c57b40e4`
- `8aa260637aa9bb712ce3883e8178f60eb03db956`

These corrections are source-reviewed only. No typecheck, unit test, PostgreSQL integration test, build, or live worker session was executed in this environment. The administrative PostgreSQL router is still fail-closed with HTTP 503 and remains unfinished. The branch is still divergent from `master`; do not merge or claim Phase 10 complete.

## 16. PostgreSQL administrative summary — 2026-11-10

The administrative GPU Bridge router now serves its read-only `/summary` endpoint from PostgreSQL when PostgreSQL is the active runtime. It reads worker sessions, training experiments, and training jobs from the PostgreSQL pool and returns an explicit read-only status. The middleware continues to fail closed with HTTP 503 for all other administrative endpoints in PostgreSQL mode; create/register/heartbeat/experiment/job/authorization/checkpoint/token-rotation/revocation mutations have not been ported yet.

Changed file: `apps/api/src/routes/gpu-bridge.ts`
Commit: `5efc5f6435b8cc26412bda8225e538bff171c4ef`

This is partial read-only compatibility, not completion of PostgreSQL administrative support. No test, typecheck, build, or live PostgreSQL runtime was executed for this change. The result is source-level only.

## 17. PostgreSQL admin summary data minimization — 2026-11-10

A follow-up security review found that the initial PostgreSQL `/summary` implementation used `SELECT *` on `worker_sessions`. That could expose the stored `token_hash` in an administrative API response, and raw PostgreSQL snake_case fields did not preserve the camelCase shape returned by the SQLite controllers.

Correction committed to `phase/10-gpu-bridge`:
- Replaced wildcard worker selection with an explicit allowlist of operational fields. `token_hash`, token expiry/revocation metadata, and other credential fields are not returned.
- Explicitly aliased PostgreSQL columns to the camelCase response contract for workers, experiments, and jobs.
- Kept the summary read-only; all PostgreSQL administrative mutations remain fail-closed with HTTP 503 until individually implemented.

Commit: `843cd06d1e756237803f8a22fc69030a94d19dc9`.

This is a source-level correction only. No API test, typecheck, PostgreSQL integration test, or build was executed in this environment. The summary still needs an automated regression test asserting that credential fields are absent and that the response shape matches SQLite. This does not resolve the broader Phase 10/master divergence or establish production readiness.


## 18. Initial PostgreSQL administrative worker operations — 2026-11-10

A first narrow slice of the PostgreSQL administrative API has been implemented on `phase/10-gpu-bridge`:

- Added `packages/gpu-bridge/src/persistence/postgres-admin.ts` with PostgreSQL worker creation and registration helpers.
- Worker creation inserts the session and its audit event in one transaction; audit failure rolls the session insert back.
- Worker registration stores only the supplied SHA-256 token hash, sets the bounded token expiry, updates hardware metadata, and rejects missing or revoked workers.
- The admin router now permits only `POST /workers` and `POST /workers/:id/register` in PostgreSQL mode, in addition to the read-only `/summary`. All other administrative operations remain fail-closed with HTTP 503.
- Added `postgres-admin.test.ts` for transaction ordering, audit rollback, token-hash persistence, and missing-worker rejection. The test file is authored but not executed.

Commits in this slice:
- `fa7f1e0` — PostgreSQL worker admin persistence.
- `a6db7a0` — export persistence functions.
- `6acc1c2` — route worker create/register through PostgreSQL when configured.
- `27c137c` — allow only those implemented PostgreSQL routes through the admin guard.
- `2246394` — add focused fake-pool tests.

Limitations: worker registration currently does not create a separate audit event, matching the existing SQLite controller behavior. PostgreSQL heartbeat, revoke, token rotation, experiment/job creation, authorization, and checkpoint administration are still not ported. The tests have not been run; no typecheck, migration execution, native PostgreSQL integration test, API suite, or build is claimed. No live worker, GPU, provider, or training action occurred.


## 19. PostgreSQL worker revocation and credential rotation — 2026-11-10

Extended the PostgreSQL administrative worker slice:

- `revokePgWorkerSession()` locks the worker row, marks the session revoked, invalidates all non-revoked job authorizations, and writes an audit event in one transaction. Missing workers fail without mutation.
- `rotatePgWorkerSessionToken()` locks and validates the worker, generates a new random token, persists only its hash, sets a bounded expiry, invalidates all outstanding job authorizations, and records the audit event in one transaction. The raw token is returned once to the API caller and is never stored in PostgreSQL.
- The API routes `/workers/:id/revoke` and `/workers/:id/rotate-token` now use these PostgreSQL implementations when PostgreSQL is active. The PostgreSQL route guard permits only these specifically implemented operations.
- Added fake-pool tests for revocation transaction behavior, missing-worker rollback, and rejection of rotation for revoked workers. Tests are authored but not executed.

Commits:
- `c44a523` — PostgreSQL worker revoke and token rotation persistence.
- `ee00b32` — route PostgreSQL revoke and rotation.
- `d32893e` — add focused tests.

Remaining limitations: PostgreSQL heartbeat, experiment/job creation, job authorization, and checkpoint administration are not yet ported. No typecheck, test run, PostgreSQL integration test, migration execution, or build was performed. No live worker or GPU activity occurred.


## 20. PostgreSQL worker heartbeat administration — 2026-11-10

Added PostgreSQL support for the administrative worker heartbeat endpoint:

- Heartbeat updates are conditional on a present token hash, no revocation timestamp, an unexpired token (or no configured expiry), and an allowed worker lifecycle state.
- A successful heartbeat marks the worker active/connected and updates its last heartbeat and optional metrics. A revoked, expired, missing, or otherwise ineligible worker receives `worker_not_authorized` rather than being reactivated.
- The API route uses this helper in PostgreSQL mode, and the route allowlist now includes only the specifically implemented heartbeat endpoint alongside summary/create/register/revoke/rotate.
- Added fake-pool tests for the SQL authorization predicates, metrics persistence, and rejected updates. These tests remain unexecuted.

Commits:
- `2ea3a6f` — PostgreSQL heartbeat persistence.
- `d4a5541` — API route integration and explicit PostgreSQL route allowlist.
- `af1294b` — focused heartbeat tests.

The remaining PostgreSQL admin gaps include experiment/job creation, job authorization, checkpoint operations, and complete end-to-end API verification. No tests, typecheck, build, migration, or live GPU/worker operation has been run here.


## 21. PostgreSQL experiment and training-job creation — 2026-11-10

Extended the PostgreSQL administrative API to create experiments and queue jobs:

- `createPgExperiment()` applies the same native model-config validator used by the SQLite controller, bounds name/notes input, and inserts the draft experiment plus audit event in one transaction.
- `createPgTrainingJob()` reads the persisted experiment configuration under a shared row lock, queues a job from that stored configuration (rather than trusting a client-supplied config), and writes the audit event in the same transaction.
- The API now routes `POST /experiments` and `POST /jobs` to PostgreSQL helpers when PostgreSQL is active. The route guard remains an explicit allowlist; job authorization, status mutation, and checkpoint routes are still blocked in PostgreSQL mode.
- Added fake-pool tests for job creation using stored config and rollback when the experiment is missing. These tests have not been executed.

Commits:
- `050ad4c` — PostgreSQL experiment/job persistence.
- `29f07be` — route integration.
- `08ad1fd` — job creation tests.

No test suite, typecheck, build, migration, or live PostgreSQL integration test has been executed. The implementation remains unverified at runtime.


## 22. PostgreSQL job authorization and administrative status — 2026-11-10

Added the next PostgreSQL admin slice:

- `authorizePgJobForWorker()` validates the TTL and action allowlist, locks and validates the worker credential state, locks the job, rejects terminal/already-assigned jobs, claims the job with a conditional update, creates a scoped expiring authorization, and writes an audit event in one transaction.
- `updatePgJobStatus()` applies the same job-state transition graph as the SQLite controller and uses a row lock plus compare-and-set update. Omitted metrics/errors preserve stored values.
- The API routes `POST /jobs/:id/authorize` and `POST /jobs/:id/status` now use PostgreSQL implementations. The route guard remains deny-by-default for every unported admin operation.
- Corrected PostgreSQL summary aliases to match the SQLite API response names (`modelConfigJson`, `configJson`, `metricsJson`) and restricted worker provider values to the supported provider enum.
- Removed a duplicate PostgreSQL heartbeat export so the canonical worker persistence helper is used consistently.
- Added fake-pool tests for authorization creation, unsafe-action rejection, and invalid status transition rollback. Tests are authored but not executed.

Commits:
- `d8b9e9a` — PostgreSQL authorization and job status persistence.
- `e6f9485` — route integration and summary response aliases.
- `3a31af3` — focused tests.
- `c2d8c38` — preserve omitted job error values.
- `f713e0f` — clarify test coverage name.

Remaining work includes PostgreSQL admin checkpoint management, reviewing migration/schema parity, reconciling the branch with `master`, and executing automated tests/typecheck/build/integration checks. No deployment, live GPU session, or real training was performed.


## 23. PostgreSQL administrative checkpoint recording — 2026-11-10

Added PostgreSQL support for `POST /jobs/:id/checkpoints`:

- The API resolves the assigned worker when the request omits `workerSessionId`, then the persistence helper rechecks assignment under row locks.
- `recordPgCheckpoint()` validates step, URI, SHA-256 and byte-size bounds; checks that the worker is registered/active, has a non-revoked unexpired credential, and has a live authorization containing the `checkpoint` action.
- The checkpoint insert, job transition to `checkpointing`, `last_checkpoint_id` update, and audit event commit atomically. Checkpoints remain unverified/untransferred until a separate trusted verification/transfer process exists.
- Added fake-pool tests for successful checkpoint persistence and rollback when the authorization lacks the checkpoint action. Tests have not been executed.

Commits:
- `10736a5` — PostgreSQL checkpoint persistence and authorization checks.
- `89a7b88` — API route integration.
- `69a11ec` — checkpoint tests.

No real object-store upload or checksum verification is performed by this admin endpoint. It stores checkpoint metadata only. Production readiness still requires storage integration, verification/transfer lifecycle, migration parity, reconciliation, and executed CI/integration checks.


## 24. PostgreSQL admin capability reporting — 2026-11-10

Updated the summary status label from `gpu_bridge_postgres_read_only_admin` to `gpu_bridge_postgres_admin_partial`, because the API now supports several PostgreSQL mutations while still intentionally blocking unported operations. This avoids describing the PostgreSQL admin surface as read-only when that is no longer accurate.

Commit: `53ba320`.

## 25. Reconciliation audit against current master — 2026-11-10

- Current master inspected: 0d7f1302d6314291a41bb52103fcfff73bb0eeb2.
- Merge base: d28e3bb188f585d468709d51e50c12595029a250.
- Phase branch head at this audit: 28d78b528457ae698ec6e3483c4d09f2392a481c.
- Git history remains divergent: Phase branch is 130 commits ahead and 121 behind current master. No merge commit has been created and no branch ref has been force-updated.
- The Phase branch CI workflow was restored to the current master workflow, including the phase-branch push trigger, Edge import graph guard, API edge adapter tests, Cloudflare Workers dry run, PostgreSQL integration job, and native-torch exclusion on phase branches.
- PostgreSQL migration loading was traced through packages/db/src/postgres.ts to loadCorePgMigrations() in packages/db/src/migrate-postgres.ts. The loader discovers numbered SQL files, so 0006_gpu_bridge_replay_nonces.sql is included by the existing migration mechanism. The SQLite counterpart is registered as 0007_gpu_bridge_replay_nonces in migrator.ts.
- A static three-way comparison was performed for the PR changed paths using the merge base, current master, and Phase branch. Overlapping edits needing deliberate manual reconciliation were detected in:
  - apps/api/src/routes/gpu-bridge-worker.ts
  - packages/db/src/db.test.ts
  - packages/db/src/migrator.ts
  - packages/gpu-bridge/src/communication/idempotency.ts
  - packages/gpu-bridge/src/index.ts
  - packages/gpu-bridge/src/phase6.test.ts
- Remaining Phase-only files and non-overlapping changes still require review as part of the final merge tree; this static comparison is not a substitute for a local Git merge or compiler/test run.
- No TypeScript, unit, integration, build, or CI result is claimed. At the time of this record, GitHub reported no status checks or PR workflow runs for the branch head.
- Acceptance remains blocked until the six overlapping files are reconciled, the complete merged tree is reviewed, and the restored CI suite passes. No GPU/Colab execution, deployment, production database operation, or paid resource was started.
