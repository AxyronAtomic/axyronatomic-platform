#!/usr/bin/env bash
set -euo pipefail
# Read-only evidence snapshot for AXYRON ATOMIC platform ops.
OUT_DIR="${1:-/tmp/axyron-evidence-$(date -u +%Y%m%dT%H%M%SZ)}"
mkdir -p "$OUT_DIR"
{
  echo "# timestamp_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "# host=$(hostname)"
} > "$OUT_DIR/meta.txt"

git -C /home/korzadi/axyronatomic-platform status --short --branch > "$OUT_DIR/git-status.txt" 2>&1 || true
git -C /home/korzadi/axyronatomic-platform log -1 --oneline --decorate > "$OUT_DIR/git-head.txt" 2>&1 || true
systemctl list-units --type=service --state=running --no-pager > "$OUT_DIR/services-running.txt" 2>&1 || true
systemctl list-timers --all --no-pager > "$OUT_DIR/timers.txt" 2>&1 || true
docker ps -a --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}' > "$OUT_DIR/docker-ps.txt" 2>&1 || true
ss -tlnp > "$OUT_DIR/listen.txt" 2>&1 || true
ufw status verbose > "$OUT_DIR/ufw.txt" 2>&1 || true
nginx -t > "$OUT_DIR/nginx-test.txt" 2>&1 || true
curl -fsS -m 5 http://127.0.0.1:8787/api/health > "$OUT_DIR/api-health.json" 2>&1 || true
curl -fsS -m 5 http://127.0.0.1:8787/api/system/ready > "$OUT_DIR/api-ready.json" 2>&1 || true
curl -fsS -m 5 http://127.0.0.1:8787/api/inference/status > "$OUT_DIR/inference-status.json" 2>&1 || true
/home/korzadi/axyronatomic-platform/scripts/ops/healthcheck-platform.sh > "$OUT_DIR/healthcheck.txt" 2>&1 || true
echo "$OUT_DIR"
