# Threat model — AXYRON ATOMIC

**Version:** Phase 14, 2026-11-10  
**Scope:** SaaS web/API, authentication and sessions, account/tenant data, billing and credit ledger, QvaPay webhook boundary, admin APIs, GPU Bridge control plane/workers, AEE control gates, CI and software supply chain. The current VPS is temporary; this model is deployment-portable and does not assume it is the final host.

## Assets

- User credentials, session tokens, password hashes, email-verification/reset tokens.
- User prompts, chat history, model outputs and account metadata.
- Subscription state, invoices, payment references, webhook secrets, credit ledger and balances.
- Admin privileges, policy approvals, audit trail and operational controls.
- GPU worker credentials, job assignments, checkpoints, manifests and model artifacts.
- CI credentials, GitHub tokens, package provenance, build artifacts and release permissions.
- Backups, encryption keys and recovery credentials.

## Trust boundaries and data flows

1. Public browser → web application/API: untrusted input, origin and request metadata.
2. API → database: privileged service identity; user/tenant scoping must be enforced server-side.
3. Payment provider → webhook endpoint: internet-originated, replayable delivery; verify signature, timestamp and idempotency before state mutation.
4. Admin browser/operator → admin APIs: privileged boundary; enforce role and action-level authorization on every request.
5. GPU Bridge control plane ↔ worker: separate identities; bind each action to worker, job, action, freshness and expiry; never trust notebook/client state.
6. CI runner → dependencies/build/repository: third-party code and workflow supply-chain boundary.
7. Runtime → email, storage, GPU and model providers: external processors; credentials must be scoped, secret-managed and revocable.
8. Backup storage → restore environment: separate access boundary; restoration must be isolated and integrity-checked.

## STRIDE analysis and required controls

| Threat | Example | Required controls | Current evidence/status |
|---|---|---|---|
| Spoofing | stolen/replayed session or worker token | high-entropy opaque tokens, hash at rest, expiry, revocation, rotation, TLS, MFA for privileged users | Token hashing/session expiry/revocation present in code; cookie/MFA and deployed TLS not verified |
| Tampering | forged payment webhook, altered credit/job state | HMAC/signature verification, constant-time compare, timestamp/replay window, durable idempotency, DB transactions, immutable ledger | HMAC/idempotency and local ledger tests documented; provider contract and distributed DB semantics pending |
| Repudiation | admin changes or payment adjustment cannot be attributed | append-only audit events, actor/target/action/result/time/correlation ID, restricted access and retention | local audit/event components documented; completeness, tamper resistance and production retention unverified |
| Information disclosure | token/PII leakage in logs, artifacts, errors or repository | redaction, least privilege, secret scanning, encryption, data minimization, safe errors | repository policy documented; automated secret scanning added in CI; runtime log review pending |
| Denial of service | login/API/webhook/job floods or expensive GPU requests | distributed rate limits, quotas, bounded payloads/timeouts, queue limits, provider spend caps, WAF | login local throttling only; distributed enforcement and production limits pending |
| Elevation of privilege | user invokes admin/GPU/AEE operations | deny-by-default RBAC + action/ownership checks, negative tests, separation of worker/admin credentials, approval gates | middleware and local tests documented; exhaustive route matrix and adversarial tests pending |

## Abuse cases to test

- Account enumeration, credential stuffing, brute force, password reset and email-verification token replay.
- Session fixation, token theft, stale/revoked session reuse, cross-account object access and IDOR.
- Cross-origin state changes, permissive CORS, CSRF if cookie authentication is introduced, and unsafe redirect handling.
- User calling admin APIs; lower-privilege admin invoking high-impact actions; worker A accessing worker B's jobs.
- Duplicate, stale, malformed and forged payment webhooks; concurrent duplicate credit grants or reservations.
- Oversized requests, expensive query patterns, login floods, webhook floods and GPU job floods across multiple API instances.
- Malicious dependency updates, compromised GitHub Action, poisoned build artifact, leaked CI secret and untrusted pull-request workflow execution.
- Backup deletion/corruption, key loss, partial restore, replay of stale database snapshots and restore-time privilege escalation.

## Security invariants

1. No public/demo inference and no model execution without authentication, authorization, credit checks and explicit operational enablement.
2. No credit grant from a browser redirect; only a verified, idempotent provider event may advance payment state.
3. Every resource read/write is scoped to the authenticated owner or an explicitly authorized admin.
4. Worker credentials never confer admin privileges; each worker action is job- and action-scoped.
5. Production secrets never enter Git, logs, test fixtures, screenshots or generated reports.
6. Destructive tests, load tests against production, real payment operations, paid GPU execution and restore-over-production are prohibited without separate explicit authorization.
7. A control is not PASS until a reproducible test or deployment evidence is attached.

## Severity rubric

- **Critical:** unauthenticated remote compromise, arbitrary privileged execution, systemic credential/payment/credit compromise, or irreversible cross-tenant data exposure.
- **High:** privilege escalation, authentication bypass, exploitable authorization flaw, secret exposure, payment/ledger integrity failure, or practical denial of service.
- **Medium:** bounded data exposure, missing defense-in-depth, exploitable rate-limit weakness, incomplete auditability or recoverability gap.
- **Low:** limited-impact hardening/documentation issue.
- **Informational:** observation without demonstrated security impact.

Severity is provisional until exploitability and affected deployment are established. Absence of test evidence is marked **UNVERIFIED**, not PASS.
