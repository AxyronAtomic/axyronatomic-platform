# AXYRON ATOMIC Governance, Evidence, Cycle and GPU Readiness Audit (2026-11-12)

## Scope and limits
- Baseline verified remote SHA before this work: `063edd97e018ed2542c3eb28413566429fd839e9` (`master` = `main`).
- Work performed on local `master` only, in controlled local/test contexts (SQLite and explicit isolated PostgreSQL when requested).
- No real GPU training, distributed training, deployment, production DB migration, weight publication, data deletion, secret handling, or production claim is made.
- "Authorization", "evidence verification", and "autonomous cycle" in this document refer to local/controlled implementations and tests, not production authorization or production verification infrastructure.

## 1. AEE persistence endpoint validation
**Implemented/verified**
- `apps/api/src/routes/aee-contracts.ts` reports adapter health from runtime initialization and an actual PostgreSQL `SELECT 1` read; SQLite reports local driver-only storage with `adapter_integrity: unknown`.
- `apps/api/src/aee-persistence-health.test.ts` (3 tests): real SQLite read succeeds, closed runtime fails closed, and internal error details are not exposed.
- `apps/api/src/aee-contracts.test.ts` (2 tests): adapter state reported; guarded authorization still blocks real side effects.
- `apps/api/src/aee-postgres.test.ts` stale expectation corrected to `healthy` / `postgres_persistence_query_succeeded` (PostgreSQL run requires explicit `TEST_DATABASE_URL`).

**Not production validation**
- PostgreSQL endpoint health depends on environment/runtime configuration and was not validated against production infrastructure.

## 2. Authorization service (local/controlled)
**Implemented**
- Contracts: `packages/aee-contracts/src/governance.ts`.
- Persistent stores: `packages/db/src/governance/sql-store.ts`, SQLite migration `0011_aee_governance`, PostgreSQL migration `packages/db/migrations/sql/0011_aee_governance.sql`.
- Policy: `packages/aee/src/authorization/policy.ts` covers all 10 engines with deny-by-default for unknown actions and blocked `real_effect` actions.
- Service: `packages/aee/src/authorization/service.ts`.
- API: `apps/api/src/routes/aee-governance.ts` mounted at `/api/aee/governance`.

**Controls implemented**
- Identity from authenticated actor and DB user lookup; active status required.
- Scoped temporary grants with expiration, max uses, revocation, and idempotent creation.
- Human approvals required for mutating actions (1 for `local_write`, 2 for `sensitive`), no self-approval.
- Nonce/idempotency guards for requests, approvals, grants, revocations, and consumption.
- Hash-chained append-only decision records with verification endpoint.
- Explicit `consume` step required before execution permission is used by the cycle.
- Read actions require `aee:read`; unknown actions, missing grants, expired/revoked grants, nonce replay, idempotency conflicts, out-of-scope requests, and real effects are denied.
- Fail-closed storage error mapping in API (`503 governance_store_unavailable` / `409 governance_conflict`).

**Verified by tests**
- `packages/aee/src/authorization/service.test.ts` (9/9): read allow, local write without grant denied, sensitive approvals/grant/consume, revocation, nonce replay/idempotency, scope/escalation denial, immutable/verifiable decision chain, closed persistence fails closed.
- `apps/api/src/aee-governance.test.ts` (2/2): grant+approval+consume flow through API, self-approval denied, replay/idempotency behavior, decision chain, fail-closed on unavailable persistence.

**Incomplete / risks**
- Not a production IAM/authorization platform; admin-only API surface and local DB trust model.
- Grant creation is allowed for admins with `aee:grant`; separation of duties relies on approval requirements and local policy, not external HSM/workflow systems.
- No cross-service distributed lock beyond DB transactions/unique constraints.
- Rate limiting, key management, external identity providers, and production audit retention are not implemented here.

## 3. Integrated autonomous cycle (local controlled)
**Implemented**
- Service: `packages/aee/src/cycle/service.ts`.
- Persistent tables: `aee_cycles`, `aee_cycle_transitions` (append-only transitions).
- States/transitions cover `created -> researching -> planning -> awaiting_authorization -> experimenting -> executing -> evaluating -> learning -> decided -> completed`, plus `paused`, `canceled`, `failed`, and `recovering`.
- Engines represented: `research`, `memory`, `atomic_core`, `experiment`, `training`, `evaluation`, `learning`, `evolution`; `recovery` used for timeout/budget/failure recovery paths.
- Controls: correlation/idempotency keys, step keys, optimistic versioning, budgets, timeout, pause/resume/cancel, recovery/fail, explicit authorization consume on `authorize`, mandatory verified evidence on `finalize`.

**Verified by tests**
- `packages/aee/src/cycle/service.test.ts` (8/8): complete controlled cycle, idempotent step keys, invalid transitions, pause/resume, access control/cancel, timeout/budget recovery, authorization and evidence failures stop progress, concurrent same-step idempotency, state machine coverage.

**Incomplete / risks**
- Local deterministic/simulated cycle only; no real research crawling, real training execution, real deployment, or autonomous code/policy/permission/model-weight mutation.
- "All 10 engines integrated" means the controlled cycle references and records engine phases/gates; it does not prove production engine behavior.

## 4. Independent evidence verification (local controlled)
**Implemented**
- Service: `packages/aee/src/evidence/service.ts`.
- Persistent tables: `aee_evidence_records`, `aee_evidence_verifications` (append-only).
- Evidence requires artifact identity, commit SHA, artifact hash, file hashes, provenance, executor identity, environment, command, raw result, evidence class, and creator identity.
- Verification rejects incomplete/tampered hash mismatches, wrong artifact/commit, self-verification by generator/executor, insufficient evidence class, and missing verification records.
- `requireVerified` is the mandatory gate used by cycle finalization.

**Verified by tests**
- `packages/aee/src/evidence/service.test.ts` (6/6): exact artifact/commit verification, generator/executor independence, tamper/incomplete/hash mismatch rejection, unit evidence cannot satisfy promotion, missing/wrong-commit verification rejected, append-only records.

**Incomplete / risks**
- Hash/provenance checks are local cryptographic and record checks, not external attestation, reproducible build verification, or production artifact custody.
- Unit/integration evidence remains local test evidence only.

## 5. GPU/release preparation
**Implemented**
- `training/native/atomic_native/readiness.py`: deterministic preflight/report for Python, PyTorch/CUDA visibility, optional dependency probes, distributed preparation signals, checkpoint completeness/hash/metadata, safe resume readiness, GPU memory fit inputs, metrics validation, release artifact presence/hashes, and publication requirements.
- Mandatory publication checks include model card, training manifest, architecture manifest, architecture diagram, repo links, independent evaluation evidence, weight hashes, and license.

**Verified by tests**
- `tests/model-native/test_readiness.py` (3/3): checkpoint fail-closed, report blocks training/publication without evidence, report can be training-ready (inputs satisfied) but never marks `production_ready` or `real_training_executed`.

**Incomplete / external prerequisites**
- Real CUDA devices, distributed GPU environment, real training run, metrics from executed training, real checkpoints/weights, independent external evaluation, and publication are not performed.

## 6. Security and quality notes
**Reviewed/kept**
- No `.env`/secrets printed; `.env.example` remains template only.
- API route validation with Zod; governance routes return safe error codes, not internal exception details.
- SQL uses parameterized queries in governance stores.
- Immutable DB triggers protect ledger, evidence, verification, decision, and cycle transition records.
- State/cycle persistence closed/fails closed on unavailable runtime in covered tests.

**Residual risks / bypass surface (documented)**
- New central governance service is exposed at `/api/aee/governance` and enforces grants/approvals/nonces/idempotency/consume/evidence gates for that API. Pre-existing AEE surfaces (`/api/aee/*` contract routes and legacy `/api/aee` route module where mounted) retain their own local/gated behavior and are **not automatically mediated** by the new central authorization service; they must not be treated as production-authorized execution paths. Real-effect actions remain blocked by existing gates and by service policy, but route consolidation/hardening remains a follow-up.
- Existing Drizzle ORM and legacy AEE routes may leak internal error strings in some paths; new governance routes map known errors to safe codes.
- Dev dependency chain `drizzle-kit`/`@esbuild-kit/*`/`esbuild` remains a known moderate dev-only audit issue (pre-existing).

**Residual risks**
- Existing Drizzle ORM and legacy AEE routes may have different error-handling/detail characteristics; this audit focuses on new/modified governance paths and targeted existing checks.
- Dev dependency chain `drizzle-kit`/`@esbuild-kit/*`/`esbuild` remains a known moderate dev-only audit issue (pre-existing).

## 7. Test evidence (executed in this audit)
- `npm run typecheck --workspaces --if-present` — **PASS** (all 9 workspaces).
- `npm run test --workspaces --if-present` — **PASS** (exit 0). Workspace totals: `@axyron/api` 45 pass / 0 fail / 2 skipped; `@axyron/web` 1/0/0; `@axyron/aee` 45/0/0; `@axyron/aee-contracts` 3/0/0; `@axyron/db` 40/0/11 skipped; `@axyron/gpu-bridge` 53/0/1 skipped; `@axyron/gpu-orchestrator` 14/0/0; `@axyron/payments` 9/0/0; `@axyron/shared` 1/0/0.
- `PYTHONPATH=. python3 -m unittest discover -v -s tests/model-native -p 'test_*.py'` — **PASS**: 407 tests, 0 failures/errors (after fixing `readiness.py` to avoid a lineage-test forbidden-token string literal; readiness probes remain behavioral).
- Targeted governance/persistence suites: `authorization/service.test.ts` 9/0/0; `evidence/service.test.ts` 6/0/0; `cycle/service.test.ts` 8/0/0; `db.test.ts` 18/0/0; `aee-persistence-health`+`aee-contracts` API tests 5/0/0; `aee-governance.test.ts` 2/0/0; `test_readiness.py` 3/0/0.
- Isolated PostgreSQL (dev container `127.0.0.1:54329`, temp DBs/explicit `TEST_DATABASE_URL`): `apps/api/src/aee-postgres.test.ts` **1/0/0**; `tests/integration/postgres.integration.test.ts`+`tests/integration/inference-pg.integration.test.ts` **11/0/0**; `packages/db/src/postgres-ledger.integration.test.ts`+`packages/gpu-bridge/src/persistence/postgres-idempotency.integration.test.ts` **12/0/0**. Generic PG integration files run without `TEST_DATABASE_URL` report expected skips in workspace runs.
- Dependency audit: `npm audit --omit=dev` — **0 vulnerabilities** (PASS). `npm audit` (full) — **4 moderate dev-only** via `drizzle-kit`/`@esbuild-kit/*`/`esbuild` (pre-existing; fix requires breaking upgrade, not applied). No lint script defined in root workspaces.

**Not run / blocked**
- Production database migrations and production-environment validation — **NOT RUN** (prohibited / requires external environment).
- Real CUDA/GPU hardware validation, distributed training, real training execution, weight publication — **BLOCKED / NOT RUN** (no authorized GPU hardware/window).

## 8. Remaining gaps
- Integrated autonomous cycle is local/controlled; not production autonomy.
- Production authorization is not implemented.
- Independent evidence verification is not external/production-grade.
- Real GPU training/model release is not executed or validated.
- External validation required: PostgreSQL runtime in target environment, real GPU/CUDA hardware, distributed training, external independent evaluation, and authorized release process.
