#!/usr/bin/env bash
# Local PostgreSQL + SQLite backup, integrity and isolated restore verification.
# READS active data only for backup; restores ONLY into isolated temp resources and cleans up.
# No secrets printed. No destructive changes to existing DBs/files/services.
set -euo pipefail

TS_UTC="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_BASE="${OUT_BASE:-/var/backups/axyronatomic-local}"
WORK_DIR="${OUT_BASE}/run_${TS_UTC}"
EVIDENCE_JSON="${WORK_DIR}/backup_verify_report.json"
KEEP_RESTORE="${KEEP_RESTORE:-false}"
PG_DBS="${PG_DBS:-axyron_test}" # space/comma separated; 'postgres' globals handled separately
SQLITE_DBS="${SQLITE_DBS:-data/dev.sqlite apps/api/data/dev.sqlite}"
mkdir -p "$WORK_DIR"/{pg,sqlite,manifests,restore}
chown postgres:postgres "$WORK_DIR/pg" "$WORK_DIR/restore" 2>/dev/null || true
chmod 770 "$WORK_DIR/pg" "$WORK_DIR/restore" 2>/dev/null || true
umask 077

log(){ printf '[%s] %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
have(){ command -v "$1" >/dev/null 2>&1; }

RESULTS=()
add_result(){ RESULTS+=("$1"); }

log "work_dir=$WORK_DIR"

# 1) PostgreSQL backups + isolated restore verification
if have psql && have pg_dump && have pg_restore; then
  if sudo -u postgres psql -Atc 'SELECT 1' >/dev/null 2>&1; then
    log "pg: server reachable"
    sudo -u postgres psql -Atc 'SELECT version()' > "$WORK_DIR/pg/server_version.txt" 2>/dev/null || true
    sudo -u postgres pg_dumpall --globals-only > "$WORK_DIR/pg/globals.sql" 2>/dev/null || true
    sha256sum "$WORK_DIR/pg/globals.sql" > "$WORK_DIR/pg/globals.sql.sha256" 2>/dev/null || true
    IFS=', ' read -r -a dbs <<< "${PG_DBS//,/ }"
    for db in "${dbs[@]}"; do
      [ -n "$db" ] || continue
      dump="$WORK_DIR/pg/${db}.dump"
      log "pg: dumping db=$db"
      sudo -u postgres pg_dump -Fc -d "$db" -f "$dump"
      sha256sum "$dump" | tee "$dump.sha256" >/dev/null
      wc -c < "$dump" > "$dump.bytes"
      log "pg: pg_restore --list check db=$db"
      sudo -u postgres pg_restore --list "$dump" > "$WORK_DIR/pg/${db}.list.txt"
      restore_db="${db}_rv_${TS_UTC}"
      restore_db="${restore_db//[^a-zA-Z0-9_]/_}"
      restore_db="${restore_db:0:50}"
      log "pg: isolated restore db=$db -> $restore_db"
      cleanup(){ if [ "$KEEP_RESTORE" != "true" ]; then sudo -u postgres dropdb --if-exists "$restore_db" >/dev/null 2>&1 || true; fi; }
      trap cleanup EXIT
      sudo -u postgres createdb "$restore_db"
      sudo -u postgres pg_restore --no-owner --no-privileges -d "$restore_db" "$dump"
      src_counts=$(sudo -u postgres psql -d "$db" -Atc "SELECT 'schema_migrations='||count(*) FROM schema_migrations; SELECT 'users='||count(*) FROM users; SELECT 'sessions='||count(*) FROM sessions; SELECT 'audit_log='||count(*) FROM audit_log;" 2>/dev/null || echo "NA")
      dst_counts=$(sudo -u postgres psql -d "$restore_db" -Atc "SELECT 'schema_migrations='||count(*) FROM schema_migrations; SELECT 'users='||count(*) FROM users; SELECT 'sessions='||count(*) FROM sessions; SELECT 'audit_log='||count(*) FROM audit_log;" 2>/dev/null || echo "NA")
      printf '%s\n' "$src_counts" > "$WORK_DIR/restore/${db}.src_counts.txt"
      printf '%s\n' "$dst_counts" > "$WORK_DIR/restore/${db}.dst_counts.txt"
      if [ "$src_counts" = "$dst_counts" ]; then
        log "pg: PASS db=$db counts match"
        add_result "pg:${db}:PASS"
      else
        log "pg: FAIL db=$db count mismatch"; add_result "pg:${db}:FAIL"
      fi
      cleanup; trap - EXIT
    done
  else
    log "pg: server not reachable as postgres user"; add_result "pg:SKIP:no_access"
  fi
else
  log "pg: tools missing"; add_result "pg:SKIP:tools_missing"
fi

# 2) SQLite consistent backups + integrity verification
if have sqlite3; then
  IFS=' ' read -r -a sqs <<< "$SQLITE_DBS"
  for db in "${sqs[@]}"; do
    [ -f "$db" ] || { log "sqlite: missing $db"; add_result "sqlite:${db}:SKIP:missing"; continue; }
    safe="$(echo "$db" | tr '/:\' '___' | sed 's/[^A-Za-z0-9._-]/_/g')"
    out="$WORK_DIR/sqlite/${safe}.backup.sqlite"
    log "sqlite: backup+integrity db=$db"
    sqlite3 "$db" ".timeout 5000" ".backup '$out'"
    sha256sum "$out" > "$out.sha256"
    integ_src=$(sqlite3 "file:$db?mode=ro" "PRAGMA integrity_check;" 2>&1 | head -1 || echo error)
    integ_bak=$(sqlite3 "file:$out?mode=ro" "PRAGMA integrity_check;" 2>&1 | head -1 || echo error)
    printf '%s\n' "$integ_src" > "$WORK_DIR/sqlite/${safe}.src_integrity.txt"
    printf '%s\n' "$integ_bak" > "$WORK_DIR/sqlite/${safe}.bak_integrity.txt"
    if [ "$integ_src" = "ok" ] && [ "$integ_bak" = "ok" ]; then
      log "sqlite: PASS $db"; add_result "sqlite:${db}:PASS"
    else
      log "sqlite: FAIL $db src=$integ_src bak=$integ_bak"; add_result "sqlite:${db}:FAIL"
    fi
  done
else
  log "sqlite3 missing"; add_result "sqlite:SKIP:no_sqlite3"
fi

# 3) Summary
log "RESULTS: ${RESULTS[*]:-none}"
printf '%s\n' "${RESULTS[@]:-}" > "$WORK_DIR/results.txt"
log "done work_dir=$WORK_DIR"
