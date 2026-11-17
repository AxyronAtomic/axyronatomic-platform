# Phase 27 — GPU provider and Hugging Face destination update

Date: 2026-11-14

## Owner-confirmed project decisions

- GPU execution provider: **GPU.ai**. This supersedes the previous the previous provider planning reference.
- Canonical Hugging Face model repository: **`AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`**.
- The model's visible name remains **`AXYRON ATOMIC — Autonomous Evolution Engine`**.
- The GitHub source repository remains **`AxyronAtomic/axyronatomic-platform`**.

## Execution and spending boundary

This is a planning/configuration decision only. It does not authorize account creation, identity or residency checks, deposits, purchases, GPU provisioning, remote execution, corpus ingestion, tokenizer training, model training, checkpoint creation, or Hugging Face publication.

Before any GPU job is considered, the GPU.ai offering must be checked against the actual workload requirements: available GPU model and VRAM, CUDA/runtime compatibility, persistent storage and data transfer, billing granularity, minimum deposit, interruption behavior, support, and applicable account/payment eligibility. No pricing, availability, residency eligibility, or payment method is assumed by this record.

All GPU work remains disabled until a separate explicit authorization. The repository's global `execution_allowed` shutdown must remain false. The first production training run remains a from-scratch run under the canonical model configuration; no test model or preliminary model is authorized.

## Hugging Face publication boundary

The only canonical destination is `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`. The offline publication gate already pins this exact repository identifier. This update does not authorize upload, visibility changes, credential access, or publication of weights, corpus, tokenizer, or checkpoints. Publication remains blocked pending independent explicit authorization and successful final evaluation/audit.

## Progress accounting

The previously recorded Phase 27 baseline remains:
- Software/security preparation: 100% of the defined F27 software scope.
- Data preparation: 68% of the defined F27 data scope; no real corpus has been ingested.
- Operational readiness: 0% of the defined F27 operational scope.
- Independent authorizations: 0% of the defined F27 authorization scope.
- Weighted Phase 27 preparation: 57%.
- First production training: 0%; no training has started.

Changing the selected provider and confirming the canonical destination does not count as GPU readiness, training progress, or publication progress.
