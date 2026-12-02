# PRODUCTION 100 MASTER — AXYRON ATOMIC PLATFORM

**Scope:** `AxyronAtomic/axyronatomic-platform`  
**Branch:** `main` only  
**Rule:** A task is `DONE` only after implementation + tests + integration + verification.  
**Current certification:** NOT CERTIFIED.

## Status vocabulary

`NOT_STARTED` · `IN_PROGRESS` · `IMPLEMENTED` · `TESTED` · `INTEGRATED` · `VERIFIED` · `BLOCKED_EXTERNAL` · `DONE`

## Evidence rule

Local tests prove code behavior only. Production certification additionally requires authorized staging/production evidence for external PostgreSQL, storage, provider/payment, DNS/TLS, email, observability, backup/restore and E2E.

| ID | Component | Priority | Status | Scope / acceptance | Evidence / blocker |
|---|---|---:|---|---|---|
| R01 | Backend + PostgreSQL | P0 | IMPLEMENTED | PostgreSQL runtime, migrations, transactions, locking, pooling, timeouts, transient retry, concurrency and idempotency verified | PostgreSQL runtime, migrations, pool timeouts, transient transaction retry and per-user ledger locking are implemented. New production-path primitive atomically creates an inference job and its credit reservation in one PostgreSQL transaction; concurrent same-idempotency submissions dedupe on the locked user row; insufficient-credit creation rolls back the job. Regression/integration tests were added for rollback and concurrent deduplication but have NOT been executed in this environment, so R01 is IMPLEMENTED only. |
| R02 | Auth + Identity | P0 | IN_PROGRESS | Registration, verification, reset, OAuth, sessions, CSRF/CORS, RBAC and IDOR coverage | Code exists; production email/session and adversarial verification pending |
| R03 | Security Hardening | P0 | IN_PROGRESS | OWASP controls, rate limiting, headers, SSRF/XSS/CSRF/IDOR, secret/log hygiene | Production CORS now fails closed against wildcard/non-HTTPS origins; security headers/rate limits/redirect blocking and SSRF-sensitive URL validation are present; dedicated security-hardening tests now cover CORS, headers, trusted-proxy fail-closed behavior, body limits and QvaPay replay/signature boundaries; final execution/verification pending |
| R04 | Credit Ledger | P0 | TESTED | grant/reserve/consume/release/refund/adjustment/deduct, atomicity and concurrency | Full repository GitHub Actions test gate passed on main after fixing stale ledger/adjustment test contracts; SQLite and PostgreSQL ledger suites plus the new admin adjustment idempotency/audit test pass. Live provider-failure and production distributed evidence remains pending |
| R05 | Real Inference | P0 | IN_PROGRESS | model auth → reservation → durable job → provider → result → settlement/release | NanoGPT adapter exists; real authorized provider execution still required |
| R06 | GPU Bridge | P0 | TESTED | registration, auth, heartbeat, claim, lease, fencing, execution, recovery and isolation | SQLite/PostgreSQL lifecycle, revocation terminality, heartbeat authorization, durable idempotency/replay, claim fencing and recovery are covered by unit/integration tests. Full CI with isolated PostgreSQL passed on main. External GPU.ai worker acceptance remains unverified |
| R07 | Billing / QvaPay | P0 | TESTED | invoice → checkout → signed webhook → reconciliation → subscription/credits | Server-side QvaPay configuration is now a mandatory production startup gate; signed webhook/idempotency code exists; live merchant transaction/reconciliation evidence remains external |
| R08 | Annual Plans | P0 | TESTED | `includedCredits` is monthly allowance; payment grants month 0; maintenance grants months 1–11 with idempotency; production gate enabled | Annual assignment/payment lifecycle and monthly grant logic are covered by tests; the full CI gate with isolated PostgreSQL passed on main. Production scheduler execution still depends on the configured maintenance runner being enabled and live subscription state. |
| R09 | Trust Wallet Crypto | P1 | TESTED | payment intents, network/token/amount/tx/confirmations/reconciliation | EVM/TRON verification, confirmation depth, PostgreSQL receipt persistence, replay/idempotent settlement, subscription renewal and credit grant paths are implemented and covered by tests. Live on-chain/RPC reconciliation remains external and is not claimed verified |
| R10 | Object Storage | P0 | TESTED | S3-compatible durable storage, encryption, checksum, lifecycle and recovery | S3-compatible SigV4 adapter, TLS/credential/path validation, checksums, multipart recovery and transfer isolation are implemented and covered by tests. Real provider-side storage reconciliation remains external |
| R11 | AEE | P1 | IN_PROGRESS | policy/evaluation/evolution/recovery/promotion/rollback/audit with approval boundaries | Governance baseline exists; full production acceptance pending |
| R12 | Public Frontend | P0 | IN_PROGRESS | landing/pricing/models/FAQ/auth/SEO/accessibility/mobile/performance | React/Vite exists; production E2E/accessibility/performance pending |
| R13 | User Platform | P0 | IN_PROGRESS | register → verify → login → dashboard → chat → credits → billing → payment → subscription → logout | Real API wiring exists; full E2E pending |
| R14 | Chat | P0 | IN_PROGRESS | persistence, model selection, streaming/cancel/retry/history, credit lifecycle | Durable chat/job path exists; real provider E2E pending |
| R15 | Admin | P0 | IN_PROGRESS | users/credits/models/billing/GPU/security/system/audit/metrics | Backend/UI coverage broad; production acceptance pending |
| R16 | Admin Security | P0 | IN_PROGRESS | backend RBAC, reason, confirmation, actor, audit, idempotency for critical actions | Audit/RBAC implemented; adversarial verification pending |
| R17 | Observability | P0 | IN_PROGRESS | structured logs, request IDs, metrics, alerts, SLOs, provider/ledger anomalies | Request logging/readiness exists; central production observability pending |
| R18 | Backup / Restore | P0 | IN_PROGRESS | backup, isolated restore, integrity, migration/startup, RPO/RTO evidence | Runbooks exist; verified restore evidence required |
| R19 | Deployment | P0 | IN_PROGRESS | Railway + PG + storage + email + payment + inference + smoke/health | Railway production services are live on `main`; API latest successful deployment is verified; PostgreSQL and S3-compatible bucket are provisioned, but full provider/database smoke evidence is not yet certified |
| R20 | DNS / OAuth / Domains | P0 | IN_PROGRESS | axyronatomic.com, api, admin; TLS/CORS/cookies/OAuth/payment/email origins | Railway reports `axyronatomic.com`, `api.axyronatomic.com`, and `admin.axyronatomic.com` verified with valid certificates. Production startup now fails closed if Google/GitHub OAuth credentials or secure WEB_APP_URL/API_PUBLIC_URL origins are incomplete. Live provider callback/consent E2E validation remains pending |
| R21 | Email / Resend | P0 | INTEGRATED | verification/reset/billing/security delivery, SPF/DKIM/DMARC, bounce/retry | Production startup requires Resend configuration; adapter uses provider idempotency; live delivery/SPF/DKIM/DMARC evidence remains external |
| R22 | Performance | P1 | NOT_STARTED | measured API/DB/frontend latency, N+1, bundle and catalog/admin performance | Benchmark evidence not yet certified |
| R23 | E2E | P0 | IN_PROGRESS | user/admin happy paths + failure scenarios against real PG/provider boundaries | Test infrastructure exists; complete authorized E2E pending |
| R24 | Security Testing | P0 | NOT_STARTED | adversarial IDOR/RBAC/replay/CSRF/CORS/XSS/webhook/credit/worker tests | Requires execution and evidence |
| R25 | Dependencies / Supply Chain | P0 | IN_PROGRESS | npm/Python/Docker/OS dependency and secret/license review | Prior npm audit reported 0 high; current HEAD must be revalidated |
| R26 | Legal / IP | P1 | BLOCKED_EXTERNAL | licenses, terms, privacy, refunds, model/provider terms and commercial review | Human/legal review required |
| R27 | Documentation | P1 | IN_PROGRESS | docs reflect real implementation and evidence | Existing docs extensive; master/final docs must stay synchronized |
| R28 | Release Hardening | P0 | IN_PROGRESS | no critical debug/mock/test endpoints/secrets; startup/shutdown/timeouts/retries | Baseline hardening exists; final release gate pending |
| R29 | Final Production Gate | P0 | NOT_STARTED | every applicable gate PASS_PRODUCTION with evidence | Blocked until R01–R28 gates close |

## Dependency graph

R01 → R04 → R05 → R14 → R13  
R02 → R13 → R15  
R03 → R02/R04/R05/R06/R07/R15  
R06 → R05 where GPU worker execution is used  
R07 → R08 → R13  
R09 → R07  
R10 → R06/R18  
R11 → R06/R19  
R17 → R18/R19/R23  
R20 → R02/R07/R21/R19  
R21 → R02/R07/R13  
R22 → R13/R15/R19  
R23 → R01–R21  
R24 → R02/R03/R04/R05/R06/R07/R15  
R25 → R19/R28  
R26 → R29  
R27 → R29  
R28 → R29

## Current verified facts
- 2026-12-02: R01 received an atomic PostgreSQL inference job + credit reservation boundary in `packages/db/src/postgres-ledger.ts`, exported through `@axyron/db` and wired into `apps/api/src/routes/chat.ts`. The new integration coverage verifies failed reservation rollback and concurrent same-key deduplication. Tests are present but execution evidence is not claimed from this environment; R01 therefore remains IMPLEMENTED.


- 2026-12-01: Annual credit lifecycle was implemented and deployed on Railway production from `main`. Production variable `AXYRON_ANNUAL_CREDIT_GRANTS_ENABLED=true` is configured on the API service.\n- 2026-12-02: Production startup was hardened so billing and paid-inference configuration fail closed when incomplete. Tests were added for QvaPay, NanoGPT cost cap, private inference runtime URL, runtime bearer token and GPU Bridge worker session. The resulting `main` deployment reached Railway SUCCESS.
- 2026-12-01/02: Railway production environment reports API, web, admin, inference-agent and PostgreSQL live; the API hardening deployment from `main` reached SUCCESS.
- 2026-12-02: R05 inference hardening added direct NanoGPT adapter regression coverage for authenticated `/api/v1/chat/completions`, model selection, provider job ID, reported USD billing receipt and fail-closed behavior when a successful response has no billable receipt. Commit `44cba05387a955b233b85114955d928363e9f0d2`. GitHub Actions verification is still pending/ not yet surfaced for this `main` push; R05 remains IN_PROGRESS because live NanoGPT execution and provider billing reconciliation are not certified.
- 2026-12-02: R05 was extended to fail closed on non-USD NanoGPT catalog pricing and to test provider spend exceeding the configured reservation ceiling without silently capping the reported provider cost. These changes remain test evidence only until GitHub Actions and live NanoGPT billing reconciliation are independently verified.
- 2026-12-02: Security-hardening test coverage was expanded in `apps/api/src/security-hardening.test.ts`; the full repository GitHub Actions CI gate passed on the resulting `main` commit after stale test contracts were corrected. The separate security workflow's Gitleaks history scan remains externally running/slow and is not treated as proof of completion.
- 2026-12-02: Credit-ledger career coverage was extended with an authenticated admin adjustment test covering positive credit, replay deduplication, payload conflict, negative debit, and durable audit linkage. The production SQLite replay invariant was corrected so idempotent replays validate the request identity without requiring the ledger reference ID to equal the ledger row ID. A temporary `/api/system/ready` healthcheck experiment failed and was reverted to `/api/system/live`; the failed deployment was not left active.

- Repository default branch is `main`.
- Production is explicitly not certified.
- PostgreSQL adapter/migrations and isolated integration tooling exist.
- Credit ledger and durable inference/GPU lifecycle code exist but production verification is incomplete.
- QvaPay signature/idempotency code exists, while provider contract/reconciliation still requires live authorized verification.
- S3-compatible object storage adapter exists; live provider verification is incomplete.
- Resend adapter and production configuration gates exist; live delivery/domain evidence is incomplete.
- Annual positive-credit plans currently fail closed because monthly periodized grants are not yet implemented.
- Trust Wallet support is a validation foundation, not a complete live payment processor.
- CI/GitHub Actions is not a dependency for this work.

## Execution rule

For each race: inspect → implement → test → integrate → verify → update this matrix → continue.  
Do not count documentation-only changes, cosmetic commits or plans as progress.

- 2026-12-02: R09 Trust Wallet crypto settlement was re-reviewed end-to-end. The previous documentation saying that RPC confirmation, receipt persistence and subscription renewal were unimplemented was stale and has been corrected. CI tests cover the verifier and settlement primitives; live chain reconciliation remains the only external validation boundary.

- 2026-12-02: R06 GPU Bridge received a real PostgreSQL integration regression for terminal worker revocation: revoke → registration rejection → heartbeat rejection, with the revoked row preserved. The full CI gate on main passed with isolated PostgreSQL after this addition.
- 2026-12-02: R10 object-storage evidence was reconciled with the implementation. The previous matrix wording understated the existing S3-compatible adapter and recovery/checksum tests; live provider reconciliation remains the external boundary.

- 2026-12-02: R08 annual-plan test evidence reconciled after the full CI gate passed on main. The earlier matrix note saying the full suite had not been executed was stale.

- 2026-12-02: Added a production OAuth startup gate requiring Google and GitHub client credentials and HTTPS origin validation for the web/API callback surfaces. The first CI run exposed a missing import; it was fixed immediately, and the subsequent full CI gate passed on main.
