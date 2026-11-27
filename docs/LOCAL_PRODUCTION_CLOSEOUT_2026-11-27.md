# Local Production Closeout — 2026-11-27

Scope: close everything executable locally (G5 deferred by decision). Not a production PASS; external/staging gates remain.

## HEAD
- Branch: `fix/audit-2026-11-27`
- PR: https://github.com/AxyronAtomic/axyronatomic-platform/pull/74

## Local CI-equivalent battery (PASS)
| Check | Result |
|---|---:|
| `npm ci` | EXIT 0 |
| `npm run typecheck` | EXIT 0 |
| `npm test` | EXIT 0 |
| `npm run build --workspaces --if-present` | EXIT 0 |
| `node scripts/check-edge-imports.mjs apps/api/src/worker.ts` | EXIT 0 |
| `node scripts/check-test-discovery.mjs` | EXIT 0 (107 tracked tests covered) |
| `npm audit --audit-level=high --omit=dev` | EXIT 0 (0 vulnerabilities) |
| `npm sbom --sbom-format cyclonedx` | EXIT 0 |
| `wrangler@4.166.0 deploy --dry-run --config apps/api/wrangler.toml` | EXIT 0 |
| `gitleaks detect` (full history, redacted) | EXIT 0 after reviewed fingerprint ignores; 40 historical false-positive fingerprints added to `.gitleaksignore` (test/doc/corpus/evidence hashes and example keys) |
| PG integration `tests/integration/*.integration.test.ts` (isolated TEST_DATABASE_URL) | EXIT 0, 14/14 pass |
| `npm --workspace packages/db test` with TEST_DATABASE_URL | EXIT 0, 0 fail |
| `npm --workspace packages/aee test` | EXIT 0, 0 fail |

## G3/G6 local hardening (PASS)
- Admin/AEE 400 responses no longer leak Zod schema `issues`.
- GPU bridge rotate-token no longer returns raw internal error messages.
- Added `apps/api/src/security-adversarial.test.ts`: auth required + requestId, non-admin 403, unknown role/perm denied, webhook signature/malformed payload rejection, gpu-bridge worker credential rejection, public endpoints minimal, IDOR inference job cross-user 404, 404 no stack, invalid admin id rejected, invalid idempotency key rejected.
- Existing API security/billing/webhook tests remain green.

## G4/G8/G7 local resilience (PASS)
- AEE/DB worker-queue suites include F2/F3/F7 parity (SQLite+PG): pagination claim, `available_at_ms`, `retryable/notBeforeMs`, `requeue` preserves `total_attempts`.
- PostgreSQL orchestration integration passed with isolated DB.

## G18/G2 local drills (PASS/partial)
- SQLite migration idempotency: `migrateSchema` twice on `:memory:` → 19 applied. PASS.
- PG migration idempotency: `migratePostgresPool` twice on isolated DB → 25 applied. PASS.
- PG backup/restore drill: `pg_dump` + restore into fresh DB as `axyron_test`, row count verified, temp DB dropped. PASS (local drill, not staging).
- Web build: `npm --workspace apps/web run build` EXIT 0. PASS.
- Not local: staging deploy, real observability/alerts, rollback in real infra, browser E2E/accessibility against staging.

## External/blockers (not closed)
- G5 deferred: object storage real.
- G16 B3: QvaPay real lookup endpoint/contract/creds.
- G11–G15/G19: GPU.ai/modelo/inferencia/entrenamiento/evaluación/HF privado.
- G17: legal/compliance.
- G20: integración/aceptación global + aprobación propietario.
