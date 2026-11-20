> **REGISTRO DE EVIDENCIA HISTÓRICO — 2026-11-10.** Los resultados CI, branches y estados siguientes corresponden a los SHAs indicados en este informe; no son verificación del HEAD actual. Para el estado actual de la plataforma, consultar [PROJECT_PROGRESS.md](../PROJECT_PROGRESS.md). La limpieza posterior separó el runtime/documentación del modelo nativo al repositorio privado del modelo.

# Phase 14 — security, quality and operational evidence

**Date:** 2026-11-10  
**Branch:** `phase/14-security-quality`  
**Integration target:** `master` only. Never target or modify `main`.  
**Environment:** repository/CI inspection only. No production endpoint, live payment, production database, VPS deployment or destructive test was used.

## Evidence rules

- PASS requires an attached reproducible command, CI run, test output or independently verifiable deployment evidence.
- Implemented configuration is not the same as a successful run.
- Local SQLite/mock tests are not evidence of PostgreSQL multi-instance correctness.
- A workflow file committed to Git is not evidence that the workflow passed.
- Unknown deployment state is UNVERIFIED, not PASS.

## Work completed in this phase branch

| Area | Result | Evidence |
|---|---|---|
| Threat model | DOCUMENTED | `THREAT_MODEL.md` maps assets, trust boundaries, STRIDE threats, abuse cases and invariants |
| Secret scanning in CI | PASS ON CURRENT COMMIT | Gitleaks OSS workflow runs `42854700200` and `42855053775` passed; the latest security run is on commit `8370dd1800725a37b7fb39355b6286dd1632370e`; 4 historical findings were reviewed and fingerprint-allowlisted as documentation/test false positives (artifact reviewed; no raw values retained) |
| Dependency audit in CI | PASS ON CURRENT COMMIT | Latest workflow run `42855053775` passed `npm audit --audit-level=high` and generated/uploaded CycloneDX SBOM |
| Dependency review on PR | NOT ENABLED; ENTITLEMENT UNVERIFIED | Repository is private; official Dependency Review action requires GitHub Advanced Security for private repositories. Do not add it until organization entitlement is confirmed; npm audit remains active |
| Authentication/session review | PARTIAL; EMAIL VERIFICATION GATE IMPLEMENTED | Login now refuses unverified accounts in PostgreSQL and SQLite (`email_not_verified`); test covers rejection and the test helper verifies its account. CI for commit `b86cd4c6b5` is pending. Password reset revokes sessions; MFA, refresh/rotation, deployment policy and end-to-end lifecycle remain open |
| Cookies/CSRF | NOT APPLICABLE TO CURRENT BEARER-ONLY FLOW; REASSESS BEFORE COOKIE AUTH | Current auth middleware reads Authorization Bearer; no cookie session flow evidenced in inspected files |
| RBAC/authorization | PARTIAL; UNVERIFIED | `requireAuth`/`requireAdmin` exist; exhaustive route/ownership matrix and negative tests not evidenced |
| Distributed rate limiting | IMPLEMENTED; CI VERIFICATION PENDING | New PostgreSQL atomic UPSERT bucket table/middleware, production fail-closed behavior, route limits and cross-instance integration test added; current full CI run must pass before this is marked verified. Trusted-proxy source identity remains deployment-gated |
| Admin operations/audit trail | IMPLEMENTED; CI VERIFICATION PENDING | `auditAdminAccess` is now mounted after authentication/authorization on both `/api/admin` and `/api/admin/gpu-bridge`; it writes a durable start marker before privileged work (fail-closed if unavailable) and a completion outcome without recording request bodies/secrets. GPU bridge integration test asserts start/outcome coverage. Append-only protection, retention and fresh CI remain open |
| Load testing | PLAN DOCUMENTED; NOT RUN | `SAFE_VALIDATION_PLAN.md` defines bounded synthetic k6 profile; no isolated target/results supplied |
| Concurrency testing | PLAN DOCUMENTED; PARTIAL LOCAL ONLY | `SAFE_VALIDATION_PLAN.md` defines PostgreSQL multi-process cases; existing local idempotency tests are not distributed evidence |
| Failure/recovery tests | PLAN DOCUMENTED; NOT RUN | `SAFE_VALIDATION_PLAN.md` defines isolated, bounded drills; no drill results are available |
| Observability/metrics/alerts | UNVERIFIED | No verified runtime dashboards, alert rules or telemetry export evidence |
| Backups/restoration | NOT VERIFIED | No backup artifact, checksum, retention evidence or isolated restore log reviewed |
| Incident response | TEMPLATE DOCUMENTED; EXERCISE PENDING | `INCIDENT_RESPONSE.md` supplies containment/recovery procedures; operator contacts, provider paths and tabletop evidence remain unverified |
| Supply chain | PARTIAL; ACTIONS NOW PINNED | Checkout, setup-node, setup-python and upload-artifact are pinned to verified commit SHAs; Gitleaks container is pinned by the observed image digest. CycloneDX SBOM is generated/uploaded. Provenance/attestation remains open; Dependency Review requires private-repo GHAS entitlement |

## Initial findings (provisional severity)

| ID | Severity | Finding | Required closure evidence |
|---|---|---|---|
| P14-001 | MEDIUM | Distributed PostgreSQL rate limiting is implemented and passed isolated cross-instance CI; trusted-proxy identity/network policy and production rollout remain unverified | Passing PostgreSQL integration test across >=2 API instances, fail-safe behavior, trusted-proxy/network policy and route abuse tests |
| P14-002 | HIGH | Email verification is now enforced at login; full authentication/session lifecycle remains unverified (MFA, token rotation and deployment cookie policy) | Passing CI for the unverified-login regression test, end-to-end reset/replay tests, MFA/rotation and deployment configuration review |
| P14-003 | HIGH | RBAC/ownership coverage across all routes is not proven | Route inventory plus user/admin/worker negative authorization matrix with passing tests |
| P14-004 | HIGH | Payment and credit integrity has no verified real PostgreSQL multi-instance/concurrency evidence | Isolated PostgreSQL race/replay tests and official provider signature contract verification |
| P14-005 | HIGH | Backup restore and recovery have no reproducible isolated restore evidence | Timestamped restore drill, checksum/integrity checks, measured RPO/RTO and no production writes |
| P14-006 | MEDIUM | Initial scan found four historical generic-api-key matches in docs/test fixtures; each was reviewed as non-secret and fingerprint-allowlisted; security workflow now passes | Keep future scans green and review any new finding; do not allowlist without manual verification |
| P14-007 | MEDIUM | Observability/alerts remain unverified; admin audit coverage has now been mounted but awaits fresh CI verification | Dashboard/alert evidence, redaction review, audit event coverage and retention tests |
| P14-008 | MEDIUM | Load, concurrency and failure-injection suites have not been run against isolated targets | Versioned workload scripts, bounded test profile, results and recovery evidence |
| P14-009 | MEDIUM | CI third-party actions are not pinned to immutable commit SHAs and SBOM/provenance are not evidenced | SHA-pinned actions, generated SBOM, artifact attestation and dependency policy |

Admin route audit middleware was mounted on both admin routers and GPU bridge tests now assert durable start/outcome markers; this is implemented but not marked verified until fresh CI passes. No finding is marked fixed solely because documentation or workflow configuration was added. Security workflow and full CI both passed on `8370dd1800725a37b7fb39355b6286dd1632370e` (run `42855053775` and `42855053485` respectively). Full CI included typecheck, all workspace tests, builds, isolated PostgreSQL integration tests, and native PyTorch smoke pipeline. A later evidence-only documentation commit is undergoing its own CI run.

## Safe reproducibility

After this branch is pushed, GitHub Actions should execute the security workflow on the branch. Review the workflow run and retain:
- commit SHA and workflow run URL;
- Gitleaks result (do not paste secret values into issue comments);
- npm audit summary and advisories with package/version/path;
- Dependency Review result on the PR.

Local, non-production checks once a disposable environment is provisioned:
- `npm ci`
- `npm audit --audit-level=high`
- `npm run typecheck`
- `npm test`
- `npm run build --workspaces --if-present`

Do not run load, failure-injection, payment, GPU-spend or restore-overwrite tests against production.

## Release gate / blockers

Phase 14 is **NOT READY TO MERGE** until:
1. Security workflow and full CI pass (achieved on `8370dd1800725a37b7fb39355b6286dd1632370e`) and all high/critical findings are resolved or formally accepted.
2. Distributed rate limiting and complete route-level authorization tests exist.
3. Auth/session lifecycle and email verification/reset behavior are verified.
4. PostgreSQL payment/ledger concurrency and webhook replay tests pass in an isolated database.
5. Load, concurrency and recovery drills complete against isolated disposable services.
6. Backup restore is verified in an isolated environment with RPO/RTO recorded.
7. Audit logs, metrics, alerts and incident response runbook are verified.
8. Third-party Actions are pinned (completed); supply-chain provenance/attestation policy is complete and Dependency Review entitlement is resolved.

Until then, do not merge to `master`; do not touch `main`.
