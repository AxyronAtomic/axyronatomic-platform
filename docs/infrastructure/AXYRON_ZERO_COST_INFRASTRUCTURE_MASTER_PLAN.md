# AXYRON ATOMIC — ZERO-COST INFRASTRUCTURE MASTER PLAN

**Repository:** `AxyronAtomic/axyronatomic-platform`  
**Working branch:** `master`  
**Status:** `PLANNING — NOT DEPLOYED`  
**Operating infrastructure budget target:** `USD 0/month`  
**Policy:** `ZERO-COST FIRST; FAIL CLOSED ON ANY POSSIBLE CHARGE`

## 1. Purpose and scope

This document defines the intended destination and execution boundary for every major AXYRON ATOMIC domain when the project no longer depends on its temporary VPS.

The scope is the complete ecosystem, not only the web application:

1. Product website, frontend and administrative interface.
2. API, authentication, sessions, authorization and account services.
3. Commercial SaaS capabilities: chat, history, plans, credits, invoices and payment integration.
4. AEE Core, the ten existing specialized engines and the separate 30-worker execution layer.
5. Model-native architecture, tokenizer, approved corpus pipeline, training code, evaluation and model artifacts.
6. GPU Bridge and GPU.ai preparation/integration.
7. RAG, memory, embeddings, knowledge and object storage.
8. Cybersecurity, guardrails, policy enforcement, secrets and audit.
9. CI/CD, testing, observability, backup, recovery and operations.
10. Documentation, governance, licensing and intellectual-property records.

This is a placement and migration plan. It does not claim that any external provider is connected, any account is configured, any deployment exists, or any production gate has passed.

## 2. Binding constraints

- Target recurring infrastructure spend: USD 0/month.
- No VPS as a permanent runtime dependency.
- No automatic paid upgrades, overages, paid instances, deposits, reservations or resource creation.
- If a free quota is unavailable, exhausted, paused or insufficient, the affected workload must queue, pause, or run in an approved local environment. It must not silently incur a charge.
- Prefer portable open standards and adapters; avoid provider-specific business logic.
- Do not create a second GitHub repository or a second Hugging Face model repository.
- Preserve the official GitHub repository and its existing modules.
- Official model: `AxyronAtomic-v1.0-APEX-AEE`, initialized from random weights with its own architecture and tokenizer; no third-party pretrained base or third-party weights.
- Hugging Face destination: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`; it must remain private. No weights or checkpoints may be published without separate explicit publication approval.
- GPU.ai is the sole GPU provider. There is no fixed cumulative GPU spending cap; GPU spending may use funds actually available. Verify live balance, prices and all additional charges before any provision. No GPU instance, deposit or paid execution without the applicable separate authorization.
- Training, evaluation and publication approvals remain independent.
- Corpus/tokenizer preparation must use the six approved sources recorded in the current source-authorization registry and their exact approved snapshots and scopes. Preserve all six approvals and their source-specific conditions. Evaluation-only partitions remain excluded from training, tokenizer construction and vocabulary selection.
- No external model/API inference provider is assumed or authorized as a substitute for the native model.
- Never place secrets, tokens, SSH keys, private data or payment credentials in Git, logs, CI artifacts or worker memory.

## 3. Destination architecture

The design uses the smallest number of services possible. It does not allocate one server or container to each worker or engine.

### 3.1 Public web and edge layer

| Component | Intended destination | Workload boundary | Zero-cost rule |
|---|---|---|---|
| DNS for `axyronatomic.com` | Cloudflare DNS (candidate) | DNS only | Use existing free capabilities; no paid add-ons |
| Static frontend | Cloudflare Pages (candidate) | Vite/React build and static assets | Stay within verified free quota |
| Static admin UI | Same frontend deployment, protected by backend authorization | UI only; no privileged trust in browser | No separate hosting project |
| Public edge/API gateway | Cloudflare Workers (candidate) | Lightweight routing, request validation, rate-limit adapter, auth/session verification where compatible | Free quota only; reject/queue when quota or service unavailable |
| TLS/CDN/basic edge protection | Cloudflare free capabilities (candidate) | Delivery and perimeter | No paid WAF, add-on or upgrade assumed |

Cloudflare is a candidate destination, not a blanket runtime for the whole application. A successful Worker bundle does not prove that Node-specific or stateful application routes can run in Workers.

### 3.2 Stateful application and AEE runtime

| Component | Intended destination | Notes |
|---|---|---|
| Stateful Node/Hono API | Portable Node container/process runtime, selected only if a genuinely free always-available option is verified; otherwise local/on-demand execution | The current API has Node-specific dependencies and must not be forced into an Edge runtime |
| AEE Core coordinator | Same shared application runtime initially | Durable task state and authorization remain central |
| Ten specialized engines | Existing `packages/aee` engine modules, loaded by the shared AEE runtime | Preserve engine identities/contracts; do not create ten services by default |
| Thirty worker roles | Logical workers scheduled on shared runtime capacity | Thirty roles are not thirty permanent processes or servers |
| Worker Manager/Registry/Scheduler | Shared AEE runtime with durable contracts and task state | Bounded concurrency; workers may remain queued or inactive |
| Long-running jobs | Local execution or a verified free/on-demand runner | No always-on paid compute |
| Security-sensitive jobs | Isolated least-privilege execution context | If no suitable free isolation is available, keep the job disabled rather than weakening isolation |

A free edge function is not a replacement for a persistent Node backend, durable scheduler or long-running worker. The final Node runtime provider remains **UNSELECTED** until its free allowance, sleep/idle behavior, execution limits, persistence, networking and terms are verified.

### 3.3 Database, files and knowledge

| Component | Candidate destination | Portability / cost control |
|---|---|---|
| Operational PostgreSQL | One managed PostgreSQL free tier, provider not yet selected | Select only after verifying current quota, pause policy, backup/export and connection limits |
| Development/test DB | Local SQLite and isolated PostgreSQL CI service | Never treat local SQLite as production validation |
| Object storage | Cloudflare R2 free allowance (candidate) or local encrypted archive | Enforce hard storage/operation caps; no automatic paid overage |
| AEE memory and task state | PostgreSQL through repository interfaces | Separate scratch, team and persistent governed memory |
| RAG/vector data | PostgreSQL/vector extension if supported within the selected free tier; otherwise local index | Avoid a separate paid vector database |
| Corpus snapshots/manifests | Versioned object storage plus independent local copy | Preserve provenance, license, hashes and split isolation |
| Model checkpoints | Local encrypted storage until an explicitly verified private persistent destination exists | Do not use ephemeral storage as the only copy |
| Backups | Encrypted local export plus a second free destination only after restore and quota verification | A backup is not valid until restore is tested |

Do not operate multiple overlapping database, cache, vector and object-storage vendors when one suitable service or a local component can satisfy the requirement.

### 3.4 Model-native development and training

| Component | Destination |
|---|---|
| Model architecture and training source | Existing GitHub repository, under native model code |
| Tokenizer implementation and configuration | Existing repository |
| Approved corpus preparation | Local/approved compute; only the authorized snapshots |
| Tokenizer build | Local execution; no cloud compute charge |
| Training preflight and runbook | GitHub |
| Actual GPU training | GPU.ai only, subject to separate authorization; no fixed cumulative GPU spending cap, limited by funds actually available |
| Private model artifacts | Existing private Hugging Face repository only, after verifying access, privacy and quota |
| Evaluation | Separate approval; local CPU checks may be used only where they are genuinely evaluation preparation and do not violate the approval boundary |

A 30B model cannot be trained or served as a full production model merely by using free web hosting. GPU execution is not included in the USD 0/month operating target and remains blocked until separately authorized. There is no fixed cumulative GPU spending cap; any future provisioning must verify the funds actually available and all charges, and this policy is not itself training authorization.

### 3.5 CI/CD, source control and operations

| Component | Destination | Rule |
|---|---|---|
| Source of truth | `AxyronAtomic/axyronatomic-platform`, branch `master` | No duplicate repository |
| CI | GitHub Actions free allowance, if available | Monitor included minutes/storage; disable or queue optional expensive jobs before any paid overage |
| Build artifacts | Short-lived CI artifacts only where needed | Never store large model weights in CI artifacts |
| Secrets | Provider secret stores or local environment | No repository secrets in source files or logs |
| Logs/metrics | Minimal structured logs and self-hosted/local diagnostics first | Avoid paid observability vendors; redact sensitive data |
| Backups/restore | Encrypted exports and documented restore drills | Verify integrity and recovery before cutover |
| Documentation | Existing repository `docs/` tree | Versioned alongside code |

## 4. Zero-cost execution model for AEE

The AEE retains ten engines and the 30-worker architecture. The infrastructure model is resource sharing, not architectural deletion.

- The ten engines remain capability providers and are not renamed or replaced.
- The thirty workers remain separately identified roles grouped into ten teams.
- The Core Engine and scheduler dispatch only tasks whose dependencies and authorization requirements are satisfied.
- Workers run on a shared bounded runtime; only the number of workers needed for current work is activated.
- Idle workers consume no cloud compute because they are definitions/roles, not permanently running instances.
- CPU, memory, concurrency, task duration, storage and external calls receive hard limits.
- Durable tasks use idempotency, leases/fencing and recoverable state.
- If free execution capacity is exhausted, tasks remain queued or blocked. No automatic scale-up to a paid plan.
- No worker may create cloud resources, start GPU work, change model weights, publish artifacts, alter DNS or perform destructive actions without the corresponding independent authorization.

## 5. Zero-cost policy and hard stops

The budget controller must treat any uncertain charge as a potential charge.

1. Disable automatic upgrades and paid overages wherever the provider exposes such controls.
2. Do not attach a payment method solely to unlock a free tier unless the owner separately approves it.
3. Set application-level quotas below provider limits where practical.
4. Reject new work before exceeding request, storage, bandwidth, build-minute or execution quotas.
5. Queue or pause work when the free allowance is exhausted.
6. Never automatically create a replacement account, project, instance, database or storage bucket.
7. Never automatically enable a paid feature.
8. GPU.ai remains disabled until its separate preflight and execution approvals are satisfied.
9. Track annual/domain and transaction fees separately. A domain renewal or payment processor fee means the whole business is not literally cost-free, even if monthly compute is USD 0.
10. Keep a provider-independent export and migration path for all durable data.

## 6. Services and capabilities that may break the USD 0 target

| Capability | Why it may cost money or be unavailable free | Required behavior |
|---|---|---|
| Always-on Node backend | Free hosts often sleep, cap hours or require paid plans for persistent service | Keep local/on-demand until a suitable free host is verified |
| Persistent 30-worker execution | Continuous concurrency consumes compute and memory | Shared, demand-driven execution; queue when unavailable |
| Managed PostgreSQL | Free tiers may pause, cap storage/connections or lack required backup guarantees | Verify quota and restore path; otherwise local development only |
| Object storage | Requests, retrieval, egress and storage beyond allowance may cost money | Hard caps; local encrypted fallback |
| Queue service | Free request limits and retention limits | Bound volume and retention; local queue fallback |
| Email delivery | Reliable transactional email may require a paid provider or domain authentication | Do not promise password reset/notifications until a free compliant route is verified |
| Payment processing | Transaction fees apply even without a monthly subscription | Fees are variable business costs; no live payments until approved |
| Domain renewal | Usually annual, not a free recurring service | Track separately; do not claim the domain is free |
| Backups and disaster recovery | Independent copies and frequent restore points consume storage | Keep encrypted local copies and verify any free secondary copy |
| Logs, metrics and alerts | High-volume retention/export can exceed free quotas | Minimal retention, sampling and local diagnostics |
| 30B training/inference | Requires substantial compute and memory; not a free-tier workload | GPU.ai only under separate approval and budget |
| Hugging Face private artifacts | Private storage and bandwidth have plan limits | Verify actual quota; retain large checkpoints locally until approved storage exists |
| CI for native model tests | CPU-heavy jobs may exhaust free runner minutes | Prioritize required checks; schedule optional jobs and hard-stop before paid usage |

**Important:** USD 0/month is a target for recurring infrastructure charges, not a guarantee of free 24/7 production, unlimited capacity, zero transaction fees or zero annual domain costs.

## 7. Migration sequence and gates

### Stage A — Inventory and provider qualification (current stage)
- [ ] Inventory all deployable packages, runtimes, databases, filesystem use, scheduled tasks and external integrations.
- [ ] Map each component to the tables in this document.
- [ ] Identify Node-only modules and isolate Edge-compatible modules.
- [ ] Verify current official free-tier quotas, terms, sleep behavior, data export and deletion/retention policies.
- [ ] Record evidence date, quota, hard-stop mechanism and fallback for each selected provider.
- [ ] Identify domain renewal and payment transaction costs separately.

### Stage B — Portable deployment packaging
- [ ] Define reproducible build outputs for web, edge gateway and Node API.
- [ ] Define runtime adapters and environment-variable contracts.
- [ ] Ensure no VPS IP, path, port, filesystem or Docker network is a permanent dependency.
- [ ] Define local development and CI environments.
- [ ] Add quota-aware deployment checks; no automatic paid resource provisioning.

### Stage C — Data and security readiness
- [ ] Select at most one managed PostgreSQL free tier after qualification.
- [ ] Verify schema migration and data export/import using synthetic data.
- [ ] Select object storage only if the free tier is sufficient and portable.
- [ ] Implement least-privilege secret handling and rotation.
- [ ] Verify backup integrity and perform a restore drill.
- [ ] Complete threat model, rate limiting, audit and observability controls.

### Stage D — Staging and migration rehearsal
- [ ] Deploy only to a non-production staging environment after explicit provider/account authorization.
- [ ] Validate authentication, API, frontend, database, queues, storage and AEE contracts.
- [ ] Validate free-tier quotas and hard-stop behavior under load.
- [ ] Test provider outage, quota exhaustion, cold start, pause/resume and rollback.
- [ ] Verify that no charge can be triggered by scale-up or CI.

### Stage E — Cutover and VPS retirement
- [ ] Obtain separate explicit authorization for data migration, DNS/domain changes and cutover.
- [ ] Freeze writes and take verified backups.
- [ ] Migrate and reconcile data, hashes and permissions.
- [ ] Run acceptance checks and rollback rehearsal.
- [ ] Cut over only after all required production gates pass.
- [ ] Retire the VPS only after owner approval and a verified recovery path.

**No stage implies permission to deploy, alter DNS, migrate production data, modify VPS services, start GPU work, publish artifacts or incur a charge.**

## 8. Current VPS working environment — preserve during preparation

The VPS remains the **active working environment** while the migration target is being prepared. The AI development agent is currently operating on the VPS against the existing repository checkout and the official `master` branch. This is a current operational dependency and must be treated explicitly in every inventory and migration decision.

- Keep the existing VPS, its repository checkout, virtual environment, local data, running services and operational access intact during planning and preparation.
- Continue treating `AxyronAtomic/axyronatomic-platform` on `master` as the source tree being worked on. Do not create a replacement repository or silently switch to `main`.
- The zero-cost target describes the **future destination**, not an instruction to stop the current AI agent, shut down the VPS, remove the checkout, or migrate immediately.
- Inventory what the VPS currently provides: AI agent execution, repository/worktree, Python and Node environments, background jobs, local databases/files, service processes, secrets/configuration references, ports, DNS/TLS dependencies and backup locations.
- Distinguish the VPS's temporary development/control-plane role from workloads intended for the eventual public production runtime. Some heavy or privileged development tasks may remain local/on-demand even after public services move.
- Any code changes made by the agent must be committed to the existing `master` branch, with the working tree and tests checked before/after changes. Do not overwrite uncommitted VPS work.
- Do not modify VPS services, firewall, Nginx, Cloudflare Tunnel, DNS, certificates, production data or SSH access as part of this planning stage.
- Before migration, prove that another environment can run the agent/workflow, access the same repository and required secrets safely, restore required data, and pass acceptance checks. Only then propose a staged cutover.
- VPS shutdown/retirement requires separate explicit approval after verified backups, restore rehearsal, rollback and successful cutover.

**Operational rule:** the current VPS is preserved as the active workspace until a replacement is proven. Zero-cost preparation must not interrupt ongoing AXYRON ATOMIC development.

## 9. Repository inventory — verified on `master`

This is a source-tree inventory, not a live VPS inspection. Paths below were enumerated from GitHub at the current `master` ref; runtime state, installed dependencies, untracked files, local databases, secrets and actual VPS processes still require read-only inspection on the active VPS.

### 9.1 Deployable applications and shared packages

| Area | Verified repository paths | Observed runtime / role | Placement decision |
|---|---|---|---|
| Web frontend | `apps/web`, `apps/web/wrangler.toml` | React 18 + Vite 6; static build output `dist` | Static hosting/Pages candidate; confirm routes, asset paths, API origin and build before selection |
| API | `apps/api`, `src/node-server.ts`, `src/worker.ts`, `src/edge-app.ts`, `wrangler.toml` | Hono API with Node server and separate Worker entry; Node server uses `@hono/node-server` | Keep Node API separate from edge adapter; do not assume the full API can run in Workers |
| AEE | `packages/aee` | Core, cycle, governance, authorization, memory, policies, evidence, integration, engines and workers | Shared bounded runtime; preserve 10 engines and 30 worker roles |
| AEE contracts | `packages/aee-contracts` | Repository, worker, governance, unit-of-work and transaction contracts | Portable shared package; no separate host |
| Atomic layers | `packages/atomic-layers` | Prompt, RAG, tools, access, guardrails, cache, router, observability and redaction | Load in API/AEE process; isolate only if a measured security boundary requires it |
| Database | `packages/db` | SQLite via better-sqlite3 and PostgreSQL via pg/Drizzle; SQL migrations and runtime selection | One PostgreSQL production candidate only after quota/restore validation; SQLite stays local/dev |
| Payments | `packages/payments`, API billing/webhook routes | Payment adapter package and QvaPay integration documentation | Keep payment execution disabled until fee, webhook, secrets and legal/operational checks are approved |
| Shared | `packages/shared` | Shared auth/validation/runtime dependencies | Reuse in app packages |
| GPU bridge | `packages/gpu-bridge` | Hardware, transport, checkpoints, persistence, recovery and transfer abstractions | Local planning/control layer; GPU.ai only for actual GPU execution |
| GPU orchestrator | `packages/gpu-orchestrator` | Provider orchestration abstraction; current adapter tree includes dry-run adapter | Keep dry-run/default-deny; reconcile provider identifiers against GPU.ai-only policy |
| Native model metadata | `packages/model-native` | Python implementation is under `training/native` | Source remains in existing repository; do not move model code to a web host |

### 9.2 Training, corpus and artifacts

| Area | Verified repository paths | Observed role | Placement decision |
|---|---|---|---|
| Native training engine | `training/native/atomic_native` | Python/PyTorch native model, tokenizer, dataset, checkpoint, preflight and training pipeline | Development/preparation on current VPS or approved local compute; GPU.ai only after separate execution approval |
| Training container | `training/native/Dockerfile`, requirements files | GPU-oriented build definition exists | Reproducible build and image verification remain pending; do not build/push to a paid registry |
| Model configuration | `configs/training_axyron_30b_target_v1.json` | 30B design target, ByteBPE 32,768, random initialization; explicitly unvalidated and unauthorized | Keep as planning config; not evidence that the model is trained or hardware-fit |
| Corpus pipeline | `training/native/acquisition`, `data/domain`, `tests/model-native` | Acquisition, registry, snapshot, manifest, corpus and tokenizer controls | Approved source/snapshot restrictions remain in force; corpus and tokenizer work stay on authorized local execution |
| Model tests | `tests/model-native` | Broad native pipeline, security, checkpoint, tokenizer and gate tests | Run on active VPS only with safe, non-destructive commands; no training/evaluation gate bypass |
| Model artifacts | Existing private HF repo in project policy | Weights/checkpoints destination | Private repo only, after separate publication approval and quota/privacy verification |

### 9.3 Infrastructure and operations code

| Area | Verified repository paths | Observation | Migration implication |
|---|---|---|---|
| Cloudflare | `infra/cloudflare`, API and web Wrangler configs | Worker/Pages configuration exists | Candidate edge/static destination; no evidence of production deployment |
| VPS web/proxy | `infra/nginx` | Hardened Nginx configs exist | VPS-specific deployment assets must be replaced by portable edge/static config only after parity is proven |
| Redis | `infra/redis` | Hardened Redis compose/config examples exist | Determine whether Redis is actually required at runtime; do not provision a separate managed Redis by default |
| Host security | `infra/fail2ban`, `infra/sshd`, `infra/systemd`, `infra/logrotate` | Host-level operational configuration exists | These are VPS-host controls, not portable application services; replace responsibilities individually before retirement |
| Operations scripts | `scripts/ops` | Healthcheck, evidence collection, PostgreSQL backup/restore verification, production preflight and timer installation scripts | Inspect side effects before running; backup/restore scripts must target synthetic isolated data during preparation |
| Local database | `docker-compose.dev.yml` | PostgreSQL 16 dev-only container bound to loopback port 54329 with named volume | Retain for local/CI development; not a production deployment manifest |
| CI/security | `.github/workflows/ci.yml`, `security.yml`, tokenizer benchmark workflow | GitHub Actions workflows exist | Verify actual runner minutes, triggers, artifact retention and hard-stop behavior before relying on free quota |

### 9.4 Confirmed runtime and portability facts

- Root workspace is npm workspaces over `apps/*` and `packages/*`; root engine requirement is Node.js `>=20`.
- API scripts use `tsx`, TypeScript and Node test runner; the API exposes both a Node server entry and a Worker entry.
- Web build is Vite; Wrangler Pages config points to `dist`.
- Database dependencies include both `better-sqlite3` and `pg`; the repository documents PostgreSQL integration as partial and restore/HTTP E2E evidence as pending.
- The example local Postgres service persists in a named Docker volume; migration must account for actual volumes and data on the VPS, not only Git files.
- The training engine is a separate Python/PyTorch workload; it is not suitable for Cloudflare Workers/Pages execution.
- The current 30B target config records `validated: false`, `measured: false`, and training execution blocked. The 125K context target is not validated on trained weights or hardware.

### 9.5 Native GPU provider alignment

The native-model GPU Bridge has been aligned to the current provider decision:

- The native-training provider type and adapter expose GPU.ai plus a local-only development/test adapter.
- The provider contract and its tests were updated together.
- Generic commercial-inference and unrelated platform adapters remain separate; they must not become native-training fallbacks.
- Historical infrastructure/provider audits remain preserved as evidence and are not current execution instructions.
- No external GPU.ai worker session, paid instance or real training execution is claimed.

### 9.6 VPS-only information still required

The GitHub inventory cannot establish the live state of the VPS. A read-only collection from the active agent environment is still required for:

- Current Git branch, HEAD, upstream, dirty/untracked files and local commits not yet pushed.
- Actual Node/Python versions, virtualenv paths, installed package lock state and build/test commands.
- Running services, systemd units/timers, containers, Docker volumes, cron jobs and background tokenizer/corpus tasks.
- Nginx sites, Cloudflare Tunnel process/config reference, bound ports and reverse-proxy dependencies.
- Actual database engine, file paths, schema versions, data sizes and backup locations (never print credentials).
- Corpus/checkpoint locations, sizes, hashes, symlinks and whether any artifacts are outside Git.
- Environment variable **names only**, secret-manager locations and which services consume them; never reveal values.
- Domain/DNS/TLS dependencies and current external callback URLs.
- Disk/RAM/CPU usage and which jobs are safe to pause or move.

This inspection must be read-only and must not restart, stop, delete, migrate or modify services/data.

A read-only collector has been added at `scripts/ops/collect-zero-cost-migration-inventory.sh`. Run it from the existing VPS checkout with:

```bash
bash scripts/ops/collect-zero-cost-migration-inventory.sh
```

It reports branch/HEAD/dirty state, runtime versions, environment-variable **names only**, service/timer names, listening TCP ports, container/volume names and directory sizes. It deliberately avoids printing secret values, process arguments, database contents or configuration file contents. Review its output before sharing; it is an inventory aid, not a migration command.

## 10. Current verified repository findings

The current `master` branch already contains:
- A React/Vite frontend workspace and a Hono/Node API workspace.
- A separate Cloudflare Worker/edge gateway path and a Wrangler dry-run CI step.
- PostgreSQL persistence work and database adapters, but the cloud portability audit still records integration and restore work as incomplete.
- Existing AEE engine package and a separate architectural plan for 30 worker roles across ten teams.
- Native model training code and a GPU.ai-only provider policy.
- A private Hugging Face destination recorded as the canonical artifact repository.
- A cloud portability audit that explicitly says no deployment, DNS, VPS, production-data or provider-account changes were performed.

These findings are not a complete repository inventory and do not certify current deployment readiness. The next task is to reconcile the current source tree and phase branches before choosing concrete provider bindings.

## 9. Branch and documentation integrity warning

At the time this plan was prepared, GitHub comparison showed `main` is divergent from `master` and is 248 commits behind it, while containing one commit not in `master`. The repository README on `master` identifies `master` as the official working branch. Therefore this plan is being placed on `master`; do not merge, reset, force-push or switch the source of truth to `main` without an explicit reconciliation decision.

Some historical documents on other branches or earlier revisions mention obsolete GPU providers and older model targets. The current binding decisions in the repository README, GPU provider policy and current owner instructions take precedence. Reconcile stale documentation deliberately; do not copy obsolete provider names, budgets or model sizes into new infrastructure configuration.

## 10. Acceptance criteria for the zero-cost architecture

The architecture is considered **prepared**, not deployed, only when:
- Every deployable component has a documented destination and runtime boundary.
- Every provider is marked verified or explicitly unselected.
- Every free quota and billing trigger has evidence and a hard-stop strategy.
- The application can run locally without cloud services for development.
- The frontend, edge gateway, stateful API and AEE have reproducible builds.
- No required workload silently falls back to a paid service.
- Data export, backup and restore procedures are documented and tested.
- Model, training and publication gates remain independent and enforced.
- No VPS-specific dependency is required by the target architecture.

Production readiness requires separate service-real validation and owner approval. A zero-cost plan is not itself evidence of production readiness.

## 11. Live VPS audit snapshot (read-only, 2026-11-16)

**Estado:** `AUDITADO (parcial, solo lectura)` — no sustituye a inventario completo con tamaños/hashes de datos ni evidencia de restore.

### 11.1 Entorno verificado
- OS: Ubuntu 24.04.5 LTS (noble), kernel `6.8.0-147-generic`, x86_64.
- Recursos: 4 vCPU, 15 GiB RAM (4.5 GiB usados, ~11 GiB disponibles), disco `/` 193G total / 50G usado / 144G libre.
- Herramientas: Node `v22.23.4`, npm `10.9.9`, Python `3.12.3`, Docker `29.9.2`, Git `2.43.0`.
- Workspace npm con `apps/*` y `packages/*`; Node engine `>=20`.

### 11.2 Git y sincronización (Fase A — Protección)
- Rama local: `master` en `38ce55c` (`[origin/master]`, sin commits locales pendientes según tracking al momento de la inspección).
- `origin/master` HEAD remoto observado: `38ce55c` (local y remoto alineados en HEAD; verificar nuevamente antes de cualquier commit/push).
- `main` diverge de `master` (histórico): no usar como fuente de verdad sin reconciliación explícita.
- **Cambios activos detectados (NO tocar/commitear sin coordinación):**
  - Modificados: `apps/api/src/aee-orchestration.test.ts`, `apps/api/src/app.ts`, `apps/api/src/lib/production-config.test.ts`, `apps/api/src/lib/production-config.ts`, `apps/api/src/middleware/request-log.test.ts`, `apps/api/src/middleware/request-log.ts`, `apps/api/src/node-server.ts`, `apps/api/src/openapi.ts`, `apps/api/src/routes/aee-orchestration.ts`, `apps/api/src/routes/system.ts`, `apps/api/src/system.test.ts`, `docs/architecture/ADR-008-api-request-correlation-and-error-boundary.md`, `infra/nginx/axyron-security-headers.conf`, `infra/nginx/axyronatomic.com.hardened.conf`, `packages/aee/src/index.ts`, `packages/aee/src/orchestration/execution-engine.ts`, `packages/aee/src/orchestration/orchestrator.ts`, `packages/aee/src/orchestration/worker-handlers.ts`, `packages/aee/src/workers/collaboration.ts`.
  - Sin seguimiento (posible trabajo en curso): `apps/api/src/lib/metrics.test.ts`, `apps/api/src/lib/metrics.ts`, `apps/api/src/middleware/body-limit.test.ts`, `apps/api/src/middleware/body-limit.ts`, `packages/aee/src/orchestration/multiprocess.test.ts`, `packages/aee/src/orchestration/process-runner.test-helper.ts`, `packages/aee/src/orchestration/worker-integration.test.ts`, `packages/db/src/aee/postgres-orchestration.integration.test.ts`.
- Sin locks Git (`.git/index.lock` ausente). `git fetch --dry-run` no mostró refs entrantes en el momento auditado, pero **pueden aparecer cambios remotos**: ejecutar verificación segura antes de cada push.
- `.env` existe en raíz (no versionado, ignorado por git). `.env.example` e `infra/neon/.env.neon.example` presentes. Nombres de variables de entorno del sistema listados sin valores.

### 11.3 Servicios y dependencias runtime observadas (VPS temporal)
- systemd activos relevantes: `axyron-atomic-api.service`, `nginx.service`, `cloudflared.service`, `postgresql@16-main.service`, `docker.service`, `axyron-sandbox-docker.service`, `ssh.service`, `fail2ban.service`, `ollama.service`, `code-server@root.service`, `php8.5-fpm.service`, `bitcart-agent.service`, etc. (inventario completo de nombres vía `systemctl`).
- Unidades instaladas Axyron: `axyron-atomic-api.service`, `axyron-atomic-healthcheck.service/.timer`, `axyron-atomic-pg-backup.service/.timer`, `axyron-sandbox-docker.service`.
- Contenedores Docker en ejecución al auditar: ninguno (`docker ps` vacío). Docker daemon activo.
- Cron: `no crontab for root`; jobs en `/etc/cron.d`/daily/weekly presentes (certbot, logrotate, sysstat, docker prune, monarx, php, etc.).
- Red/edge: Nginx + Cloudflare Tunnel (`cloudflared.service`) + configs en `infra/nginx/` y `infra/cloudflare/`.
- Datos: PostgreSQL 16 cluster local activo; directorio `data/domain/backup_approved_20261115-175411` existe; `evidence/phase7/backup-restore.log` existe; volúmenes/rutas de datos requieren inventario de tamaños/hashes y clasificación (pendiente, solo lectura segura).

### 11.4 Riesgos y dependencias actuales del VPS (pendiente migrar)
- API Node/Hono ejecutándose como servicio systemd (acoplamiento a host/paths/entorno).
- PostgreSQL local 16 con datos operativos no inventariados en detalle.
- Nginx + Cloudflare Tunnel como entrada pública/edge actual.
- Servicios colaterales no-Axyron en mismo host (ollama, code-server, php-fpm, bitcart, etc.) aumentan superficie y riesgo operativo; no retirar sin plan.
- Archivos/config/secrets locales (`.env`, posibles volúmenes Docker, backups) fuera de Git o sensibles.
- Cambios en curso por otra IA: riesgo alto de colisión si se automatiza commit/push.

## 12. Procedimiento seguro de sincronización Git (preparado, no ejecutado automáticamente)

**Reglas:** no interrumpir otra IA, no modificar archivos modificados/untracked activos, no reset/restore/clean/checkout/force-push, no commit de trabajo incompleto, no cambiar rama.

1. **Pre-check (solo lectura):** `git status --porcelain=v1 -uall`, `git branch -vv`, `git fetch --dry-run origin`, revisar locks `.git/index.lock`, y si es posible procesos recientes (`ps`) para detectar actividad.
2. **Identificar tandas seguras:** solo incluir archivos cuyo trabajo esté terminado y no esté siendo editado; confirmar con el responsable/proceso cuando haya duda. Excluir `.env`, secretos, artefactos grandes y datos locales.
3. **Detección de secretos/sensibles:** escanear diff/staged por patrones (keys, tokens, private keys, credenciales) y nombres prohibidos; abortar si hay hallazgos.
4. **Validación antes de commit:** ejecutar pruebas/lint/typecheck relevantes a la tanda (cuando sea seguro y no destructivo); registrar resultados.
5. **Commits coherentes:** agrupar por cambio lógico, mensajes claros, sin mezclar trabajo ajeno/incompleto.
6. **Publicación segura:** `git fetch origin` (cuando no interfiera), revisar divergencia `origin/master`, preferir `git pull --ff-only` solo si working tree limpio y autorizado; resolver conflictos manualmente sin perder cambios; push normal (nunca force) solo con autorización/contexto seguro.
7. **Evidencia:** guardar salida de status/diffstat/log, hashes de commit, fecha y resultados de validación en `evidence/` o nota operativa (sin secretos).
8. **Coordinación/bloqueo:** usar lock externo opcional (ej. `flock` sobre archivo fuera de Git como `/tmp/axyron-git-sync.lock`) para serializar operaciones de sync propias; nunca bloquear trabajo normal de edición de otras IAs.

**Herramientas añadidas:** `scripts/ops/git-safe-sync-check.sh` (solo lectura, genera reporte de estado/divergencia/riesgos) y `scripts/ops/collect-zero-cost-migration-inventory.sh` (solo lectura, inventario VPS sin secretos).

## 13. Avance por fases (actualizado 2026-11-16)

| Fase | Estado | Evidencia / notas |
|---|---|---|
| A — Protección | **EN CURSO (parcial)** | Git status/branch/remote/locks/procesos inspeccionados; 19 modificados + 8 untracked activos detectados y preservados; procedimiento de sync documentado y check script añadido. |
| B — Auditoría | **EN CURSO (parcial)** | OS/CPU/RAM/disco, runtimes, servicios, env names, archivos `.env*` por nombre, systemd/cron/nginx/cloudflare/postgres/docker inventariados a alto nivel. Falta: puertos detallados, tamaños/hashes de datos, esquema/volúmenes DB, dependencias por componente y clasificación completa. |
| C — Portabilidad | **DOCUMENTADO (inicial)** | Acoplamientos VPS (systemd/nginx/cloudflared/PG local) identificados. El contrato activo del GPU Bridge nativo ya está alineado con GPU.ai y el adaptador local de pruebas; los adaptadores de otros dominios permanecen separados. |
| D — Arquitectura permanente $0 | **DOCUMENTADO (plan existente + revisión)** | Plan maestro existente; candidatos edge/static/DB/object storage descritos. Ningún proveedor verificado/seleccionado para runtime stateful; sin despliegues ni cuentas. |
| E — Migración preparada | **DOCUMENTADO (inicial)** | Scripts/units de backup/restore PG y collector existen; falta inventario de datos, pruebas de restore verificadas en entorno aislado, runbooks y criterios de aceptación completos. |
| F — Validación | **PENDIENTE** | No se ejecutaron pruebas de migración/restore/deploy; pruebas de código no ejecutadas para no interferir con trabajo activo. |

**Coste mensual estimado objetivo:** USD 0 (infra recurrente objetivo). **Coste actual VPS:** no determinado en este entorno (fuera de alcance de lectura técnica; tratar como dependencia temporal existente). **Despliegues realizados:** ninguno. **Commits generados por esta sesión:** pendientes de una tanda segura y separada.

**Bloqueos para propietario/equipo:** coordinar ventana segura para commits de cambios activos; autorizar/ejecutar reconciliación de provider drift; seleccionar y verificar proveedores gratuitos stateful/DB/storage con evidencia de cuotas y hard-stops; aprobar cualquier migración/cutover/retirada de VPS; mantener aprobaciones separadas para GPU.ai, entrenamiento, evaluación y publicación HF.


### Actualización 2026-11-16 (sesión continuación)
- **Git:** commit `47007f4` publicado en `origin/master` con lote no-modelo (54 archivos: API/AEE/DB/ops/nginx/docs + tooling sync). **WIP nativo preservado sin tocar:** `tests/model-native/test_tensor_parallel_runtime.py`, `training/native/atomic_native/distributed_train.py`, `training/native/atomic_native/torch_model.py`.
- **Auditoría ampliada:** ejecutado `scripts/ops/collect-zero-cost-migration-inventory.sh` (solo lectura). Hallazgos clave: `data/domain` ~1.3G, `data/dev.sqlite` 940K, `/var/backups/axyronatomic` 196K; puertos/procesos incluyen 5432 (postgres), 8787/5173 (node), 80/443 (nginx), 20241 (cloudflared), 11434 (ollama), 2376 (dockerd sandbox), servicios colaterales activos; `.env` con claves de pago/GPU-flag (nombres). Detalle en `docs/infrastructure/VPS_AUDIT_2026-11-16.md`.
- **Pendiente inmediato:** inventario DB/volúmenes/checksums y clasificación completa, limpieza coordinada de provider drift, verificación real de proveedores $0 y pruebas de backup/restore aisladas. Sin despliegues, sin costes, sin retiro de VPS.

### Actualización 2026-11-16 (continuación B/C)
- **B (inventario):** PostgreSQL 16 local activo, DBs `postgres` (7.5 MB), `axyron_test` (46 MB, esquema app/AEE completo observado), templates. `data/domain` desglosado (snapshots 320M, staging 607M, approved 145M, approved_expanded_with_mitre 145M, etc.). Runtime dirs `/etc/axyron-atomic` y `/var/lib/axyron-atomic` presentes; `api.env` host existe (no leído). `axyron-atomic-api.service` acoplado a paths `/home/korzadi/...`, `node --import tsx`, y env file host.
- **C (portabilidad):** creado `docs/infrastructure/VPS_PORTABILITY_AND_COUPLING.md` con acoplamientos systemd/nginx/cloudflared/PG/paths, clasificación de datos/config/secretos, referencias localhost/host, drift de providers (OnlineGPU/Modal/RunPod en env examples, adapters, API/tests/docs) y acciones seguras priorizadas. Sin cambios de código ejecutados.
- **Estado:** A completado para lote no-modelo publicado; B/C en progreso documentado; D/E/F pendientes de evidencia adicional y autorización para acciones de migración/cutover.

## 14. Matriz preliminar de candidatos $0 (evidencia web 2026-11-16, no verificado en cuenta)

> **Advertencia:** límites/cuotas pueden cambiar y dependen de plan, región, cuenta y términos vigentes. Ningún proveedor queda seleccionado ni desplegado. Tratar cualquier ambigüedad de facturación como riesgo de coste (fail closed).

| Capa | Candidato | Límites/cuotas observados (fuente oficial/terceros, 2026) | Riesgo de coste / hard-stop | Fallback $0 |
|---|---|---|---|---|
| Frontend estático | Cloudflare Pages (Free) | 500 builds/mes, 1 concurrente, 20 min timeout; 20k archivos/sitio (25 MiB c/u); 100 custom domains/proyecto; requests estáticos ilimitados/sin cargo bandwidth según docs; Pages Functions comparten cuota Workers Free | Exceder builds/Funciones/Workers; uso indebido; términos/abuso; Functions pueden generar 1027/1102 al agotar cuota | Build local + deploy manual/Direct Upload controlado; servir estático desde edge alternativo verificado o local/on-demand |
| Edge/API gateway ligero | Cloudflare Workers (Free) | 100k requests/día (reset 00:00 UTC), 10 ms CPU/request, 128 MB memoria, 50 subrequests, 100 Workers, bundle/startup limits; exceso HTTP → Error 1027 | Cuota diaria estricta, CPU 10ms insuficiente para API Node/stateful, no apto para jobs largos/30 workers permanentes | Mantener API stateful en runtime Node portable verificado o ejecución local/on-demand; encolar/rechazar al alcanzar cuota |
| API stateful Node/Hono + AEE runtime | **NO SELECCIONADO** (candidato a verificar) / local-on-demand | Requiere Node persistente o proceso controlado; free hosts suelen dormir/limitar horas/CPU/memoria/egress | Riesgo alto de coste o indisponibilidad si se fuerza a PaaS con límites; VPS actual es temporal | Desarrollo/operación controlada local o en entorno gratuito verificado explícitamente; cola de trabajos |
| PostgreSQL operativa | Candidato: Neon/Supabase (pendiente verificación oficial en cuenta) | Búsqueda web automatizada no concluyente en este intento; verificar límites actuales (storage, compute-hours, conexiones, pausa/suspend, PITR, backups, egress) antes de cualquier uso | Pausas automáticas, límites de conexión/storage, posibles requisitos de tarjeta/upgrade, pérdida de datos si no hay backup/restore probado | SQLite/local PostgreSQL dev, exports SQL cifrados, restauración documentada; elegir 1 solo proveedor gestionado tras evidencia |
| Object storage (artefactos/corpus no-Git) | Candidato: Cloudflare R2 free allowance (pendiente) / local cifrado | R2 requiere verificación de cuota, clase A/B ops, egress y condiciones de cuenta | Requests/almacenamiento/egress fuera de free tier; dependencia de cuenta | Archivo local cifrado + copia secundaria gratuita solo tras prueba de restore/cuota |
| CI/CD | GitHub Actions (pendiente verificación) | Búsqueda web no concluyente en este intento; verificar minutos, storage, runners, concurrencia y política para repos públicos/privados | Consumo de minutos/storage, artefactos grandes, jobs de modelo costosos | Ejecutar checks mínimos localmente; jobs opcionales bajo demanda; retención mínima |
| Modelo 30B / GPU / inferencia pesada | GPU.ai (único autorizado para entrenamiento nativo) + local CPU limitado | **No incluido en $0/mes**; sin límite acumulado fijo, limitado por fondos realmente disponibles y autorizaciones separadas; sin ejecución/training/eval/publicación ahora | Cualquier ejecución GPU puede generar coste; 30B no viable en hosting web gratuito | Preflight local, código/config versionados, checkpoints locales cifrados, cola bloqueada hasta aprobación |

**Decisión provisional:** frontend estático y edge ligero candidatos viables con límites estrictos; backend stateful + AEE 30 workers + DB productiva + almacenamiento de corpus/modelo **no tienen destino $0 verificado** aún → operar en modo preparado/local/on-demand y fail-closed.

## 15. Plan de migración y criterios de aceptación (E/F — preparado)

### 15.1 Inventario y clasificación (en progreso)
- Código versionado: `apps/`, `packages/`, `scripts/`, `infra/` (defs), `docs/`, `training/native/`.
- Datos persistentes: PostgreSQL cluster (`axyron_test` 46MB esquema completo; validar DB operativa real), `data/domain` 1.3G, `data/dev.sqlite` (dev), backups `/var/backups/axyronatomic` (196K), posibles datos en `/var/lib/axyron-atomic`.
- Config/infra host: systemd units Axyron, nginx/cloudflared, `/etc/axyron-atomic/api.env`, `docker-compose.dev.yml` (dev).
- Secretos: `.env` (claves pago/GPU-flag por nombre), host env files, tokens de servicios — **nunca en Git/logs**.
- WIP activo: 3 archivos modelo nativo (no tocar).

### 15.2 Backups y exportación (diseño, no ejecutado)
1. Enumerar tablas/esquemas/tamaños PG y dependencias; exportar con `pg_dump` por DB en formato verificable (custom/plain) a ruta cifrada fuera de webroot; registrar checksums SHA-256 y metadatos (fecha, versión PG, migraciones).
2. Inventariar `data/domain` con manifiestos/hashes por subdirectorio crítico (snapshots/approved/corpus) y tamaños; preservar provenance/licencias.
3. Copiar configs versionables no sensibles y documentar plantillas de secretos (solo nombres/placeholders).
4. Verificar integridad de backups (`pg_restore --list`/restore de prueba en DB aislada, checksums). **No ejecutar restore sobre DB productiva.**
5. Mantener copia primaria local + secundaria solo en destino gratuito verificado con restore probado.

### 15.3 Restauración y pruebas de integridad (pendiente ejecución autorizada)
- Crear entorno aislado (DB/contenedor/local) → restaurar dump → validar esquema, conteos, constraints, migraciones y smoke tests read-only de app.
- Validar integridad de archivos de datos (hashes) y acceso mínimo necesario.
- Registrar evidencia en `evidence/` o `docs/ops-evidence/` sin secretos.

### 15.4 Rollback y cutover (requiere autorización expresa)
- Pre-cutover: freeze de escrituras, backup final verificado, ventana, responsables, checklist DNS/TLS/secretos/DB/storage.
- Cutover: desplegar destino verificado, migrar datos, pruebas de aceptación, monitoreo corto; mantener VPS intacto hasta validación.
- Rollback: restaurar DNS/config al VPS, re-habilitar servicios previos, usar backup final; no eliminar VPS/datos hasta aceptación y aprobación del propietario.
- **Prohibido sin autorización:** cambios DNS, migración productiva, alta/baja de servicios, creación de cuentas/recursos con coste, retiro de VPS.

### 15.5 Criterios de aceptación para declarar "preparado para migración"
- [ ] Código sincronizado en `origin/master` sin cambios locales no identificados.
- [ ] Inventario completo de datos/config/secretos (nombres), tamaños y dependencias.
- [ ] Backups cifrados + checksums + restore verificado en entorno aislado.
- [ ] Destino por componente documentado con cuota/hard-stop/fallback y evidencia verificable.
- [ ] Pruebas de funcionamiento (build, typecheck/tests aplicables, smoke API/web/AEE en entorno objetivo o equivalente) con resultados reales.
- [ ] Seguridad/permisos/secrets/guardrails revisados; sin secretos en Git/CI/logs.
- [ ] Runbook de rollback probado en simulación.
- [ ] Aprobación explícita del propietario para cutover/retiro.

## 16. Bloqueos que requieren intervención del propietario
- Autorizar y coordinar commit/push de WIP de modelo nativo cuando esté listo (3 archivos actualmente preservados).
- Proveer/validar acceso seguro a secretos y destinos de backup sin exponer valores.
- Aprobar selección/verificación de proveedores gratuitos (cuentas, términos, cuotas, hard-stops) y cualquier cambio DNS/cutover/retiro.
- Autorizar pruebas de restore en entorno aislado y, si aplica, acceso a dumps/config fuera del repo.
- Decidir tratamiento de servicios colaterales del host compartido antes del retiro.
- Mantener separadas y explícitas: autorización GPU.ai/ejecución, entrenamiento, evaluación y publicación HF (actualmente **no autorizadas**).

---
## 17. Actualización Fase Crítica Backup/Integridad/Restauración (2026-11-16)

**Estado fase:** `PARCIALMENTE COMPLETADA (evidencia local)` — prioridad mantenida sobre migración/cutover. Sin retiro de VPS, sin costes, sin cambios destructivos.

### 17.1 Implementado y verificado
- **Inventario/clasificación:** `docs/infrastructure/DATA_INVENTORY_AND_CLASSIFICATION.md` (código, PG/SQLite, `data/domain` ~1.3G, configs/secretos por nombre, workers/AEE estado en DB, SaaS/pagos, modelo nativo/checkpoints, backups existentes).
- **PostgreSQL:** `axyron_test` (46MB, 55 tablas, migraciones 0001–0020) **respaldado, verificado y restaurado en DB aislada temporal** (PASS). Dump `fa8a9204...` (127610B), conteos `schema_migrations/users/sessions/audit_log` coincidentes. Globals dump local sensible generado (no Git).
- **SQLite:** `data/dev.sqlite` y `apps/api/data/dev.sqlite` integrity `ok`, backups consistentes `.backup`, integridad backups `ok` (PASS).
- **Tooling:** `scripts/ops/backup-verify-local.sh` (backup+restore aislado+integridad PG/SQLite, fix nombres únicos SQLite) y `scripts/ops/generate-backup-manifest.py` (manifiestos SHA-256).
- **Evidencia:** `docs/ops-evidence/BACKUP_INTEGRITY_RESTORE_EVIDENCE_2026-11-16.md`; run host `/var/backups/axyronatomic-local/run_20261116T144216Z/` (fuera de Git).
- **Runbook DR:** `docs/infrastructure/MIGRATION_BACKUP_RESTORE_RUNBOOK.md` actualizado (procedimientos, RPO/RTO realistas, rollback, secretos separados, corpus/model governance).

### 17.2 Respaldado pero no re-restaurado en esta sesión
- Dumps previos `/var/backups/axyronatomic/pg_axyron_atomic_dev_20261115T173713Z.dump` (`124a900...`, 97940B) y `20261116T002814Z.dump` (`10e7a6f...`, 97940B, DB `axyron_atomic_dev`, PG16.15, 226 TOC) — checksums/header verificados.

### 17.3 Pendiente / bloqueos
- Confirmar DB operativa productiva real (no identificada como nombre distinto en cluster local) y ejecutar ciclo backup+restore aislado completo.
- Restore aislado de verificación para dumps `axyron_atomic_dev` y cualquier otra DB activa.
- Manifiestos SHA-256 completos y copia verificada/cifrada de `data/domain` crítico (approved, production_vocab, snapshots autorizados, manifests/reviews) y luego staging (~1.3G total) según espacio/destino seguro autorizado.
- Gestión de secretos en almacén cifrado separado (rotación/migración), sin Git.
- Inventario hashes de checkpoints/model artifacts y backup verificado si existen.
- Simulacro DR E2E en entorno aislado/destino aprobado (app+DB+workers+AEE) y pruebas de lectura/consistencia ampliadas.
- Verificar en entorno real los proveedores gratuitos de infraestructura de plataforma; la alineación del GPU Bridge nativo con GPU.ai y su contrato de pruebas ya está aplicada en GitHub.

### 17.4 Modelo nativo y corpus (preservado)
- WIP no modificado/commiteado: `training/native/atomic_native/distributed_train.py`, `torch_model.py`, `torch_train.py`, `tests/model-native/test_tensor_parallel_runtime.py`, `tests/model-native/test_gpu_training_master_infra.py`.
- Política vigente: AxyronAtomic-v1.0-APEX-AEE, from scratch, 30B objetivo, ByteBPE 32768, GPU.ai único para entrenamiento nativo, sin límite acumulado fijo de gasto (fondos disponibles verificados antes de provisionar), HF privado sin publicación; preparación de datos autorizada para las seis fuentes aprobadas según el registro vigente y sus condiciones; particiones de evaluación excluidas de train/tokenizer.

### 17.5 Porcentaje estimado de esta fase crítica
**~60%** (inventario sustancial + tooling + backup/verificación/restauración aislada demostrada para PG test y SQLite dev; pendientes: DB productiva real, cobertura completa `data/domain`/artefactos/secretos con restore verificado, y simulacro DR E2E). No declarar completada hasta cumplir criterios de la directiva.

---
## 18. Actualización cierre de brechas backup/recuperación externa (2026-11-16, continuación)

**Estado fase:** `PARCIALMENTE COMPLETADA (~70%)` — avance sustancial en identificación, inventario completo de dominio, restauraciones pendientes y preparación documental; **no cerrada al 100%** (sin copia externa cifrada verificable, sin confirmación de DB productiva real, sin simulacro E2E integral completo).

### 18.1 Bases de datos (identificación no destructiva)
- Cluster local PG16 `16/main:5432`: DBs activas `postgres`, `axyron_test`; **no existe** `axyron_atomic_dev`. Roles/namespaces inspeccionados (sin credenciales).
- `axyron-atomic-api.service` activo (node/tsx, `:8787` por config nginx/proceso observado), usa `/etc/axyron-atomic/api.env` con `DB_DRIVER`,`DATABASE_URL` redacted — **DB operativa real no confirmada** (posible externa/contenedor histórico). SQLite dev/API presentes (`data/dev.sqlite`, `apps/api/data/dev.sqlite`).
- **Dumps `axyron_atomic_dev` restaurados en aislamiento (verificación profunda):** 43 tablas, migraciones `0001`–`0011`, constraints/índices/secuencias/extensiones, conteos (`users=18, credit_ledger=43, invoices=1, audit_log=3, conversations=6, messages=3, gpu_jobs=11, worker_sessions=2`, etc.). Estado distinto de `axyron_test` (55 tablas hasta `0020`). Evidencia: `docs/ops-evidence/PG_AXYRON_ATOMIC_DEV_DUMP_RESTORE_2026-11-16.md`. No asumido como producción.

### 18.2 `data/domain` inventario completo
- Manifiesto SHA-256 completo: `docs/infrastructure/data-domain-full.manifest.json` (227 archivos, **1,361,768,808 B**). Comparación con subset crítico (71/154,015,231 B): faltantes 156 (staging 90/635 MB, snapshots 7/335 MB, approved_expanded_with_mitre 6/151 MB, approved_expanded 6/61.8 MB, backup_approved 6/24.2 MB, corpus_real 39/158 KB, docs raíz 2). Espacio local disponible suficiente (~143G), pero **misma VPS ≠ backup externo**.

### 18.3 Backup completo y preparación externa
- Procedimientos y tooling listos (`backup-verify-local.sh`, `generate-backup-manifest.py`, runbooks). Separación conceptual definida (público/privado/secretos/DB/checkpoints/artefactos/corpus). **Copia externa cifrada verificable no realizada** (requiere destino identificado, límites $0 verificados y autorización). No ejecutadas copias a proveedores externos.

### 18.4 Secretos y configuración
- Plan documentado: `docs/infrastructure/SECRETS_AND_CONFIG_RECOVERY_PLAN.md` (ubicaciones por nombre/ruta, cifrado/custodia/recuperación/rotación, sin valores, sin rotación no autorizada). Brecha: **sin custodia externa cifrada verificable registrada**.

### 18.5 Restauraciones y verificación
- Completado: `axyron_test` (PASS), `axyron_atomic_dev` dump (PASS estructura+conteos), 2 SQLite dev/API (PASS). Comparación PG ampliada (esquemas/tablas/columnas/constraints/índices/secuencias/migraciones/extensiones/conteos). Pendiente: DB productiva real (si distinta), globals/roles en restore seguro, verificación de copia externa.

### 18.6 Simulacro de recuperación integral (aislado)
- **Verificado por componentes:** restauración de datos/esquemas DB incluyendo estructuras AEE/workers/outbox/memoria/receipts/auth/audit/colas lógicas; integridad SQLite; código y configuración versionados recuperables desde Git.
- **No verificado E2E:** arranque aislado completo de API + AEE Core + 30 workers + 10 motores + colas + memoria persistente con configuración/secretos de prueba y pruebas de lectura/contratos/consistencia. No expuesto a Internet; sin cambios en producción. **No declarar recuperación integral.**

### 18.7 Portabilidad / alineación de GPU Bridge

- La auditoría de infraestructura anterior se conserva como evidencia histórica.
- El contrato de proveedores del GPU Bridge nativo se actualizó a GPU.ai y adaptador local de pruebas; sus tipos, adaptador y prueba de contrato se actualizaron de forma conjunta.
- Los adaptadores de inferencia comercial y otros dominios no se convierten en rutas de entrenamiento nativo.
- No se ha validado una sesión externa GPU.ai ni se ha provisionado una GPU.

### 18.8 Desarrollo concurrente preservado
- No modificados/commiteados WIP nativos: `training/native/atomic_native/{distributed_train.py,torch_model.py,torch_train.py}`, `tests/model-native/{test_tensor_parallel_runtime.py,test_gpu_training_master_infra.py}`. Sin `git reset/clean/restore/force-push`.

### 18.9 Criterios de finalización (estado)
| Criterio | Estado |
|---|---|
| Todas las bases identificadas y clasificadas | **Parcial** (local inventariado; prod real no confirmada) |
| Todos los datos críticos con backups válidos | **Parcial** (manifiestos/hashes completos dominio; backups/restores locales verificados parciales; sin copia externa completa) |
| `data/domain` cobertura completa | **Inventario/hash completo**; backup/copia verificada externa pendiente |
| Copia externa cifrada verificable | **Pendiente** (autorización/destino $0) |
| Secretos con custodia recuperable | **Pendiente** (plan listo) |
| Checkpoints críticos inventariados/respaldados | **Parcial** |
| PG y SQLite con restauraciones verificadas | **Parcial (demostrado en subconjunto crítico)** |
| App y AEE recuperables en aislamiento | **Parcial (componentes); E2E pendiente** |
| 30 workers y 10 motores verificados en recuperación | **Pendiente (E2E)** |
| Evidencia de integridad | **Sí (parcial, documentada)** |
| Plan de rollback | **Sí (documentado)** |

**Porcentaje estimado real:** ~70%. Mantener distinción preparado / implementado / respaldado / restaurado / verificado.
