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
- GPU.ai is the sole GPU provider. The maximum previously authorized GPU budget is USD 25 total, not a recurring infrastructure allowance. No GPU instance, deposit or paid execution without separate authorization.
- Training, evaluation and publication approvals remain independent.
- Corpus/tokenizer preparation is limited to the specifically approved CISA KEV and OpenAI GSM8K training snapshots. GSM8K test remains evaluation-only and excluded from training/tokenizer/vocabulary selection.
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
| Actual GPU training | GPU.ai only, separately authorized and subject to the USD 25 total ceiling |
| Private model artifacts | Existing private Hugging Face repository only, after verifying access, privacy and quota |
| Evaluation | Separate approval; local CPU checks may be used only where they are genuinely evaluation preparation and do not violate the approval boundary |

A 30B model cannot be trained or served as a full production model merely by using free web hosting. GPU execution is not included in the USD 0/month operating target and remains blocked until separately authorized. The USD 25 GPU ceiling must not be interpreted as an approved spend or training authorization.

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

## 8. Current verified repository findings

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
