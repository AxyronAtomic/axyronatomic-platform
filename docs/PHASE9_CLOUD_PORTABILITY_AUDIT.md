# FASE 9 — Cloud portability: historical implementation and validation record

> **Corte histórico 2026-11-10.** Branch, baseline, CI IDs, percentages and dependency comparisons below are not current. Current estimated platform progress is 60% as recorded in `docs/PROJECT_PROGRESS.md`; fresh CI/staging/provider validation remains outstanding.

**Branch:** `phase/09-cloud-portability`  
**Baseline:** `master` at `d28e3bb188f585d468709d51e50c12595029a250`  
**Updated:** 2026-11-10  
**Status:** `IN_PROGRESS` — isolated Edge gateway and production persistence guard implemented; CI failure identified and corrected in a follow-up commit, rerun pending.  
**Safety:** no deployment, VPS, DNS, port, production-data, secret, or provider-account changes.

## Progress summary

Percentages are evidence-based completion estimates, not production-readiness claims.

| Workstream | Progress | Evidence / remaining |
|---|---:|---|
| 1. Architecture/dependency audit | 100% | Existing runtime and imports reviewed; risks recorded |
| 2. Edge/Node separation | 85% | Worker imports only isolated Edge gateway; stateful routes remain Node and are proxied |
| 3. Cloudflare incompatibility inventory | 90% | Node/native dependencies identified; recursive Edge import guard passed in CI |
| 4. API/stateful-service boundary | 75% | Edge gateway forwards to separate Node origin; domain-level Node decomposition remains |
| 5. Filesystem/persistence decoupling | 60% | Production configuration validated before DB initialization; runtime verified as PostgreSQL; repository ports and data migration remain |
| 6. PostgreSQL/S3 adapters | 65% | Existing PostgreSQL and S3-compatible adapters reviewed; real provider integration/restore tests remain |
| 7. External secrets | 40% | Runtime injection policy documented; typed secret adapters and rotation tests remain |
| 8. Observability | 25% | OpenTelemetry target documented; instrumentation/exporters not yet implemented |
| 9. Distributed rate limiting | 20% | Shared atomic limiter design documented; adapter and concurrency tests remain |
| 10. Backups/recovery | 30% | PITR/export/restore runbook documented; automation and restore drill remain |
| 11. Multi-provider documentation | 100% | Provider matrix and service boundaries documented |
| 12. VPS migration plan | 100% | Ordered migration, rehearsal, rollback and decommission gates documented |

**Historical weighted phase progress: 66% (2026-11-10).** Superseded for current reporting; not a current test-pass or production-readiness score.

## Implemented

- Architecture audit, multi-provider matrix and VPS migration blueprint.
- Isolated Edge Hono gateway. Worker no longer imports the complete Node application graph.
- Edge health endpoint and HTTPS-only proxy to the separately hosted Node API using `NODE_API_ORIGIN`; absent or invalid origin fails closed.
- Edge gateway unit tests; all 21 API tests passed in CI run 42852754447.
- Recursive Worker import-graph guard; passed in CI run 42852754447.
- CI gates for Edge import checks, Edge tests, Wrangler dry-run bundle, and `phase/*` push events.
- Production persistence configuration is checked before DB initialization; runtime is checked again after initialization. Production refuses SQLite/local-file fallback; development/test SQLite compatibility is preserved.
- Production persistence guard tests added.
- No existing business route or local development adapter was deleted.

## Validation status

| Gate | Status |
|---|---|
| Source-level Edge import graph | Passed in CI run 42852754447 |
| API / Edge adapter tests | 21 passed in CI run 42852754447 |
| Production persistence guard tests | Included in the 21-test API run |
| Typecheck | Failed once: missing Cloudflare `ExecutionContext` ambient type in Worker entrypoint; corrected in next commit; rerun pending |
| Full workspace test suite | Not reached after typecheck stopped the job |
| Build | Not reached |
| Wrangler Worker bundle dry-run | Not reached |
| PostgreSQL integration | Not reached |
| S3 provider integration and restore | Not validated |
| External secret rotation / leakage scan | Not validated |
| Distributed rate-limit concurrency | Not validated |
| Backup restore drill | Not validated |
| Deployment / DNS / VPS | Not performed; prohibited |

## Remaining

- Re-run CI after the Worker type fix; repair any subsequent typecheck/build/test failures.
- Inject request-scoped PostgreSQL/repository context into Node route handlers; remove process-global singleton from request-scoped paths.
- Add S3 provider contract tests against an isolated ephemeral service in CI.
- Add managed secret-provider interface and rotation/revocation checks.
- Implement shared rate-limit adapter with atomic operations and concurrency tests.
- Add OpenTelemetry instrumentation, exporters and redaction tests.
- Automate PostgreSQL PITR/export policy and isolated restore verification.
- Resolve Phase 8 dependency integration into `master`, then update this branch from the resulting `master`.

## Branch dependency discrepancy

Latest GitHub comparison:
- `phase/07-postgresql`: identical to `master` (0 ahead / 0 behind).
- `phase/08-object-storage`: **4 commits ahead / 0 behind** `master`; 5 changed files, +388 lines. Its current head must be treated as the active Phase 8 source of truth.
- `phase/09-cloud-portability`: **6 commits ahead / 0 behind** `master`; 12 changed files, +298 / -15 in the PR comparison at the prior recorded head. This branch now has a follow-up CI fix commit.

Direct comparison of Phase 8 to Phase 9 reports divergence: Phase 9 is 6 commits ahead and 4 commits behind Phase 8. The branches share the same merge base, `master`. Phase 8 is not integrated into `master`; do not merge Phase 9 until Phase 8 is integrated separately and Phase 9 is updated/revalidated against the resulting `master`.

## Migration rule

The VPS is temporary. Do not hard-code its IP, DNS, ports, paths, filesystem, Docker network or service names into portable architecture. Cutover and decommission remain separate owner-approved operations.
