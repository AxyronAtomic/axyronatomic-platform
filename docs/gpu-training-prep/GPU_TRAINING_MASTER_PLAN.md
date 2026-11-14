# AXYRON ATOMIC — GPU training preparation master plan

**Current provider:** GPU.ai exclusively.  
**Maximum GPU budget:** 25 USD total.  
**Canonical runbook:** GPU_TRAINING_RUNBOOK.md.  
**Last alignment:** 2026-11-14.

This plan covers preparation of the first real production model. It does not authorize provisioning, spending, training, evaluation or publication.

## Model identity and objectives

- Official model: AXYRONATOMIC-v1.0-APEX-AEE.
- Training from scratch with random initialization and original weights.
- Long-term architecture target: sparse MoE, 250B total parameters, 64–128 experts, 4–8 active, 125K context.
- These are target specifications, not validated capabilities.
- The 108,040,704-parameter first_training_moe profile is an engineering reference only; it is not the first production model.

## Workstreams

1. Corpus rights, snapshots, ingestion, normalization, deduplication, split isolation, manifests and hashes.
2. Native tokenizer and reproducible train-only build.
3. Production architecture and feasibility analysis.
4. Native trainer, optimizer, memory management, checkpointing and recovery.
5. GPU.ai access, hardware, storage, price and compatibility verification.
6. Independent execution, evaluation and publication gates.

## Non-negotiable constraints

- Do not add legacy provider paths or unverified hardware profiles.
- No alternative GPU provider for the first training.
- No external model weights, Qwen/LoRA or demo model as a substitute.
- No GPU instance, deposit or spend without explicit execution authorization.
- Never exceed the total 25 USD GPU budget.
- No training until separate training authorization.
- No evaluation until separate evaluation authorization.
- No publication until separate publication authorization.
- Hugging Face destination remains private: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE.

## Acceptance

The first production run is accepted only with verified source rights, corpus manifest, tokenizer, production configuration, GPU.ai hardware/cost evidence, training authorization, logs, metrics, checkpoint hashes and recovery evidence. If the first production model is not feasible within the authorized budget, report a blocker rather than substituting a prototype.
