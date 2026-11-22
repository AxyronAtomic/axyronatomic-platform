#!/usr/bin/env bash
set -euo pipefail
# Read-only production preflight checks (no secrets printed, no state changes).
# Intended to be run on target host before cutover. Exit non-zero on blocking issues.

FAIL=0; WARN=0
ok(){ echo "OK    $*"; }
warn(){ echo "WARN  $*"; WARN=$((WARN+1)); }
bad(){ echo "FAIL  $*"; FAIL=$((FAIL+1)); }

ROOT="${ROOT:-/home/korzadi/axyronatomic-platform}"
API_BASE="${API_BASE:-http://127.0.0.1:8787}"

echo "== AXYRON ATOMIC production preflight =="
[ -d "$ROOT/.git" ] && ok "repo present: $ROOT" || bad "repo missing at $ROOT"

# Runtime mode
READY=$(curl -fsS -m 5 -H "X-Forwarded-For: 127.0.0.1" "$API_BASE/api/system/ready" 2>/dev/null || true)
if echo "$READY" | grep -q '"dbMode":"postgres"'; then ok "API runtime dbMode=postgres"
elif echo "$READY" | grep -q '"dbMode":"sqlite"'; then bad "API runtime dbMode=sqlite (production requires managed PostgreSQL)"
else warn "could not determine API dbMode from $API_BASE/api/system/ready"; fi

# Service management
if systemctl is-active --quiet axyron-atomic-api.service 2>/dev/null; then ok "axyron-atomic-api.service active"
else warn "axyron-atomic-api.service not active/installed (API may be unmanaged)"; fi

# Timers
for t in axyron-atomic-healthcheck.timer axyron-atomic-pg-backup.timer; do
  systemctl is-active --quiet "$t" 2>/dev/null && ok "$t active" || warn "$t not active"
done

# Security basics (read-only)
SSHD=$(sshd -T 2>/dev/null || true)
echo "$SSHD" | grep -q '^passwordauthentication no' && ok "sshd PasswordAuthentication no" || warn "sshd PasswordAuthentication not disabled"
echo "$SSHD" | grep -qE '^permitrootlogin (no|prohibit-password)' && ok "sshd PermitRootLogin restricted" || warn "sshd PermitRootLogin not restricted"

ufw status 2>/dev/null | grep -q 'Status: active' && ok "ufw active" || warn "ufw not active"
nginx -t >/dev/null 2>&1 && ok "nginx config valid" || bad "nginx config invalid"

# Frontend/routing hints
if curl -fsS -m 5 http://127.0.0.1:8070/ >/dev/null 2>&1; then ok "frontend upstream 8070 reachable"; else bad "frontend upstream 8070 unreachable"; fi
if nginx -T 2>/dev/null | grep -q 'location /api/'; then ok "nginx has /api/ location configured"; else warn "nginx missing /api/ location (public API routing not proxied directly)"; fi
if [ -f /etc/axyron-atomic/api.env ]; then
  ok "/etc/axyron-atomic/api.env present"
  # Read only the names/shape needed for fail-closed model and rate-limit gates.
  grep -Eq '^AXYRON_AUTHORIZED_MODEL_REF=AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE
if [ -f "$ROOT/apps/web/dist/index.html" ]; then ok "web dist build present (apps/web/dist)"; else warn "web dist build missing (apps/web/dist)"; fi
CODE=$(curl -ksS -o /dev/null -w '%{http_code}' -m 8 https://axyronatomic.com/api/health 2>/dev/null || echo 000)
case "$CODE" in 200) ok "public /api/health reachable (200)";; 301|302) warn "public /api/health returns redirect ($CODE)";; *) warn "public /api/health status=$CODE";; esac

echo "== summary: fail=$FAIL warn=$WARN =="
[ "$FAIL" -eq 0 ]
 /etc/axyron-atomic/api.env && ok "authorized HF model ref pinned" || bad "authorized HF model ref missing/incorrect"
  REV=$(sed -n 's/^AXYRON_MODEL_REVISION=//p' /etc/axyron-atomic/api.env | head -n1)
  [[ "$REV" =~ ^[A-Za-z0-9._/-]{1,128}$ && "$REV" != "main" ]] && ok "model revision immutable" || bad "production model revision must be immutable (not main)"
  DIGEST=$(sed -n 's/^AXYRON_AUTHORIZED_MODEL_SHA256=//p' /etc/axyron-atomic/api.env | head -n1)
  [[ "$DIGEST" =~ ^[a-fA-F0-9]{64}$ ]] && ok "authorized model SHA-256 configured" || bad "authorized model SHA-256 missing/invalid"
  grep -Eq '^TRUST_PROXY_HEADERS=true
if [ -f "$ROOT/apps/web/dist/index.html" ]; then ok "web dist build present (apps/web/dist)"; else warn "web dist build missing (apps/web/dist)"; fi
CODE=$(curl -ksS -o /dev/null -w '%{http_code}' -m 8 https://axyronatomic.com/api/health 2>/dev/null || echo 000)
case "$CODE" in 200) ok "public /api/health reachable (200)";; 301|302) warn "public /api/health returns redirect ($CODE)";; *) warn "public /api/health status=$CODE";; esac

echo "== summary: fail=$FAIL warn=$WARN =="
[ "$FAIL" -eq 0 ]
 /etc/axyron-atomic/api.env && ok "trusted proxy headers explicitly enabled" || bad "TRUST_PROXY_HEADERS=true required for production distributed rate limiting"
else
  warn "/etc/axyron-atomic/api.env missing (production env file not installed)"
fi
if [ -f "$ROOT/apps/web/dist/index.html" ]; then ok "web dist build present (apps/web/dist)"; else warn "web dist build missing (apps/web/dist)"; fi
CODE=$(curl -ksS -o /dev/null -w '%{http_code}' -m 8 https://axyronatomic.com/api/health 2>/dev/null || echo 000)
case "$CODE" in 200) ok "public /api/health reachable (200)";; 301|302) warn "public /api/health returns redirect ($CODE)";; *) warn "public /api/health status=$CODE";; esac

echo "== summary: fail=$FAIL warn=$WARN =="
[ "$FAIL" -eq 0 ]
