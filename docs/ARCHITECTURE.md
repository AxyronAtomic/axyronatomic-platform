# Architecture — AXYRON ATOMIC (current project architecture)

**Canonical architecture:** root ARCHITECTURE.md  
**Current project plan:** docs/PRODUCTION_MASTER_PLAN.md  
**Alignment:** 2026-11-20

This file is retained at its historical path for compatibility with existing links. Its previous Phase 5 architecture and provider assumptions are superseded.

## Current system boundaries

- Proprietary foundation model: AXYRONATOMIC-v1.0-APEX-AEE, trained from random initialization.
- AEE: ten existing specialized engines plus a separate target layer of thirty governed autonomous workers.
- SaaS platform: frontend, backend/API, authentication, chat, history, credits, billing and administration.
- Data and persistence: corpus pipelines, manifests, PostgreSQL, transactional ledger, versioned memory and artifact storage.
- Infrastructure: GPU.ai exclusively for the first model training, private inference and checkpoint recovery.
- Security/governance: deny-by-default, least privilege, independent human approvals and auditable evidence.
- Commercial/IP/operations: QvaPay subject to contract verification, subscriptions, commercial API, legal documents, CI/CD, monitoring, backup and rollback.

## Binding decisions

- Work only in AxyronAtomic/axyronatomic-platform on master.
- GPU.ai is the sole provider for the first training.
- No fixed cumulative GPU spending cap is established; verify the funds actually available and all charges before provisioning.
- Do not use Colab, T4 or OnlineGPU for the native-model training path.
- Preserve generic provider adapters needed by unrelated platform workloads.
- Do not use AXYRON ATOMIC 2, Qwen/LoRA or external weights as the foundation model.
- Keep Hugging Face destination AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE private.
- Training, evaluation and publication each require separate authorization.
- No production status without service-level evidence and all applicable gates.

The previous Phase 5 subsystem description is historical and must not be used as the current whole-project architecture.
