# PG Backup/Restore Drill — Local Isolated

- **Date (UTC):** 2026-11-21
- **Operator:** opencode (VPS workspace)
- **Scope:** isolated local Docker Postgres 16; no production/staging managed DB; no secrets/PII.

## Procedure

1. Started `docker-compose.dev.yml` Postgres (`postgres:16-alpine`).
2. Created source DB `drill_1795293621931`, applied core migrations (`loadCorePgMigrations`), seeded minimal rows: 1 user, 1 credit_ledger grant, 1 paid invoice.
3. Created restore DB `drill_restore_1795293621931`.
4. `pg_dump -Fc` source -> `/tmp/drill_1795293621931.dump` (121K, sha256 `9f69369ccffc0a62e2ee346d1bef61fe49021a737d8ce0444c2d52474e4ec98a`).
5. `pg_restore --no-owner --no-privileges` into isolated restore DB.
6. Verified counts/integrity; dropped drill DBs and compose volume.

## Results

| Check | Result |
|---|---|
| Dump/restore | PASS |
| users | 1 == 1 |
| credit_ledger | 1 == 1 |
| invoices | 1 == 1 |
| schema_migrations | 20 |
| orphan credit_ledger.user_id | 0 |

## Limits / Next

- Not evidence of managed production backup/restore, PITR, encryption-at-rest, or RTO/RPO compliance.
- Next authorized drill: staging/managed PG with sanitized snapshot, app smoke on restored DB, and measured RPO/RTO.
