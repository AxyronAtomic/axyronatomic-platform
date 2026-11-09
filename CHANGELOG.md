# CHANGELOG

## 2026-11-09
- FASE 0 (parcial): auditoría entorno VPS, Axyron-Atomic separado/intacto, repo privado autorizado y push confirmado. HF `Korzadi/AXYRON-ATOMIC-2` sin acceso verificado (401; token proporcionado inválido/no autorizado según API) — ver `docs/MODEL_ACCESS_BLOCKER.md`.
- Scaffold: `.gitignore`, `.env.example`, docs base.
- FASE 1 base: monorepo TS workspaces `apps/api`, `apps/web`, `packages/shared`.
- FASE 2 base: UI React/Vite con rutas previstas, formularios y vistas (auth/chat/pricing/account/billing/credits/admin) conectables a API; estado de inferencia honesto.
- FASE 3 base: API Hono (dev local) auth/billing/chat/admin/webhooks con validación básica y RBAC.
- FASE 4 base: `packages/db` (SQLite dev + Drizzle schema/migrador) con tablas core y ledger; sin tocar DBs producción.
- FASE 5 base: registro/login/logout/me, hash de password/sesión, rate limit login básico, roles/status.
- FASE 6 base: ledger de créditos (grant/reserve/consume/release, idempotencia, sin saldo negativo en reservas).
- FASE 7 parcial: `packages/payments` HMAC + intención QvaPay placeholder; webhook con firma/idempotencia (requiere secreto y verificación contra docs oficiales). Sin pagos reales.
- FASE 8 base: `packages/gpu-orchestrator` con selección/bloqueos seguros; adaptadores reales no configurados; ejecución pagada deshabilitada por defecto.
- FASE 9 bloqueada: integración privada AXYRON ATOMIC 2 pendiente por falta de acceso técnico verificado/endpoint autorizado.
- FASE 10 base: historial conversaciones/mensajes; chat reserva créditos pero falla integración honestamente y libera reserva (sin simulación).
- FASE 11 base: endpoint/admin UI con control backend de rol admin.
- FASE 12 parcial: pruebas unit/integración de flujos críticos dev; auditoría de seguridad pendiente de hardening producción.
- FASE 13 parcial: documentación actualizada.

## 2026-11-09 (HF público + QvaPay)
- Auditoría técnica verificada de `Korzadi/AXYRON-ATOMIC-2` (público): LoRA/PEFT sobre Qwen2.5-7B-Instruct; sin artefactos de pesos completos/quant publicados; licencia comercial en card incompleta. Documento: `docs/AXYRON_ATOMIC_2_AUDIT.md`.
- `.env.example` actualizado con variables QvaPay/modelo (sin valores reales). Credenciales sensibles compartidas en chat **no persistidas**.

## 2026-11-09 (Modal GPU scaffold)
- Added Modal as alternative GPU provider adapter (RunPod retained). `packages/gpu-orchestrator`: `ModalAdapter`, `RunpodAdapter`, shared types, validation/budget/paid-execution gates, tests (6).
- Added `infra/modal/axyron_atomic_inference.py` scaffold for AXYRON ATOMIC 2 (base Qwen2.5-7B-Instruct + LoRA adapter) using `modal.Secret.from_name("huggingface-secret")`; health/infer/stream scaffold; no SD1.5. **No deploy, no GPU execution.**
- Docs: `docs/MODAL_INTEGRATION.md`, provider/model updates. No tokens in repo.

## 2026-11-09 (GPU Bridge base)
- Added independent `@axyron/gpu-bridge` package: job/session/experiment/checkpoint/metrics types, native model config validation (`init: random`; rejects Qwen/DeepSeek/ATOMIC 1.1 base-weight init hints), worker token hashing, hardware fixture parsing, checkpoint SHA-256 verification, disconnect recovery state logic.
- Added DB tables/migrations: `worker_sessions`, `training_experiments`, `training_jobs`, `training_checkpoints` (separate from commercial inference `gpu_jobs`).
- Added admin-only API `/api/admin/gpu-bridge/*` and integrated GPU Bridge section into existing admin panel (same auth/RBAC). No public/browser model/weight exposure.
- Added reproducible Colab worker scaffold `infra/colab/AXYRON_ATOMIC_GPU_BRIDGE_worker.ipynb` and `docs/GPU_BRIDGE.md`.
- Tests/typecheck/build verified locally. **No real Colab connection/session validated, no real training, no deploys, no credits consumed.**

## 2026-11-09 (GPU Bridge Phase 2)
- Portable GPU Bridge architecture expanded: control/worker/storage/transport/provider separation, protocol envelopes `axyron.gpu-bridge.v1` (schema/freshness/nonce replay/allowed actions), worker token hashing + expiry/revocation fields, explicit job authorizations, portable object-store interface + in-memory adapter, resumable checkpoint manifest/hash helpers, provider adapters, Colab worker notebook Phase 2 scaffold.
- API: admin worker registration/register/revoke/authorize + worker endpoints `/api/gpu-bridge/worker/poll|heartbeat|report` (simulated protocol path; HTTPS-outbound design, no ports opened).
- Admin UI: readiness/status labels (Simulado/Preparado/Conectado/Validado sesión real), worker/job authorization controls.
- Docs: `docs/gpu-bridge/*`, `docs/INFRASTRUCTURE_MIGRATION.md`. **Still no real Colab/GPU session validated, no real training, no deploys.**

## 2026-11-09 (GPU Bridge Phase 3 hardening)
- Hardened authorization: per-action checks (report/checkpoint/complete/fail/cancel), worker/job binding, TTL/identifier validation, immediate revocation (worker + job auths), replay/idempotency controls.
- Added portable HTTP worker client (fetch, timeout/retries/idempotency key) and persistent-dev `LocalFsObjectStore` + upload/resume hash verification helpers; simulated/persistent-dev adapters kept separate from cloud production adapters.
- Completed Colab notebook Phase 3 scaffold (authorized-only flow, no real training). Synced PRODUCTION_READINESS/ROADMAP/GPU_BRIDGE/INFRASTRUCTURE_MIGRATION. Cloudflare runtime compatibility noted (Node/SQLite/FS not assumed in Workers). No deploy/training/credits.

## 2026-11-09 (GPU Bridge Phase 4 security/consistency)
- Unified protocol/actions with `job.cancel`; strict envelope/action/ID validation.
- Durable idempotency table (`protocol_idempotency`) storing request/nonce/type/payload hash/status/response; replay returns original response; same requestId+different payload conflicts. Worker client sends idempotency key and avoids unsafe retries.
- HTTPS required (localhost dev explicit exception); redirects not followed; safer retry policy.
- Stronger authz/action validation and SQLite-dev transactions for critical operations (not claimed as PostgreSQL production atomicity).
- Mock cloud multipart/storage contracts for testable transfer manifests; Colab notebook aligned. No real connections/training/deploy.

## 2026-11-09 (GPU Bridge Phase 5 reliability/runtime separation)
- Idempotency hardening: canonical payload hash, Idempotency-Key validation vs requestId, processing leases/recovery, fail path avoids permanent processing; durable replay/conflict preserved.
- Runtime/persistence separation documented and scaffolded: Node-only SQLite/FS isolated as dev; PostgreSQL draft/contracts and S3-compatible skeleton added (no real credentials/DB). Cloudflare Workers compatibility not claimed for current Node/SQLite stack.
- Added Phase 5 tests/docs. No deploy, no real PostgreSQL/Colab/cloud/training.

## AEE 0-12 base local (incremental)
- Added AEE package, Atomic Core, memory/evaluation/research/optimization/training-proposal/evolution/promotion/recovery base entities+APIs+admin UI; all local/dev, policy-gated, no real training/deploy/publish/promotion.

## Phase 6 corrective hardening (local, 2026-11-09)
- GPU Bridge: replaced FNV payload hash with portable SHA-256; strict deterministic canonicalization; hardened idempotency (Idempotency-Key required/==requestId for worker reports, owner fencing + lease_expires_at separated from record_expires_at, replay/conflict/lease recovery, no completed overwrite, safe abandon before mutation on authz failure) — SQLite dev/tests only, not distributed-validated.
- Recovered and expanded `SECURITY.md` (platform + GPU Bridge + AEE) with honest status matrix.
- PostgreSQL draft and persistence/object-storage contracts clarified; S3-compatible remains placeholder (no credentials/calls). Docs updated with non-validated limitations. Existing AEE/platform functionality preserved.

## Production completion docs (2026-11-09)
- Added `PRODUCTION_MASTER_PLAN`, `OWNER_ACTION_PLAN`, `PROJECT_PROGRESS`, `PRODUCTION_GATES`; fixed minor AEE route TS typing. Local validations green; no production claims, no deploys/external connections/GPU/training/payments.

## 2026-11-09 — Independent-audit corrective pass (local branch)
- Hardened inference credit lifecycle: transactional/idempotent transitions; chat no longer consumes credits on submit; submitted jobs remain reserved pending confirmed result.
- Hardened QvaPay/billing/webhooks: server-computed pricing, local expectedCredits source of truth, webhook amount/id/status guards, event dedupe, idempotent paid grant.
- Hardened auth/admin: safer proxy-gated IP handling, email+IP login throttling, optional email verification gate, session list/logout-all, admin credit adjustment idempotency.
- Added safe additive DB migration fields and `balance_after`; GPU Bridge idempotency reason mapping fix.
- Added API/DB tests; full workspace typecheck/test/web build passing locally. No deploys, GPU, or real payments.
