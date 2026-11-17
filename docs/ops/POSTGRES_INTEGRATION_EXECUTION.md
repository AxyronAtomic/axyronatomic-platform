# PostgreSQL integration execution (authorized, isolated only)

Use this only with explicit authorization and an isolated PostgreSQL instance/database. Never point to production, never commit credentials, never perform paid operations.

## Preconditions
- Isolated target: local/dev/test PostgreSQL or dedicated disposable database.
- Environment variables provided out-of-band (secret manager/shell), not committed.
- Known commit under test and passing local workspace checks.

## Readiness probe (no mutations)
```bash
TEST_DATABASE_URL=postgresql://user:pass@host:5432/isolated_db \
  node scripts/ops/verify-postgres-integration-readiness.mjs

# For the guarded per-file temp-DB runner (admin URL):
POSTGRES_TEST_ADMIN_URL=postgresql://user:pass@host:5432/postgres \
  node scripts/ops/verify-postgres-integration-readiness.mjs --admin
```

## Guarded runner (creates/drops temp DBs per test file)
```bash
POSTGRES_TEST_ADMIN_URL=postgresql://user:pass@host:5432/postgres \
  node scripts/run-postgres-integration-tests.mjs [--only=all|db|api|gpu]
```
- Refuses unsafe/non-test-looking admin URLs by default (`ALLOW_UNSAFE_DB_TEST_URL=true` only if explicitly intended and authorized).
- `--keep` retains temp DBs/roles for debugging (must be cleaned up manually).

## Direct integration suites (existing DB)
Some suites honor `TEST_DATABASE_URL`/`AXYRON_TEST_DATABASE_URL` and require an isolated database. Confirm suite behavior before running.

## Evidence to capture (sanitized)
- Commit SHA, date/time, runner command/options, target class (local isolated/staging test), pass/fail/skip counts.
- Any failures with sanitized logs (no credentials/PII/secrets).
- Mapping to gates: G4 persistence/transactions/idempotency, concurrency/ledger/webhook/jobs/inference recovery/rate-limit as applicable.

## Safety
- Do not run against production or shared stateful environments.
- Do not enable paid GPU execution or external production integrations.
- Clean up temporary databases/roles unless intentionally retained under `--keep` with owner/timestamp.
