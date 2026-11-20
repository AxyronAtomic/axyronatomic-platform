# PHASE 15 — OPERATIONS, MIGRATION AND RELEASE RUNBOOK

Repository: AxyronAtomic/axyronatomic-platform
Branch: phase/15-production-launch (historical runbook)
State: PREPARATION ONLY. No environment has been provisioned or changed by this runbook.

The native model runtime, training code, corpus, tokenizer and model-specific artifacts are maintained in the separate private repository AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE. This platform runbook covers only platform integration and operations. Current platform status: docs/PROJECT_PROGRESS.md.

## 1. Authorization boundary

This document is a plan, not permission to execute it. Each external action requires separate owner approval. Until then:
- Do not deploy, provision paid services, create provider resources or enable paid usage.
- Do not change DNS, TLS, domains, firewall rules, ports or VPS services.
- Do not migrate, delete or retire the temporary VPS or its data.
- Do not enable live payments, publish weights/checkpoints or start training.
- Do not put secrets in GitHub, issues, chat, logs, CI output or this document.
- Do not run destructive, load, restore-overwrite or failure-injection tests against production.

The temporary VPS is not the target architecture. Destination-specific values remain unresolved until selected and approved.

## 2. Environment promotion model

| Environment | Purpose | Data | Credentials | Promotion rule |
|---|---|---|---|---|
| Development | Local implementation and unit tests | Synthetic/local only | Local ignored env file | No production access |
| Staging | Disposable production-like integration and acceptance | Synthetic or explicitly sanitized | Staging-only secrets | Owner-approved provisioning; never reuse production secrets |
| Production | Customer-facing service | Production data | Managed secret store and scoped identities | Disabled until all gates and written approval pass |

Promotion is traceable: commit SHA → CI evidence → staging acceptance → explicit approval → production change window. A failed gate stops promotion; no manual bypass.

## 3. Destination and portability inventory

Hosting provider, region, database provider, object-storage provider, secret manager, email provider, inference endpoint and operational owner are TBD. Do not infer them from the temporary VPS or older candidate-provider notes.

Before selecting a destination, record provider/region, data residency, retention, approved pricing/spend limits, runtime compatibility, PostgreSQL/PITR support, S3 multipart/checksum behavior, IAM/secret management, observability export, portability and data-export strategy. No paid resource may be created before explicit budget and provider approval.

## 4. Secret and identity inventory (names only)

Keep values only in the approved secret manager. Inventory each secret by name, owner, environment, consumer, scope, rotation interval and last rotation date; never record its value.

Reconcile at least: database identity/URL; object-storage identity; session/token keys; email credentials; QvaPay merchant and webhook material; inference credentials; GPU worker enrollment/rotation credentials; observability credentials; CI deployment identity.

Requirements: separate identities per environment; least privilege; short-lived credentials where supported; no worker/admin credential reuse; documented rotation/revocation; Git-history and CI-artifact scans; redaction of tokens, passwords, webhook secrets and personal data from logs/traces/errors.

## 5. Database migration and recovery

Production database target is TBD. Gate G3 is not passed.

Before migration: implement/review the durable PostgreSQL adapter and versioned migrations; test empty-database creation and supported upgrades; verify constraints, foreign keys, indexes, transactions and distributed idempotency; inventory SQLite/local-file data; define deterministic export/import; define row-count, aggregate, ledger-invariant, foreign-key and checksum checks; define freeze/delta-capture strategy; rehearse on disposable staging data only.

Backups require encryption, least-privilege access, frequency/retention/PITR policy, checksum/manifest, isolated restore, schema/integrity/ledger checks and application smoke tests. RPO and RTO are owner decisions and remain TBD. No backup is valid until a timestamped isolated restore drill proves it.

## 6. Object storage and platform/model integration artifacts

Gate G4 remains open. Validate the selected provider in an isolated non-production account: multipart upload/resume/abort/expiry cleanup; server-side SHA-256 against downloaded bytes; manifest/receipt persistence in durable DB; worker/job authorization; short-lived method-specific signed URLs; restart recovery/orphan cleanup; least-privilege credentials and retention policy.

Do not upload customer data, real model checkpoints, model weights or sensitive artifacts during platform preparation. The model repository is private; Hugging Face release remains a separate gate and requires explicit approval.

## 7. DNS, TLS and domain cutover

Canonical application domain in the master plan is axyronatomic.com. Exact hostnames, DNS provider, records, certificate issuer and target ingress remain TBD pending owner approval.

Pre-cutover: inventory current records and TTLs without changing them; identify web/API/admin/callback hostnames; confirm target ingress and health checks; validate certificates and renewal; verify HTTPS-only behavior, security headers, webhook reachability, redirects, CORS and auth origin settings; snapshot records and exact rollback values. TTL changes and cutover require an approved change window. This runbook authorizes no DNS/TLS changes.

## 8. CI/CD and release controls

Required evidence: CI on exact release SHA; typecheck, complete tests and workspace builds; Edge import/bundle checks; isolated PostgreSQL integration; security scan, dependency audit and review; artifact provenance/SBOM policy; staging deployment and smoke/E2E acceptance; reviewer and owner approval.

Workflow configuration is not a passing run. Retain workflow URL, SHA, conclusion and job summaries. Pin third-party Actions to immutable SHAs before production. Production deployment credentials must not be available to untrusted pull-request workflows. Failed/cancelled required jobs block release.

## 9. Observability and incident operations

Define and test structured logs with correlation IDs and redaction; health/readiness; API latency/errors/saturation; database pool/query metrics; queue/job age/retries/failures and worker heartbeat; payment webhook accept/reject/replay metrics without secret payloads; inference latency/queue/cancellation/cost; backup/restore alerts; alert ownership, severity and escalation.

Incident runbooks must cover credential compromise, payment anomaly, data corruption, provider outage, GPU worker compromise, model artifact exposure and tenant-data disclosure. Operator contacts and escalation targets remain TBD.

## 10. Staging acceptance and rollback rehearsal

Use isolated resources and synthetic data. Acceptance covers registration/auth/recovery/authorization; tenant isolation and admin/worker negative authorization; ledger invariants and duplicate webhook replay; database migrations/concurrency/restart recovery; object integrity/resumption/cleanup; inference disabled-by-default and spend/queue/cancellation controls; GPU Bridge lifecycle without unapproved training; observability/alerts/backup/isolated restore; bounded load and failure drills.

Rollback rehearsal must prove previous application artifact restoration and database backward compatibility or a tested forward-recovery path. Never assume database rollback is safe after writes. No production cutover is part of rehearsal.

## 11. Owner approval record

Each external operation requires exact action and environment/provider; affected domains/services/data/users; estimated and maximum cost; maintenance window/impact; tested rollback/forward-recovery; operator and approver; approval timestamp and release SHA. Until recorded, the operation is NOT AUTHORIZED.

## 12. Release decision

NO-GO. Destination selection, real PostgreSQL/storage integrations, staging, backup restore, observability, rollback rehearsal and upstream gates remain unverified. Do not label the platform production-ready until G12 and all applicable prerequisite gates reach PASS_SERVICE_REAL with reproducible evidence.