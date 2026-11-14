# First Real Model Architecture Decision — 2026-11-13

## Identity
- Official model: `AxyronAtomic-v1.0-APEX-AEE`
- HF destination: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`
- Provider: OnlineGPU (exclusive)

## Current canonical code/config
- Real first-training config: `configs/training_axyron_first_real_training_v1.json`
- Preset/profile: `first_training_moe` in `training/native/atomic_native/scaling.py` and `launch.py`
- Declared architecture: decoder-only Transformer + sparse MoE, 12 layers, d_model 512, 8 heads, 4 KV heads, d_ff 1024, vocab 8192, context 512, max_context 8192, RoPE(dynamic,factor 16), RMSNorm, SwiGLU, tied embeddings, 4 routed + 1 shared expert, top-2 routed, seed 7, init random, BF16.
- Exact declared parameter accounting (implementation/config): **108,040,704 total**, **70,291,968 active per token** (see config note and `AtomicModelConfig.parameter_accounting()`/tests).

## Strategic target (not achieved/validated)
- 250B total parameters, 125K context, ~20% active parameters/token.
- `250B` preset remains **LOCKED** (`training/native/atomic_native/scaling.py`) pending multi-node FSDP/TP/PP, recovery, measured memory/throughput, 125K validation, audited corpus/tokenizer and approved budget.

## Discrepancy and decision
| Item | Current first-training candidate | Strategic target |
|---|---:|---:|
| Total params | 108,040,704 | 250,000,000,000 |
| Active/token | 70,291,968 | ~50,000,000,000 target class |
| Context | 512 (max 8192 declared) | 125,000 |
| Vocab | 8192 | not finalized/measured |
| Infra | single GPU candidate (unverified) | multi-node distributed required |

**Determination:** `configs/training_axyron_first_real_training_v1.json` + `first_training_moe` is a development/substantive first-run candidate aligned to current implementation/tests, **not** the definitive 250B/125K real model. It must not be presented as the final model.

## Blocker (owner decision required, no training)
- Choose and approve the definitive first real model: either (A) proceed with `first_training_moe` as the first authorized real run after corpus/auth/hardware gates, explicitly non-final, or (B) define and approve a larger distributed architecture/config/tokenizer/context plan toward 250B and fund multi-node OnlineGPU capacity. Do not reduce silently; do not create alternate demo models.

## Next technical requirements before launch
- Approved corpus/manifest/eval for all domains.
- Tokenizer trained from approved train split with vocab exactly matching approved config.
- OnlineGPU hardware measurements (BF16/FP16, memory, throughput, `/mnt/vol`, SSH, checkpoint/resume, real quote/cost).
- Explicit owner authorization + reference + approved budget + all technical, source-rights and security gates; no fixed calendar window.
