# First real production model — architecture decision record

**Alignment update:** 2026-11-14  
**Official model:** AXYRONATOMIC-v1.0-APEX-AEE  
**Canonical HF destination:** AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE (private)  
**GPU provider:** GPU.ai exclusively  
**GPU spending:** authorized up to funds actually available; no fixed cumulative USD 25 cap

## Binding production identity

The first production model must be an original foundation model initialized randomly and trained from scratch. External model weights, Qwen/LoRA adapters, demo models and experimental checkpoints cannot be presented as the production model.

## Long-term target

- Sparse Mixture of Experts.
- 250B total parameters.
- 64–128 experts, 4–8 active.
- 125K context.
- Specialties: defensive cybersecurity, software engineering, advanced reasoning and governed autonomous evolution.

These are target requirements, not achieved or validated properties.

## Historical engineering profile

The 108,040,704-parameter first_training_moe profile (12 layers, d_model 512, 4 routed + 1 shared experts, top-2, context 512) is a software/engineering reference. It is not the first production model and must not be used as a substitute for it. A config file or passing unit test does not establish production readiness.

## GPU and budget

GPU.ai is the sole provider for the first training. There is no fixed cumulative GPU spending cap; authorized spending may continue up to the funds actually available. Verify live balance, hardware, VRAM, connection, persistent storage, billing unit, tariff and all charges before provisioning. Spending authorization does not authorize training, formal evaluation or publication; each remains a separate approval. If the production architecture cannot be completed with available resources, stop and report the blocker; do not silently reduce scope or change provider.

## Independent gates

- Corpus/source rights and tokenizer readiness.
- Production architecture and memory/cost feasibility.
- GPU.ai preflight.
- Separate training authorization.
- Separate evaluation authorization.
- Separate publication authorization.

No fixed calendar date authorizes a run. The HF repository must remain private.
