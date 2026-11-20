# Architecture — AXYRON ATOMIC (current project architecture)

**Canonical architecture:** root ARCHITECTURE.md  
**Current project plan:** docs/PRODUCTION_MASTER_PLAN.md  
**Alignment:** 2026-11-14

This file is retained as the platform architecture index. Native-model runtime, training, corpus, tokenizer and model-specific documentation are maintained only in the private repository AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE.

## Current system boundaries

- Native foundation model: AXYRONATOMIC-v1.0-APEX-AEE, trained from random initialization and maintained in the separate private model repository; this platform repository contains only integration contracts/shared interfaces.
- AEE: ten existing specialized engines plus a separate target layer of thirty governed autonomous workers.
- SaaS platform: frontend, backend/API, authentication, chat, history, credits, billing and administration.
- Data and persistence: corpus pipelines, manifests, PostgreSQL, transactional ledger, versioned memory and artifact storage.
- Infrastructure: GPU.ai exclusively for the first model training, private inference and checkpoint recovery.
- Security/governance: deny-by-default, least privilege, independent human approvals and auditable evidence.
- Commercial/IP/operations: QvaPay subject to contract verification, subscriptions, commercial API, legal documents, CI/CD, monitoring, backup and rollback.

## Binding decisions

- Platform code: AxyronAtomic/axyronatomic-platform; model-native code and artifacts: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE (private). Keep the repositories separated.
- GPU.ai is the sole provider for the first training. There is no fixed cumulative GPU spending cap; verify available funds and all charges before provisioning.
- Do not use Colab, T4, OnlineGPU or RTX A4000.
- Do not use AXYRON ATOMIC 2, Qwen/LoRA or external weights as the foundation model.
- Keep Hugging Face destination AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE private.
- Training, evaluation and publication each require separate authorization.
- No production status without service-level evidence and all applicable gates.

The previous Phase 5 subsystem description is historical and must not be used as the current whole-project architecture.
