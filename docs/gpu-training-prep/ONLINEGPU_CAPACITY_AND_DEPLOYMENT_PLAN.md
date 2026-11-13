# OnlineGPU — capacity and deployment decision (canonical first real training)

**Status:** selected provider for the first real training workload; **provider integration, hardware measurements and capacity are not validated**. Production hosting remains a separate decision.
**Provider:** OnlineGPU — https://onlinegpu.io/
**Decision scope:** record the operator's provider choice and canonical preparation requirements **without** provisioning resources, creating accounts, spending funds, uploading data, deploying services, renting GPU, or running training.

## Canonical architecture requirements (must remain intact)

Source of truth: `configs/training_axyron_first_real_training_v1.json` (`first_training_moe`).

| Requirement | Canonical value |
|---|---|
| Model | `AxyronAtomic-v1.0-APEX-AEE` (decoder-only transformer, sparse MoE) |
| Preset/profile | `first_training_moe` |
| Layers / d_model / heads / KV heads | 12 / 512 / 8 / 4 |
| FFN / MLP | d_ff 1024, SwiGLU |
| Experts | 4 routed + 1 shared, top-2 routed activated/token |
| Vocab / context (first run) | 8192 / 512 (max context target 8192 in config, definitive target 125K **not validated**) |
| Parameters | **108,040,704 total / 70,291,968 active per token** (implementation accounting, not convergence evidence) |
| Initialization | from scratch, random init, seed 7 |
| Precision / memory features | BF16, grad checkpointing enabled, streaming enabled |
| Training plan | 1000 steps (planning default), batch 1, grad accum 4, eval/checkpoint intervals 100 |
| Data | approved real corpus only; train/validation/test isolated; tokenizer train split only |

**No architecture reductions, no demo/small-model substitutions, no unilateral parameter changes.**

## Hardware, software and operational requirements (estimates vs measurements)

> **All values below are ESTIMATES/PLANNING ASSUMPTIONS unless explicitly marked MEASURED.** Measured values require an approved OnlineGPU instance preflight with recorded evidence.

| Category | Estimate / requirement | Measured |
|---|---|---|
| **GPU** | Provisional candidate: 1x RTX A4000 16 GB GDDR6, on-demand initial tier. Fit for 108M MoE first-training profile is **unconfirmed**. | **No** — exact SKU/VRAM/driver/CUDA/PyTorch/BF16 capability and peak memory not measured. |
| **VRAM** | **ESTIMATE (planning):** >=16 GB may be required to attempt profile with BF16 + grad checkpointing + batch 1/accum 4/ctx 512; headroom for activations/optimizer/checkpoint buffers unknown. If preflight estimate/measurement does not fit, stop and resize; do not offload or reduce model. | **No** — native memory estimate and runtime peak unmeasured. |
| **System RAM** | **ESTIMATE:** >=32 GB host RAM recommended for environment, data verification, tokenizer/manifest handling and runtime overhead; >=64 GB preferred margin. | **No**. |
| **CPU** | **ESTIMATE:** >=8 vCPU recommended for preprocessing/verification/logging overhead; tokenizer build should be done on VPS CPU, not paid GPU. | **No**. |
| **Storage** | **ESTIMATE:** persistent volume on `/mnt/vol` sized for approved corpus manifests/splits, tokenizer artifacts, checkpoints, logs and run metadata with margin (exact size depends on approved corpus and checkpoint frequency). Local ephemeral disk must not hold sole copy of durable artifacts. | **No** — available disk/throughput not measured. |
| **Dependencies** | Linux + CUDA-capable NVIDIA driver + CUDA runtime compatible with selected PyTorch build; Python env with `training/native` deps; `nvidia-smi`, git, hash tools; BF16-capable stack. Exact versions must be recorded. | **No**. |
| **BF16 compatibility** | Required by canonical config/preflight. Native CUDA BF16 support must pass runtime verification; FP32 fallback is not an authorized silent substitution. | **No**. |
| **Memory strategy** | BF16 mixed precision (as configured), gradient checkpointing, batch size 1, gradient accumulation 4, streaming, bounded evaluation/checkpoint cadence; no model sharding/offload changes without measured design and approval. | Strategy configured; effectiveness **not measured**. |
| **Persistence & recovery** | All durable outputs under `/mnt/vol` (tokenizer, manifests, checkpoints, sidecars, logs, metadata). Verify write/read/hash/resume from persistent volume before paid run; newest verified checkpoint is recovery source. | **No** — resume on provider volume not measured. |
| **Security & transfer** | SSH keys only, least privilege, no secrets in git/logs/images; verify artifact hashes after transfer; keep provider credentials/HF tokens outside repo; network egress and access controls reviewed before use. | **No** operational validation on OnlineGPU instance. |
| **Cost** | **ESTIMATE (provider-published, subject to change):** RTX A4000 on-demand ~USD 0.05/GPU-hour, spot ~USD 0.03/GPU-hour (2026-11-13 review); persistent storage billed separately; minimum prepaid credit published USD 30. Actual cost = quoted rate x approved duration + storage/fees/taxes/network/payment costs. | **No** — no quote accepted, no instance billed, no spend incurred. |

## Workload placement

| Workload | Preferred capacity tier | Reason | Required safeguards |
|---|---|---|---|
| First controlled GPU experiment | On-demand initially; spot only after interruption/resume is validated | Avoid losing the first measured run while GPU/checkpoint behavior is still being qualified | Explicit owner approval, hard spend cap, preflight, checkpoint/resume, logs and artifact hashes |
| Long pretraining runs | Spot only for interruption-tolerant jobs with tested checkpoint/relaunch; otherwise on-demand or reserved | Spot may be reclaimed; uninterrupted runs need a stronger capacity promise | Checkpoint to persistent volume, poll reclaim notice/webhook, flush checkpoint, restart from newest verified checkpoint |
| Production inference/API | On-demand for variable or baseline service; reserved for predictable sustained demand | Avoid spot reclamation for user-facing latency-sensitive service | Availability monitoring, autoscaling policy, health checks, backups, access controls, spend caps and incident runbooks |
| Batch inference/evaluation | Spot where retryable; on-demand where deadlines matter | Batch work can often tolerate interruption | Idempotent jobs, durable outputs, retry limits and checkpointing |

## Provider facts to revalidate before purchase

OnlineGPU's published material currently describes: RTX A4000 16 GB pricing/capacity claims, spot reclaim (2 min notice) vs on-demand, billing by started minute, separate persistent storage billing, up to 8-GPU nodes for listed models, published H100 rates (review-time), and minimum prepaid credit/payment options. **All are provider-published claims, not independent audit; revalidate live in console and terms before any decision.**

## AXYRON ATOMIC architecture requirements

1. Keep training control plane, metadata, source code and secrets independent of any one GPU provider.
2. Use immutable/versioned environments and pinned CUDA/driver/PyTorch/NCCL compatibility.
3. Durable resumable checkpoints/manifests on persistent storage only (`/mnt/vol`).
4. Encrypt in transit/at rest where supported; never place credentials in git/logs/images/manifests.
5. Verify storage, backup/restore, network isolation, SSH key lifecycle and deletion semantics before production.
6. Provider-neutral provisioning interfaces; OnlineGPU is first target, not hard dependency.
7. Measure memory, throughput, interconnect/storage/network, failure recovery and total cost on actual config before long runs.
8. 250B target requires separate measured multi-node/parallelism/failure-domain/storage/budget design — never inferred from single-GPU catalogue claims.

## First GPU candidate

Provisional: **1x RTX A4000 16 GB, on-demand** — subject to native `first_training_moe` preflight and owner approval. Not confirmed for 7B+ or larger targets. If measured preflight fails: stop and resize; do not silently offload or reduce model. API automation unimplemented (manual console + SSH only).

## Authorization gates

- No account creation, payment, credit top-up, instance launch, storage creation, dataset upload, model upload, production deployment or GPU training is authorized by this document.
- Operator must approve exact GPU model/count/tier/region/storage/duration/maximum spend/workload before provisioning.
- Training remains gated: no training before 2026-12-01 and no production training without separate owner approval reference.
- Production use requires separate security and operational acceptance review.

## References

- Provider pricing and tiers: https://onlinegpu.io/pricing
- Provider on-demand tier: https://onlinegpu.io/on-demand
- GPU catalogue and node sizes: https://onlinegpu.io/gpus
- Provider technical documentation: https://onlinegpu.io/docs
- Provider terms: https://onlinegpu.io/legal/terms

**Current classification:** provider selected; requirements documented as estimates where unmeasured; no resources provisioned; no independent validation performed; no spend incurred.
