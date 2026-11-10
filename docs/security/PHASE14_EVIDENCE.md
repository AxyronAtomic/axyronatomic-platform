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
| Secret scanning in CI | CONFIGURED; RUN PENDING | `.github/workflows/security.yml` runs Gitleaks on pushes/PRs |
| Dependency audit in CI | CONFIGURED; RUN PENDING | `.github/workflows/security.yml` runs `npm audit --audit-level=high` |
| Dependency review on PR | CONFIGURED; RUN PENDING | Dependency Review action in security workflow |
| Authentication/session review | PARTIAL; UNVERIFIED IN DEPLOYMENT | `SECURITY.md` describes token hashing, expiry and revocation; cookie/MFA and exhaustive negative tests remain open |
| Cookies/CSRF | NOT APPLICABLE TO CURRENT BEARER-ONLY FLOW; REASSESS BEFORE COOKIE AUTH | Current auth middleware reads Authorization Bearer; no cookie session flow evidenced in inspected files |
| RBAC/authorization | PARTIAL; UNVERIFIED | `requireAuth`/`requireAdmin` exist; exhaustive route/ownership matrix and negative tests not evidenced |
| Distributed rate limiting | BLOCKED / NOT IMPLEMENTED | Existing documentation only records local login throttling; no shared Redis/Postgres limiter verified |
| Admin operations/audit trail | UNVERIFIED | Components are documented as locally implemented; completeness, append-only protection and production retention not demonstrated |
| Load testing | PLAN DOCUMENTED; NOT RUN | `SAFE_VALIDATION_PLAN.md` defines bounded synthetic k6 profile; no isolated target/results supplied |
| Concurrency testing | PLAN DOCUMENTED; PARTIAL LOCAL ONLY | `SAFE_VALIDATION_PLAN.md` defines PostgreSQL multi-process cases; existing local idempotency tests are not distributed evidence |
| Failure/recovery tests | PLAN DOCUMENTED; NOT RUN | `SAFE_VALIDATION_PLAN.md` defines isolated, bounded drills; no drill results are available |
| Observability/metrics/alerts | UNVERIFIED | No verified runtime dashboards, alert rules or telemetry export evidence |
| Backups/restoration | NOT VERIFIED | No backup artifact, checksum, retention evidence or isolated restore log reviewed |
| Incident response | TEMPLATE DOCUMENTED; EXERCISE PENDING | `INCIDENT_RESPONSE.md` supplies containment/recovery procedures; operator contacts, provider paths and tabletop evidence remain unverified |
| Supply chain | CONFIGURED; RUN PENDING | Gitleaks, npm audit and PR dependency review configured; action pinning/SBOM/provenance remain open |

## Initial findings (provisional severity)

| ID | Severity | Finding | Required closure evidence |
|---|---|---|---|
| P14-001 | HIGH | Distributed rate limiting is not evidenced; per-process/local throttling does not protect a horizontally scaled service | Shared atomic limiter test across >=2 API instances, fail-safe policy, key/route coverage and abuse tests |
| P14-002 | HIGH | Full authentication/session lifecycle is not verified (email verification, reset, MFA, token rotation and deployment cookie policy) | End-to-end tests, negative/replay tests and deployment configuration review |
| P14-003 | HIGH | RBAC/ownership coverage across all routes is not proven | Route inventory plus user/admin/worker negative authorization matrix with passing tests |
| P14-004 | HIGH | Payment and credit integrity has no verified real PostgreSQL multi-instance/concurrency evidence | Isolated PostgreSQL race/replay tests and official provider signature contract verification |
| P14-005 | HIGH | Backup restore and recovery have no reproducible isolated restore evidence | Timestamped restore drill, checksum/integrity checks, measured RPO/RTO and no production writes |
| P14-006 | MEDIUM | Secret/dependency scanning was not previously evidenced as mandatory CI gates | Successful security workflow runs and documented triage of findings |
| P14-007 | MEDIUM | Observability, security alerts and audit-trail completeness are not verified | Dashboard/alert test evidence, redaction review and audit event coverage tests |
| P14-008 | MEDIUM | Load, concurrency and failure-injection suites have not been run against isolated targets | Versioned workload scripts, bounded test profile, results and recovery evidence |
| P14-009 | MEDIUM | CI third-party actions are not pinned to immutable commit SHAs and SBOM/provenance are not evidenced | SHA-pinned actions, generated SBOM, artifact attestation and dependency policy |

No finding is marked fixed solely because documentation or workflow configuration was added.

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
1. Security workflow has passed and all high/critical findings are resolved or formally accepted.
2. Distributed rate limiting and complete route-level authorization tests exist.
3. Auth/session lifecycle and email verification/reset behavior are verified.
4. PostgreSQL payment/ledger concurrency and webhook replay tests pass in an isolated database.
5. Load, concurrency and recovery drills complete against isolated disposable services.
6. Backup restore is verified in an isolated environment with RPO/RTO recorded.
7. Audit logs, metrics, alerts and incident response runbook are verified.
8. Third-party Actions are pinned and supply-chain artifacts/provenance policy is complete.

Until then, do not merge to `master`; do not touch `main`.
