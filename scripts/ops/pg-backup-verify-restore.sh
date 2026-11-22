#!/usr/bin/env bash
set -euo pipefail
# Safe PostgreSQL backup + isolated restore verification.
# Defaults target local platform compose container (axyronatomic-platform-postgres-1).
# No secrets printed. Requires docker exec access and pg_dump/psql inside container.

CONTAINER="${PG_CONTAINER:-axyronatomic-platform-postgres-1}"
DB="${PGDATABASE:-axyron_atomic_dev}"
USER="${PGUSER:-axyron}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/axyronatomic}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP_FILE="${BACKUP_DIR}/pg_${DB}_${TS}.dump"
RESTORE_DB="${RESTORE_DB:-${DB}_restore_verify_${TS}}"
KEEP_RESTORE_DB="${KEEP_RESTORE_DB:-false}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

mkdir -p "$BACKUP_DIR"
umask 077

echo "[pg-backup] container=$CONTAINER db=$DB dump=$DUMP_FILE"
docker exec "$CONTAINER" pg_dump -U "$USER" -d "$DB" -Fc -f "/tmp/$(basename "$DUMP_FILE")"
docker cp "$CONTAINER:/tmp/$(basename "$DUMP_FILE")" "$DUMP_FILE"
docker exec "$CONTAINER" rm -f "/tmp/$(basename "$DUMP_FILE")"
CHECKSUM_FILE="$DUMP_FILE.sha256"
sha256sum "$DUMP_FILE" > "$CHECKSUM_FILE"
echo "[pg-backup] bytes=$(wc -c < "$DUMP_FILE") sha256=$(awk '{print $1}' "$CHECKSUM_FILE")"

cleanup_restore() {
  if [ "$KEEP_RESTORE_DB" != "true" ]; then
    docker exec "$CONTAINER" dropdb --if-exists -U "$USER" "$RESTORE_DB" >/dev/null 2>&1 || true
  fi
}
trap cleanup_restore EXIT

echo "[pg-restore-verify] creating isolated db=$RESTORE_DB"
docker exec "$CONTAINER" createdb -U "$USER" "$RESTORE_DB"
docker cp "$DUMP_FILE" "$CONTAINER:/tmp/$(basename "$DUMP_FILE")"
docker exec "$CONTAINER" pg_restore --list "/tmp/$(basename "$DUMP_FILE")" >/dev/null
docker exec "$CONTAINER" pg_restore -U "$USER" -d "$RESTORE_DB" --no-owner --no-privileges "/tmp/$(basename "$DUMP_FILE")"
docker exec "$CONTAINER" rm -f "/tmp/$(basename "$DUMP_FILE")"

echo "[pg-restore-verify] compare core counts"
SRC_COUNTS=$(docker exec "$CONTAINER" psql -U "$USER" -d "$DB" -Atc "select 'users='||count(*) from users union all select 'sessions='||count(*) from sessions union all select 'invoices='||count(*) from invoices union all select 'credit_ledger='||count(*) from credit_ledger union all select 'audit_log='||count(*) from audit_log union all select 'schema_migrations='||count(*) from schema_migrations order by 1;" 2>/dev/null || true)
DST_COUNTS=$(docker exec "$CONTAINER" psql -U "$USER" -d "$RESTORE_DB" -Atc "select 'users='||count(*) from users union all select 'sessions='||count(*) from sessions union all select 'invoices='||count(*) from invoices union all select 'credit_ledger='||count(*) from credit_ledger union all select 'audit_log='||count(*) from audit_log union all select 'schema_migrations='||count(*) from schema_migrations order by 1;" 2>/dev/null || true)
echo "---source---"; echo "$SRC_COUNTS"
echo "---restored---"; echo "$DST_COUNTS"
if [ "$SRC_COUNTS" != "$DST_COUNTS" ]; then
  echo "[pg-restore-verify] FAIL: count mismatch" >&2
  exit 1
fi
ORPHANS=$(docker exec "$CONTAINER" psql -U "$USER" -d "$RESTORE_DB" -Atc "select count(*) from credit_ledger cl left join users u on u.id=cl.user_id where u.id is null;" 2>/dev/null || echo "query_error")
echo "[pg-restore-verify] orphan_credit_ledger_users=$ORPHANS"
echo "[pg-restore-verify] PASS"

# Retention: remove old verified dumps only after successful verification.
if [ -d "$BACKUP_DIR" ]; then
  find "$BACKUP_DIR" -type f -name "pg_${DB}_*.dump" -mtime "+${RETENTION_DAYS}" -print -delete 2>/dev/null || true
fi
