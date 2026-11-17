#!/usr/bin/env bash
# Local Android/Termux test runner. Does not invoke GitHub Actions or CI.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

mkdir -p artifacts/test-results
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
LOG="artifacts/test-results/termux-${STAMP}.log"
exec > >(tee -a "$LOG") 2>&1

FAILED=0
run_stage() {
  local name="$1"; shift
  printf '\n===== %s =====\n' "$name"
  if "$@"; then
    printf 'RESULT: PASS — %s\n' "$name"
  else
    local code=$?
    printf 'RESULT: FAIL (exit %s) — %s\n' "$code" "$name"
    FAILED=1
  fi
}

printf 'AXYRON ATOMIC — local Termux validation\n'
printf 'UTC: %s\n' "$STAMP"
printf 'Repo: %s\n' "$ROOT"
printf 'Branch: %s\n' "$(git branch --show-current 2>/dev/null || echo unknown)"
printf 'Commit: %s\n' "$(git rev-parse HEAD 2>/dev/null || echo unknown)"
printf 'Platform: %s\n' "$(uname -a)"
printf 'Node: '; node --version
printf 'npm: '; npm --version
printf 'Python: '; python3 --version 2>&1 || true

if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  echo "BLOCKED: Node.js and npm are required."
  exit 2
fi
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
  echo "BLOCKED: Node.js >=20 is required."
  exit 2
fi
if [[ ! -f package-lock.json ]]; then
  echo "BLOCKED: package-lock.json is missing; refusing an unpinned install."
  exit 2
fi
if [[ ! -d node_modules ]]; then
  echo "BLOCKED: dependencies are not installed. Run: npm ci"
  exit 2
fi

# Local runs must not inherit GitHub Actions' strict integration-test guard.
unset CI

run_stage "Workspace TypeScript typecheck" npm run typecheck
run_stage "All npm workspace tests" npm test
run_stage "Production builds" npm run build

if command -v python3 >/dev/null; then
  run_stage "Native model Python unit tests" python3 -m unittest discover -s tests/model-native -p 'test_*.py' -v
else
  echo "RESULT: BLOCKED — Python 3 is unavailable; native model tests not run."
  FAILED=1
fi

echo
echo "===== PostgreSQL integration tests ====="
if [[ -n "${TEST_DATABASE_URL:-}${AXYRON_TEST_DATABASE_URL:-}" ]]; then
  echo "A PostgreSQL test URL is configured. The integration tests will use it; it MUST point to a disposable test database, never production."
  run_stage "PostgreSQL integration tests" node --test --import tsx tests/integration/*.test.ts
else
  echo "SKIPPED: No TEST_DATABASE_URL / AXYRON_TEST_DATABASE_URL configured."
  echo "PostgreSQL-specific integration cases are skipped by their test definitions."
fi

echo
if [[ "$FAILED" -eq 0 ]]; then
  echo "FINAL RESULT: PASS (all executed stages passed; PostgreSQL integration may have been skipped)."
else
  echo "FINAL RESULT: FAIL — inspect $LOG and fix every failing stage."
fi
echo "Log: $LOG"
exit "$FAILED"
