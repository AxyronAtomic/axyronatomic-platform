# Phase 14 — isolated validation plan

**Status:** plan only; no production load, fault injection, payment, GPU-spend or restore-overwrite tests have been run.

## Safety preconditions

- Use a disposable environment with synthetic accounts/data and isolated PostgreSQL, Redis, object storage and queues.
- Use test credentials with no production access, no real payment method and paid GPU execution disabled.
- Confirm the target hostname/project/account is not production; require an explicit environment marker and a second operator review.
- Set hard request, duration, concurrency and spend ceilings before each run.
- Capture commit SHA, configuration version, tool versions, UTC start/end, sanitized output and cleanup evidence.
- Abort on unexpected production hostname, real user data, external payment/GPU call, rising spend, uncontrolled queue growth or data integrity error.
- Never run destructive tests against production or restore over a live database.

## Load test profile

Use a versioned k6 or equivalent script with synthetic traffic only:
1. Baseline: 1 virtual user for 2 minutes.
2. Ramp: 1 → 5 → 10 virtual users, 2 minutes per stage.
3. Steady: 10 virtual users for 5 minutes.
4. Burst: short bounded 20-user burst for 30 seconds, only after prior stages pass.
5. Cooldown: no traffic for 2 minutes; verify queues and resource usage return to baseline.

Exercise health, authenticated read-only account/chat-history reads, and bounded validation failures. Exclude real payments, model/GPU execution, admin mutations and expensive inference. Set explicit thresholds before execution; do not infer acceptable SLOs after seeing results.

## Concurrency and integrity tests

Against isolated PostgreSQL:
- Concurrent duplicate webhook delivery with the same event/idempotency key.
- Same idempotency key with different payload must conflict.
- Concurrent credit reservation at/above available balance must never overspend.
- Two users must not read/update each other's account, billing, chat or jobs.
- Worker A must not read or mutate Worker B's jobs.
- Revoked/expired session and worker token must fail immediately.
- Concurrent admin actions must preserve audit ordering and approval gates.

Repeat with at least two API processes sharing the same database and rate-limit store. Capture transaction outcomes and assert ledger invariants, not only HTTP status.

## Failure and recovery drills

In isolated disposable services only:
- Restart one API instance during active read traffic.
- Stop/restart the queue consumer and verify bounded retry/idempotency.
- Simulate database connection loss and recovery.
- Simulate object-storage timeout/corrupt checksum using synthetic artifacts.
- Expire a worker lease and verify fencing prevents stale owner mutation.
- Restore a backup into a fresh isolated database; verify checksum, migrations, row counts and ledger invariants.
- Record actual RPO/RTO; compare with targets approved by the service owner.

Never corrupt or delete production data to simulate a failure.

## Observability and alert validation

Define service-specific SLOs before launch. At minimum instrument:
- Request count, latency histograms, 4xx/5xx rates and saturation.
- Auth failures, lockouts, rate-limit decisions and admin authorization denials.
- Webhook signature failures, replay/idempotency conflicts and reconciliation lag.
- Credit ledger invariant failures and reservation/settlement errors.
- Queue depth/age, job failures, worker heartbeat/lease expiry and GPU spend.
- Database connection pool, query latency, backup age/result and restore verification.
- CI secret/dependency scan outcomes and release artifact provenance.

Alerts must route to an owned channel with severity, runbook link and tested acknowledgement path. Labels/logs must exclude passwords, bearer tokens, API keys, raw cookies, payment secrets and user prompt content.

## Evidence record

For each test, attach:
- Test ID and exact command/script revision.
- Commit SHA and environment identifier (not credentials).
- Preconditions and synthetic dataset version.
- Start/end timestamps in UTC.
- Configured load/concurrency/fault bounds.
- Results, thresholds, observed failures and cleanup confirmation.
- Operator/reviewer and follow-up issue IDs.

A planned test is not a PASS. A test that was skipped, mocked or run only against SQLite must be labeled accordingly.
