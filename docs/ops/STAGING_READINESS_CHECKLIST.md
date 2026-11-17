# Staging readiness checklist (pre-production, no real infra changes)

Use before requesting/performing any authorized deployment. This is a preparation artifact, not evidence of production validation.

## Configuration and secrets
- [ ] `APP_ENV=production` equivalent in staging, `DATABASE_URL` points to isolated managed PostgreSQL (not SQLite/file).
- [ ] `DB_DRIVER=postgres` or valid `postgres://` URL; startup fails closed on unsafe config.
- [ ] `SESSION_SECRET`/`JWT_SECRET` strong, unique, loaded from secret provider/manager (never repo/logs).
- [ ] `CORS_ORIGIN`, `APP_BASE_URL`, and trusted proxy settings match deployed topology.
- [ ] `TRUST_PROXY_HEADERS=true` only behind a proxy that strips client-supplied forwarding headers and sets canonical client IP.
- [ ] `EXPOSE_DEV_AUTH_TOKENS` unset/false; no dev tokens in responses.
- [ ] `ALLOW_PAID_GPU_EXECUTION=false` unless separately authorized and fully integrated.
- [ ] Email provider keys, QvaPay credentials/webhook secret configured only in authorized secret store; rotate if ever exposed.

## Security controls (validate in staging)
- [ ] HTTPS enforced end-to-end; HSTS/CSP/frame/referrer/permissions headers verified at edge and API.
- [ ] Auth flows: register/login/logout/session revoke/expiry, email verify/reset (with real delivery config only when authorized).
- [ ] RBAC/admin routes deny non-admin; admin audit records start/completion with `x-request-id`.
- [ ] Rate limits enforced per trusted client identity; 429/503 fail-closed behavior as designed.
- [ ] Webhook signature verification, timestamp tolerance, idempotency, amount/remote-id correlation against QvaPay official contract.
- [ ] No secrets/PII in logs, error responses, or audit metadata; `x-request-id` present for correlation.

## Data and reliability
- [ ] PostgreSQL migrations applied on clean and upgraded staging DB.
- [ ] Backup job runs and produces restorable artifact; perform restore drill to isolated DB and verify integrity/ledger invariants.
- [ ] Concurrency/idempotency tests for credits, invoices, webhooks, inference job settlement under load.
- [ ] Graceful shutdown drains requests/maintenance loops and closes DB pool.
- [ ] Health (`/api/health`, `/api/system/live`, `/api/system/ready`, `/api/system/status`) reflect real readiness.

## Observability
- [ ] Structured request logs collected centrally with retention/access controls.
- [ ] Alerts for 5xx spikes, auth failures/rate limits anomalies, webhook failures, DB/queue/storage errors, backup failures.
- [ ] Dashboards for latency, error rate, saturation, job lifecycle, billing/webhook outcomes.

## Integration gates (require authorization/evidence)
- [ ] QvaPay merchant flow validated with official docs and authorized test/payment environment.
- [ ] Email delivery/links validated.
- [ ] Private inference only with authorized model artifact/endpoint; no public/demo inference.
- [ ] GPU bridge/object storage/training paths remain disabled or explicitly authorized and validated.

## Release
- [ ] Rollback plan and DB compatibility reviewed.
- [ ] CI green on release commit (typecheck, tests, edge checks, build, PG integration as applicable).
- [ ] Human approvals recorded for deployment and any sensitive operations.
