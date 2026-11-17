# Backup and recovery drill runbook (preparation)

Purpose: define a repeatable, authorized procedure to prove PostgreSQL backups are restorable and data/ledger integrity is preserved. Do not execute against production without explicit authorization and a change window.

## Preconditions
- Isolated staging/restore target database and credentials (never overwrite production).
- Access to backup artifacts/storage and encryption keys if applicable.
- Known-good application commit and migration state.
- Operator with least-privilege access; all actions logged.

## Drill steps
1. **Identify backup scope**: schema, data, migrations history, audit/ledger tables, object references (if any). Record backup timestamp/ID and source environment.
2. **Restore to isolated DB**: create empty target, restore backup using approved tooling, apply/verify migrations to expected version.
3. **Integrity checks**:
   - Row counts/key tables present (`users`, `sessions`, `invoices`, `subscriptions`, `credit_ledger`, `gpu_jobs`, `audit_log`, governance/AEE tables as applicable).
   - Ledger invariants: no negative balances, append-only expectations where enforced, idempotency keys unique, reserved/consume/release/refund consistency for sampled jobs/invoices.
   - Referential integrity and critical indexes/constraints exist.
4. **Application smoke (staging config)**: point disposable app instance to restored DB, verify `/api/system/ready`, auth/session lookup, read-only billing/invoice visibility for test accounts, no unauthorized side effects.
5. **RPO/RTO measurement**: record backup age, restore duration, validation duration, gaps.
6. **Failure handling**: if restore/check fails, preserve logs/artifacts, mark drill failed, open remediation task; do not claim recoverability.
7. **Evidence**: store sanitized report (timestamp, backup ID, commit, checksums/counts summary, pass/fail, issues, approver) in authorized ops evidence location.

## Safety rules
- No production writes, DNS changes, restarts, or credential rotation during drill unless separately authorized.
- Never copy secrets/PII into evidence; redact sensitive fields.
- Restore drills must not trigger outbound billing/inference side effects; disable external integrations or use sandbox endpoints per authorization.

## Follow-ups
- Automate periodic restore verification in CI/staging where authorized.
- Test point-in-time recovery if managed PostgreSQL provider supports it.
- Re-run after schema/migration or backup-system changes.
