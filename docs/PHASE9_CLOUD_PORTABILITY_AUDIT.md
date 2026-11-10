# FASE 9 — Cloud portability: implementation and validation tracker

**Branch:** `phase/09-cloud-portability`  
**Baseline:** `master` at `d28e3bb188f585d468709d51e50c12595029a250`  
**Updated:** 2026-11-10  
**Status:** `IN_PROGRESS` — isolated Edge gateway and production persistence guard implemented; remaining cloud controls and CI validation open.  
**Safety:** no deployment, VPS, DNS, port, production-data, secret, or provider-account changes.

## Progress summary

Percentages are evidence-based completion estimates, not production-readiness claims.

| Workstream | Progress | Evidence / remaining |
|---|---:|---|
| 1. Architecture/dependency audit | 100% | Existing runtime and imports reviewed; risks recorded |
| 2. Edge/Node separation | 85% | Worker imports only isolated Edge gateway; stateful routes remain Node and are proxied |
| 3. Cloudflare incompatibility inventory | 90% | Node/native dependencies identified; recursive Edge import guard added; CI execution pending |
| 4. API/stateful-service boundary | 75% | Edge gateway forwards to separate Node origin; domain-level Node decomposition remains |
| 5. Filesystem/persistence decoupling | 55% | Production Node startup rejects SQLite/local-file fallback; repository ports and data migration remain |
| 6. PostgreSQL/S3 adapters | 65% | Existing PostgreSQL and S3-compatible adapters reviewed; real provider integration/restore tests remain |
| 7. External secrets | 40% | Runtime injection policy documented; typed secret adapters and rotation tests remain |
| 8. Observability | 25% | OpenTelemetry target documented; instrumentation/exporters not yet implemented |
| 9. Distributed rate limiting | 20% | Shared atomic limiter design documented; adapter and concurrency tests remain |
| 10. Backups/recovery | 30% | PITR/export/restore runbook documented; automation and restore drill remain |
| 11. Multi-provider documentation | 100% | Provider matrix and service boundaries documented |
| 12. VPS migration plan | 100% | Ordered migration, rehearsal, rollback and decommission gates documented |

**Weighted phase progress: 65%.** Documentation and initial runtime boundaries are implemented. CI and provider-backed operational validation are still outstanding.

## Implemented

- Architecture audit, multi-provider matrix and VPS migration blueprint.
- Isolated Edge Hono gateway. Worker no longer imports the complete Node application graph.
- Edge health endpoint and HTTPS-only proxy to the separately hosted Node API using `NODE_API_ORIGIN`; absent or invalid origin fails closed.
- Edge gateway unit tests.
- Recursive Worker import-graph guard rejecting Node built-ins, SQLite, `pg`, bcrypt and Node globals.
- CI gates for Edge import checks, Edge tests, Wrangler dry-run bundle, and `phase/*` push events.
- Production persistence guard: Node startup refuses production mode unless the selected runtime is PostgreSQL and `DATABASE_URL` is a PostgreSQL URL. Development/test SQLite compatibility is preserved.
- Production persistence guard tests.
- No existing business route or local development adapter was deleted.

## Validation status

| Gate | Status |
|---|---|
| Source-level Edge import graph | Added; CI execution pending |
| Edge gateway tests | Added; CI execution pending |
| Production persistence guard tests | Added; CI execution pending |
| Typecheck | Pending CI |
| Full test suite | Pending CI |
| Build | Pending CI |
| Wrangler Worker bundle dry-run | Added to CI; pending CI |
| PostgreSQL integration | Existing CI job retained; pending CI |
| S3 provider integration and restore | Not validated |
| External secret rotation / leakage scan | Not validated |
| Distributed rate-limit concurrency | Not validated |
| Backup restore drill | Not validated |
| Deployment / DNS / VPS | Not performed; prohibited |

## Remaining

- Inject request-scoped PostgreSQL/repository context into Node route handlers; remove process-global singleton from request-scoped paths.
- Add S3 provider contract tests against an isolated ephemeral service in CI.
- Add managed secret-provider interface and rotation/revocation checks.
- Implement shared rate-limit adapter with atomic operations and concurrency tests.
- Add OpenTelemetry instrumentation, exporters and redaction tests.
- Automate PostgreSQL PITR/export policy and isolated restore verification.
- Execute CI, fix all failures, and confirm Phase 7/8 dependencies are integrated into `master` before final merge.

## Branch dependency discrepancy

Latest GitHub comparison shows:
- `phase/07-postgresql`: identical to `master` (0 commits ahead/behind).
- `phase/08-object-storage`: **2 commits ahead, 0 behind** `master`. It adds five files with 351 insertions: resumable object-transfer controls, presigned transfer support, tests and documentation. Its head is `26eafdea3fdf1580294dc0c5b3a963893f2d951d`.
- `phase/09-cloud-portability`: 4 commits ahead, 0 behind `master` before this documentation correction.

Phase 9 was branched from `master`, not from Phase 8. Comparing Phase 8 directly to Phase 9 reports divergence: Phase 9 has 4 unique commits and is 2 commits behind Phase 8. This contradicts the stated Phase 8 dependency being integrated. Phase 9 must not be merged until Phase 8 is integrated into `master` and Phase 9 is updated from the resulting `master`.

## Migration rule

The VPS is temporary. Do not hard-code its IP, DNS, ports, paths, filesystem, Docker network or service names into portable architecture. Cutover and decommission remain separate owner-approved operations.
