#!/usr/bin/env bash
set -euo pipefail
# Read-only platform health checks. No secrets printed.
API_BASE="${API_BASE:-http://127.0.0.1:8787}"
FRONT_BASE="${FRONT_BASE:-http://127.0.0.1:8070}"
REDIS_CONTAINER="${REDIS_CONTAINER:-axyron-atomic-redis-1}"
PG_CONTAINER="${PG_CONTAINER:-axyronatomic-platform-postgres-1}"
PGUSER="${PGUSER:-axyron}"
PGDATABASE="${PGDATABASE:-axyron_atomic_dev}"
FAIL=0
check() { local name="$1"; shift; if "$@" >/tmp/axyron_hc.out 2>&1; then echo "OK  $name"; else echo "FAIL $name"; sed -n '1,3p' /tmp/axyron_hc.out || true; FAIL=1; fi; }
check "api_health" curl -fsS -m 5 "$API_BASE/api/health"
check "api_ready"  curl -fsS -m 5 "$API_BASE/api/system/ready"
check "frontend"   curl -fsS -m 5 "$FRONT_BASE/"
check "redis_ping" docker exec "$REDIS_CONTAINER" redis-cli ping
check "postgres"   docker exec "$PG_CONTAINER" pg_isready -U "$PGUSER" -d "$PGDATABASE"
check "nginx"      nginx -t
if [ "$FAIL" -ne 0 ]; then echo "RESULT=DEGRADED"; exit 1; fi
echo "RESULT=OK"
