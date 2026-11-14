# AXYRON ATOMIC — First real training runbook (GPU.ai)

> Legacy filename retained for repository history. This document supersedes all previous OnlineGPU-specific assumptions.

**Status:** preparation only; no GPU instance, volume, payment, corpus build, tokenizer build, training, checkpoint, or publication is authorized.  
**Provider:** GPU.ai only (selected provider; current account/catalog capabilities not yet verified).  
**Model:** `AxyronAtomic-v1.0-APEX-AEE`  
**Hugging Face destination:** `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` (publication separately locked).  
**Earliest permitted training date:** 2026-11-14, with a separate explicit owner authorization. The owner-selected minimum date is 2026-11-14. The date alone does not authorize a run; independent source, execution, and spending approvals remain mandatory.

## 1. Non-negotiable decisions

- Train from scratch with random initialization. No Qwen, LoRA, external model weights, distillation, or substitute demo model.
- Preserve the canonical `first_training_moe` configuration. No architecture reduction or silent hyperparameter changes.
- GPU.ai is the exclusive planned GPU provider. Do not infer SKU, VRAM, region, SSH/API access, persistent storage, pricing, deposit, or billing behavior.
- Do not provision, deposit, pay, contact the provider, upload private data, or start a GPU job without the corresponding separate owner authorization.
- The current global execution control remains `execution_allowed=false`.
- No corpus, definitive tokenizer, model weights, or checkpoints may be created before their independent authorizations.
- GSM8K test (1319 records) is reserved for final evaluation only; never use it for training, tokenizer construction, vocabulary selection, or hyperparameter tuning.
- Do not publish model weights, corpus, tokenizer, or checkpoints to Hugging Face without separate publication approval.

## 2. Canonical first-run profile

Config: `configs/training_axyron_first_real_training_v1.json`.

- 12 layers; d_model 512; 8 attention heads / 4 KV heads; d_ff 1024.
- Vocab 8192; context 512 (maximum configured 8192); dynamic RoPE / 16.
- RMSNorm, SwiGLU, tied embeddings.
- 4 routed + 1 shared experts; top-2 routing.
- BF16; seed 7; random initialization.
- Declared accounting: 108,040,704 total parameters / 70,291,968 active parameters per token.
- Planned profile defaults: 1,000 steps, batch 1, gradient accumulation 4, streaming, gradient checkpointing. These are planning defaults, not tuned or quality-validated.

No architecture/configuration changes are permitted to force fit on a smaller GPU. If exact GPU memory fit cannot be demonstrated, stop and reassess only with owner approval.

## 3. Critical path to the first authorized run

### A. Source and corpus authorization

1. Complete source-specific legal/technical review and owner decisions.
2. Record independent permissions for incorporation, tokenizer construction, training, and evaluation.
3. Verify immutable source snapshots, exact hashes, licenses, provenance, and allowed use.
4. Keep source registry and authorization status consistent; missing or revoked evidence blocks the operation.
5. Only after authorization, build the production corpus with strict train/validation/test separation and compact manifests.
6. Verify manifest hashes, source mapping, deduplication, contamination checks, and split counts.

Current state: no production corpus is built. CISA KEV and GSM8K have prior source approval records, but that does not grant all operational permissions; incorporation/training remain independently gated. Other sources remain subject to their own decisions. GSM8K test stays evaluation-only.

### B. Definitive tokenizer (VPS CPU preparation)

1. Build ByteBPE with vocab 8192 from the approved training split only.
2. Never read validation/test during tokenizer training.
3. Record tokenizer SHA-256, source manifest hash, config, version, and provenance sidecar.
4. Verify tokenizer vocabulary matches the canonical model config.
5. Do not build the tokenizer until its independent authorization is true.

### C. GPU.ai verification (no provisioning)

Before considering any GPU use, verify from GPU.ai's official documentation/account:
- Exact GPU SKU, VRAM, region, availability, and CUDA capability.
- Supported access path (SSH, console, or API) and account prerequisites.
- Persistent storage semantics, mount path, capacity, retention, and storage charges.
- GPU hourly rate, billing granularity, deposits/credits, startup/shutdown billing, taxes/fees, and cancellation behavior.
- Linux image, NVIDIA driver, CUDA, PyTorch and BF16 compatibility.

Record dated source links and a total-cost ceiling. Do not launch an instance merely to discover these details.

### D. Isolated production execution boundary

The CLI's authorization checks alone do not protect Python training functions from direct in-process calls. Before production training, implement and verify:
- A dedicated worker identity separated from the ordinary repository/developer process.
- Filesystem permissions preventing ordinary processes from writing to production checkpoint destinations.
- Signed, scoped, expiring owner authorization verified by the worker using a public key; signing private key stays outside Git and outside the GPU host.
- Binding of the grant to exact source IDs, corpus manifest hash, tokenizer hash, model/config hash, provider, execution window, and maximum spend.
- Fail-closed checks immediately before tokenizer writes, optimizer updates, and checkpoint writes.
- No pytest, environment-variable, boolean-flag, or caller-controlled bypass represented as a security boundary.

### E. Preflight and first run

1. Verify repository commit and clean worktree.
2. Verify the authorized corpus manifest and train-only tokenizer hashes.
3. Verify exact GPU.ai machine, persistent storage, CUDA, BF16, and memory fit.
4. Verify output/checkpoint paths are on the confirmed persistent volume and protected by worker identity.
5. Produce a complete offline launch plan and cost bound.
6. Obtain explicit owner authorization for this exact run and date (not implied by approval to prepare).
7. Execute only the canonical `first_training_moe` profile, from random initialization, with no unapproved changes.
8. Record run metadata, metrics, source/config/tokenizer hashes, and checkpoint integrity. Stop on any gate failure, OOM, unexpected cost, or integrity mismatch.

## 4. Progress accounting (as of 2026-11-14)

| Workstream | Status |
|---|---:|
| Software/security implementation recorded in F27 | 100%* |
| Data preparation | 68% |
| Operational readiness | 0% |
| Independent authorizations | 0% |
| First real training | 0% |
| Final evaluation | 0% |
| Hugging Face publication | 0% |

*The production worker isolation/signature boundary remains an open implementation and verification item. The 100% refers only to the previously scoped software/security block, not overall production readiness.

## 5. Explicitly not done

No production corpus or definitive tokenizer has been generated. No production model weights/checkpoints exist. No training or evaluation has run. No GPU.ai instance/storage has been provisioned, no payment/deposit has been made, and nothing has been uploaded to Hugging Face.

**Execution remains disabled. Preparation must not be represented as training progress.**
