# AXYRON ATOMIC Governance, Evidence, Cycle and GPU Readiness Audit (2026-11-12, hardening update)

## Scope, baseline and limits
- Baseline verified at start of this cycle: `c087666d57e30b7a832d8add083d2d40595cb95d` on local/remote `master` and `main` (same SHA). Working tree at audit time: **uncommitted local hardening on `master` at `c087666`** (8 modified files + untracked `packages/db/migrations/sql/0012_aee_evidence_provenance.sql`); no staged changes; `.env` not modified; remote refs unchanged until explicit authorized publish.
- Controlled local/test contexts only (SQLite, isolated temporary PostgreSQL via dev container/admin DB `postgresql://axyron:axyron_dev@127.0.0.1:54329/postgres` creating/dropping temp DBs). No production DB migration, no deployment, no real GPU/training, no weight publication, no secret exposure.
- **Not claimed:** production authorization, external/production-grade independent evidence verification, integrated real autonomous execution of all engines, real GPU/distributed validation, model release, or “AXYRON ATOMIC complete/production-ready”.

## Critical fix: PostgreSQL/SQLite migration 0012 evidence provenance parity

### Discrepancy investigated
- Concern: `attestation_hash` possibly missing in `aee_evidence_verifications` while storage expects it.
- Finding: contracts/service/store do **not** model or persist `attestation_hash` on `aee_evidence_verifications`; it is correctly stored on `aee_evidence_records` (`attestationHash`) for single-use attestation traceability/reuse prevention. Fresh isolated PG schema inspection confirms `aee_evidence_verifications` columns include `id,evidence_id,verifier_actor_id,verifier_version,target_artifact_id,target_commit_sha,expected_evidence_hash,actual_evidence_hash,status,checks_json,reason,created_at_ms,verifier_session_id` (no `attestation_hash`, by design). `aee_evidence_records` includes `attestation_hash`, `trust_level`, `created_by_session_id`, declared/verified identity/provenance/attestation fields.

### Blocking issue found and corrected
- Root cause: migration `0011` installs immutability triggers on evidence/verification tables (`aee_reject_immutable_mutation` in PG; `trg_aee_evidence_*`/`trg_aee_evidence_verifications_*` in SQLite). `0012` upgrades/backfills existing rows (rename columns, set `created_by_session_id`, `verified_provenance_json`, `trust_level`, verifier session columns), which triggered `aee_immutable_record` on PG upgrade path.
- Fix implemented:
  - `packages/db/migrations/sql/0012_aee_evidence_provenance.sql`: temporarily drops evidence/verification immutability triggers before backfill DDL/DML, performs additive/rename/backfill operations idempotently, recreates immutability function/triggers after migration.
  - `packages/db/src/migrator.ts` (`0012_aee_evidence_provenance`): drops/recreates SQLite immutability triggers around backfill updates; fresh `0011` schema updated to hardened 0012-compatible shape (including unique attestation hash index) for new DBs.
  - `packages/db/src/governance/sql-store.ts`: evidence mapping/insert/query aligned to declared/verified fields, attestation/trust/session columns, `findEvidenceVerification`, fail-closed SQLite tx wrapping, and verification unique-violation handling.
  - `packages/db/src/db.test.ts`: migration expectation updated through `0012_aee_evidence_provenance`.

### Verified migration behavior (isolated temp PG/SQLite)
- Fresh PG: all core migrations `0001_core`..`0012_aee_evidence_provenance` apply and rerun idempotently; schema probe confirms expected evidence/verification columns and unique index `aee_evidence_attestation_hash_unique` on `aee_evidence_records(attestation_hash) WHERE attestation_hash IS NOT NULL`.
- Existing PG upgraded from 0011→0012 with legacy `aee_evidence_records` row: migration succeeds and rerun is idempotent; legacy row backfilled to `created_by_actor_id` preserved, `created_by_session_id='legacy-unverified-session'`, `trust_level='local_untrusted'`, `declared_provenance_json` preserved, `verified_provenance_json='{}'`, declared executor preserved; immutability trigger restored (post-migration `UPDATE` rejected `aee_immutable_record`/P0001).
- Parity scenarios (isolated PG temp DB vs fresh SQLite): local-untrusted evidence creation parity (`trust_level=local_untrusted`), attested+verified evidence parity, and same-attestation reuse across different records rejected as `attestation_reused` on both stores. Verification records remain append-only/immutable after migration.

## Identity, provenance and attestation hardening (local model)

### Implemented (code)
- `packages/aee-contracts/src/governance.ts`: `EvidenceAttestation`, `EvidenceTrustLevel` (`local_untrusted|attested_unverified|attested_verified`), declared vs verified identity/provenance, authenticated creator/session (`createdByActorId`, `createdBySessionId`), verifier actor/session on verifications, `findEvidenceVerification`.
- `packages/aee/src/evidence/service.ts`: session-derived creator required; client-declared generator/executor/provenance stored audit-only; `noTrustedAttestationVerifier` default fail-closed; `hmacAttestationVerifier` available as local/test verifier only; attestation hash/signature-bound envelope checked via verifier hook, trust level assigned (`attested_unverified` when attestation present but not trusted-verified, `attested_verified` only on trusted verification), verified executor/provenance populated only from verifier result, production evidence creation requires trusted attestation, attestation reuse rejected (`attestation_reused`) on unique attestation hash, verification checks hash/artifact/commit/file hashes/environment/command/result/creator auth, rejects self-verification by creator/executor/session, requires attested+verified trust and verified executor/provenance for pass/production eligibility, idempotent verification lookup and unique-conflict handling.
- `packages/aee/src/cycle/service.test.ts`: cycle finalize uses HMAC-attested verified evidence fixture consistent with hardened rules.
- `apps/api/src/routes/aee-governance.ts`: strict schemas, creator from `c.get("user").id` + `c.get("sessionId")`, verifier from authenticated session, safe governance error mapping/fail-closed behavior.

### Classification (explicit)
- **Declared evidence:** client-supplied labels/provenance/attestation fields recorded for audit only; never identity proof.
- **Local/untrusted evidence:** `trust_level=local_untrusted`, no trusted attestation; may be stored for local audit but cannot satisfy independent/production verification gates.
- **Attested-unverified evidence:** attestation present but not verified by trusted verifier/signature binding; not eligible as independent/production proof.
- **Attested-verified (local trusted-verifier) evidence:** verified by configured trusted verifier (HMAC in tests/local harness) with verified executor/provenance; can pass local independent verification checks only when verifier is distinct from creator/executor/session and evidence is complete/tamper-free.
- **Independent external evidence:** **not implemented/validated** (no external TEE/sigstore/CI/OIDC/notary infrastructure integrated).
- **Production-valid evidence:** **not established**. Hardened code rejects production evidence without trusted attestation and requires verified trust for gates, but no external production attestation custody/verification exists.

### Adversarial/security coverage (implemented tests)
- Creator spoofing: client-declared generator/executor remain audit-only; authenticated creator/session enforced; creator cannot verify own evidence.
- Executor/verifier identity: verified executor cannot self-verify as third party; verifier session same as creator session rejected by evaluation logic; verifier identity derived from session.
- Attestation/signature/hash/content: missing/untrusted attestation rejected for independent/production paths; production evidence without trusted attestation rejected; tampered attestation payload/hash/content causes rejection/mismatch; wrong commit/artifact rejected.
- Reuse/idempotency/concurrency: same attestation hash reused for different evidence record rejected (`attestation_reused`, PG/SQLite parity checked); concurrent same verification idempotent/safe (single verification record).
- Persistence/integrity fail-closed: closed/unavailable persistence rejected; evidence/verification/decision/transition tables append-only/immutable by triggers/constraints in covered stores; DB failure during operations fails closed in tests.
- Authorization adversarial cases (existing/validated): unknown actions denied, read/write/sensitive scope controls, self-approval rejected, incomplete approvals remain pending, expired/revoked grants unusable, nonce replay/idempotency conflict rejected, scope/privilege escalation/real effects denied, decision chain append-only/verifiable, closed persistence fails closed.

### Known limitation
- HMAC verification is a **local symmetric trust mechanism** for controlled tests/integration, not external independent identity. No HMAC secrets are logged/exposed by audited code paths; tests use local fixtures. External attestation verifiers/keys/infrastructure remain absent.

## 10-engine audit matrix (code-inspected)

| Engine | Real files/classes | Implemented functions (representative) | Persistence/deps | Coordinator/cycle integration | Auth/evidence/recovery | Side effects | Tests (representative) | Classification |
|---|---|---|---|---|---|---|---|---|
| `atomic_core` | `packages/aee/src/core/atomic-core.ts`, `atomic-core-contracts.ts`, `engines/registry.ts` | `ensureCoreState`, `getSummary`, `setCoreMode`, `coordinateAction` | AEE core/runs/events/decisions tables, audit log, DB tx; policy gates | Registered; referenced by cycle phases (`planning`, `awaiting_authorization`, control transitions) and governance policies | Legacy/local gates; governed API path via `/api/aee/governance` + cycle auth consume | Coordination records only, `realSideEffects:false`, no real infra/model mutation | `core/atomic-core-contracts.test.ts`, cycle/auth/governance tests | Registered, partially implemented/local, cycle-referenced, locally validated; **not** production-prepared |
| `memory` | `memory/memory.ts`, governance memory write policies, phase usage | memory put/list/versioning helpers, governed local write authorization | `aee_memory_items`/related local storage, governance grants/approvals for writes in governed flow | Registered; cycle `complete_research -> memory_record` local record | Governed write requires auth where enforced; no external vector/service | Local DB writes only | memory/DB/governance/cycle tests | Registered, implemented local, integrated in controlled cycle metadata, locally validated; **not** production-prepared |
| `learning` | `engines/registry.ts`, cycle definitions, policies | learning phase transition/output recording | cycle/audit/event persistence only in controlled flow | Registered; cycle `learning` phase to `decided` | Requires prior authorized/evaluated path in cycle; no weight mutation | Local state/output only, no model mutation | cycle/authorization policy tests | Registered, phase-implemented, controlled-cycle integrated, locally validated; **not** production-prepared |
| `research` | `engines/phases.ts`, registry, policies | `createResearchItem`, `listResearchItems`, `inspect_sources/record` policies | `aee_research_items`, local events | Registered; cycle start/research transitions | Local governed/admin controls on governed routes; legacy route disabled | Local record only, no crawling/external publish/validation automation | phase/governance/cycle tests | Registered, implemented local, cycle-integrated (controlled), locally validated; **not** production-prepared |
| `optimization` | `engines/phases.ts`, registry, policies | `createOptimizationProposal`, `listOptimizationProposals` | `aee_optimization_proposals`, events | Registered; policy-covered sensitive/local actions | Approval/grant controls in governance model where used | Proposal records only, not auto-applied | phase/authorization tests | Registered, implemented local, policy-covered, locally validated; **not** production-prepared |
| `training` | `engines/phases.ts`, registry, policies, readiness module in training tree | `createTrainingProposal`, list proposals, boundary refs; readiness preflight/report | `aee_training_proposals`, optional GPU bridge refs, readiness artifacts/checks | Registered; cycle `executing` records simulated training (`realTraining:false`) | `real_training` denied as real effect; proposal-only in AEE | No real training execution from AEE | phase/cycle/readiness tests (`tests/model-native/test_readiness.py`) | Registered, proposal/readiness implemented, cycle-referenced, locally validated; **not** executable as real training / **not** production-prepared |
| `experiment` | registry, policies, cycle transitions, GPU boundary helpers | experiment phase/action policies, cycle `experimenting` transition | cycle records, boundary read-only refs | Registered; cycle experiment phase recorded | Governed/blocked for real effects; read-only boundary intent | No real experiment execution | cycle/policy tests | Registered, phase/control implemented, controlled-cycle integrated, locally validated; **not** production-prepared |
| `evaluation` | `engines/phases.ts`, registry, evidence/cycle gates | `createEvaluation`, `listEvaluations`, local verdicts; cycle finalize depends on verified evidence | `aee_evaluations`, evidence records/verifications | Registered; cycle `evaluating` and `finalize` evidence gate | `requireVerified` enforced in cycle finalize path; evidence trust rules hardened | Local evaluation records; no invented external benchmarks | evaluation/phase, evidence, cycle tests | Registered, implemented local, evidence-gated in controlled cycle, locally validated; **not** independent/production evaluation |
| `evolution` | `engines/phases.ts`, registry, policies | `createEvolutionVersion`, `requestPromotion`, list versions/promotions | `aee_evolution_versions`, `aee_promotion_requests`, audit/events | Registered; cycle `decided/finalize` records local decision only | Production promotion blocked by immutable gates/policy; sensitive approvals modeled | Local lineage/promotion requests only, no production promotion | phase/policy/cycle tests | Registered, implemented local, policy-gated, locally validated; **not** production-prepared |
| `recovery` | `engines/phases.ts`, registry, policies, cycle recovery | `createRecoveryRecord`, list records, cycle timeout/budget/fail recovery transitions | `aee_recovery_records`, cycle transitions/state | Registered; cycle enters/acts in `recovering` on timeout/budget/error paths | Controlled transitions, fail-closed persistence; no real infra actions | Diagnosis/plan/state transitions only, `realInfraAction:false` | phase/cycle/DB tests | Registered, implemented local, integrated in controlled cycle recovery paths, locally validated; **not** production-prepared |

**Cycle integration determination:** the 10 engines are **registered and represented in local coordination/policy/cycle metadata and controlled transitions**, with simulated/local outputs and evidence/authorization gates where applicable. They are **not** demonstrated as a fully autonomous, real-world integrated execution system performing real research/training/deployment/publication with external verification.

## Routes and authorization/bypass matrix

| Route module | Mounted path(s) in `apps/api/src/app.ts` | Auth/role middleware | Central governance/evidence gate | Executable behavior | Classification/risk |
|---|---|---|---|---|---|
| `apps/api/src/routes/aee-contracts.ts` | `/api/aee` | `requireAuth`, `requireAdmin` on router | Contract-backed core coordination/policy gates (`@axyron/aee` contract core), **not** mediated by new `AuthorizationService` grants/approvals/consume/nonces API | Admin local contract operations, summary/persistence health; blocks real side effects per core/policy behavior | **Mounted/admin-controlled**, partial local controls, **not** centrally governed by new auth service; no production execution path |
| `apps/api/src/routes/aee-governance.ts` | `/api/aee/governance` | `requireAuth`, `requireAdmin` on router | Uses `AuthorizationService`, `EvidenceService`, `CycleService` with session-derived identities, nonces/idempotency, approvals/grants, evidence verification, safe error mapping/fail-closed store errors | Governance control plane (local/controlled): authorize/approve/grant/revoke/consume, decisions, evidence create/verify/list, cycle create/advance/control/get | **Mounted/admin-controlled, centrally governed local control plane**; not production IAM/evidence infra |
| `apps/api/src/routes/aee.ts` (legacy) | **Not mounted** | Legacy handlers included `requireAuth`, `requireAdmin`, but module now returns `410 legacy_aee_route_disabled` before any handler logic and cannot perform operations | None (legacy direct DB/service calls) | **Disabled:** all requests rejected `410 legacy_aee_route_disabled` even if accidentally mounted | **Unmounted and execution-hardened**; residual risk only if future code removes guard/mounts incorrectly (should be covered by regression test/review) |
| `system`, `auth`, `billing`, `chat`, `inference`, `admin`, `gpu-bridge*`, `webhooks` | various | route-specific | outside AEE governance scope except existing controls | existing app behavior | out of scope of this hardening, unchanged except not modified |

**Bypass conclusion:** no active mounted route provides non-governed AEE execution through `aee-governance`; legacy AEE route is not mounted and explicitly disabled. Legacy/contract AEE admin surfaces remain local and not equivalent to production authorization; real effects remain blocked by policy/design but consolidation into central authorization is a follow-up.

## Evidence and attestation matrix

| Aspect | State | Evidence |
|---|---|---|
| Creator identity | **Hardened local**: derived from authenticated actor/session, not client-declared | `EvidenceService.create`, API route, evidence tests |
| Declared generator/executor/provenance | **Audit-only** | stored fields, never elevate trust/verification |
| Attestation presence/hash/signature envelope | **Implemented local contract/checks** | `EvidenceAttestation`, `computeAttestationHash`, verifier hook, tamper/reuse tests |
| Trusted attestation verification | **Local only** (`hmacAttestationVerifier`), default fail-closed (`noTrustedAttestationVerifier`) | service options, production-evidence rejection, attested-verified tests |
| External independent attestation | **Not available** | no TEE/OIDC/sigstore/CI/notary verifier or infra |
| Verification independence | **Local rule-based**: verifier != creator, != verified executor, session distinct; evidence must be complete/untampered/attested-verified for pass | `evaluateEvidence`, verification tests |
| Reuse protection | **Implemented**: unique attestation hash on evidence records, `attestation_reused` | migrator/PG migration, PG+SQLite parity checks, service tests |
| Production evidence validity | **Not established**; local gates reject untrusted production evidence | service/API/cycle gates, but no external custody/proof |

## SQLite/PostgreSQL parity and integrity

| Area | Result |
|---|---|
| Fresh schema migration (SQLite) | PASS: `0012_aee_evidence_provenance` present/applied in db tests and sanity migration |
| Fresh schema migration (isolated PG) | PASS: `0001`..`0012` applied and idempotent rerun; expected columns/indexes present |
| Existing PG 0011→0012 upgrade | PASS on isolated temp DB with legacy row: no data loss, backfill correct, idempotent rerun, immutability restored |
| Evidence create/verify/reuse behavior parity | PASS for checked scenarios (local untrusted create, attested verified create, attestation reuse rejection, verification/immutability semantics in targeted suites) |
| Transactions/constraints/immutability/idempotency | PASS in targeted governance/db suites and PG contract/integration suites; append-only triggers/unique constraints enforced |
| Concurrency | PASS in targeted auth/evidence/cycle/db/ledger/idempotency tests (SQLite serialized governance tx, PG tx/unique/index/locking semantics in covered suites) |
| Production DB migration/validation | **NOT RUN** (prohibited) |

## Cycle audit (controlled)

| Aspect | State |
|---|---|
| State machine/transitions | Implemented and tested (`cycleStateMachine`, valid/invalid transitions, terminal states) |
| Authorization by phase | `authorize` step requires `AuthorizationService.consume` with request/nonce; failures stop progress |
| Evidence gate | `finalize` requires `EvidenceService.requireVerified` (integration+ by default, trusted attestation/verified identity required by evidence rules) |
| Budgets/timeouts/pause/resume/cancel/recovery | Implemented and tested, including timeout/budget recovery and fail paths |
| Idempotency/concurrency/persistence | Step-key idempotency and optimistic concurrency/version handling tested; transitions append-only |
| Real autonomy/integration | **Partial/controlled only**: local recorded/simulated phases and outputs; no real external research, no real training/deploy/publish, no autonomous weight/policy/permission mutation |

## GPU and native training readiness

| Aspect | State |
|---|---|
| Readiness/preflight/reporting | Implemented in `training/native/atomic_native/readiness.py`; deterministic checks for deps/probes metadata, checkpoint completeness/hash/metadata, safe resume readiness, memory/metrics inputs, required release artifacts/hashes and independent-evaluation requirement |
| Tests | PASS: `tests/model-native/test_readiness.py` (3/3), full model-native suite 407/0 |
| Real GPU/CUDA/distributed validation | **BLOCKED/NOT RUN** (no authorized hardware) |
| Real training/checkpoints/weights/metrics from execution | **NOT RUN** |
| External independent evaluation/publication | **NOT AVAILABLE/NOT RUN** |
| 250B target | Future architectural objective only; no claim of available capability, training, or validation |

## Security review summary

| Area | Status | Notes |
|---|---|---|
| AuthN/AuthZ (governed AEE control plane) | Local hardened | Session-derived creator/verifier, admin+auth routes, scoped grants, approvals, nonces/idempotency, consume-before-use, deny-by-default/real effects blocked |
| Input validation | Improved | Strict Zod schemas for governed evidence/requests; rejects missing required attestation/evidence fields |
| SQL safety | Good in audited stores | Parameterized queries in governance stores and PG helpers; no dynamic SQL from raw user fragments observed in changed paths |
| Error exposure | Improved on governed routes | Safe error codes for governance store/domain errors; legacy surfaces may differ (not expanded) |
| Secrets | No exposure found in changes | `.env` ignored/unmodified; diff scan shows only test secret names/fixture strings (`trusted-secret`, HMAC helper names), no real credentials added |
| Access control/bypass | Mitigated | `/api/aee/governance` mounted/admin; legacy `aee.ts` unmounted and returns 410; contract routes remain admin local and not centrally governed |
| Data integrity/races | Hardened | Append-only/immutability triggers, unique constraints, tx serialization/optimistic concurrency, idempotent handling in covered cases |
| Dependencies | Partial | `npm audit --omit=dev` 0; full audit still has pre-existing 4 moderate dev-only (`drizzle-kit`/`@esbuild-kit/*`/`esbuild<=0.24.2`) requiring breaking upgrade |

## Validation executed in this hardening pass

| Command / suite | Result | Notes |
|---|---|---|
| `node --test --import tsx packages/aee/src/evidence/service.test.ts packages/aee/src/cycle/service.test.ts packages/db/src/db.test.ts` | **PASS** 33/33 | after migration/attestation reuse fix |
| `node --test --import tsx packages/aee/src/authorization/service.test.ts` | **PASS** 9/9 | |
| `node --test --import tsx apps/api/src/aee-governance.test.ts` | **PASS** 2/2 | |
| `node --test --import tsx apps/api/src/aee-persistence-health.test.ts apps/api/src/aee-contracts.test.ts` | **PASS** 5/5 | prior targeted run in cycle; not behaviorally affected by later route hardening |
| `npm run typecheck --workspaces --if-present` | **PASS** | 9/9 workspaces |
| `npm run test --workspaces --if-present` | **PASS** (exit 0) | api 45/0/2, web 1/0/0, aee 45/0/0, aee-contracts 3/0/0, db 40/0/11, gpu-bridge 53/0/1, gpu-orchestrator 14/0/0, payments 9/0/0, shared 1/0/0 |
| `PYTHONPATH=. python3 -m unittest discover -v -s tests/model-native -p 'test_*.py'` | **PASS** 407/0 | |
| PG isolated (`TEST_DATABASE_URL` temp DBs): `apps/api/src/aee-postgres.test.ts`, `packages/db/src/aee/postgres/unit-of-work.test.ts` | **PASS** 7/7 | |
| PG isolated: `tests/integration/postgres.integration.test.ts`, `tests/integration/inference-pg.integration.test.ts`, `packages/db/src/postgres-ledger.integration.test.ts`, `packages/gpu-bridge/src/persistence/postgres-idempotency.integration.test.ts` | **PASS** 29 tests reported / 0 fail | includes migrations/idempotency/ledger/inference/transfer/integrity scenarios |
| PG isolated: `apps/api/src/rate-limit-postgres.test.ts`, `packages/db/src/ledger-contract.test.ts` | **PASS** 3/3 | |
| `npm audit --omit=dev` | **PASS** 0 vulnerabilities | |
| `npm audit` (full) | **FAIL/KNOWN** 4 moderate dev-only | pre-existing `drizzle-kit` toolchain; no breaking fix applied |

### Not run / blocked
- Production database migration/validation: **NOT RUN** (prohibited).
- Real GPU/CUDA hardware, distributed training, real training execution, weight publication, deployment: **BLOCKED/NOT RUN**.
- External attestation/independent evaluation infrastructure: **NOT AVAILABLE**.

## Risks and pending work
- No external independent attestation verifier or production evidence custody; HMAC is local test trust only.
- Central authorization/evidence gates are enforced in governed AEE API/cycle services, but legacy/contract AEE admin surfaces are not fully unified under the same grant/approval/consume model.
- Attestation expiry/freshness policy is not modeled as a first-class field (attestation reuse by hash is blocked; temporal validity requires external verifier policy/infrastructure).
- Dev dependency vulnerabilities remain in dev toolchain (moderate, pre-existing).
- Autonomous cycle is controlled/local; 10 engines not proven as real autonomous production-integrated executors.
- 250B model target, real training, distributed scale, and release remain unvalidated future work.

## Status statement
Implementation and local/controlled validation were hardened for evidence identity/provenance, PG/SQLite migration parity (including 0011→0012 upgrade), attestation reuse protection, and route bypass hardening for the legacy AEE module. This does **not** constitute production authorization, external independent evidence verification, real autonomous engine execution, or production readiness.


## 9. Contract API central authorization integration (2026-11-12)

- The AEE core action route requires a one-time authorization request created through the governance API and consumes it immediately before coordination.
- Consumption is bound to the exact engine, normalized action, resource type/id, and canonical payload hash. A request for another operation or altered payload is rejected.
- Core mode changes require a matching atomic_core set_mode authorization request and therefore follow the sensitive-action grant and two-approval policy.
- The core summary records and consumes a server-generated read authorization request.
- Missing credentials fail schema validation; mismatched scope is denied; consumed request replay is rejected. Real-effect policy remains denied centrally.
- This integrates the contract route with the local central governance service. It does not create production IAM, external identity attestation, distributed execution authorization, or production readiness.
- VPS validation pending: run focused authorization/API suites and full workspace checks against this commit. The GitHub editing operation did not execute tests.


### Contract route request binding

For /api/aee/core/actions, clients first call /api/aee/governance/authorize with the same engine, action, resource type (aee_<engine>, or aee_core for atomic_core), resource id core, and payload that will be sent to the contract route. The response requestId and a fresh authorizationNonce are then supplied to the contract action request. The contract route removes authorization credentials before forwarding the action to the core coordinator.

For /api/aee/core/state, the authorization request must use engine atomic_core, action set_mode, resource { type: aee_core, id: core }, and payload containing the exact mode and optional policyProfile. This is a sensitive operation and requires a scoped grant plus two independent approvals before consumption.


## Follow-up hardening: cycle lifecycle authorization (2026-11-12)

- Finding: cycle creation, advancement, pause, resume, and cancellation endpoints were authenticated/admin-only, but did not consistently consume the central AEE authorization request. The policy catalog already declared `cycle_create`, `cycle_advance`, `cycle_pause`, `cycle_resume`, and `cycle_cancel` as sensitive atomic-core actions; endpoint enforcement was missing.
- Fix on `master`: `apps/api/src/routes/aee-governance.ts` now requires `authorizationRequestId` and `authorizationNonce` for every cycle lifecycle mutation and consumes the request through `AuthorizationService.consumeForAction` against the exact engine (`atomic_core`), action, resource (`aee_core/core`), and canonical payload before invoking the cycle service.
- The authorization credentials are excluded from the business payload used for scope matching. Cycle advance retains its separate transition-level authorization fields where the state machine itself requires the `authorize` transition.
- `apps/api/src/aee-governance.test.ts` now asserts that cycle create/advance/pause/resume/cancel reject requests without central authorization.
- This is source-level implementation only until the user runs the focused tests. No claim of test pass, PostgreSQL validation, deployment, or production readiness is made.


### Follow-up correction: cycle advance authorization is consumed by the domain service

- During integration review, a lifecycle mismatch was found: the API route consumed the `cycle_advance` authorization before calling the cycle service, while the `authorize` state transition also expected to consume authorization internally. This could make the authorization transition attempt to consume an already-consumed request and fail.
- The API now passes the authorization request ID and nonce into `CycleService.advance`; the domain service itself requires and consumes a `cycle_advance` authorization bound to engine `atomic_core`, resource `aee_core/core`, and the canonical payload (`cycleId`, requested transition, step key, normalized cost, and optional evidence/artifact fields).
- The service performs this authorization before recovery or state mutation. The separate API-level authorization helper remains responsible for create, pause, resume, and cancel.
- Added a domain test asserting missing authorization is rejected and the consumed authorization scope/payload exactly match the requested transition.
- This closes the double-consumption path and makes direct domain-service calls fail closed. It remains unverified on the user's VPS until the updated cycle and API suites are run.


## Engine integration audit finding (2026-11-12)

- The registry declares 10 AEE engines and `engines/phases.ts` contains local persistence handlers for research, optimization, training proposals, evaluation, evolution and recovery. These are not equivalent to 10 fully autonomous or externally executing engines.
- The persistent cycle state machine currently records research, memory, atomic_core, experiment, training, evaluation, learning and evolution on its normal path; recovery appears only on failure. It does not currently include an optimization transition. Therefore, the claim that one complete AEE cycle orchestrates all 10 registered engines would be inaccurate.
- The optimization engine is implemented as local proposal/list operations through the phase layer and governance policies, but is not yet a required stage in the persistent cycle state machine. Adding it requires a versioned state-machine change and compatibility review of persisted cycle records before implementation; this audit does not silently rewrite existing cycles.
- The coordinator's `coordinateAction` persists policy-gated local run records and explicitly marks real side effects false. It is a local coordinator, not proof of production autonomous execution.


## Idempotency replay authorization hardening (follow-up)

- The latest VPS validation passed the focused governance/cycle suite (26/26) and TypeScript checks across all nine workspaces at `d460e2391c10993120578f6ad2865b014487b6a4`.
- A subsequent code review found that `CycleService.advance` returned an existing transition by `(cycleId, stepKey)` before checking the replaying actor or confirming that the requested action matched the original transition. The same unchecked return existed in the concurrent-conflict recovery path.
- Both replay paths now re-check cycle access and require the original transition actor to match the replaying actor. They also require the original transition reason to match the requested action; automatic timeout/budget recovery records preserve the originating action in the transition reason/output for this comparison.
- Added regression assertions for cross-admin replay and same-actor/different-action reuse of a step key. The fix is code-reviewed but **not yet run on the VPS**; the earlier 26/26 result applies only to the previous SHA.


## Suspended-actor lifecycle hardening (follow-up)

- VPS validation received for baseline `2be32a7894494834dfadce4299e2362d78aacafe`: focused cycle/governance/API/authorization suite **26/26 passed**, and TypeScript checks completed without errors in all nine workspaces.
- Further review found that cycle creators were implicitly trusted by `assertActor` based only on `createdBy`, even if their account later became suspended or blocked. The same creator shortcut existed in pause/resume/cancel controls.
- `CycleService.assertActor` now always loads the actor and requires `status=active`; only after that check may the creator proceed, while non-creators additionally require the admin role. Pause, resume and cancel reuse the same check.
- Added regression coverage proving a suspended creator cannot advance, pause, or cancel an existing cycle. This hardening is committed but has **not yet been validated on the VPS**. No production data or deployment was changed.

## Idempotent cycle creation requires an active actor (follow-up)

- Review of `CycleService.create` found that an existing cycle was returned for an idempotency key before the actor's current status was checked. A creator whose account had subsequently been suspended could therefore replay the create request and retrieve the existing cycle record.
- The active-actor lookup now occurs before the idempotency lookup, so suspended/blocked actors are rejected consistently on both first creation and retries.
- Regression coverage extends the suspended-creator scenario to resume and replaying the original create idempotency key. These tests are authored but intentionally **not executed yet**, following the agreed 5–10 percentage-point development batches.
- No production data, deployment, training run, or GPU resource was touched.

## Finalization authorization precondition hardening (follow-up)

- Review found that `CycleService.advance` consumed the one-time `cycle_advance` authorization before checking whether the finalization evidence existed and was verified.
- The finalization evidence check is read-only, so it now runs before authorization consumption. Missing or invalid evidence no longer burns a valid one-time authorization; the transition still cannot execute without both verified evidence and consumed authorization.
- Added a regression test that advances a cycle to `decided`, attempts finalization without evidence, and verifies the authorization-consumption count does not increase and the cycle remains unchanged.
- This test is committed but not executed yet. No production deployment or data change occurred.

## Cycle authorization retry safety (follow-up)

- Review found a failure window: cycle advancement consumes its one-time authorization in a separate transaction before the optimistic cycle-state transaction. If the latter loses a concurrency race or fails before persisting the transition, retrying the same step would encounter an already-consumed authorization and could not complete.
- Added an opt-in `allowConsumedReplay` mode to `consumeForAction`. It is disabled by default for all callers. It only reports an already-consumed request as reusable after actor, engine, action, resource and canonical payload hash have matched the original immutable authorization request.
- The cycle domain service opts in because its durable `(cycleId, stepKey)` transition key is the idempotency boundary: a committed transition is returned as an idempotent replay; an uncommitted transition can safely retry the exact same authorized action. Different actions/payloads remain scope-denied, and other consumers retain one-time behavior.
- Added authorization-service regression coverage for ordinary one-time behavior, exact-scope replay, and changed-payload rejection; the cycle scope test asserts the opt-in is used only by this boundary.
- Changes are committed but not executed yet. This does not eliminate all distributed transaction failure modes and does not establish production readiness.

## Cycle step-key payload integrity (follow-up)

- Review found that replay detection previously checked the cycle, actor, step key and action, but did not compare the original transition's execution parameters. Reusing the same key/action with a changed cost or evidence reference could be reported as an idempotent success.
- Each new cycle transition now stores a canonical request hash in its persisted output envelope. Both the normal replay path and concurrent-race recovery require an exact hash match; mismatches return `idempotency_conflict` (HTTP 409).
- Recovery transitions carry the same request hash, and the internal marker is removed from the public transition output.
- Added a regression test that retries the same step key/action with a changed cost and expects an idempotency conflict.
- Existing historical transitions without the marker fail closed for replay rather than being assumed to match. No migration or destructive rewrite is performed.
- Code and tests are committed but not executed yet.

## Cycle control authorization retry safety (follow-up)

- Review found that the API consumed pause/resume/cancel authorization before the cycle mutation. A storage or concurrency failure after consumption could leave a valid operation unable to retry; a successful request whose response was lost also could not safely replay because controls used random transition keys.
- Pause, resume and cancel now accept a stable idempotency key derived by the API from the immutable authorization request ID. The persisted transition stores a canonical hash of cycle, actor, control action and reason.
- Replays return the current cycle only when the same actor, control action, key and request payload match. Reusing the key with a changed reason/action is rejected as `idempotency_conflict`. Authorization replay remains opt-in and is enabled only for these control actions after `consumeForAction` rechecks the exact original authorization scope.
- Transition output metadata used for replay matching is stripped from service/API results, including cycle history reads; the persisted transition remains hash-chained.
- Added service regression coverage for successful retries, changed-payload rejection, and private internal metadata.
- Code and tests are committed but not executed yet. This improves retry safety but does not make authorization consumption and cycle mutation a single cross-service transaction.

### Lifecycle authorization preflight follow-up

- Pause/resume/cancel routes now call a read-only CycleService.validateControl preflight before consuming the one-time authorization. It validates cycle existence, active actor/creator-or-admin access, terminal state, resume state, and any prior idempotency key/payload.
- The mutation transaction repeats the relevant checks after authorization, so a stale preflight cannot bypass domain validation.
- A pause requested for a cycle already paused now records its own stable idempotent control transition instead of returning without a durable key; retries can therefore resolve consistently.
- Added regression coverage proving invalid resume and missing-cycle preflights fail without invoking authorization consumption.
- Residual concurrency limitation: preflight and authorization consumption are separate transactions. A concurrent actor/status change or competing lifecycle mutation between them can still consume authorization before the mutation is rejected. Fully eliminating that window requires a shared transactional authorization+cycle store operation or an outbox/reservation protocol; this change does not claim cross-service atomicity.
- Changes are committed but not executed in the user's VPS or CI during this work cycle.

## Follow-up audit: cycle-creation authorization boundary and engine execution (2026-11-12)

This section supersedes any broader wording above that could imply all ten engines execute inside the persistent cycle.

### Cycle creation authorization boundary
- `POST /cycles` performs `CycleService.validateCreate` (read-only actor/idempotency preflight), consumes the scoped `cycle_create` authorization, then calls `CycleService.create` in a separate store transaction.
- `create` rechecks actor status and enforces request-parameter idempotency against an existing cycle. This closes ordinary changed-payload retries and protects against a stale preflight returning an existing cycle with different budgets/timeouts.
- The authorization consume and cycle insert are **not atomic**. A concurrent state change or persistence failure after authorization consumption can still leave an approved authorization consumed without a newly created cycle. Do not describe this as transactionally solved.
- `allowConsumedReplay` is enabled for `cycle_create` only because the API performs exact authorization scope/payload verification and the domain enforces cycle idempotency. The two checks are complementary; neither creates a cross-service transaction.
- A robust final solution needs a durable operation/reservation record or a store-level unit-of-work that atomically commits authorization consumption and cycle creation. It must support crash recovery, concurrent duplicate requests, exact payload binding, and both SQLite and PostgreSQL. No such protocol is implemented yet.

### Engine integration: verified distinctions
- The registry contains ten descriptors, all currently classified `base_local`; registration is not proof of execution.
- `packages/aee/src/engines/phases.ts` implements local persistence helpers for research, optimization proposals, training proposals, evaluation, evolution/promotion requests, and recovery records.
- `packages/aee/src/cycle/service.ts` owns a separate persistent state machine. Its transition table references atomic_core, research, memory, experiment, training, evaluation, learning, evolution, and recovery.
- The persistent cycle transition table has **no optimization transition**. The local `createOptimizationProposal` helper is not invoked by that cycle state machine. Optimization is therefore registered and locally implemented, but not integrated into the persistent cycle execution path.
- Several cycle transitions only record local outputs/metadata; for example training explicitly reports `realTraining: false`, learning reports `modelWeightsMutated: false`, evolution reports `promoted: false`, and recovery reports `realInfraAction: false`. These are controlled local workflow steps, not real autonomous model operations.
- No change to the cycle state machine is made in this audit because inserting a new lifecycle state safely requires contract/schema compatibility analysis and migration planning. Do not retrofit a transition by merely changing its engine label; the intended optimization proposal must be persisted, linked to cycle/step identity, authorization-scoped, and replay-safe.

### Next engineering gate
1. Design a durable authorization-operation journal with states such as prepared, authorization_consumed, committed, and recoverable; define atomicity boundaries and crash-recovery behavior before implementation.
2. Specify optimization proposal lifecycle and its relationship to cycle IDs, step keys, evidence, budget, and human approval.
3. Add SQLite/PostgreSQL parity tests for duplicate concurrent create, crash between consume and insert, authorization replay with changed payload, and recovery after restart.
4. Keep all engine capabilities explicitly local/proposal-only until actual side effects have independent evidence and governance enforcement.
## Replay authorization-binding hardening — 2026-11-12

The composite operation receipt contract now treats `authorizationBindingHash` as part of the immutable replay identity, alongside actor, cycle, action, step, idempotency key and canonical request hash. This prevents an idempotency retry from being accepted if the authorization binding differs or is omitted.

Only a hash is retained by the receipt contract; raw authorization nonces and bearer credentials must not be persisted in receipts or outbox payloads.

**Scope limitation:** this hardens the contract and its unit tests only. No composite database transaction, migration, durable receipt repository, or atomic authorization/cycle write has been delivered. The consume-then-persist crash window remains open.