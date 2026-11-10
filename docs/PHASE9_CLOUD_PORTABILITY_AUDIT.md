# FASE 9 — Cloud portability: implementation and validation tracker

**Branch:** `phase/09-cloud-portability`  
**Baseline:** `master` at `d28e3bb188f585d468709d51e50c12595029a250`  
**Updated:** 2026-11-10  
**Status:** `IN_PROGRESS` — Edge gateway isolated; Node API remains the stateful compatibility runtime.  
**Safety:** no deployment, VPS, DNS, port, production-data, secret, or provider-account changes.

## Progress summary

Percentages are evidence-based completion estimates for this phase, not a claim of production readiness.

| Workstream | Progress | Evidence / remaining |
|---|---:|---|
| 1. Architecture/dependency audit | 100% | Existing runtime and imports reviewed; risks recorded |
| 2. Edge/Node separation | 65% | Worker now imports only a minimal Edge gateway; business API stays on Node; runtime-context refactor remains |
| 3. Cloudflare incompatibility inventory | 85% | Node/native dependencies identified; import-graph guard added; full transitive/package scan still required |
| 4. API/stateful-service boundary | 60% | Edge gateway proxies to separately hosted Node API; Node route graph not yet decomposed by domain |
| 5. Filesystem/persistence decoupling | 35% | SQLite explicitly retained for local Node development; cloud production still needs enforced config and repository-port completion |
| 6. PostgreSQL/S3 adapters | 65% | Existing PostgreSQL runtime and S3-compatible adapter reviewed; provider-backed integration/restore tests remain |
| 7. External secrets | 40% | Runtime injection policy documented; typed secret binding adapters and rotation tests remain |
| 8. Observability | 25% | OpenTelemetry target and signal requirements documented; instrumentation/exporters not yet implemented |
| 9. Distributed rate limiting | 20% | Shared atomic limiter design documented; production adapter and concurrency tests remain |
| 10. Backups/recovery | 30% | PITR/export/restore runbook documented; automation and restore drill remain |
| 11. Multi-provider documentation | 100% | Provider matrix and service boundaries documented |
| 12. VPS migration plan | 100% | Ordered migration, rehearsal, rollback and decommission gates documented |

**Weighted phase progress: 60%.** This is implementation + documentation progress. Validation gates remain separately tracked below.

## Implemented in this update

- Added `apps/api/src/edge-app.ts`: runtime-neutral Hono gateway, Edge health endpoint, HTTPS-only Node API proxy and fail-closed behavior when no origin is configured.
- Replaced `worker.ts` to import only the Edge gateway. It no longer imports the full Node application, SQLite, PostgreSQL driver, password hashing or GPU business routes.
- Added `edge-app.test.ts` for health, missing-origin and invalid-origin behavior.
- Added `scripts/check-edge-imports.mjs` to walk relative imports from the Worker entrypoint and reject Node built-ins, native SQLite, `pg`, bcrypt and Node globals.
- Updated CI to run the Edge import guard, Edge tests and a Wrangler Worker bundle dry-run; CI now includes `phase/*` pushes.
- Kept all stateful/business routes available in the existing Node server. No legacy behavior was removed.
- Wrangler config contains no temporary VPS IP, hostname or port. Configure `NODE_API_ORIGIN` per environment only after separately approved infrastructure provisioning.

## Validation status

| Gate | Status |
|---|---|
| Source-level Edge import graph | Added; must execute in CI |
| Edge adapter tests | Added; must execute in CI |
| Typecheck | Pending CI |
| Full test suite | Pending CI |
| Build | Pending CI |
| Wrangler Worker dry-run bundle | Added to CI; pending CI |
| PostgreSQL integration | Existing CI job retained; pending CI |
| S3 provider integration and restore | Not yet validated |
| Secrets rotation / leakage scan | Not yet validated |
| Distributed rate-limit concurrency | Not yet validated |
| Backup restore drill | Not yet validated |
| Deployment / DNS / VPS | Not performed; prohibited in this phase |

## Remaining implementation

- Inject typed runtime bindings and PostgreSQL repositories into Node route handlers; remove process-global singleton from request-scoped paths.
- Add a cloud production startup profile that rejects SQLite and local persistent paths.
- Add S3 provider contract tests against an explicitly provisioned ephemeral service in CI (no production bucket).
- Add managed secret-provider interface and rotation/revocation checks.
- Implement shared rate-limit adapter with atomic operations and concurrency tests.
- Add OpenTelemetry instrumentation and redaction tests.
- Automate PostgreSQL PITR/export policy and isolated restore verification.
- Run CI and resolve all failures before merging to `master`.

## Migration rule

The VPS is temporary. Do not hard-code its IP, DNS, ports, paths, filesystem, Docker network or service names into the portable architecture. Cutover and decommission are separate owner-approved operations.
