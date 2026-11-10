# Phase 11 — AXYRON ATOMIC — Autonomous Evolution Engine (native model)

## Official target scale

- **Parameter target:** 250B.
- **Context target:** 125,000 tokens (125K) per sequence.
- Both are design targets, not implemented or validated model capabilities. The current experimental decoder uses learned absolute position embeddings and standard causal attention; this is not yet an approved long-context architecture. Before claiming 125K support, select and implement a scalable positional-encoding strategy (for example, a validated RoPE/long-context variant), efficient attention, long-context training data/curriculum, and tests for position extrapolation, retrieval across the full window, memory/throughput, and quality degradation. The current code config validation limit is being raised to 125,000 only; that alone does not establish runtime feasibility.

## Intended model specialization

The target specialization is cybersecurity engineering, software engineering, and advanced reasoning. See [ATOMIC2_SPECIALIZATION.md](ATOMIC2_SPECIALIZATION.md) for domain priorities, dataset requirements, and evaluation gates. These are intended capabilities, not claims about a trained model.

## Implemented engineering scaffold

- Native decoder-only Transformer in PyTorch with causal self-attention and next-token loss.
- Trainable matrix weights initialized locally from a deterministic normal distribution under the explicit contract `init=random`; LayerNorm scales start at one and biases at zero. No pretrained model import, adapter, teacher, or distillation path.
- Deterministic byte-level BPE tokenizer trained from the authorized training split only.
- Corpus manifest with train/validation/test split, normalization, exact SHA-256 deduplication, per-document hashes, license, source, provenance, and permission-reference metadata.
- Authorized JSONL ingestion with deterministic split assignment and cross-split contamination checks.
- Protected manifest flow that verifies manifests, isolates splits, and records corpus verification only after that flow. The low-level text API cannot be marked corpus-verified by callers.
- Manifest and document hashes verified before PyTorch training; the official training flow does not read the test split.
- AdamW training loop with gradient clipping, warmup plus linear/cosine scheduling, gradient accumulation, optional autocast, validation loss, checkpoint save/resume, GradScaler recovery, checkpoint digest verification, and strict native-lineage checks.
- Checkpoint lineage records `initialization=random`, `base_weights=null`, `teacher_model=null`, `atomic_1_1_used=false`, and `pretrained_weights_used=false`.
- Local inference with temperature, top-k, top-p, EOS, seed, and context truncation.
- Split and domain evaluation with JSON reports; domain evaluation computes completion-only token cross-entropy.
- Resource estimates for target configurations, including an explicit historical/intermediate 10B preset and CUDA pre-creation memory-fit checks (total/free/estimate/margin/override), with activations as planning proxy.

See [NATIVE_ENGINE.md](NATIVE_ENGINE.md) for the engine contract and [PHASE11_EVIDENCE.md](PHASE11_EVIDENCE.md) for verification evidence.

## Required gates before a real experiment

1. Build and review a legally authorized corpus manifest. Metadata fields do not independently prove that permission exists.
2. Complete CI and code review for the native training branch.
3. Run a small, explicitly approved dry-run on an available non-production compute environment.
4. Measure peak GPU memory, tokens/second, checkpoint size, recovery, train/validation loss, and held-out test metrics.
5. Use measurements to plan scale-up; the final target is 250B parameters; do not assume that either the 10B intermediate preset or the 250B target fits a T4 or any single GPU. 250B requires distributed training architecture and measured multi-node validation.

## Limitations

- Defaults are a small experimental configuration, not a 10B or 250B model.
- No large-corpus training, GPU training, benchmark, or native model release has been performed or verified.
- The pure-Python trainer remains reference-only and is not the production trainer.
- Autocast, gradient accumulation, checkpoint recovery, GradScaler state serialization, local inference, and split/domain evaluation are implemented and CPU-tested, but no production-scale training has validated them. Mixed precision here does not convert persistent parameters, gradients, or AdamW state to FP16/BF16.
- Distributed training, sharded optimizers, packed/streaming datasets, and production-grade evaluation remain future work.
- CI runs only a tiny CPU smoke pipeline. No training job launches a GPU or invokes a paid external service.
- Randomly initialized weights do not possess the target capabilities. Architecture and tests are not evidence of acquired specialization.
