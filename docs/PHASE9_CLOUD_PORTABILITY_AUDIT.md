# FASE 9 — Cloud portability audit and migration blueprint

**Branch:** `phase/09-cloud-portability`  
**Baseline:** `master` at `d28e3bb188f585d468709d51e50c12595029a250`  
**Review date:** 2026-11-10  
**Status:** `IN_PROGRESS` — architecture audited and migration target documented; runtime refactor and executable compatibility validation remain open.  
**Deployment status:** none. No VPS, DNS, ports, provider accounts, production data, or credentials were changed.

## 1. Scope and baseline verification

The repository's canonical GitHub owner is `AxyronAtomic` (the historical `korzadi/...` URL redirects). The repository default branch is `main`; this phase deliberately uses `master` and does not modify `main`.

The existing `phase/08-object-storage` and `phase/09-cloud-portability` refs were both present and, at the start of this work, were byte-for-byte at the same commit as `master`. The Phase 8 code already present in `master` is therefore the input baseline for this audit; no Phase 8 work was copied from an unmerged branch.

The codebase already has:
- Hono API application with both a Worker entrypoint (`apps/api/src/worker.ts`) and Node entrypoint (`apps/api/src/node-server.ts`).
- PostgreSQL runtime and migrations in `@axyron/db`, plus a legacy SQLite development adapter.
- GPU Bridge object-storage contracts, local filesystem adapter, in-memory adapter, and an S3-compatible implementation with multipart/checkpoint manifests.
- A Wrangler configuration for the API.

These are useful foundations, but their presence does **not** establish Worker compatibility or real cloud-service validation.

## 2. Runtime audit: Edge versus Node

### Current entrypoint graph

`worker.ts → app.ts → all route modules`

The Worker entrypoint imports the same complete Hono app used by Node. The app imports authentication, billing, chat, inference, admin, webhooks, GPU Bridge, and system routes. It is not an isolated Edge application.

`node-server.ts` is a separate Node bootstrap and calls `initState()`, but that separation currently exists only at the entrypoint. Shared route modules still depend on Node/stateful services.

### Incompatibilities and portability risks found

| Module / dependency | Current use | Edge assessment | Required treatment |
|---|---|---|---|
| `packages/db/src/runtime.ts` | `better-sqlite3`, `node:fs`, `node:path`, Node `pg` pool, migration files from local disk | Not Worker-safe as-is; native SQLite and persistent filesystem are unavailable | Keep SQLite strictly for Node/dev; isolate PostgreSQL access behind an injected repository/connection port |
| `apps/api/src/lib/state.ts` | Process-global singleton, `process.env`, lazy SQLite creation | Unsafe for per-request/per-isolate binding lifecycle and shared multi-tenant state | Add explicit runtime context from Hono bindings; no global mutable tenant/service state |
| `apps/api/src/lib/auth.ts` | `node:crypto`, synchronous bcrypt | Node-specific API; sync CPU work is a poor Edge fit | Use Web Crypto for token/hash operations; isolate password hashing behind async provider-neutral port |
| `apps/api/src/routes/*` | Shared imports of DB state, Node crypto, synchronous SQLite operations | Complete route graph cannot currently be bundled as an Edge-only application | Split route composition by capability; move stateful routes to Node service until ported |
| `apps/api/src/routes/gpu-bridge-worker.ts` | Direct `getDb()` and synchronous SQLite access | Not Edge-safe | Route through durable repository interface backed by PostgreSQL |
| `packages/gpu-bridge/src/checkpoints/storage.ts` | `node:crypto` for SHA-256 and UUID | Replaceable with Web Crypto / injected ID source | Keep storage contract; add runtime-neutral crypto adapter |
| `packages/gpu-bridge/src/storage/s3-compatible.ts` | `node:crypto`, `Buffer`, AbortController, fetch, timers | Fetch is portable; Node crypto/Buffer coupling is not | Prefer provider SDK/runtime bindings or Web Crypto SigV4 implementation; test Workers bundle |
| `pg` driver | TCP PostgreSQL pool | Not a direct universal Workers connection | Use Node service or a supported Cloudflare PostgreSQL connectivity layer such as Hyperdrive; validate exact driver/config in CI and staging |
| GPU/model execution and training | Long-running provider jobs, GPU processes, checkpoint transfer | Not suitable for request-bound Worker execution | Keep GPU execution in external GPU workers/providers; Edge only authenticates, authorizes, and dispatches |

**Critical finding:** the current `worker.ts` wrapper is not evidence of an Edge-compatible application. The Worker bundle must not import the Node route graph until the dependencies above have been removed or isolated.

## 3. Target architecture

Use a portable, provider-neutral control plane with separate execution profiles:

1. **Edge gateway (optional):** Cloudflare Workers for routing, request validation, WAF integration, lightweight authentication/authorization, and dispatch. It must be stateless and use bindings passed through request context.
2. **Node API / stateful service:** portable Node 20+ container or managed Node runtime for routes still requiring `pg`, password hashing compatibility, filesystem-based development tooling, or Node-only libraries. No VPS-specific path, IP, port, or daemon assumption.
3. **Managed PostgreSQL:** canonical transactional store for users, sessions, ledger, jobs, audit, idempotency and recovery metadata. SQLite remains a local development/test adapter only; it is never a cloud production dependency.
4. **Object storage:** S3-compatible interface for model artifacts, GPU Bridge checkpoints, manifests and durable outputs. Cloudflare R2, AWS S3, or another S3-compatible service are provider choices, not hard-coded dependencies. Keep local filesystem storage for tests/development only.
5. **Async control plane:** queue-backed job dispatch and recovery. Cloudflare Queues, a managed queue, or a provider-neutral broker can implement the port. GPU workers remain external and independently scalable.
6. **Distributed coordination:** PostgreSQL atomic claims/leases and/or Durable Objects for strongly coordinated edge operations. Do not use process memory or SQLite for cross-instance rate limits, replay protection, leases, or idempotency.
7. **Secrets:** provider secret bindings / managed secret manager / KMS. Inject secrets at runtime; never commit them, bake them into images, or log them.
8. **Observability:** OpenTelemetry-compatible traces, metrics and structured logs with correlation IDs. Export to any compatible backend; redact credentials, tokens, payment data and prompts as policy requires.

### Edge/Node ownership

| Capability | Preferred runtime | Notes |
|---|---|---|
| Static frontend | CDN / Pages | No server-side local persistence |
| API gateway, health, request validation | Edge where dependencies permit | Keep handlers short and stateless |
| Auth/session, billing, ledger, admin | Node initially; Edge only after adapter proof | PostgreSQL-backed, transactionally consistent |
| Webhook verification | Node or Edge after crypto/runtime tests | Signature verification and idempotency must be durable |
| GPU job orchestration | Node control service + queue | Never run model training inside Worker request |
| GPU Bridge worker protocol | Node control service / Edge gateway + PostgreSQL | Worker identity, authorization, replay and leases durable |
| Checkpoint/model artifact transfer | GPU worker ↔ object storage | Signed, short-lived, least-privilege access |
| AEE/evolution/training | External worker/GPU runtime | Persist state/checkpoints outside ephemeral disk |

## 4. PostgreSQL, object storage and persistence

- Standardize production persistence on PostgreSQL and versioned SQL migrations. Use connection pooling and bounded transaction scopes.
- Keep repositories/adapters injected; route handlers should not import `state.ts`, SQLite, `fs`, or provider SDKs directly.
- Keep SQLite for local developer ergonomics and fast unit tests. Make production startup fail closed if SQLite is selected.
- Preserve object-store contracts and SHA-256 manifest verification. Add provider-specific integration tests for PUT/GET/HEAD, multipart completion/abort, range/size limits, metadata, retries and restore.
- Store database metadata in PostgreSQL and binary artifacts in object storage. Never rely on container-local files for durable user data, model files, checkpoints, audit logs or recovery.
- Migration must copy, verify counts and hashes, test restore, then perform an authorized cutover. Never delete the source as part of this phase.

## 5. Secrets, rate limits, observability and backups

### Secrets
Define a typed configuration boundary with validation at startup. Local `.env` is development-only and gitignored. Cloud secrets are mounted/injected by the selected platform. Plan rotation and revocation for DB credentials, payment credentials, GPU provider keys, worker tokens and signing keys. No secret value belongs in logs, test snapshots or committed Wrangler vars.

### Distributed rate limiting
Replace per-process login attempt counting as the production control with a shared atomic limiter. Candidate implementations: PostgreSQL atomic counters for modest traffic, Redis-compatible managed service, or Cloudflare Durable Objects for edge-local coordination. Define keys by account + IP + action, TTL, burst/window policy, abuse response and trusted-proxy handling. Keep in-process limiters only as defense-in-depth, never as the authoritative distributed control.

### Observability
Adopt OpenTelemetry semantic conventions and a provider-neutral instrumentation layer. Required signals: request latency/error rate, DB pool/transaction health, queue age/depth, job lifecycle, provider failures/cost, storage upload/restore integrity, auth/rate-limit events and backup status. Include trace/correlation IDs; redact secrets and sensitive payloads. Alerting and retention policies are still to be implemented.

### Backups and recovery
- PostgreSQL: managed PITR plus scheduled logical exports, encrypted off-site copies, retention policy, and documented RPO/RTO.
- Object storage: versioning or immutable backup policy where supported; replicate critical manifests/checkpoints; verify SHA-256 on restore.
- Secrets: separately escrow recovery material under owner-controlled access; never put keys in the same backup as encrypted data.
- Recovery: restore into an isolated environment, replay migrations, verify row counts/ledger invariants/object manifests, run smoke tests, and record evidence before cutover.
- Backups are not accepted until restore drills are repeatable. No backup or restore operation was executed in this phase.

## 6. Multi-provider portability matrix

| Concern | Primary candidate | Portable alternative / boundary |
|---|---|---|
| CDN / frontend | Cloudflare Pages | Any static hosting/CDN |
| Edge gateway | Cloudflare Workers | Any Fetch-compatible edge runtime or Node gateway |
| Stateful API | Node container on managed compute | Any OCI container / managed Node runtime |
| PostgreSQL | Neon or managed PostgreSQL | AWS RDS, Cloud SQL, Supabase or self-managed PostgreSQL |
| Object storage | Cloudflare R2 | AWS S3, MinIO, other S3-compatible provider |
| Queue | Cloudflare Queues | SQS, managed RabbitMQ, Redis Streams or equivalent |
| Distributed coordination | Durable Objects / PostgreSQL | Redis or another atomic coordination service |
| Secrets/KMS | Cloud provider secret manager | AWS Secrets Manager/KMS, GCP Secret Manager/KMS, Vault |
| Observability | OpenTelemetry exporter + selected backend | Any OTLP-compatible metrics/traces/logs backend |
| GPU execution | Modal / RunPod (subject to authorization and cost approval) | Any provider implementing the GPU job adapter contract |

Provider names above are options, not selected, purchased, configured, or validated services. Keep application code coupled to ports/contracts, not provider SDKs.

## 7. Migration plan away from the temporary VPS

No migration is performed by Phase 9. Future cutover must be a separately approved operation.

1. **Inventory and freeze:** inventory API, frontend, PostgreSQL/SQLite data, object files, model artifacts, worker registrations, secrets, scheduled jobs, domains, TLS and current backup status. Record source checksums and ownership.
2. **Provision target independently:** choose providers and regions; create isolated staging PostgreSQL, object storage, queue, secrets and observability. Do not copy production credentials into CI or Git.
3. **Build and validate portable images:** build reproducible Node API and GPU worker images; build Edge bundle from the isolated Edge entrypoint only. Run import-graph denylist, typecheck, tests and production build.
4. **Schema and data rehearsal:** apply versioned migrations to an empty target DB; import a sanitized snapshot; reconcile users, ledger totals, job states, audit rows and foreign keys.
5. **Artifact rehearsal:** transfer object-store data and model/checkpoint manifests; verify object size, SHA-256, metadata and restore behavior. Keep source intact.
6. **Staging rehearsal:** exercise auth, payments in test mode, webhook idempotency, inference dispatch, GPU Bridge worker authorization, checkpoint resume, rate limits, observability and backup restore.
7. **Cutover readiness:** define maintenance/read-only window, final delta sync, DNS TTL plan, TLS, secret rotation, queue drain/replay, rollback point, RPO/RTO and owner acceptance.
8. **Authorized cutover:** only after explicit approval, switch traffic gradually; monitor errors/latency/ledger invariants; retain the VPS as rollback source during the agreed observation period.
9. **Decommission separately:** only after restore/cutover acceptance and explicit owner authorization; revoke old credentials and dispose of data securely. Never automatically remove the VPS.

## 8. Validation status and remaining work

| Validation | Status | Evidence / reason |
|---|---|---|
| Repository and Phase 8 baseline audit | `PASS_REVIEW` | `master`, Phase 8 and Phase 9 refs inspected; Phase 8 ref equals master baseline |
| Edge/Node import graph review | `FAIL_CURRENT_ARCHITECTURE` | Worker imports full app and Node/stateful route graph |
| Typecheck | `NOT_RUN` | GitHub source inspection does not execute npm scripts |
| Build / Worker bundle | `NOT_RUN` | No CI run or local checkout/runtime available in this operation |
| Runtime compatibility | `BLOCKED` | Node built-ins/native SQLite/Buffer/pg reachable from shared application graph |
| Adapter tests | `NOT_RUN` | Existing tests were inspected but not executed here |
| Dependency audit | `PARTIAL_REVIEW` | Direct runtime dependencies inspected; full lockfile/SBOM/audit not executed |
| PostgreSQL real service | `NOT_REVALIDATED` | Prior isolated Phase 7 evidence is documented elsewhere; no new DB test performed |
| S3 real service | `NOT_VALIDATED` | Existing S3-compatible implementation and mock tests do not prove provider integration |
| Backups / restore | `NOT_VALIDATED` | Runbook defined here; no backup or restore drill performed |
| Deployment / DNS / VPS | `NOT_TOUCHED` | Explicitly out of scope |

### Required implementation sequence

- **9A:** extract runtime-neutral crypto, IDs, config and repository ports; remove Node-only imports from the Edge dependency graph.
- **9B:** create explicit Edge and Node route compositions; keep unsupported stateful routes on Node until parity tests pass.
- **9C:** inject PostgreSQL, object storage, queue and secret bindings through runtime context; preserve SQLite as dev-only adapter.
- **9D:** add Cloudflare Workers bundle/import smoke test and Node build/typecheck/test matrix in CI.
- **9E:** implement distributed rate limiting, OpenTelemetry instrumentation, backup policy and restore-drill automation.
- **9F:** provider-neutral staging and migration rehearsal; require owner authorization for any external resource, spend, deployment or cutover.

**Exit decision:** Phase 9 is not complete and must not be merged as production-ready until 9A–9E are implemented and the CI compatibility gates pass. The migration plan is documentation only. The current VPS remains temporary and unchanged.
